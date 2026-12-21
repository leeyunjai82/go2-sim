// 방향키 조종. 입력을 Unitree SDK2 SportClient 와 똑같은 요청 {api_id, parameter(JSON 문자열)} 으로 만든다.
// 경로
//   sim : 브라우저 안 시뮬레이터에 바로 전달 (브리지 없이 동작)
//   dds : 텔레옵 릴레이(bridge/pidog_teleop_relay.py) -> DDS SportClient -> 시뮬(domain 1) 또는 실기(domain 0)
// Move 는 SDK 와 마찬가지로 응답 없는 명령이라 누르고 있는 동안 HZ 로 반복 전송, 떼면 StopMove 1회.
import { SPORT_ID } from './robot.js';

const HZ = 20;
const SPEED = { vx: 1.2, vxBack: 0.6, vy: 0.5, wz: 1.2, boost: 1.6 };  // Shift: 전진 1.9 m/s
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
        this._set('on', url);
        const tgt = m.target === 'real' ? '실기' : '시뮬';
        this.app.log(m.target === 'real' ? 'alert' : 'info',
          `텔레옵 릴레이 연결: target=${m.target} (${tgt}) domain=${m.domain} iface=${m.iface} · 상한 vx ${m.limits.vx} vy ${m.limits.vy} wz ${m.limits.wz}`);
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
  /** SportClient 요청 1건. param 은 SDK 가 JSON 으로 직렬화하는 것과 같은 객체 */
  request(apiId, param = {}) {
    const req = { api_id: apiId, parameter: JSON.stringify(param) };
    if (this.route === 'dds') {
      const seq = apiId === SPORT_ID.Move ? 0 : this.seq++;
      this.ws.send(JSON.stringify({ type: 'sport', seq, ...req }));
      if (apiId !== SPORT_ID.Move) this.app.log('mode', `DDS → api ${apiId}${req.parameter !== '{}' ? ` ${req.parameter}` : ''}`);
      return { code: 0 };
    }
    // 시뮬 직접: 브리지가 DDS 요청을 넘겨줄 때와 같은 경로로 처리 (parameter 문자열 -> 객체)
    const a = this.app.auto;
    if (a.mode !== 'manual' && a.mode !== 'sdk') a.setMode('manual');
    return this.app.robot.sport(req.api_id, JSON.parse(req.parameter), 'ui');
  }

  /** 기립: StandUp(관절 고정) -> BalanceStand(보행 가능) 순서 */
  standUp() {
    this.request(SPORT_ID.StandUp);
    setTimeout(() => this.request(SPORT_ID.BalanceStand), 1500);
  }

  // ------------------------------------------------------------ 입력
  press(dir) {
    if (dir === 'stop') {
      this.held.clear(); this.pad.clear();
      this.moving = false; this.cmd = { x: 0, y: 0, z: 0 };
      this.request(SPORT_ID.StopMove);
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
    const f = (this.boost || shift) ? SPEED.boost : 1;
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
      this.request(SPORT_ID.StopMove);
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
        this.request(SPORT_ID.Move, c);
        this.onCmd(c, true);
      }
    } else if (this.moving) {
      this._stopNow();
    }
  }
}
