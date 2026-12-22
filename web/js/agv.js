// 바퀴형 로봇 (pion-d): 차동 구동 바퀴, 높이 기둥, 허리, 두 팔, AgvClient API.
//  - 관절/링크 값은 assets/pion-d.json (tools/convert_humanoid.py 가 unitree_ros URDF 에서 그대로 추출)
//  - 이동은 AgvClient(service "agv", 1.0.0.1): Move 1001 {vx, vy, vyaw}, HeightAdjust 1002 {data: vz}. vy 는 실기에서도 무시됨
//  - 허리/팔은 RPC 가 아니라 토픽(rt/waistpitchcmd, rt/lowcmd)으로 움직인다
//  - 외부 인터페이스(pos, yaw, sport, act, update, getState ...)는 robot.js, humanoid.js 와 같다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { CFG, GAIT, MODE } from './config.js';

export const AGV_API = { 1001: 'Move', 1002: 'HeightAdjust' };
const ERR_NOT_IMPL = 3203, ERR_MOVE = 9102, ERR_HEIGHT = 9103;
const V_MAX = 1.5, W_MAX = 0.6;        // g1_agv_client.hpp 에 적힌 최대 선속도 [m/s], 각속도 [rad/s]
const COLUMN_V = 0.0765;               // HeightAdjust 1.0 일 때 기둥 속도 [m/s] (같은 헤더)
const CMD_TIMEOUT = 1.0;               // 명령이 끊기면 정지까지 [s] (시뮬 값, 실기 동작 확인 필요)
const STEP_MAX = 0.025;                // 넘을 수 있는 턱 [m] (시뮬 값)
const WHEEL_R = 0.085, CASTER_R = 0.031, TRACK = 0.2031, CAST_X = 0.1666, CAST_Y = 0.1714, TRAIL = 0.0255;
const BASE_H = 0.0265 + WHEEL_R;       // AGV_link 원점 높이: 바퀴 축 + 바퀴 반지름
const TIP_DROP = 0.2;                  // 바퀴 아래가 이만큼 꺼지면 넘어짐 [m] (시뮬 값)
const G = 9.81;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (s) => { const x = clamp(s, 0, 1); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// SDK 모터 번호 (example/g1/g1d/g1d_arm_example.cpp 의 G1DJointIndex). 0~11, 13 은 이 로봇에 없음
const ARM = ['shoulder_pitch', 'shoulder_roll', 'shoulder_yaw', 'elbow', 'wrist_roll', 'wrist_pitch', 'wrist_yaw'];
const MOTOR = Object.fromEntries([
  ['torso_Joint', 12], ['Yaw_Joint', 14], // URDF 의 Yaw_Joint 는 이름과 달리 앞뒤로 숙이는 축(y) = WaistPitch
  ...ARM.map((n, i) => [`left_${n}_joint`, 15 + i]), ...ARM.map((n, i) => [`right_${n}_joint`, 22 + i]),
]);
const N = 29;
const REST = { // 평소 자세 (시뮬 값)
  shoulder_pitch: 0.25, shoulder_roll: 0.2, shoulder_yaw: 0, elbow: 0.95, wrist_roll: 0, wrist_pitch: 0, wrist_yaw: 0,
};

export class Wheeled {
  constructor(scene, world, id) {
    this.id = id;
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = id;
    scene.add(this.root);

    // 다른 모듈이 읽는 로봇별 값
    this.kind = 'wheeled';
    this.kcc = { r: 0.31, hh: 0.6, clear: 0.1 }; // 10° 경사로 끝에서 몸통 아래가 데크 모서리에 걸리지 않는 높이
    this.vmax = 1.2;
    this.turnIn = 0.45;        // 경로 추종: 이보다 많이 틀어져 있으면 제자리에서 먼저 돈다 [rad]
    this.stepMax = STEP_MAX;
    this.teleSpeed = { vx: 0.8, vxBack: 0.5, vy: 0, wz: 0.5, boost: 1.8 };
    this.standDelay = 0;
    this.viewH = 0.95;
    this.canClimb = false;
    this.client = 'AgvClient';
    this.moveLabel = 'Move';
    this.recoverName = '사람 도움';
    this.apiTitle = 'AGV API';
    this.stateTopic = '(rt/lowstate, rt/hispeed_state)';
    // 버튼 [화면 문구, 작은 글씨, api_id, param, 누르는 동안 반복할지 | 시뮬 내부 동작 이름]
    const up = ['기둥 올림', 'HeightAdjust +1', 1002, { data: 1 }, true], down = ['기둥 내림', 'HeightAdjust -1', 1002, { data: -1 }, true];
    this.dpadButtons = { stand: up, down };
    this.buttons = {
      common: [['기립', '항상 서 있음'], ['밸런싱', '필요 없음'], ['쪼그림', '지원 안 함'], ['앉기', '지원 안 함'], ['인사', 'rt/lowcmd', undefined, {}, 'Hello'],
        ['넘어짐 복구', '시뮬 전용', undefined, {}, 'RecoveryStand'], ['정지', 'Move 0', 1001, { vx: 0, vy: 0, vyaw: 0 }]],
      ownTitle: '바퀴형 전용',
      own: [up, down, ['기둥 정지', 'HeightAdjust 0', 1002, { data: 0 }], ['허리 숙임', 'rt/waistpitchcmd', undefined, { q: 0.6 }, 'WaistPitch'], ['허리 펴기', 'rt/waistpitchcmd', undefined, { q: 0 }, 'WaistPitch']],
    };
    this.speedModes = [];

    this.pos = V(); this.yaw = 0; this.roll = 0; this.pitch = 0;
    this.velWorld = V(); this.velWorldPrev = V(); this.accBody = V(0, 0, G); this.gyro = V();
    this.eulerCur = { r: 0, p: 0, y: 0 };
    this.time = 0;
    this.soc = 100; this.charging = false;
    this.autoRecovery = true;
    this.speedLevel = 0;
    this.motionMode = 'normal';
    this.listeners = new Set();
    this.groundRef = 0;
    this.care = null; this.climb = null; this.blocked = false;
    this.q = new Array(N).fill(0); this.qPrev = this.q.slice(); this.dq = this.q.slice(); this.tau = this.q.slice(); this.qt = this.q.slice();
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(ev) { for (const fn of this.listeners) fn(ev); }
  get phys() { const p = this.world.physics; return p && p.robot ? p : null; }
  get standing() { return this.ctrl === 'loco'; }
  get fallen() { return this.ctrl === 'fallen'; }
  get anim() { return this.gesture || null; }

  // ------------------------------------------------------------ 모델
  async load() {
    const [spec, gltf] = await Promise.all([
      fetch(`assets/${this.id}.json`).then((r) => r.json()),
      new GLTFLoader().loadAsync(`assets/${this.id}.glb`),
    ]);
    const geo = {};
    gltf.scene.traverse((o) => { if (o.isMesh) geo[o.name] = o.geometry; });
    const white = new THREE.MeshStandardMaterial({ color: 0xdfe2e5, metalness: 0.15, roughness: 0.38 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, metalness: 0.35, roughness: 0.42 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x9da3aa, metalness: 0.75, roughness: 0.32 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x17181a, metalness: 0, roughness: 0.85 });
    const paint = (n) => (/Wheel/.test(n) ? rubber : /LZ_[mi]t/.test(n) ? metal : /Caster|LZ_ot|head|Pitching|Camera|camera|finger|shoulder_pitch|wrist_pitch/.test(n) ? dark : white);
    this.mass = spec.mass;
    this.link = {}; this.jnt = {};
    const get = (n) => (this.link[n] ||= new THREE.Group());
    for (const j of spec.joints) {
      const g = get(j.child);
      g.position.set(...j.xyz);
      g.quaternion.setFromEuler(new THREE.Euler(...j.rpy, 'ZYX'));
      get(j.parent).add(g);
      if (j.axis) this.jnt[j.name] = { g, p0: g.position.clone(), q0: g.quaternion.clone(), axis: V(...j.axis).normalize(), lim: j.lim };
    }
    this.root.add(this.link[spec.root]);
    for (const [n, g] of Object.entries(geo)) {
      const me = new THREE.Mesh(toCreasedNormals(g, 0.7), paint(n));
      me.castShadow = me.receiveShadow = true;
      get(n).add(me);
    }
    this.lim = new Array(N).fill([0, 0]);
    for (const [n, i] of Object.entries(MOTOR)) this.lim[i] = this.jnt[n].lim;
    this.colMax = this.jnt.LZ_mt_Joint.lim[1] + this.jnt.LZ_it_Joint.lim[1];

    // 전방 카메라: 위치는 URDF 의 Body_Depth_Camera_Link. URDF 장착각(아래로 약 48°) 대신 앞을 보게 함 (시뮬 값)
    const c = CFG.cam, at = this.jnt.torso_Joint.p0, body = this.link.Body_Depth_Camera_Link.position;
    this.camera = new THREE.PerspectiveCamera(1, c.width / c.height, c.near, c.far);
    this.camera.fov = (2 * Math.atan(Math.tan((c.hfov * Math.PI) / 360) / (c.width / c.height)) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.camera.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(0, -1, 0), V(0, 0, 1), V(-1, 0, 0)));
    const mount = new THREE.Group();
    mount.position.set(body.x - at.x + 0.03, 0, body.z - at.z);
    mount.rotation.set(0, 0.17, 0);
    mount.add(this.camera);
    this.link.torso_link.add(mount);
    this.headlight = new THREE.SpotLight(0xfff4e0, 0, 28, 0.6, 0.5, 1.2);
    this.headlight.position.set(0.1, 0, 0);
    this.headlight.target.position.set(4, 0, -1.1);
    mount.add(this.headlight, this.headlight.target);
    this.reset();
  }

  setHeadlight(on) { if (this.headlight) this.headlight.intensity = on ? 40 : 0; }

  reset() {
    if (this.fall && this.phys) this.phys.endFall();
    this.fall = null;
    this.ctrl = 'loco'; this.mode = MODE.BALANCE_STAND; this.gaitType = GAIT.IDLE;
    this.vel = { vx: 0, vy: 0, wz: 0 }; this.skid = { x: 0, y: 0 };
    this.cmdv = { vx: 0, wz: 0, until: -1 };
    this.col = 0.12; this.colV = 0; this.colCmd = { v: 0, until: -1 };
    this.waist = 0; this.lookAt = { p: 0, y: 0 }; this.eulerCur = { r: 0, p: 0, y: 0 };
    this.sway = 0; this.rock = 0; this.rockV = 0;
    this.gesture = null; this.low = null;
    this.wheel = [0, 0]; this.cast = [0, 0, 0, 0]; this.castSpin = [0, 0, 0, 0];
    this.roll = this.pitch = 0;
    this._rest(this.q);
    this._place();
    this.qPrev = this.q.slice();
  }

  _rest(q) {
    for (const [s, k, o] of [['left', 1, 15], ['right', -1, 22]]) ARM.forEach((n, i) => { q[o + i] = REST[n] * (/roll|yaw/.test(n) ? k : 1); void s; });
    q[12] = 0; q[14] = 0;
  }

  // ------------------------------------------------------------ 명령
  /** 공통 이름 -> AgvClient 요청. 해당하는 요청이 없으면 null (시뮬 내부 동작) */
  toCmd(name, p = {}) {
    if (name === 'Move') return { api_id: 1001, param: { vx: p.x || 0, vy: 0, vyaw: p.z || 0 } };
    if (name === 'StopMove') return { api_id: 1001, param: { vx: 0, vy: 0, vyaw: 0 } };
    return null;
  }

  /** AgvClient 에 없는 동작. 실기에서는 Euler/Hello 는 rt/lowcmd, WaistPitch 는 rt/waistpitchcmd 로 직접 움직여야 함 */
  local(name, p = {}) {
    if (name === 'Euler') this.lookAt = { p: clamp(+p.y || 0, -0.04, 0.4), y: clamp(+p.z || 0, -0.9, 0.9) };
    else if (name === 'AutoRecoverySet') this.autoRecovery = !!p.data;
    else if (name === 'Hello' && !this.fallen) this.gesture = { t: 0, dur: 3.4 };
    else if (name === 'WaistPitch') this.applyWaist(+p.q || 0);
    else if (name === 'RecoveryStand' && this.fall) { if (this.fall.settled) this._lift(); else this.fall.req = true; }
  }

  act(name, p = {}, source = 'auto') {
    const c = this.toCmd(name, p);
    if (!c) { this.local(name, p); return { code: 0 }; }
    return this.sport(c.api_id, c.param, source);
  }

  /** AgvClient 요청 처리. 반환 {code} 는 브리지 RPC 응답으로 그대로 전달 */
  sport(apiId, param = {}, source = 'local') {
    const name = AGV_API[apiId];
    if (!name) return { code: ERR_NOT_IMPL };
    let code = 0, show = false;
    if (name === 'Move') {
      if (this.fallen) code = ERR_MOVE;
      else {
        const vx = clamp(+param.vx || 0, -V_MAX, V_MAX), wz = clamp(+param.vyaw || 0, -W_MAX, W_MAX);
        this.cmdv = { vx, wz, until: this.time + CMD_TIMEOUT };
      }
    } else if (this.fallen) code = ERR_HEIGHT;
    else {
      const v = clamp(+param.data || 0, -1, 1);
      show = Math.sign(v) !== Math.sign(this.colCmd.v) || this.time > this.colCmd.until; // 반복 전송은 한 번만 기록
      this.colCmd = { v, until: this.time + CMD_TIMEOUT };
    }
    if (show || code) this._emit({ type: 'sport', api: name, apiId, param, source, code });
    return { code };
  }

  /** rt/lowcmd: 팔(15~28)과 허리 회전(12)의 관절 목표. kp > 0 인 관절만 */
  applyLowCmd(q, kp) {
    if (this.fallen) return;
    this.low = { q, kp, t: this.time };
  }

  /** rt/waistpitchcmd: 허리 숙임 목표 [rad] */
  applyWaist(q) { this.waist = clamp(q, this.lim[14][0], this.lim[14][1]); }
  setMotionMode(name) { this.motionMode = name || 'normal'; }

  /** 바닥이 넓고 무거워 밀면 미끄러지며 흔들림 (시뮬 값) */
  push(vx, vy) {
    const v = Math.hypot(vx, vy);
    if (this.fallen || v < 1e-3) return 'ignored';
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw), k = 0.35;
    this.skid.x += vx * k; this.skid.y += vy * k;
    this.rockV += (-vx * s + vy * c) * 0.35;
    return 'stagger';
  }

  // ------------------------------------------------------------ 넘어짐
  _tip(ux, uy) {
    const ph = this.phys;
    if (!ph) return;
    const H = 0.95 + this.col;
    ph.startFall(this.root.position, this.root.quaternion, V(ux * 0.5, uy * 0.5, 0), { x: -uy * 1.3, y: ux * 1.3, z: 0 }, {
      mass: this.mass, boxes: [{ h: [0.26, 0.25, 0.1], c: [0, 0, 0] }, { h: [0.09, 0.15, H / 2], c: [0.03, 0, 0.1 + H / 2] }],
    });
    this.fall = { t: 0, still: 0, settled: false, rec: null };
    this.ctrl = 'fallen'; this.mode = MODE.DAMPING; this.gesture = null;
    this.vel = { vx: 0, vy: 0, wz: 0 }; this.cmdv.until = this.colCmd.until = -1;
    this._emit({ type: 'fall', state: 'start' });
  }

  /** 사람이 세워 주는 동작 (시뮬 전용: 실기에는 스스로 일어나는 기능이 없음) */
  _lift() {
    const f = this.fall, W = this.world, up = V(0, 0, 1).applyQuaternion(this.root.quaternion), front = V(1, 0, 0).applyQuaternion(this.root.quaternion);
    const at = this.phys.findFree(this.pos.x + up.x * 0.2, this.pos.y + up.y * 0.2, (x, y) => W.groundHeight(x, y));
    const yaw = Math.hypot(front.x, front.y) > 0.3 ? Math.atan2(front.y, front.x) : this.yaw, g = W.groundHeight(at.x, at.y);
    f.rec = { t: 0, at, yaw, g, p0: this.root.position.clone(), q0: this.root.quaternion.clone(), p1: V(at.x, at.y, g + BASE_H), q1: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, yaw, 'ZYX')) };
    this.phys.endFall();
    this._emit({ type: 'fall', state: 'recover' });
  }

  _updateFallen(dt) {
    const f = this.fall, r = f.rec;
    if (r) {
      r.t += dt;
      const s = smooth(r.t / 2.5);
      this.root.position.lerpVectors(r.p0, r.p1, s); this.root.position.z += 0.12 * Math.sin(Math.PI * s);
      this.root.quaternion.slerpQuaternions(r.q0, r.q1, s);
      this.pos.copy(this.root.position);
      if (r.t >= 2.5) {
        this.fall = null; this.ctrl = 'loco'; this.mode = MODE.BALANCE_STAND;
        this.pos.set(r.at.x, r.at.y, 0); this.yaw = r.yaw; this.groundRef = r.g; this.roll = this.pitch = 0;
        if (this.phys) this.phys.placeRobot(r.at.x, r.at.y, r.g);
        this._place();
        this._emit({ type: 'fall', state: 'recovered' });
      }
      return;
    }
    const fp = this.phys && this.phys.fallenPose();
    if (!fp) return;
    this.root.position.copy(fp.pos); this.root.quaternion.copy(fp.quat); this.pos.copy(fp.pos);
    this.groundRef = this.world.groundHeight(fp.pos.x, fp.pos.y);
    const e = new THREE.Euler().setFromQuaternion(fp.quat, 'ZYX');
    this.roll = e.x; this.pitch = e.y; this.yaw = e.z;
    f.still = fp.speed < 0.06 && fp.spin < 0.12 ? f.still + dt : 0;
    if (!f.settled && f.still > 0.5) { f.settled = true; this._emit({ type: 'fall', state: 'settled' }); }
    if (f.settled && (f.req || (this.autoRecovery && f.still > 2))) this._lift();
  }

  // ------------------------------------------------------------ 이동
  _local(x, y, lx, ly) { const c = Math.cos(this.yaw), s = Math.sin(this.yaw); return this.world.groundHeight(x + lx * c - ly * s, y + lx * s + ly * c); }
  _contacts(x, y) { return [[0, TRACK], [0, -TRACK], [CAST_X, CAST_Y], [CAST_X, -CAST_Y], [-CAST_X, CAST_Y], [-CAST_X, -CAST_Y]].map(([a, b]) => this._local(x, y, a, b)); }

  /** 바퀴가 넘을 수 없는 턱이 있는 경로인지 (지형 코스 구간 판단용) */
  canCross(wps) {
    const W = this.world;
    for (let k = 1; k < wps.length; k++) {
      const a = wps[k - 1], b = wps[k], L = Math.hypot(b.x - a.x, b.y - a.y), n = Math.ceil(L / 0.04), ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
      const side = [-0.24, 0, 0.24], prev = side.map(() => null);
      for (let i = 0; i <= n; i++) {
        const h = side.map((o) => W.groundHeight(a.x + (ux * L * i) / n - uy * o, a.y + (uy * L * i) / n + ux * o));
        if (h.some((v, j) => prev[j] !== null && Math.abs(v - prev[j]) > STEP_MAX)) return false;
        if (Math.max(...h) - Math.min(...h) > 0.08) return false; // 바퀴 폭보다 좁은 다리
        h.forEach((v, j) => { prev[j] = v; });
      }
    }
    return true;
  }

  _drive(dt) {
    const W = this.world, v = this.vel, on = this.time < this.cmdv.until, tx = on ? this.cmdv.vx : 0, tw = on ? this.cmdv.wz : 0;
    const ramp = (cur, tgt, a) => cur + clamp(tgt - cur, -a * dt, a * dt), vx0 = v.vx;
    v.vx = ramp(v.vx, tx, 0.9); v.wz = ramp(v.wz, tw, 1.6);
    const fr = Math.exp(-dt * 5); this.skid.x *= fr; this.skid.y *= fr;
    const yaw0 = this.yaw;
    this.yaw = wrapPi(this.yaw + v.wz * dt);
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw), ph = this.phys;
    let dx = (v.vx * c + this.skid.x) * dt, dy = (v.vx * s + this.skid.y) * dt;
    // 턱: 진행 방향 앞쪽 바퀴가 STEP_MAX 넘게 올라가야 하면 막힘
    const now = this._contacts(this.pos.x, this.pos.y), next = this._contacts(this.pos.x + dx, this.pos.y + dy);
    let bump = next.some((h, i) => h - now[i] > STEP_MAX);
    if (bump) { dx = dy = 0; v.vx = 0; this.yaw = yaw0; v.wz *= 0.5; }
    const res = ph ? ph.moveRobot(dx, dy, dt, () => this.groundRef, { x: tx * c, y: tx * s })
      : (({ x, y, hit }) => ({ x, y, blocked: hit }))(W.resolveCircle(this.pos.x + dx, this.pos.y + dy, this.kcc.r + 0.03));
    this.blocked = res.blocked || (bump && Math.abs(tx) > 0.02);
    const ax = (res.x - this.pos.x) * c + (res.y - this.pos.y) * s;
    if (res.blocked && !bump) v.vx = ax / dt;
    this.pos.x = res.x; this.pos.y = res.y;
    this.acc = (v.vx - vx0) / dt;

    const h = this._contacts(this.pos.x, this.pos.y), front = (h[2] + h[3]) / 2, back = (h[4] + h[5]) / 2, L = (h[0] + h[2] + h[4]) / 3, R = (h[1] + h[3] + h[5]) / 3;
    const top = Math.max(...h), low = Math.min(...h), under = W.groundHeight(this.pos.x, this.pos.y);
    if (top - low > TIP_DROP && under < top - TIP_DROP) { const k = Math.sign(v.vx) || 1; this._tip(c * k, s * k); return; } // 몸 중심이 모서리 밖으로 나감
    const clampA = (a) => clamp(a, -0.25, 0.25), kf = 1 - Math.exp(-dt * 14);
    this.pitch += (clampA(-Math.atan2(front - back, 2 * CAST_X)) - this.pitch) * kf;
    this.roll += (clampA(Math.atan2(L - R, 2 * CAST_Y)) - this.roll) * kf;
    this.groundRef += ((top - low > TIP_DROP ? top : (front + back) / 2) - this.groundRef) * kf;
    this._wheels(dt, ax / dt, v.wz);
    const mv = Math.abs(v.vx) > 0.02 || Math.abs(v.wz) > 0.02;
    this.active = mv;
    this.mode = mv ? MODE.LOCOMOTION : MODE.BALANCE_STAND;
  }

  /** 구동 바퀴 회전, 캐스터는 끌리는 방향으로 돌아감 */
  _wheels(dt, vx, wz) {
    this.wheel[0] += ((vx - wz * TRACK) / WHEEL_R) * dt;
    this.wheel[1] += ((vx + wz * TRACK) / WHEEL_R) * dt;
    [[CAST_X, CAST_Y], [CAST_X, -CAST_Y], [-CAST_X, CAST_Y], [-CAST_X, -CAST_Y]].forEach(([x, y], i) => {
      const u = vx - wz * y, w = wz * x, sp = Math.hypot(u, w);
      if (sp < 1e-3) return;
      const e = wrapPi(Math.atan2(w, u) - this.cast[i]);
      const turn = (sp / TRAIL) * Math.sin(Math.abs(e) > 3.1 ? 3.1 * Math.sign(e || 1) : e);
      this.cast[i] = wrapPi(this.cast[i] + clamp(turn * dt, -Math.abs(e), Math.abs(e)));
      this.castSpin[i] += ((sp * Math.cos(e)) / CASTER_R) * dt;
    });
  }

  // ------------------------------------------------------------ 매 스텝
  update(dt) {
    if (!(dt > 1e-4)) return;
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.qPrev = this.q.slice();
    this.velWorldPrev.copy(this.velWorld);
    const p0 = this.root.position.clone(), q0 = this.root.quaternion.clone();
    if (this.fallen) this._updateFallen(dt);
    else {
      this._drive(dt);
      if (!this.fallen) { this._upper(dt); this._place(); }
    }
    this._pose();
    for (let i = 0; i < N; i++) this.dq[i] = (this.q[i] - this.qPrev[i]) / dt;
    const jump = this.root.position.distanceTo(p0) > 1;
    this.velWorld.copy(this.root.position).sub(p0).divideScalar(jump ? Infinity : dt);
    const d = q0.invert().multiply(this.root.quaternion), sg = d.w < 0 ? -2 : 2;
    this.gyro.set(sg * d.x, sg * d.y, sg * d.z).divideScalar(dt);
    const a = this.velWorld.clone().sub(this.velWorldPrev).divideScalar(dt); a.z += G;
    this.accBody.lerp(a.applyQuaternion(this.root.quaternion.clone().invert()), 0.2);
    const b = CFG.battery;
    if (this.charging) this.soc = Math.min(100, this.soc + b.charge * dt);
    else this.soc = Math.max(0, this.soc - (this.active ? b.drainWalk : b.drainIdle) * dt);
  }

  _upper(dt) {
    // 높이 기둥
    const tv = this.time < this.colCmd.until ? this.colCmd.v * COLUMN_V : 0;
    this.colV += clamp(tv - this.colV, -0.25 * dt, 0.25 * dt);
    this.col += this.colV * dt;
    if (this.col < 0 || this.col > this.colMax) { this.col = clamp(this.col, 0, this.colMax); this.colV = 0; }
    // 상체: 평소 자세 + 시선 + 가속/충격에 따른 흔들림
    const qt = this.qt, ke = 1 - Math.exp(-dt * 3);
    this._rest(qt);
    const still = this.active ? 0 : 1;
    this.eulerCur.y += (this.lookAt.y * still - this.eulerCur.y) * ke;
    this.eulerCur.p += (this.lookAt.p * still - this.eulerCur.p) * ke;
    this.sway += (clamp(-(this.acc || 0) * 0.02, -0.03, 0.03) - this.sway) * (1 - Math.exp(-dt * 8));
    this.rockV += (-60 * this.rock - 6 * this.rockV) * dt; this.rock += this.rockV * dt;
    qt[12] += this.eulerCur.y;
    qt[14] = this.waist + this.eulerCur.p;
    for (const o of [15, 22]) qt[o] += this.sway * 2 - 0.5 * this.waist; // 숙여도 팔이 몸에 끌리지 않게
    const g = this.gesture;
    if (g) {
      g.t += dt;
      const k = smooth(g.t / 0.7) * smooth((g.dur - g.t) / 0.7), mix = (i, v) => { qt[i] = lerp(qt[i], v, k); };
      mix(22, -1.35); mix(23, -0.55); mix(25, -0.35); mix(24, 0.42 * Math.sin((g.t - 0.6) * 8.5));
      if (g.t > g.dur) this.gesture = null;
    }
    const lo = this.low;
    if (lo) {
      if (this.time - lo.t > 0.5) this.low = null; // 명령이 끊기면 평소 자세로
      else for (let i = 12; i < N; i++) if (i !== 13 && i !== 14 && Number.isFinite(lo.q[i]) && (!lo.kp || lo.kp[i] > 0)) qt[i] = lo.q[i];
    }
    const kq = 1 - Math.exp(-dt * 12), wMax = 0.8 * dt; // 허리는 천천히
    for (let i = 12; i < N; i++) {
      if (i === 13) continue;
      const step = (qt[i] - this.q[i]) * kq;
      this.q[i] = clamp(this.q[i] + (i === 14 ? clamp(step, -wMax, wMax) : step), this.lim[i][0], this.lim[i][1]);
    }
  }

  _place() {
    this.pos.z = this.groundRef + BASE_H;
    this.root.position.copy(this.pos);
    this.root.quaternion.setFromEuler(new THREE.Euler(this.roll + this.rock * 0.25, this.pitch, this.yaw, 'ZYX'));
    this._pose();
  }

  _pose() {
    const Q = this._tq ||= new THREE.Quaternion(), J = this.jnt;
    const rot = (n, a) => { const j = J[n]; j.g.quaternion.copy(j.q0).multiply(Q.setFromAxisAngle(j.axis, a)); };
    const slide = (n, d) => { const j = J[n]; j.g.position.copy(j.p0).addScaledVector(Q2(this).copy(j.axis).applyQuaternion(j.q0), d); };
    rot('Left_Wheel_Joint', -this.wheel[0]); rot('Right_Wheel_Joint', this.wheel[1]); // 왼쪽 바퀴 축은 -y
    ['FL', 'FR', 'RL', 'RR'].forEach((n, i) => {
      rot(`Caster_${n}_Joint`, -this.cast[i]);                       // 축이 -z
      rot(`Caster_${n}_Wheel_Joint`, n[1] === 'L' ? this.castSpin[i] : -this.castSpin[i]); // 오른쪽 캐스터 축은 -y
    });
    slide('LZ_mt_Joint', this.col / 2); slide('LZ_it_Joint', this.col / 2);
    for (const [n, i] of Object.entries(MOTOR)) rot(n, this.q[i]);
    this.root.updateMatrixWorld(true);
  }

  teleport(x, y, yaw) {
    if (this.fall) { if (this.phys) this.phys.endFall(); this.fall = null; this.ctrl = 'loco'; }
    this.pos.x = x; this.pos.y = y; this.yaw = yaw; this.roll = this.pitch = 0;
    this.groundRef = this.world.groundHeight(x, y);
    this.vel = { vx: 0, vy: 0, wz: 0 }; this.skid = { x: 0, y: 0 }; this.active = false;
    if (this.phys) this.phys.placeRobot(x, y, this.groundRef);
    this._place();
    this.velWorld.set(0, 0, 0);
  }

  // ------------------------------------------------------------ 상태
  statusRows() { return [['column', `${this.col.toFixed(3)} m`], ['waist_pitch', this.q[14].toFixed(2)]]; }
  speedCmd() { return null; }

  getState() {
    const qt = this.root.quaternion, e = new THREE.Euler().setFromQuaternion(qt, 'ZYX');
    return {
      robot: this.id, mode: this.mode, progress: 0, gait_type: this.gaitType, foot_raise_height: 0,
      position: [this.pos.x, this.pos.y, this.pos.z], body_height: this.pos.z - this.groundRef, column: this.col,
      velocity: [this.velWorld.x, this.velWorld.y, this.velWorld.z], yaw_speed: this.gyro.z,
      quaternion: [qt.w, qt.x, qt.y, qt.z], rpy: [e.x, e.y, e.z],
      gyroscope: [this.gyro.x, this.gyro.y, this.gyro.z], accelerometer: [this.accBody.x, this.accBody.y, this.accBody.z],
      q: this.q.slice(), dq: this.dq.slice(), tau: this.tau.slice(), soc: Math.round(this.soc),
    };
  }
}

const Q2 = (r) => (r._tv ||= new THREE.Vector3());
