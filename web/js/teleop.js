// 방향키 조종. 입력을 Unitree SDK2 SportClient(4족) / LocoClient(휴머노이드) 와 똑같은 요청 {api_id, parameter(JSON 문자열)} 으로 만든다.
// 경로
//   sim : 브라우저 안 시뮬레이터에 바로 전달 (브리지 없이 동작)
//   dds : 텔레옵 릴레이(bridge/pidog_teleop_relay.py) -> DDS SportClient -> 시뮬(domain 1) 또는 실기(domain 0)
// Move 는 SDK 와 마찬가지로 응답 없는 명령이라 누르고 있는 동안 HZ 로 반복 전송, 떼면 StopMove 1회.
const HZ = 20;
const KEYMAP = {
  ArrowUp: 'fwd', KeyW: 'fwd', ArrowDown: 'back', KeyS: 'back',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  KeyQ: 'sl', KeyE: 'sr',
};

export class Teleop {
  constructor(app) {
    this.app = app;
    this.held = new Set();     // 키보드
    this.pad = new Set();      // 화면 방향키
    this.boost = false;
    this.ws = null;
    this.url = null;
    this.status = 'off';       // off | connecting | on | error
    this.hello = null;
    this.seq = 1;
    this.wait = new Map();     // seq -> 응답을 기다리는 함수
    this.moving = false;
    this.cmd = { x: 0, y: 0, z: 0 };
    this._last = 0;
    this.onStatus = () => {};
    this.onCmd = () => {};
  }

  static keyDir(code) { return KEYMAP[code]; }

  get connected() { return this.ws && this.ws.readyState === WebSocket.OPEN; }
  get route() { return this.connected ? 'dds' : 'sim'; }

  // ------------------------------------------------------------ 릴레이 연결
  connect(url) {
    this.disconnect();
    this.url = url;
    this._set('connecting', url);
    let ws;
    try { ws = new WebSocket(url); } catch (e) { this._set('error', String(e)); return; }
    this.ws = ws;
    ws.onerror = () => this._set('error', '릴레이 연결 실패 — pidog_teleop_relay.py 실행 여부/주소 확인');
    ws.onclose = (ev) => {
      const was = this.status;
      this.ws = null; this.hello = null;
      if (ev.reason === 'busy') this._set('error', '다른 조종기가 이미 연결되어 있음');
      else if (was === 'on') { this.app.log('warn', '텔레옵 릴레이 연결 끊김 — 경로를 시뮬 직접으로 전환'); this._set('off'); }
      else if (was !== 'error') this._set('off');
      this._stopNow();
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'hello') {
        this.hello = m;
        const want = this.app.robot.id;
        if ((m.robot || 'pidog') !== want) {
          this.app.log('alert', `릴레이의 로봇(${m.robot || 'pidog'})과 화면의 로봇(${want})이 달라 연결을 끊었습니다. --robot ${want} 로 다시 실행하세요`);
          this.disconnect();
          return;
        }
        this._set('on', url);
        const tgt = m.target === 'real' ? '실기' : '시뮬';
        this.app.log(m.target === 'real' ? 'alert' : 'info',
          `텔레옵 릴레이 연결: target=${m.target} (${tgt}) domain=${m.domain} iface=${m.iface} · 상한 vx ${m.limits.vx} vy ${m.limits.vy} wz ${m.limits.wz}`);
      } else if (m.type === 'reply' && this.wait.has(m.seq)) {
        const f = this.wait.get(m.seq); this.wait.delete(m.seq); f(m);
      } else if (m.type === 'reply' && m.code) {
        this.app.log('warn', `DDS 응답: api ${m.api_id} code ${m.code}`);
      } else if (m.type === 'event') {
        this.app.log('warn', `릴레이: ${m.msg}`);
      }
    };
  }

  disconnect() {
    if (this.ws) { this._stopNow(); this.ws.onclose = null; this.ws.close(); this.ws = null; }
    this.hello = null;
    this._set('off');
  }

  _set(s, info = '') { this.status = s; this.onStatus(s, info, this.hello); }

  // ------------------------------------------------------------ 요청 전송 (SDK 와 같은 형식)
  /** 공통 이름(Move, StandUp ...) 으로 요청. SDK 에 없는 것은 시뮬 내부 설정으로만 처리 */
  call(name, param = {}) {
    const c = this.app.robot.toCmd(name, param);
    if (!c) { this.app.robot.local(name, param); return { code: 0 }; }
    return this.request(c.api_id, c.param, name === 'Move');
  }

  /** SDK 요청 1건. param 은 SDK 가 JSON 으로 직렬화하는 것과 같은 객체 */
  request(apiId, param = {}, stream = false) {
    const req = { api_id: apiId, parameter: JSON.stringify(param) };
    if (this.route === 'dds') {
      const seq = stream ? 0 : this.seq++;
      this.ws.send(JSON.stringify({ type: 'sport', seq, ...req }));
      if (!stream) this.app.log('mode', `DDS → api ${apiId}${req.parameter !== '{}' ? ` ${req.parameter}` : ''}`);
      return { code: 0 };
    }
    // 시뮬 직접: 브리지가 DDS 요청을 넘겨줄 때와 같은 경로로 처리 (parameter 문자열 -> 객체)
    const a = this.app.auto;
    if (a.mode !== 'manual' && a.mode !== 'sdk') a.setMode('manual');
    return this.app.robot.sport(req.api_id, JSON.parse(req.parameter), 'ui');
  }

  /** 기립: StandUp(관절 고정) -> BalanceStand(보행 가능). 휴머노이드는 SetFsmId 1 -> 4 -> 501|703 */
  async standUp() {
    const r = this.app.robot;
    if (r.standSequence) {
      if (this._standing) return;
      this._standing = true;
      try {
        if (r.fallen && this.route === 'sim') { this.call('RecoveryStand'); return; }
        const fsm = this.route === 'dds' ? await this._remoteFsm() : r.fsm;
        const seq = r.standSequence(fsm, this.route === 'sim' && r.lying);
        if (!seq.length) this.app.log('info', `이미 서 있음 (FSM ${fsm})`);
        for (const [id, wait] of seq) {
          this.request(7101, { data: id });
          if (wait) await new Promise((ok) => setTimeout(ok, wait));
        }
        if (seq.length && seq[seq.length - 1][0] === 4) this.app.log('warn', '관절만 고정했습니다. 누워 있으면 넘어짐 복구(701), 거치대에 매달려 있으면 밸런싱(811)을 누르세요');
      } finally { this._standing = false; }
      return;
    }
    this.call('StandUp');
    setTimeout(() => this.call('BalanceStand'), this.app.robot.standDelay);
  }

  /** DDS 로봇의 현재 FSM 번호 (GetFsmId). 2초 안에 답이 없으면 null */
  _remoteFsm() {
    const seq = this.seq++;
    return new Promise((ok) => {
      const t = setTimeout(() => { this.wait.delete(seq); ok(null); }, 2000);
      this.wait.set(seq, (m) => {
        clearTimeout(t);
        let v = null;
        try { v = JSON.parse(m.data).data; } catch { /* 답 형식이 다르면 모르는 상태로 처리 */ }
        ok(v);
      });
      this.ws.send(JSON.stringify({ type: 'sport', seq, api_id: 7001, parameter: '{}' }));
    });
  }

  // ------------------------------------------------------------ 입력
  press(dir) {
    if (dir === 'stop') {
      this.held.clear(); this.pad.clear();
      this.moving = false; this.cmd = { x: 0, y: 0, z: 0 };
      this.call('StopMove');
      this.onCmd(this.cmd, false);
      return;
    }
    this.pad.add(dir);
  }
  release(dir) { this.pad.delete(dir); }
  keyDown(code) { const d = KEYMAP[code]; if (d) this.held.add(d); return !!d; }
  keyUp(code) { const d = KEYMAP[code]; if (d) this.held.delete(d); }
  clear() { this.held.clear(); this.pad.clear(); }

  _compute(shift) {
    const k = new Set([...this.held, ...this.pad]);
    const SPEED = this.app.robot.teleSpeed, f = (this.boost || shift) ? SPEED.boost : 1;
    const r = (v) => Math.round(v * 1000) / 1000;
    return {
      x: r(((k.has('fwd') ? SPEED.vx : 0) - (k.has('back') ? SPEED.vxBack : 0)) * f),
      y: r(((k.has('sl') ? SPEED.vy : 0) - (k.has('sr') ? SPEED.vy : 0)) * f),
      z: r(((k.has('left') ? SPEED.wz : 0) - (k.has('right') ? SPEED.wz : 0)) * f),
    };
  }

  _stopNow() {
    if (this.moving || this.cmd.x || this.cmd.y || this.cmd.z) {
      this.moving = false;
      this.cmd = { x: 0, y: 0, z: 0 };
      this.call('StopMove');
      this.onCmd(this.cmd, false);
    }
  }

  /** 매 프레임(실시간) 호출. 누르는 동안 HZ 주기로 Move 반복, 떼면 StopMove 1회 */
  tick(shift) {
    const c = this._compute(shift);
    const active = c.x !== 0 || c.y !== 0 || c.z !== 0;
    const now = performance.now();
    if (active) {
      const changed = c.x !== this.cmd.x || c.y !== this.cmd.y || c.z !== this.cmd.z;
      if (changed || now - this._last >= 1000 / HZ) {
        this._last = now;
        this.cmd = c;
        this.moving = true;
        this.app.auto.held = false; // 이동하려면 일어서야 함
        this.call('Move', c);
        this.onCmd(c, true);
      }
    } else if (this.moving) {
      this._stopNow();
    }
  }
}
