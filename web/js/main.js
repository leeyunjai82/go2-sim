import './i18n.js'; // 화면 문구 한/영 전환
import { CFG, SIM } from './config.js';
import * as THREE from 'three';
import { GFX, setQuality } from './gfx.js';
import { Post } from './post.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { World } from './world.js';
import { TourWorld } from './tour_world.js';
import { createRobot, ROBOT_ID, ROBOTS, setRobot } from './robots.js';
import { Perception } from './perception.js';
import { AiDetector } from './ai.js';
import { Autonomy, AUTO_LABEL } from './behavior.js';
import { SCENARIOS } from './scenarios.js';
import { BridgeClient } from './bridge.js';
import { Teleop } from './teleop.js';
import { preloadModels } from './models.js';

const $ = (id) => document.getElementById(id);

class App {
  async init() {
    const canvas = $('c');
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, GFX.pixelRatio));
    this.renderer.toneMapping = THREE.NeutralToneMapping; // 밝은 곳만 눌러 색을 유지
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.post = GFX.post ? new Post(this.renderer) : null;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.05, 400);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.camMode = 'follow';

    const params = new URLSearchParams(location.search);
    await preloadModels(); // 사람/차량 CC0 모델 (없으면 절차적 모델)
    const first = SCENARIOS[params.get('scenario')] || SCENARIOS.security;
    this.world = new (first.world === 'tour' ? TourWorld : World)(this.scene, this.renderer);
    // 물리 엔진 (Rapier WASM). 로드 실패 또는 ?physics=0 이면 2D 충돌 + 해석적 지면 높이로 동작
    this.physics = null;
    if (params.get('physics') !== '0') {
      try {
        const { Physics } = await import('./physics.js');
        this.physics = await Physics.create(this.world);
      } catch (e) {
        console.warn('물리 엔진 로드 실패, 간이 충돌로 동작', e);
      }
    }
    this.robot = await createRobot(this.scene, this.world);
    if (this.physics) this.physics.initRobot(this.world.dock.x, this.world.dock.y, 0, this.robot.kcc);
    this.perception = new Perception(this.renderer, this.scene, this.robot, this.world);
    this.perception.sources = () => [...this.agents, ...this.anomalies, ...this.world.detectables];
    this.ai = new AiDetector(this.perception, (t) => { $('aiStatus').textContent = t; });
    this.auto = new Autonomy(this);
    this.bridge = new BridgeClient(this);
    this.teleop = new Teleop(this);
    this.agents = [];
    this.anomalies = [];
    this.events = [];
    this.keys = new Set();

    this.robot.on((ev) => {
      if (ev.type === 'sport' && ev.source !== 'auto') {
        const p = Object.keys(ev.param || {}).length ? ` ${JSON.stringify(ev.param)}` : '';
        this.log(ev.source === 'sdk' ? 'sdk' : 'mode', `${ev.source === 'sdk' ? 'SDK' : 'UI'} → ${ev.api}${p}${ev.code ? ` (code ${ev.code})` : ''}`);
      }
      if (ev.type === 'climb') {
        this.log('info', { up: '사다리 오르기 시작', down: '사다리 내려가기 시작', top: '사다리 위 도착', bottom: '사다리 아래 도착' }[ev.state]);
      }
      if (ev.type === 'fall') {
        const where = `(${this.robot.pos.x.toFixed(1)}, ${this.robot.pos.y.toFixed(1)})`;
        if (ev.state === 'start') this.log('warn', `로봇 넘어짐 ${where} — ${this.robot.recoverName} 필요`);
        else if (ev.state === 'recover') this.log('mode', `넘어짐 복구 시작 (${this.robot.recoverName})`);
        else if (ev.state === 'recovered') this.log('info', '넘어짐 복구 완료 → 기립');
      }
    });

    this._initUI();
    this._resize();
    addEventListener('resize', () => this._resize());
    $('loading').remove();

    this.loadScenario(params.get('scenario') || 'security');
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    const bridgeUrl = params.get('bridge') || (local ? `ws://${location.hostname}:8765` : null);
    if (bridgeUrl) { $('bridgeUrl').value = bridgeUrl; this.bridge.connect(bridgeUrl); }

    this.clock = new THREE.Clock();
    this._uiT = 0; this._mapT = 0;
    this.renderer.setAnimationLoop(() => this._frame());
  }

  // ------------------------------------------------------------ scenario
  loadScenario(id) {
    const sc = SCENARIOS[id] || SCENARIOS.security;
    if ((sc.world || 'site') !== this.world.kind) { // 배경이 다른 시나리오는 새로 불러온다
      const u = new URL(location.href);
      u.searchParams.set('scenario', id);
      location.href = u.href;
      return;
    }
    this.scenarioId = id;
    this.scenario = sc;
    for (const a of this.agents) a.dispose();
    for (const a of this.anomalies) a.dispose();
    this.agents = []; this.anomalies = [];
    this.world.buildNavGrid(0.5, 0.58, this.robot.stepMax);
    this.perception.tracks.clear();
    this.ai.reset();
    this.events = [];
    $('log').innerHTML = '';
    $('scenario').value = id;
    $('scName').textContent = sc.name;
    $('scDesc').textContent = sc.desc;
    $('night').checked = sc.night;
    this.setNight(sc.night);
    const d = this.world.dock;
    this.robot.reset();
    if (sc.start) this.robot.teleport(sc.start.x, sc.start.y, sc.start.yaw);
    else this.robot.teleport(d.x, d.y + 0.15, d.yaw);
    this.robot.soc = 100;
    sc.setup(this);
    this.auto.route = sc.route;
    this.auto.prev = null;
    this.auto.setMode(sc.autoStart, { route: sc.route, wp: 0 });
    this.log('info', `시나리오 시작: ${sc.name}`);
    this._drawMapStatic();
  }

  setNight(n) {
    this.world.setNight(n);
    this.robot.setHeadlight(n);
  }

  addAgent(a) { this.agents.push(a); }
  addAnomaly(a) { this.anomalies.push(a); }
  removeAgent(a) { a.dispose(); this.agents = this.agents.filter((x) => x !== a); }

  // ------------------------------------------------------------ events
  log(type, text, extra = {}) {
    const t = new Date();
    const ts = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    const ev = { type, text, ts, ...extra };
    this.events.push(ev);
    const el = document.createElement('div');
    el.className = `ev ${type}`;
    el.innerHTML = `<span class="t">${ts}</span><span class="m"></span>`;
    el.querySelector('.m').textContent = text;
    if (extra.thumb) { const im = new Image(); im.src = extra.thumb; el.appendChild(im); }
    const log = $('log');
    log.prepend(el);
    while (log.children.length > 200) log.lastChild.remove();
    if (['alert', 'warn', 'done'].includes(type) && !extra.quiet) this.banner(text, type);
  }

  banner(text, type) {
    const b = $('banner');
    b.textContent = text;
    b.className = type === 'alert' ? '' : type;
    clearTimeout(this._bannerT);
    this._bannerT = setTimeout(() => b.classList.add('hidden'), 3500);
  }

  onDetection(d) {
    const ref = d.ref;
    this.scenario.onDetect(this, d);
    const canRespond = this.auto.autoRespond && ['idle', 'patrol', 'goto'].includes(this.auto.mode);
    const where = `(${d.pos.x.toFixed(1)}, ${d.pos.y.toFixed(1)}) ${this.world.zoneAt(d.pos.x, d.pos.y)}`;
    if (ref.cls === 'person') {
      if (ref.role === 'intruder' || ref.role === 'missing') {
        if (!ref.handled) {
          const what = ref.role === 'intruder' ? '침입자 탐지' : '요구조자 탐지';
          this.log('alert', `${what}! ${(d.conf * 100).toFixed(0)}% · ${d.dist.toFixed(1)} m · ${where}`, { thumb: this.perception.thumbnail(d), pos: d.pos });
          if (canRespond) this.auto.setMode('track', { target: ref });
        }
      } else if (!ref.logged && !this.scenario.casual) {
        this.log('info', `${ref.label} 확인 — 인가 인원, 경보 없음`, { thumb: this.perception.thumbnail(d) });
      }
    } else if (['fire', 'spill', 'box'].includes(ref.cls) && !ref.logged) {
      this.log('warn', `이상 탐지: ${ref.label} · ${d.dist.toFixed(1)} m · ${where}`, { thumb: this.perception.thumbnail(d), pos: d.pos });
      if (canRespond) this.auto.setMode('inspect', { target: ref });
    }
    ref.logged = true;
  }

  onCheckpoint() {}
  onCourseDone(cs) { if (this.scenario.onCourseDone) this.scenario.onCourseDone(this, cs); }
  onEngage(tg) {
    if (tg.cls !== 'person') this.log('info', `현장 확인: ${tg.label} (${tg.position.x.toFixed(1)}, ${tg.position.y.toFixed(1)}) — 관제 보고`, { quiet: true });
  }
  onSecured(tg) {
    this.log('done', `${tg.label} 확보 (투항)`);
    if (this.scenario.onSecured) this.scenario.onSecured(this, tg);
  }

  onExternalCommand(api) {
    if (this.auto.mode !== 'sdk') {
      this.auto.setMode('sdk');
      this.log('sdk', `SDK 클라이언트 명령 수신(${api}) → 외부 제어 모드로 전환`);
    }
  }

  // ------------------------------------------------------------ UI
  _initUI() {
    const sel = $('scenario');
    for (const [id, sc] of Object.entries(SCENARIOS)) {
      const o = document.createElement('option'); o.value = id; o.textContent = sc.name; sel.appendChild(o);
    }
    $('btnStart').onclick = () => this.loadScenario(sel.value);
    const describe = () => {
      $('detectDesc').textContent = {
        sim: '실선: 시뮬이 이미 아는 위치로 만든 박스입니다. AI 가 아니며 거리·가림·어두움에 따라 놓치는 것만 흉내 냅니다.',
        both: '실선(정답)과 점선(AI)을 겹쳐, AI 가 놓치거나 틀린 것을 비교합니다.',
        ai: '점선: AI 가 카메라 영상만 보고 찾은 박스입니다. 실기에 가장 가까운 화면입니다.',
      }[this.ai.mode];
    };
    $('detectMode').value = this.ai.mode;
    $('detectMode').onchange = (e) => { this.ai.setMode(e.target.value); describe(); };
    describe();
    $('detectModel').value = this.ai.modelId;
    $('detectModel').onchange = (e) => this.ai.setModel(e.target.value);
    $('quality').value = GFX.name;
    $('quality').onchange = (e) => setQuality(e.target.value, $('scenario').value);
    $('robot').innerHTML = Object.entries(ROBOTS).map(([id, n]) => `<option value="${id}">${n}</option>`).join('');
    $('robot').value = ROBOT_ID;
    $('robot').onchange = (e) => setRobot(e.target.value, $('scenario').value);
    this._initRobotUI();
    $('night').onchange = (e) => this.setNight(e.target.checked);
    $('autoRespond').onchange = (e) => { this.auto.autoRespond = e.target.checked; };
    for (const b of $('autoModes').querySelectorAll('button')) {
      b.onclick = () => this.auto.setMode(b.dataset.mode, b.dataset.mode === 'patrol' ? { route: this.scenario.route } : {});
    }
    // 물리: 외력(옆에서 밀기), 자동 복구 설정은 SportClient.AutoRecoverySet 과 같은 요청
    for (const b of $('physBtns').querySelectorAll('button[data-push]')) {
      b.onclick = () => {
        const r = this.robot, v = +b.dataset.push;
        const res = r.push(Math.sin(r.yaw) * v, -Math.cos(r.yaw) * v); // 왼쪽에서 오른쪽으로
        this.log('info', `외력: 옆에서 ${v.toFixed(1)} m/s 로 밀기 → ${{ fall: '넘어짐', stagger: '밀려남', ignored: '변화 없음' }[res]}`);
      };
    }
    if (this.world.kind !== 'site') for (const id of ['btnDeck', 'btnCourse', 'courseSel']) $(id).disabled = true; // 산업단지 전용
    $('btnDeck').onclick = () => this.auto.setMode('goto', { x: -16, y: -13.8 });
    $('courseSel').innerHTML = `<option value="-1">전체 코스</option>${this.world.course.map((c, i) => `<option value="${i}"${c.climb && !this.robot.canClimb ? ' disabled' : ''}>${i + 1} ${c.name}</option>`).join('')}`;
    $('btnCourse').onclick = () => {
      const k = +$('courseSel').value;
      this.auto.setMode('course', k < 0 ? {} : { leg: k, only: true });
    };
    $('autoRecovery').onchange = (e) => this.teleop.call('AutoRecoverySet', { data: e.target.checked });
    if (!this.physics) $('physBtns').querySelectorAll('button[data-push]').forEach((b) => { b.disabled = true; });
    for (const b of $('camModes').querySelectorAll('button')) {
      b.onclick = () => {
        this.camMode = b.dataset.cam;
        $('camModes').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        this.controls.enabled = this.camMode === 'orbit';
        if (this.camMode === 'orbit') this.controls.target.copy(this.robot.pos);
      };
    }
    this.controls.enabled = false;
    $('btnHelp').onclick = () => $('help').classList.toggle('hidden');
    $('btnHelpClose').onclick = () => $('help').classList.add('hidden');
    $('btnClearLog').onclick = () => { $('log').innerHTML = ''; };
    $('btnBridge').onclick = () => {
      if (this.bridge.status === 'off' || this.bridge.status === 'error') this.bridge.connect($('bridgeUrl').value.trim());
      else this.bridge.disconnect();
    };
    this.bridge.onStatus = (s, info) => {
      $('bridgeDot').className = `dot ${s}`;
      $('bridgeStatus').textContent = { off: '연결 안 됨', connecting: `연결 시도 중... ${info}`, on: `연결됨 ${info}`, error: info }[s];
      $('btnBridge').textContent = s === 'off' || s === 'error' ? '연결' : '끊기';
    };

    // 방향키/WASD 조종 -> Teleop (SportClient.Move 와 같은 요청)
    addEventListener('keydown', (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      if (this.teleop.keyDown(e.code)) {
        if (this.teleop.route === 'sim' && this.auto.mode !== 'manual') this.auto.setMode('manual');
        e.preventDefault();
      }
      if (e.code === 'Space') { this.teleop.press('stop'); e.preventDefault(); }
      if (e.key === 'Shift') this.keys.add('Shift');
    });
    addEventListener('keyup', (e) => { this.teleop.keyUp(e.code); if (e.key === 'Shift') this.keys.delete('Shift'); });
    addEventListener('blur', () => { this.keys.clear(); this.teleop.clear(); });

    // 화면 방향키 (마우스/터치 누르고 있는 동안 이동)
    for (const b of $('dpad').querySelectorAll('button[data-dir]')) {
      const dir = b.dataset.dir;
      const down = (e) => {
        e.preventDefault();
        b.setPointerCapture?.(e.pointerId);
        if (dir !== 'stop' && this.teleop.route === 'sim' && this.auto.mode !== 'manual') this.auto.setMode('manual');
        this.teleop.press(dir);
        b.classList.add('on');
      };
      const up = () => { this.teleop.release(dir); b.classList.remove('on'); };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);
    }
    $('dpad').querySelector('[data-act="stand"]').onclick = () => this.teleop.standUp();
    $('dpad').querySelector('[data-act="down"]').onclick = () => { this.teleop.call('StandDown'); this.auto.held = true; };
    $('teleBoost').onchange = (e) => { this.teleop.boost = e.target.checked; };
    this.teleop.onCmd = (c, on) => {
      $('teleCmd').textContent = `${on ? this.robot.moveLabel : 'StopMove'}  x ${c.x.toFixed(2)}  y ${c.y.toFixed(2)}  z ${c.z.toFixed(2)}`;
    };
    $('btnRelay').onclick = () => {
      if (this.teleop.status === 'off' || this.teleop.status === 'error') this.teleop.connect($('relayUrl').value.trim());
      else this.teleop.disconnect();
    };
    this.teleop.onStatus = (s, info, hello) => {
      const real = hello && hello.target === 'real';
      $('relayDot').className = `dot ${s}${real ? ' real' : ''}`;
      $('relayStatus').textContent = {
        off: '경로: 시뮬 직접 (브라우저 내부)',
        connecting: `릴레이 연결 시도 중... ${info}`,
        on: `경로: DDS 경유 → ${real ? '실기' : '시뮬'} (domain ${hello?.domain}, ${hello?.iface})`,
        error: info,
      }[s];
      $('btnRelay').textContent = s === 'off' || s === 'error' ? 'DDS 경유' : '직접으로';
      $('teleop').classList.toggle('real', !!real);
    };

    // 미니맵 클릭 / 바닥 더블클릭 -> 이동
    $('minimap').addEventListener('click', (e) => {
      const r = e.target.getBoundingClientRect();
      const p = this._mapToWorld(e.clientX - r.left, e.clientY - r.top);
      this.auto.setMode('goto', { x: p.x, y: p.y });
    });
    this.renderer.domElement.addEventListener('dblclick', (e) => {
      const r = this.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.camera);
      const hit = new THREE.Vector3();
      if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), hit)) this.auto.setMode('goto', { x: hit.x, y: hit.y });
    });
  }

  /** 로봇마다 다른 버튼과 문구 */
  _initRobotUI() {
    const r = this.robot, sel = $('speedLevel');
    const make = ([label, sdk, api, param, hold]) => {
      const b = document.createElement('button');
      b.innerHTML = '<span></span><small></small>';
      b.firstChild.textContent = label;
      b.lastChild.textContent = sdk;
      if (api === undefined && !hold) { b.disabled = true; return b; }
      if (label === '힘 풀기') { b.className = 'danger'; b.title = '관절 힘이 빠집니다. 서 있으면 쓰러집니다'; }
      if (hold === true) { this._holdButton(b, api, param); return b; }
      if (hold) { // SDK 요청이 없는 동작
        b.onclick = () => {
          if (this.teleop.route === 'dds') this.log('warn', `${label}: 릴레이로 보내지 않는 동작 (화면의 시뮬에만 적용)`);
          r.local(hold, param);
        };
        return b;
      }
      // 버튼도 방향키와 같은 경로(시뮬 직접 / DDS 릴레이)로 SDK 요청을 보낸다
      b.onclick = () => { this.teleop.request(api, param); if (label !== '정지') this.auto.held = true; };
      return b;
    };
    $('sportBtns').prepend(...r.buttons.common.map(make));
    $('ownTitle').textContent = r.buttons.ownTitle;
    $('ownBtns').append(...r.buttons.own.map(make));
    sel.hidden = !r.speedModes.length;
    sel.innerHTML = r.speedModes.map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
    sel.value = r.speedLevel;
    sel.onchange = (e) => { const c = r.speedCmd(+e.target.value); this.teleop.request(c.api_id, c.param); };
    $('apiClient').textContent = `(${r.client} 와 동일 ID)`;
    $('teleClient').textContent = `(${r.client}.${r.moveLabel} 과 같은 요청)`;
    if (r.id === 'pidog') return;
    $('apiTitle').textContent = r.apiTitle || 'Loco API';
    $('stateTopic').textContent = r.stateTopic || '(rt/lowstate, rt/odommodestate)';
    $('autoRecoveryText').textContent = '넘어지면 자동 복구 (시뮬 전용)';
    if (r.dpadButtons) { // 바퀴형: 기립/엎드림 자리에 높이 기둥
      for (const [act, [label, sdk, api, param]] of Object.entries(r.dpadButtons)) {
        const b = $('dpad').querySelector(`[data-act="${act}"]`);
        b.textContent = label.split(' ')[1]; b.title = `${label} (${sdk})`; b.onclick = null;
        this._holdButton(b, api, param);
      }
      for (const d of ['sl', 'sr']) $('dpad').querySelector(`[data-dir="${d}"]`).disabled = true; // 옆걸음 없음
      return;
    }
    $('dpad').querySelector('[data-act="stand"]').title = `SetFsmId ${r.standSequence(1).map((x) => x[0]).join(' → ')}`;
    const d = $('dpad').querySelector('[data-act="down"]');
    [d.textContent, d.title] = r.downLabel;
  }

  /** 누르는 동안 10 Hz 로 요청을 반복하고, 떼면 0 을 보내 멈추는 버튼 */
  _holdButton(b, api, param) {
    let t = 0;
    const up = () => { if (!t) return; clearInterval(t); t = 0; b.classList.remove('on'); this.teleop.request(api, { data: 0 }); };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); b.setPointerCapture?.(e.pointerId);
      if (t) return;
      b.classList.add('on');
      this.teleop.request(api, param);
      t = setInterval(() => this.teleop.request(api, param, true), 100);
    });
    for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(n, up);
    addEventListener('blur', up);
  }

  _resize() {
    const v = $('view');
    const w = v.clientWidth, h = v.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const po = $('pipOverlay');
    po.width = 400 * 2; po.height = 225 * 2;
  }

  // ------------------------------------------------------------ minimap
  _mapToWorld(px, py) {
    const b = this.world.bounds, s = this._mapScale;
    return { x: b.x0 + px / s, y: b.y1 - py / s };
  }

  _w2m(x, y) {
    const b = this.world.bounds, s = this._mapScale;
    return [(x - b.x0) * s, (b.y1 - y) * s];
  }

  _drawSiteBase(g) {
    const z = this.world.zones.site;
    const [sx0, sy0] = this._w2m(z.x0, z.y1), [sx1, sy1] = this._w2m(z.x1, z.y0);
    g.fillStyle = '#30343a'; g.fillRect(sx0, sy0, sx1 - sx0, sy1 - sy0);
    const pk = this.world.zones.park;
    const [px0, py0] = this._w2m(pk.x0, pk.y1), [px1, py1] = this._w2m(pk.x1, pk.y0);
    g.fillStyle = '#2f4a2a'; g.fillRect(px0, py0, px1 - px0, py1 - py0);
  }

  _drawMapStatic() {
    const cv = $('minimap');
    const b = this.world.bounds;
    this._mapScale = cv.width / (b.x1 - b.x0);
    const off = document.createElement('canvas');
    off.width = cv.width; off.height = cv.height;
    const g = off.getContext('2d');
    g.fillStyle = '#26331f'; g.fillRect(0, 0, off.width, off.height);
    if (this.world.drawMap) this.world.drawMap(g, (x, y) => this._w2m(x, y), this._mapScale);
    else this._drawSiteBase(g);
    // 높이 지형 (데크/계단/경사로)
    for (const t of this.world.terrain) {
      const [ax, ay] = this._w2m(t.x0, t.y1), [bx, by] = this._w2m(t.x1, t.y0);
      g.fillStyle = t.type === 'box' ? '#5d6878' : t.type === 'stairs' ? '#8a93a3' : t.type === 'ramp' ? '#737d8c' : '#8b7a60';
      g.fillRect(ax, ay, bx - ax, by - ay);
    }
    for (const o of this.world.obstacles) {
      if (!o.collide && o.kind !== 'canopy') continue;
      if (o.kind === 'canopy') continue;
      g.fillStyle = { wall: '#c9ccd1', rack: '#4a78c0', container: '#b0703a', car: '#7a8290', building: '#8a95a5',
        tree: '#4d8a3e', bush: '#3d7032', fence: '#6a7078', landmark: '#c9b48a', fire: '#ff8020', box: '#ffd23b', railing: '#d8b020', edge: '#ffd23b' }[o.kind] || '#777';
      g.save();
      const [cx, cy] = this._w2m(o.cx, o.cy);
      g.translate(cx, cy); g.rotate(-o.rot);
      const s = this._mapScale;
      g.fillRect(-o.hx * s, -o.hy * s, Math.max(1, 2 * o.hx * s), Math.max(1, 2 * o.hy * s));
      g.restore();
    }
    const d = this.world.dock;
    const [dx, dy] = this._w2m(d.x, d.y);
    g.fillStyle = '#1dd08a'; g.fillRect(dx - 3, dy - 3, 6, 6);
    this.world.drawMapMarks?.(g, (x, y) => this._w2m(x, y));
    this._mapStatic = off;
  }

  _drawMap() {
    const cv = $('minimap'), g = cv.getContext('2d');
    g.drawImage(this._mapStatic, 0, 0);
    const route = this.auto.route;
    if (route.length) {
      g.setLineDash([3, 3]); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1;
      g.beginPath();
      route.flatMap((p) => [...(p.via || []), p]).forEach((p, i) => { const [x, y] = this._w2m(p.x, p.y); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.closePath(); g.stroke(); g.setLineDash([]);
      route.forEach((p, i) => {
        const [x, y] = this._w2m(p.x, p.y);
        g.fillStyle = i === this.auto.wp && this.auto.mode === 'patrol' ? '#36c2a0' : 'rgba(255,255,255,.5)';
        g.fillRect(x - 1.5, y - 1.5, 3, 3);
      });
    }
    const path = this.auto.follow.path;
    if (path) {
      g.strokeStyle = '#36e0ff'; g.lineWidth = 1.5; g.beginPath();
      const [rx, ry] = this._w2m(this.robot.pos.x, this.robot.pos.y); g.moveTo(rx, ry);
      for (let i = this.auto.follow.idx; i < path.length; i++) { const [x, y] = this._w2m(path[i].x, path[i].y); g.lineTo(x, y); }
      g.stroke();
    }
    const truth = $('showTruth').checked;
    const now = SIM.now;
    for (const a of [...this.agents, ...this.anomalies]) {
      const tr = this.perception.tracks.get(a);
      const known = tr && tr.confirmed && now - tr.last < 3;
      if (!truth && !known) continue;
      const [x, y] = this._w2m(a.position.x, a.position.y);
      g.fillStyle = a.role === 'intruder' ? '#ff4d4d' : a.role === 'missing' ? '#ff4dd2' : a.role ? '#ffd23b' : '#ff9a1a';
      g.globalAlpha = known ? 1 : 0.45;
      g.beginPath(); g.arc(x, y, known ? 3.5 : 2.5, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 1;
    }
    // 로봇 + 카메라 FOV
    const r = this.robot;
    const [x, y] = this._w2m(r.pos.x, r.pos.y);
    const yaw = -(r.yaw + (r.eulerCur ? r.eulerCur.y : 0));
    const h = (CFG.cam.hfov * Math.PI) / 360;
    const L = CFG.detect.range * this._mapScale * 0.5;
    g.fillStyle = 'rgba(54,194,160,.18)';
    g.beginPath(); g.moveTo(x, y); g.arc(x, y, L, yaw - h, yaw + h); g.closePath(); g.fill();
    g.save(); g.translate(x, y); g.rotate(yaw);
    g.fillStyle = '#36c2a0'; g.beginPath(); g.moveTo(6, 0); g.lineTo(-4, 3.5); g.lineTo(-4, -3.5); g.closePath(); g.fill();
    g.restore();
  }

  // ------------------------------------------------------------ status
  _updateStatus() {
    const r = this.robot, s = r.getState();
    const kv = [
      ...r.statusRows(),
      ['position', s.position.map((v) => v.toFixed(2)).join(', ')],
      ['yaw', `${((s.rpy[2] * 180) / Math.PI).toFixed(1)}°`],
      ['velocity', s.velocity.slice(0, 2).map((v) => v.toFixed(2)).join(', ')],
      ['body_height', s.body_height.toFixed(3)],
      ['위치', this.world.zoneAt(r.pos.x, r.pos.y)],
    ];
    $('physStatus').textContent = !this.physics ? '물리 엔진 없음 (간이 충돌)'
      : r.fallen ? (r.fall && r.fall.rec ? '복구 중...' : r.fall && r.fall.settled ? `넘어짐 — ${r.recoverName} 대기` : '넘어지는 중')
        : `지면 ${r.groundRef.toFixed(2)} m${r.climb ? ` · 사다리 등반 (가로대 ${Math.round(Math.min(Math.max(r.climb.s / r.climb.L.gap, 0), r.climb.L.n))}/${r.climb.L.n})` : r.care ? ` · ${r.care.label} (감속 ${r.care.vx} m/s, 발 높이 ${(r.care.raise * 100).toFixed(0)} cm)` : ''}${r.blocked ? ' · 충돌' : ''}`;
    $('autoRecovery').checked = r.autoRecovery;
    $('state').innerHTML = kv.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('');
    $('socBar').style.width = `${r.soc}%`;
    $('socBar').style.background = r.soc < 20 ? 'var(--alert)' : r.charging ? 'var(--info)' : 'var(--acc)';
    $('socTxt').textContent = `배터리 ${r.soc.toFixed(0)}% ${r.charging ? '(충전 중)' : ''}`;
    $('autoStatus').textContent = `[${AUTO_LABEL[this.auto.mode]}] ${this.auto.status}`;
    $('autoModes').querySelectorAll('button').forEach((b) => {
      const m = this.auto.mode;
      b.classList.toggle('on', b.dataset.mode === m || (b.dataset.mode === 'patrol' && (m === 'track' || m === 'inspect') && this.auto.prev?.mode === 'patrol'));
    });
    $('objectives').innerHTML = this.scenario.objectives(this).map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('');
  }

  // ------------------------------------------------------------ loop
  _updateCamera(dt) {
    const r = this.robot, cam = this.camera;
    const gz = r.groundRef;
    const target = new THREE.Vector3(r.pos.x, r.pos.y, gz + r.viewH);
    if (this.camMode === 'follow') {
      const yaw = r.yaw;
      // 카메라가 벽/랙 뒤로 들어가지 않도록 시선 검사 후 거리 단축
      const tall = r.viewH > 0.5, eh = tall ? r.viewH : 0.5;
      let back = tall ? 3.2 + r.viewH : 3.4;
      const eye = (b) => ({ x: r.pos.x - Math.cos(yaw) * b, y: r.pos.y - Math.sin(yaw) * b, z: gz + eh + b * (tall ? 0.26 : 0.38) });
      const from = { x: r.pos.x, y: r.pos.y, z: gz + eh };
      while (back > 1.0 && this.world.segmentBlocked(from, eye(back))) back -= 0.3;
      const e = eye(back);
      const want = new THREE.Vector3(e.x, e.y, e.z);
      cam.position.lerp(want, 1 - Math.exp(-dt * 3));
      cam.lookAt(target.x + Math.cos(yaw), target.y + Math.sin(yaw), gz + (tall ? r.viewH * 0.95 : 0.4));
    } else if (this.camMode === 'top') {
      cam.position.lerp(new THREE.Vector3(r.pos.x, r.pos.y - 0.01, 40), 1 - Math.exp(-dt * 4));
      cam.lookAt(r.pos.x, r.pos.y, 0);
    } else {
      const delta = target.clone().sub(this.controls.target);
      cam.position.add(delta);
      this.controls.target.copy(target);
      this.controls.update();
    }
  }

  /** 렌더링을 제외한 시뮬레이션 1스텝 (테스트에서 빠르게 돌릴 때도 사용) */
  simStep(dt) {
    SIM.now += dt;
    this.world.updateTerrain(dt, this.robot);
    this.auto.update(dt, this.perception.detections);
    this.robot.update(dt);
    for (const a of this.agents) a.update(dt, this.robot);
    for (const a of this.anomalies) a.update(dt);
    this.scenario.update(this, dt);
    if (this.physics) this.physics.step(dt);
    const newly = this.perception.update(dt);
    if (newly && newly.length) this.auto.onDetections(newly);
    this.world.follow(this.robot.pos.x, this.robot.pos.y);
    this.bridge.tick(dt);
  }

  _drawMain() {
    if (this.post) this.post.render(this.scene, this.camera);
    else this.renderer.render(this.scene, this.camera);
  }

  /** 화면이 계속 느리면(약 22 fps 미만) 무거운 효과부터 단계적으로 끔: 구석 음영 -> 해상도 -> 후처리/그림자 크기 */
  _adapt(real) {
    if (!GFX.post || document.hidden) return;
    this._slow = (this._slow ?? -4) + (real > 0.045 ? real : -real * 2); // 시작 직후 로딩 구간은 여유를 둠
    if (this._slow < -4) this._slow = -4;
    if (this._slow < 3) return;
    this._slow = -1;
    this._lod = (this._lod || 0) + 1;
    if (this._lod === 1) this.post.ao = false;
    else if (this._lod === 2) { this.renderer.setPixelRatio(1); this._resize(); }
    else if (this._lod === 3) {
      this.post.dispose(); this.post = null;
      const sh = this.world.sun.shadow;
      sh.mapSize.set(1024, 1024);
      if (sh.map) { sh.map.dispose(); sh.map = null; }
      this.log('info', "화면이 느려 효과를 줄였습니다. 화질을 '낮음' 으로 바꾸면 더 빨라집니다");
    }
  }

  _frame() {
    // 렌더링이 느려도(저사양 GPU) sim 시간이 실시간을 따라가도록 1/30 s 이하로 나눠 여러 번 스텝
    const real = Math.min(this.clock.getDelta(), 0.25);
    const n = Math.max(1, Math.ceil(real / 0.034));
    const dt = real / n;
    this.teleop.tick(this.keys.has('Shift'));   // 실시간 기준 20 Hz Move 송신
    for (let i = 0; i < n; i++) this.simStep(dt);
    this._updateCamera(dt);

    const R = this.renderer;
    R.setScissorTest(false);
    const size = R.getSize(new THREE.Vector2());
    R.setViewport(0, 0, size.x, size.y);
    this._drawMain();
    this._adapt(real);
    // PiP: 로봇 전방 카메라
    const pip = $('pip').getBoundingClientRect(), cv = R.domElement.getBoundingClientRect();
    const px = pip.left - cv.left, py = cv.bottom - pip.bottom;
    R.setScissorTest(true);
    R.setScissor(px, py, pip.width, pip.height);
    R.setViewport(px, py, pip.width, pip.height);
    R.render(this.scene, this.robot.camera);
    R.setScissorTest(false);
    R.setViewport(0, 0, size.x, size.y);

    const po = $('pipOverlay'), g = po.getContext('2d');
    g.clearRect(0, 0, po.width, po.height);
    this.ai.update();
    if (this.ai.showSim) this.perception.drawBoxes(g, po.width / CFG.cam.width);
    if (this.ai.showAi) this.ai.drawBoxes(g, po.width / CFG.cam.width);
    $('detCount').textContent = [this.ai.showSim && `${this.perception.detections.length} det`, this.ai.showAi && `AI ${this.ai.detections.length}`].filter(Boolean).join(' · ');

    this._uiT += dt; this._mapT += dt;
    if (this._uiT > 0.2) { this._uiT = 0; this._updateStatus(); }
    if (this._mapT > 0.1) { this._mapT = 0; this._drawMap(); }
  }
}

const app = new App();
window.app = app;
app.init().catch((e) => {
  console.error(e);
  $('loading').textContent = `초기화 실패: ${e.message}`;
});
