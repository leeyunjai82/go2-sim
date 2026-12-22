// PiDog 로봇 모델 (Unitree Go2 기구학/메시 기반): 메시 로딩, 기구학(FK/IK), trot 보행, Sport API 상태기계.
// 물리(physics.js)가 있으면: 충돌/계단 오르기/중력/낙하는 Rapier 캐릭터 컨트롤러, 넘어지면 동역학 강체.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CFG, LEGS, MODE, GAIT } from './config.js';
import { ladderPoint, ladderSnap } from './course.js';

const SIDE = { FR: -1, FL: 1, RR: -1, RL: 1 };
const IS_FRONT = { FR: true, FL: true, RR: false, RL: false };
const PAIR_PHASE = { FR: 0, RL: 0, FL: 0.5, RR: 0.5 }; // trot 대각 쌍
const G = 9.81;
const MODE_NAME = Object.fromEntries(Object.entries(MODE).map(([k, v]) => [v, k]));
const MASS = 15.2; // go2.xml 링크 질량 합 (6.921 + 4*(0.678+1.152+0.241))
const FOOT_DX = 2 * 0.1934, FOOT_DY = 2 * (0.0465 + 0.0955); // 앞뒤/좌우 발 간격 [m]
const STEP_REACH = 0.35;   // 몸 중심 지면 대비 발을 디딜 수 있는 높이 차 [m] (시뮬 값)
const FALL_DROP = CFG.fallDrop; // 이 높이 이상 떨어지면 넘어짐 [m]
const PUSH_FALL = 1.2;     // 이 속도 이상으로 밀리면 넘어짐 [m/s] (시뮬 값)

// unitree_sdk2py/go2/sport/sport_api.py 의 API ID
export const SPORT_API = {
  1001: 'Damp', 1002: 'BalanceStand', 1003: 'StopMove', 1004: 'StandUp', 1005: 'StandDown',
  1006: 'RecoveryStand', 1007: 'Euler', 1008: 'Move', 1009: 'Sit', 1010: 'RiseSit',
  1015: 'SpeedLevel', 1016: 'Hello', 1017: 'Stretch', 1020: 'Content', 1022: 'Dance1',
  1023: 'Dance2', 1027: 'SwitchJoystick', 1028: 'Pose', 1029: 'Scrape', 1030: 'FrontFlip',
  1031: 'FrontJump', 1032: 'FrontPounce', 1036: 'Heart', 1061: 'StaticWalk', 1062: 'TrotRun',
  1063: 'EconomicGait', 2041: 'LeftFlip', 2043: 'BackFlip', 2044: 'HandStand', 2045: 'FreeWalk',
  2046: 'FreeBound', 2047: 'FreeJump', 2048: 'FreeAvoid', 2049: 'ClassicWalk',
  2050: 'WalkUpright', 2051: 'CrossStep', 2054: 'AutoRecoverySet', 2055: 'AutoRecoveryGet',
  2058: 'SwitchAvoidMode',
};
export const SPORT_ID = Object.fromEntries(Object.entries(SPORT_API).map(([k, v]) => [v, +k]));

export const RPC_ERR_SERVER_API_NOT_IMPL = 3203; // unitree_sdk2py/rpc/internal.py

// 넘어진 상태에서 받는 API (나머지는 무시)
const FALLEN_OK = new Set(['RecoveryStand', 'Damp', 'StopMove', 'SpeedLevel', 'AutoRecoverySet', 'AutoRecoveryGet', 'SwitchJoystick', 'SwitchAvoidMode']);

// 사다리 등반 중 받는 API (Damp 는 힘이 풀려 떨어짐)
const CLIMB_OK = new Set(['Move', 'StopMove', 'Damp', 'SpeedLevel', 'AutoRecoverySet', 'AutoRecoveryGet', 'SwitchJoystick', 'SwitchAvoidMode']);
// 사다리 등반 (시뮬 전용 동작. 점 접촉 발의 실기 Go2 가 사다리를 오를 수 있다는 근거는 없음 — 확인 필요)
const CLIMB = { v: 0.2, T: 1.0, swing: 0.24, lift: 0.07, h: 0.3, engage: 0.5 };
const CLIMB_PHASE = { FR: 0, RL: 0.25, FL: 0.5, RR: 0.75 }; // 한 발씩 옮김 (항상 세 발 지지)
const HIP_X = 0.1934;
const LEG_REACH = Math.sqrt(CFG.thighLen ** 2 + CFG.calfLen ** 2 + 2 * CFG.thighLen * CFG.calfLen * Math.cos(CFG.limits.calf[1])) - 0.001; // calf 관절 한계에서의 최대 다리 길이 [m]
const FOOT_SHIFT = [0, -0.04, 0.04, -0.08, 0.08, -0.12, 0.12, -0.16, 0.16, -0.2, 0.2]; // 발 디딤 후보 [m]

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (s) => s * s * (3 - 2 * s);
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------- kinematics
/** 다리 관절각 q=[hip,thigh,calf] -> 몸체 좌표계 발 중심 위치 */
export function legFK(leg, q, out = new THREE.Vector3()) {
  const [q0, q1, q2] = q;
  const l2 = CFG.thighLen, l3 = CFG.calfLen;
  const x = -l2 * Math.sin(q1) - l3 * Math.sin(q1 + q2);
  const z0 = -l2 * Math.cos(q1) - l3 * Math.cos(q1 + q2);
  const y0 = SIDE[leg] * CFG.thighOffset;
  const c = Math.cos(q0), s = Math.sin(q0);
  const h = CFG.hipPos[leg];
  return out.set(h[0] + x, h[1] + y0 * c - z0 * s, h[2] + y0 * s + z0 * c);
}

/** 몸체 좌표계 발 중심 위치 -> 관절각 (관절 한계로 클램프) */
export function legIK(leg, p, out = [0, 0, 0]) {
  const h = CFG.hipPos[leg];
  const l1 = SIDE[leg] * CFG.thighOffset, l2 = CFG.thighLen, l3 = CFG.calfLen;
  const x = p.x - h[0], y = p.y - h[1], z = p.z - h[2];
  const L = Math.sqrt(Math.max(y * y + z * z - l1 * l1, 1e-6));
  let q0 = wrapPi(Math.atan2(z, y) - Math.atan2(-L, l1));
  const dMax = l2 + l3 - 1e-4, dMin = Math.abs(l2 - l3) + 0.02;
  let d = Math.sqrt(x * x + L * L);
  d = clamp(d, dMin, dMax);
  const ck = clamp((d * d - l2 * l2 - l3 * l3) / (2 * l2 * l3), -1, 1);
  const q2 = -Math.acos(ck);
  const q1 = Math.atan2(-x, L) - Math.atan2(l3 * Math.sin(q2), l2 + l3 * Math.cos(q2));
  const lim = CFG.limits;
  out[0] = clamp(q0, lim.hip[0], lim.hip[1]);
  const tl = IS_FRONT[leg] ? lim.thighFront : lim.thighBack;
  out[1] = clamp(q1, tl[0], tl[1]);
  out[2] = clamp(q2, lim.calf[0], lim.calf[1]);
  return out;
}

function nominalFoot(leg, out = new THREE.Vector3()) {
  const h = CFG.hipPos[leg];
  return out.set(h[0], h[1] + SIDE[leg] * CFG.thighOffset, 0);
}

const STAND_Q = LEGS.flatMap(() => CFG.poseStand);
const LIE_Q = LEGS.flatMap(() => CFG.poseLie);
const DAMP_Q = LEGS.flatMap((l) => [SIDE[l] * 0.3, 1.36, -2.65]);
const SIT_Q = LEGS.flatMap((l) => (IS_FRONT[l] ? [0, 0.45, -0.9] : [0, 1.6, -2.6]));
export const STAND_HEIGHT = -legFK('FL', CFG.poseStand).z + CFG.footRadius;
const LIE_HEIGHT = -legFK('FL', CFG.poseLie).z + CFG.footRadius;

/** 지면에 닿은 발들로 평면을 맞춰 몸체 높이/roll/pitch 계산 (평지 기준) */
function bodyFromFeet(q, ground) {
  const pts = [];
  const v = new THREE.Vector3();
  LEGS.forEach((leg, i) => {
    if (!ground[i]) return;
    legFK(leg, q.slice(i * 3, i * 3 + 3), v);
    pts.push([v.x, v.y, v.z]);
  });
  // z = a x + b y + c 최소자승
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sz = 0, sxz = 0, syz = 0;
  const n = pts.length;
  for (const [x, y, z] of pts) {
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sz += z; sxz += x * z; syz += y * z;
  }
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
  const r = [sxz, syz, sz];
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(M);
  let a = 0, b = 0, c = sz / Math.max(n, 1);
  if (n >= 3 && Math.abs(D) > 1e-9) {
    const col = (k) => M.map((row, i) => row.map((val, j) => (j === k ? r[i] : val)));
    a = det(col(0)) / D; b = det(col(1)) / D; c = det(col(2)) / D;
  }
  const height = -c / Math.sqrt(1 + a * a + b * b) + CFG.footRadius;
  return { height, pitch: Math.atan(a), roll: -Math.atan(b) };
}

// ---------------------------------------------------------------- PiDog
export class PiDog {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.root = new THREE.Group();
    this.root.name = 'pidog';
    scene.add(this.root);

    this.pos = new THREE.Vector3(0, 0, 0);
    this.yaw = 0; this.roll = 0; this.pitch = 0;
    this.q = LIE_Q.slice();
    this.qPrev = this.q.slice();
    this.dq = new Array(12).fill(0);
    this.tau = new Array(12).fill(0);

    this.ctrl = 'joint';           // joint | loco | climb | lowlevel | fallen
    this.mode = MODE.LIE_DOWN;
    this.gaitType = GAIT.IDLE;
    this.progress = 0;
    this.speedLevel = 0;
    this.gaitPeriod = CFG.gaitPeriod;
    this.footRaise = CFG.footRaise;
    this.motionMode = 'normal';
    this.autoRecovery = true;      // AutoRecoverySet/Get (시뮬 기본값. 실기 기본값은 확인 필요)

    this.cmd = { vx: 0, vy: 0, wz: 0, t: -1e9 };
    this.vel = { vx: 0, vy: 0, wz: 0 };    // 몸체 좌표계 실제 속도
    this.velWorld = new THREE.Vector3();
    this.velWorldPrev = new THREE.Vector3();
    this.accBody = new THREE.Vector3(0, 0, G);
    this.gyro = new THREE.Vector3();
    this.euler = { r: 0, p: 0, y: 0 };      // Euler API 목표
    this.eulerCur = { r: 0, p: 0, y: 0 };
    this.bodyH = STAND_HEIGHT;              // 지면 기준 몸체 높이
    this.blocked = false;
    this.lowcmd = null;
    this.time = 0;
    this.soc = 100;
    this.charging = false;

    // 지형
    this.groundRef = 0;            // 발 아래 지면 평균 높이 (필터)
    this.vz = 0;                   // 단차 낙하 속도
    this.terrP = 0; this.terrR = 0; // 지형 기울기에 맞춘 pitch/roll
    this.footGround = [0, 0, 0, 0];
    this.care = null;              // 현재 감속 구간 (world.careZones) 또는 null
    this.climb = null;             // 사다리 등반 상태
    this._fv = new THREE.Vector3(); this._fk = new THREE.Vector3(); this._fq = [0, 0, 0];
    this.drop = 0;                 // 낮은 디딤에 다리가 닿도록 몸통을 낮춘 양 [m]
    this.fall = null;              // 넘어짐 상태 {t, still, settled, rec, recoverReq}

    this.anim = null;
    this.gait = null;
    this.contact = [1, 1, 1, 1];
    this.footBody = LEGS.map(() => new THREE.Vector3());
    this.footBodyPrev = LEGS.map(() => new THREE.Vector3());
    this.footSpeed = LEGS.map(() => new THREE.Vector3());

    // 다른 모듈이 읽는 로봇별 값 (humanoid.js 와 같은 이름)
    this.id = 'pidog';
    this.mass = MASS;
    this.kcc = { r: 0.36, hh: 0.11, clear: 0.15 }; // 이동 충돌체: 몸통 높이에 뜬 원기둥 (반경, 절반 높이, 지면 간격)
    this.vmax = Infinity;
    this.teleSpeed = { vx: 1.2, vxBack: 0.6, vy: 0.5, wz: 1.2, boost: 1.6 }; // Shift: 전진 1.9 m/s
    this.standDelay = 1500;
    this.viewH = 0.35;
    this.canClimb = true;
    this.client = 'SportClient';
    this.moveLabel = 'Move';
    this.recoverName = 'RecoveryStand';
    this.dockLabel = 'StandDown';
    // 버튼 [화면 문구, 작은 글씨(SDK 이름과 번호), api_id, param]. common 은 모든 로봇이 같은 순서
    const btn = (label, n) => [label, `${n} ${SPORT_ID[n]}`, SPORT_ID[n], {}];
    this.buttons = {
      common: [btn('기립', 'StandUp'), btn('밸런싱', 'BalanceStand'), btn('엎드림', 'StandDown'), btn('앉기', 'Sit'), btn('인사', 'Hello'),
        btn('넘어짐 복구', 'RecoveryStand'), btn('정지', 'StopMove'), btn('힘 풀기', 'Damp')],
      ownTitle: '4족 전용',
      own: [btn('앉기 해제', 'RiseSit'), btn('기지개', 'Stretch'), btn('춤', 'Dance1')],
    };
    this.speedModes = [[-1, 'Speed -1'], [0, 'Speed 0'], [1, 'Speed 1']];

    this.listeners = new Set();
    this._applyJointPose(this.q, [1, 1, 1, 1]);
  }

  /** 공통 이름 -> SDK 요청 {api_id, param} */
  toCmd(name, param = {}) { return { api_id: SPORT_ID[name], param }; }
  act(name, param = {}, source = 'auto') { return this.sport(SPORT_ID[name], param, source); }

  /** 시나리오 시작 자세: 엎드림 */
  reset() {
    this.sport(SPORT_ID.StandDown, {}, 'auto');
    this.anim = null;
    this.q = LIE_Q.slice();
    this.mode = MODE.LIE_DOWN;
    this.ctrl = 'joint'; this.gait = null;
  }

  /** 상태 칸 표시 */
  statusRows() { return [['mode', `${this.mode} ${MODE_NAME[this.mode] || ''}`], ['gait_type', this.gaitType], ['SpeedLevel', this.speedLevel]]; }
  speedCmd(v) { return { api_id: SPORT_ID.SpeedLevel, param: { data: v } }; }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(ev) { for (const fn of this.listeners) fn(ev); }

  /** 물리 엔진(로봇 컨트롤러 초기화됨) 또는 null */
  get phys() {
    const p = this.world.physics;
    return p && p.robot ? p : null;
  }

  async load(url = 'assets/pidog.glb') {
    const gltf = await new GLTFLoader().loadAsync(url);
    const geo = {};
    gltf.scene.traverse((o) => { if (o.isMesh) geo[o.name] = o.geometry; });
    for (const g of Object.values(geo)) g.computeVertexNormals();
    const mat = {
      metal: new THREE.MeshStandardMaterial({ color: 0xe6f2f2, metalness: 0.5, roughness: 0.35 }),
      black: new THREE.MeshStandardMaterial({ color: 0x141414, metalness: 0.2, roughness: 0.6 }),
      white: new THREE.MeshStandardMaterial({ color: 0xf4f4f4, metalness: 0.1, roughness: 0.4 }),
      gray: new THREE.MeshStandardMaterial({ color: 0xabb0c5, metalness: 0.3, roughness: 0.45 }),
    };
    const mesh = (name, m, parent, quat) => {
      const me = new THREE.Mesh(geo[name], mat[m]);
      me.castShadow = true;
      me.receiveShadow = true;
      if (quat) me.quaternion.set(quat[1], quat[2], quat[3], quat[0]);
      parent.add(me);
      return me;
    };
    // go2.xml 의 <geom class="visual"> 구성 그대로
    const base = this.root;
    [['base_0', 'black'], ['base_1', 'black'], ['base_2', 'black'], ['base_3', 'white'], ['base_4', 'gray']]
      .forEach(([n, m]) => mesh(n, m, base));
    this._addNameDecals(geo, base);
    const hipQuat = {
      FL: null, FR: [4.63268e-05, 1, 0, 0], RL: [4.63268e-05, 0, 1, 0],
      RR: [2.14617e-09, 4.63268e-05, 4.63268e-05, -1],
    };
    this.joints = {};
    for (const leg of LEGS) {
      const left = SIDE[leg] > 0;
      const hipJ = new THREE.Group();
      hipJ.position.fromArray(CFG.hipPos[leg]);
      base.add(hipJ);
      mesh('hip_0', 'metal', hipJ, hipQuat[leg]);
      mesh('hip_1', 'gray', hipJ, hipQuat[leg]);
      const thighJ = new THREE.Group();
      thighJ.position.set(0, SIDE[leg] * CFG.thighOffset, 0);
      hipJ.add(thighJ);
      mesh(left ? 'thigh_0' : 'thigh_mirror_0', 'metal', thighJ);
      mesh(left ? 'thigh_1' : 'thigh_mirror_1', 'gray', thighJ);
      const calfJ = new THREE.Group();
      calfJ.position.set(0, 0, -CFG.thighLen);
      thighJ.add(calfJ);
      mesh(left ? 'calf_0' : 'calf_mirror_0', 'gray', calfJ);
      mesh(left ? 'calf_1' : 'calf_mirror_1', 'black', calfJ);
      const foot = mesh('foot', 'black', calfJ);
      foot.position.set(0, 0, -CFG.calfLen);
      this.joints[leg] = [hipJ, thighJ, calfJ];
    }

    // 전방 카메라 마운트: 카메라 -Z 를 몸체 +X 로, 카메라 +Y 를 몸체 +Z 로
    const c = CFG.cam;
    this.camera = new THREE.PerspectiveCamera(1, c.width / c.height, c.near, c.far);
    const vfov = 2 * Math.atan(Math.tan((c.hfov * Math.PI) / 360) / (c.width / c.height));
    this.camera.fov = (vfov * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.camera.up.set(0, 1, 0);
    const m = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0));
    this.camera.quaternion.setFromRotationMatrix(m);
    this.camera.position.fromArray(c.pos);
    base.add(this.camera);

    // 헤드라이트 (야간)
    this.headlight = new THREE.SpotLight(0xfff4e0, 0, 28, 0.6, 0.5, 1.2);
    this.headlight.position.set(0.34, 0, 0.0);
    this.headlight.target.position.set(3, 0, -0.6);
    base.add(this.headlight, this.headlight.target);
    this._syncVisual();
  }

  /** PiDog 명판: 원본 제품 글자를 지운 자리를 덮는 plate_L/R/F 메시(tools/convert_meshes.py)에 글자 텍스처 */
  _addNameDecals(geo, base) {
    const plate = (bg, w, h) => {
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);
      g.font = `italic 800 ${Math.round(h * 0.62)}px "Segoe UI", Arial, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#f4f4f4';
      g.fillText('PiDog', w * 0.47, h * 0.54);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false; // glTF UV 규약 (v 아래쪽이 0)
      tex.anisotropy = 8;
      return tex;
    };
    const side = new THREE.MeshStandardMaterial({ map: plate('#abb0c5', 1024, 200), metalness: 0.3, roughness: 0.45 });
    const front = new THREE.MeshStandardMaterial({ map: plate('#141414', 256, 96), metalness: 0.2, roughness: 0.6 });
    for (const [n, m] of [['plate_L', side], ['plate_R', side], ['plate_F', front]]) {
      if (!geo[n]) continue;
      const me = new THREE.Mesh(geo[n], m);
      me.castShadow = true;
      me.receiveShadow = true;
      base.add(me);
    }
  }

  setHeadlight(on) { if (this.headlight) this.headlight.intensity = on ? 40 : 0; }

  // ------------------------------------------------------------ Sport API
  /** SportClient 호출 처리. 반환 {code, data} — 브리지 RPC 응답으로 그대로 전달됨 */
  sport(apiId, param = {}, source = 'local') {
    const name = SPORT_API[apiId];
    if (!name) return { code: RPC_ERR_SERVER_API_NOT_IMPL };
    if (this.ctrl === 'lowlevel' && apiId !== 1001) return { code: 0 }; // sport 모드 해제 중
    if (this.ctrl === 'fallen' && !FALLEN_OK.has(name)) return { code: 0 }; // 넘어진 동안은 복구 명령만 받음
    if (this.ctrl === 'climb' && !CLIMB_OK.has(name)) return { code: 0 }; // 사다리 위에서는 이동/정지만
    const standingModes = [MODE.IDLE, MODE.BALANCE_STAND, MODE.POSE, MODE.LOCOMOTION, MODE.JOINT_LOCK];
    const isStanding = standingModes.includes(this.mode) && !this.anim;
    const ev = { type: 'sport', api: name, apiId, param, source };
    let code = 0, data;
    switch (name) {
      case 'Damp':
        if (this.ctrl === 'climb' && this.phys) this._fallFromLadder(0.3);
        else if (this.ctrl !== 'fallen') this._toJoint(DAMP_Q, 0.7, [1, 1, 1, 1], MODE.DAMPING, null, (s) => s * s);
        break;
      case 'BalanceStand':
        if (isStanding) this._enterLoco(MODE.BALANCE_STAND);
        else this._standUp(MODE.BALANCE_STAND);
        break;
      case 'StopMove':
        this.cmd = { vx: 0, vy: 0, wz: 0, t: -1e9 };
        this.euler = { r: 0, p: 0, y: 0 };
        break;
      case 'StandUp':
        this._standUp(MODE.JOINT_LOCK);
        break;
      case 'StandDown':
        this._toJoint(LIE_Q, 1.4, [1, 1, 1, 1], MODE.LIE_DOWN);
        break;
      case 'RecoveryStand':
        if (this.ctrl === 'fallen') this._requestRecovery();
        else this._standUp(MODE.BALANCE_STAND, MODE.RECOVERY_STAND);
        break;
      case 'Euler': {
        const L = CFG.eulerLimit;
        this.euler = {
          r: clamp(+param.x || 0, -L[0], L[0]),
          p: clamp(+param.y || 0, -L[1], L[1]),
          y: clamp(+param.z || 0, -L[2], L[2]),
        };
        break;
      }
      case 'Move':
        if (isStanding || this.ctrl === 'loco' || this.ctrl === 'climb') {
          this.cmd = { vx: +param.x || 0, vy: +param.y || 0, wz: +param.z || 0, t: this.time };
          if (this.ctrl !== 'loco' && this.ctrl !== 'climb') this._enterLoco(MODE.LOCOMOTION);
        }
        break;
      case 'Sit':
        if (isStanding) this._toJoint(SIT_Q, 1.2, [1, 1, 1, 1], MODE.SIT);
        break;
      case 'RiseSit':
        if (this.mode === MODE.SIT) this._standUp(MODE.BALANCE_STAND);
        break;
      case 'SpeedLevel':
        this.speedLevel = clamp(Math.round(+param.data || 0), -1, 1);
        break;
      case 'Hello': case 'Heart': case 'Content': case 'Scrape':
        if (isStanding) this._playHello(); else code = 0;
        break;
      case 'Stretch':
        if (isStanding) this._playStretch();
        break;
      case 'Dance1': case 'Dance2':
        if (isStanding) this._playDance(name === 'Dance2');
        break;
      case 'Pose':
        if (isStanding) this._enterLoco(param.data ? MODE.POSE : MODE.BALANCE_STAND);
        break;
      case 'StaticWalk': this.gaitPeriod = 0.6; break;
      case 'TrotRun': this.gaitPeriod = 0.32; break;
      case 'EconomicGait': case 'FreeWalk': case 'ClassicWalk': this.gaitPeriod = CFG.gaitPeriod; break;
      case 'AutoRecoverySet': this.autoRecovery = !!param.data; break;
      case 'AutoRecoveryGet': data = { data: this.autoRecovery }; break;
      case 'SwitchJoystick': case 'SwitchAvoidMode': break;
      default:
        code = RPC_ERR_SERVER_API_NOT_IMPL; // 플립/점프/물구나무 등은 시뮬 미지원
    }
    ev.code = code;
    if (name !== 'Move') this._emit(ev);
    return { code, data };
  }

  setMotionMode(name) {
    this.motionMode = name;
    if (!name) {
      this._clearFall();
      this._clearClimb();
      this.ctrl = 'lowlevel';
      this.anim = null;
      this.gait = null;
      this.mode = MODE.DAMPING;
      this.lowcmd = null;
      this._emit({ type: 'motion', name: '(released)' });
    } else if (this.ctrl === 'lowlevel') {
      this.ctrl = 'joint';
      this._standUp(MODE.BALANCE_STAND, MODE.RECOVERY_STAND);
      this._emit({ type: 'motion', name });
    }
  }

  applyLowCmd(q, kp) {
    if (this.ctrl !== 'lowlevel') return;
    this.lowcmd = { q, kp };
  }

  /** 외력으로 밀기 (월드 좌표 속도 [m/s]). 약하면 몇 걸음 밀려나고, 강하면 넘어짐 */
  push(vx, vy) {
    if (this.ctrl === 'lowlevel' || this.ctrl === 'fallen') return 'ignored';
    const v = Math.hypot(vx, vy);
    if (v < 1e-3) return 'ignored';
    if (this.ctrl === 'climb') {
      if (v < 0.6 || !this.phys) return 'ignored';
      this._fallFromLadder(v);
      return 'fall';
    }
    const strong = v >= PUSH_FALL || (this.ctrl !== 'loco' && v >= 0.6);
    if (strong && this.phys) {
      const lin = new THREE.Vector3(this.velWorld.x + vx, this.velWorld.y + vy, 0.3);
      const k = clamp(v * 2.5, 1.5, 6) / v;
      this._startFall(lin, { x: -vy * k, y: vx * k, z: 0 });
      return 'fall';
    }
    if (this.ctrl === 'loco') {
      // 몸체 좌표로 바꿔 현재 속도에 더함 -> 보행이 따라 걸으며 가속 한계로 감쇠
      const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
      this.vel.vx += vx * c + vy * s;
      this.vel.vy += -vx * s + vy * c;
      return 'stagger';
    }
    return 'ignored';
  }

  // ------------------------------------------------------------ transitions
  _toJoint(target, dur, ground, endMode, onDone, ease = smooth, midMode) {
    this.gait = null;
    this.ctrl = 'joint';
    this.cmd = { vx: 0, vy: 0, wz: 0, t: -1e9 };
    this.vel = { vx: 0, vy: 0, wz: 0 };
    this.anim = {
      keys: [{ t: 0, q: this.q.slice(), g: this.contact.map(Boolean) }, { t: dur, q: target.slice(), g: ground }],
      t: 0, endMode, onDone, ease,
    };
    if (midMode !== undefined) this.mode = midMode;
  }

  _standUp(endMode, midMode) {
    const lying = this.mode === MODE.LIE_DOWN || this.mode === MODE.DAMPING;
    const keys = [{ t: 0, q: this.q.slice(), g: [1, 1, 1, 1] }];
    if (lying) keys.push({ t: 0.6, q: LIE_Q.slice(), g: [1, 1, 1, 1] });
    keys.push({ t: keys[keys.length - 1].t + 1.2, q: STAND_Q.slice(), g: [1, 1, 1, 1] });
    this.gait = null;
    this.ctrl = 'joint';
    this.anim = {
      keys, t: 0, ease: smooth,
      endMode,
      onDone: () => { if (endMode !== MODE.JOINT_LOCK) this._enterLoco(endMode); },
    };
    if (midMode !== undefined) this.mode = midMode;
  }

  _playHello() {
    const s = STAND_Q;
    const lean = LEGS.flatMap((l) => (IS_FRONT[l] ? [0, 0.55, -1.15] : [0, 1.15, -2.2]));
    const up = lean.slice(); up.splice(0, 3, -0.15, -0.9, -1.0);
    const wave = up.slice(); wave.splice(0, 3, -0.15, -0.9, -1.6);
    const gUp = [0, 1, 1, 1];
    const keys = [
      { t: 0, q: this.q.slice(), g: [1, 1, 1, 1] },
      { t: 0.6, q: lean, g: [1, 1, 1, 1] },
      { t: 1.1, q: up, g: gUp },
      { t: 1.45, q: wave, g: gUp }, { t: 1.8, q: up, g: gUp },
      { t: 2.15, q: wave, g: gUp }, { t: 2.5, q: up, g: gUp },
      { t: 3.0, q: lean, g: [1, 1, 1, 1] },
      { t: 3.6, q: s.slice(), g: [1, 1, 1, 1] },
    ];
    this._playKeys(keys, MODE.POSE);
  }

  _playStretch() {
    const bow = LEGS.flatMap((l) => (IS_FRONT[l] ? [0, -0.35, -0.9] : [0, 0.75, -1.4]));
    const keys = [
      { t: 0, q: this.q.slice(), g: [1, 1, 1, 1] },
      { t: 1.0, q: bow, g: [1, 1, 1, 1] },
      { t: 2.6, q: bow, g: [1, 1, 1, 1] },
      { t: 3.5, q: STAND_Q.slice(), g: [1, 1, 1, 1] },
    ];
    this._playKeys(keys, MODE.POSE);
  }

  _playDance(fast) {
    this._enterLoco(MODE.POSE);
    this.dance = { t: 0, dur: fast ? 5 : 6, f: fast ? 1.6 : 1.0 };
  }

  _playKeys(keys, midMode) {
    this.gait = null;
    this.ctrl = 'joint';
    this.cmd = { vx: 0, vy: 0, wz: 0, t: -1e9 };
    this.vel = { vx: 0, vy: 0, wz: 0 };
    this.mode = midMode;
    this.anim = { keys, t: 0, ease: smooth, endMode: MODE.BALANCE_STAND, onDone: () => this._enterLoco(MODE.BALANCE_STAND) };
  }

  _enterLoco(mode) {
    this.anim = null;
    this.mode = mode;
    if (this.ctrl === 'loco') return;
    this.ctrl = 'loco';
    this.gait = {
      phase: 0, active: false,
      anchor: LEGS.map(() => new THREE.Vector3()),
      lift: LEGS.map(() => new THREE.Vector3()),
      swing: [false, false, false, false],
    };
    this._bodyMatrix();
    LEGS.forEach((leg, i) => {
      const a = this.gait.anchor[i];
      legFK(leg, this.q.slice(i * 3, i * 3 + 3), a).applyMatrix4(this._mBody);
      a.z = this.world.groundHeight(a.x, a.y) + CFG.footRadius;
    });
    this.bodyH = this.pos.z - this.groundRef;
  }

  // ------------------------------------------------------------ 넘어짐 / 복구
  /** 동역학 강체로 전환해 쓰러짐 (linvel: 월드 선속도, angvel: 월드 각속도) */
  _startFall(linvel, angvel) {
    const ph = this.phys;
    if (!ph || this.fall) return;
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.roll, this.pitch, this.yaw + (this.ctrl === 'loco' ? this.eulerCur.y : 0), 'ZYX'));
    ph.startFall(this.pos, quat, linvel, angvel);
    this.fall = { t: 0, still: 0, settled: false, rec: null, recoverReq: false };
    this.ctrl = 'fallen';
    this.gait = null; this.anim = null; this.dance = null; this.climb = null;
    this.cmd = { vx: 0, vy: 0, wz: 0, t: -1e9 };
    this.vel = { vx: 0, vy: 0, wz: 0 };
    this.eulerCur = { r: 0, p: 0, y: 0 };
    this.mode = MODE.DAMPING;
    this.gaitType = GAIT.IDLE;
    this.progress = 0;
    this._emit({ type: 'fall', state: 'start' });
  }

  _requestRecovery() {
    const f = this.fall;
    if (!f || f.rec) return;
    if (f.settled) this._beginRecovery();
    else f.recoverReq = true;
  }

  _beginRecovery() {
    const f = this.fall;
    const q0 = this.root.quaternion.clone();
    // 몸체 x 축의 수평 방향을 복구 후 heading 으로 사용
    const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(q0);
    const yaw = Math.hypot(ax.x, ax.y) > 0.2 ? Math.atan2(ax.y, ax.x) : this.yaw;
    const g = this.world.groundHeight(this.pos.x, this.pos.y);
    // 벽/사다리에 붙어 쓰러졌으면 설 수 있는 가까운 자리로
    const at = this.phys.findFree(this.pos.x, this.pos.y, (x, y) => this.world.groundHeight(x, y));
    f.rec = {
      t: 0, dur: 1.5, q0, yaw,
      q1: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, yaw, 'ZYX')),
      p0: this.pos.clone(), p1: new THREE.Vector3(at.x, at.y, g + LIE_HEIGHT),
    };
    this.mode = MODE.RECOVERY_STAND;
    this.phys.endFall();
    this._emit({ type: 'fall', state: 'recover' });
  }

  _updateFallen(dt) {
    const f = this.fall, ph = this.phys;
    f.t += dt;
    const qTarget = f.rec ? LIE_Q : DAMP_Q;
    const k = 1 - Math.exp(-dt * (f.rec ? 5 : 8));
    for (let i = 0; i < 12; i++) this.q[i] += (qTarget[i] - this.q[i]) * k;
    this.contact = [0, 0, 0, 0];
    const e = new THREE.Euler();
    if (f.rec) {
      const r = f.rec;
      r.t += dt;
      const s = smooth(clamp(r.t / r.dur, 0, 1));
      const qq = new THREE.Quaternion().slerpQuaternions(r.q0, r.q1, s);
      this.pos.lerpVectors(r.p0, r.p1, s);
      e.setFromQuaternion(qq, 'ZYX');
      this.roll = e.x; this.pitch = e.y; this.yaw = e.z;
      if (r.t >= r.dur) {
        this.fall = null;
        this.yaw = r.yaw; this.roll = 0; this.pitch = 0;
        this.q = LIE_Q.slice();
        this.groundRef = r.p1.z - LIE_HEIGHT;
        if (ph) ph.placeRobot(this.pos.x, this.pos.y, this.groundRef);
        this.ctrl = 'joint';
        this.mode = MODE.LIE_DOWN;
        this._standUp(MODE.BALANCE_STAND, MODE.RECOVERY_STAND);
        this._emit({ type: 'fall', state: 'recovered' });
      }
      return;
    }
    const fp = ph && ph.fallenPose();
    if (!fp) return;
    this.pos.copy(fp.pos);
    e.setFromQuaternion(fp.quat, 'ZYX');
    this.roll = e.x; this.pitch = e.y; this.yaw = e.z;
    this.groundRef = this.world.groundHeight(this.pos.x, this.pos.y);
    if (fp.speed < 0.06 && fp.spin < 0.12) f.still += dt; else f.still = 0;
    if (!f.settled && f.still > 0.5) {
      f.settled = true;
      this._emit({ type: 'fall', state: 'settled' });
    }
    if (f.settled && (f.recoverReq || (this.autoRecovery && f.still > 1.5))) this._beginRecovery();
  }

  /** 넘어짐 상태 강제 해제 (텔레포트/저수준 전환) */
  _clearFall() {
    if (!this.fall) return;
    if (this.phys) this.phys.endFall();
    this.fall = null;
    this.roll = 0; this.pitch = 0;
    this.groundRef = this.world.groundHeight(this.pos.x, this.pos.y);
    if (this.phys) this.phys.placeRobot(this.pos.x, this.pos.y, this.groundRef);
  }

  // ------------------------------------------------------------ 지형
  /** 발 위치(없으면 기본 발 위치) 아래 지면 높이로 기준 높이/기울기 갱신. dt=0 이면 즉시 */
  _sampleTerrain(dt) {
    const W = this.world, hs = this.footGround, v = new THREE.Vector3();
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    LEGS.forEach((leg, i) => {
      nominalFoot(leg, v);
      v.set(this.pos.x + v.x * c - v.y * s, this.pos.y + v.x * s + v.y * c, 0);
      // 코스 지형에서는 실제로 디딜 자리의 높이 (틈/통나무를 건너뜀)
      hs[i] = this.care && dt > 0 ? this._foothold(v, this.yaw, this.groundRef).z - CFG.footRadius : W.groundHeight(v.x, v.y);
    });
    const support = Math.max(...hs);
    // 한쪽 발이 낭떠러지 위에 있을 때 몸이 꺼지지 않게: 가장 높은 발 기준 0.15 m 이내
    const mean = Math.max((hs[0] + hs[1] + hs[2] + hs[3]) / 4, support - 0.15);
    const dF = clamp((hs[0] + hs[1]) / 2 - (hs[2] + hs[3]) / 2, -0.22, 0.22);
    const dL = clamp((hs[1] + hs[3]) / 2 - (hs[0] + hs[2]) / 2, -0.12, 0.12);
    const tp = -Math.atan2(dF, FOOT_DX), tr = Math.atan2(dL, FOOT_DY);
    const k = dt > 0 ? 1 - Math.exp(-dt * 10) : 1;
    if (dt > 0 && mean < this.groundRef - 0.06) {
      // 단차에서 내려섬: 중력 가속으로 떨어짐
      this.vz -= G * dt;
      this.groundRef = Math.max(mean, this.groundRef + this.vz * dt);
    } else {
      this.vz = 0;
      this.groundRef += (mean - this.groundRef) * k;
    }
    this.terrP += (tp - this.terrP) * k;
    this.terrR += (tr - this.terrR) * k;
    return support;
  }

  /**
   * 발 디딤 위치 탐색: 진행 방향 앞뒤 최대 20 cm 안에서 비용이 가장 낮은 자리.
   * at: {leg, x, y} 착지 시점의 다리와 몸 중심. 있으면 다리 길이/관절 한계로 닿기 어려운 자리에 벌점.
   * 모서리(발 앞뒤 높이가 다름), 좁은 홈(틈), 좁은 턱(통나무 위)을 피하고, 닿을 수 없는 높이는 제외.
   */
  _foothold(p, yaw, hRef, at = null) {
    const W = this.world, c = Math.cos(yaw), s = Math.sin(yaw), e = 0.035;
    const x0 = p.x, y0 = p.y;
    if (!W.careAt(x0, y0, 0.5)) {
      const h = W.groundHeight(x0, y0);
      if (Math.abs(h - hRef) <= STEP_REACH) return p.set(x0, y0, h + CFG.footRadius);
    }
    let best = Infinity, bx = 0, by = 0, bh = 0;
    for (const d of FOOT_SHIFT) {
      if (Math.abs(d) * 0.5 >= best) break;
      const x = x0 + c * d, y = y0 + s * d;
      const h = W.groundHeight(x, y);
      if (Math.abs(h - hRef) > STEP_REACH) continue;
      const a = W.groundHeight(x - c * e, y - s * e) - h, b = W.groundHeight(x + c * e, y + s * e) - h;
      const wa = W.groundHeight(x - c * 0.26, y - s * 0.26) - h, wb = W.groundHeight(x + c * 0.26, y + s * 0.26) - h;
      let cost = Math.abs(d) * 0.5;
      const tilt = Math.max(Math.abs(a), Math.abs(b));
      if (tilt > 0.01) cost += 0.1 + tilt;
      if (Math.min(wa, wb) > 0.1) cost += 0.3;          // 틈 바닥
      if (Math.max(wa, wb) < -0.05) cost += 0.08;       // 좁은 턱 위
      if (at) {
        const rx = x - at.x, ry = y - at.y, ct = Math.cos(this.terrP), st = Math.sin(this.terrP);
        const lx = rx * c + ry * s, lz = h + CFG.footRadius - (this.groundRef + this.bodyH - 0.03);
        const v = this._fv.set(lx * ct - lz * st, -rx * s + ry * c, lx * st + lz * ct);
        legIK(at.leg, v, this._fq);
        cost += 3 * Math.max(0, legFK(at.leg, this._fq, this._fk).distanceTo(v) - 0.005);
      }
      if (cost < best) { best = cost; bx = x; by = y; bh = h; }
    }
    if (best < Infinity) return p.set(bx, by, bh + CFG.footRadius);
    // 닿을 수 있는 곳까지 몸 중심 쪽으로
    for (let k = 1; k <= 8; k++) {
      const x = x0 + (this.pos.x - x0) * k * 0.1, y = y0 + (this.pos.y - y0) * k * 0.1;
      const h = W.groundHeight(x, y);
      if (Math.abs(h - hRef) <= STEP_REACH) return p.set(x, y, h + CFG.footRadius);
    }
    return p.set(x0, y0, hRef + CFG.footRadius);
  }

  // ------------------------------------------------------------ 사다리 등반
  /** 사다리 앞(전진) 또는 사다리 위 상판(후진)에서 방향이 맞으면 등반 시작 */
  _tryClimb(cvx) {
    if (Math.abs(cvx) < 0.05) return false;
    for (const L of this.world.ladders) {
      const c = Math.cos(L.yaw), s = Math.sin(L.yaw);
      const rx = this.pos.x - L.x, ry = this.pos.y - L.y;
      const u = rx * c + ry * s, side = -rx * s + ry * c;
      if (Math.abs(side) > 0.25 || Math.abs(wrapPi(this.yaw - L.yaw)) > 0.35) continue;
      const up = cvx > 0 && this.groundRef < 0.1 && u > -CLIMB.engage && u < -0.2;
      const down = cvx < 0 && Math.abs(this.groundRef - L.h) < 0.1 && u - L.run < CLIMB.engage && u - L.run > 0.2;
      if (!up && !down) continue;
      const toS = (uu) => (up ? uu : L.len + uu - L.run);
      this.climb = {
        L, s: toS(u), side, v: clamp(this.vel.vx, -CLIMB.v, CLIMB.v), phase: 0,
        feet: this.gait.anchor.map((a) => ({ s: toS((a.x - L.x) * c + (a.y - L.y) * s), t: -1, from: new THREE.Vector3(), to: new THREE.Vector3() })),
      };
      this.ctrl = 'climb';
      this.mode = MODE.LOCOMOTION;
      this.dance = null;
      this._emit({ type: 'climb', state: up ? 'up' : 'down' });
      return true;
    }
    return false;
  }

  /** 사다리 경로 좌표 s, 좌우 위치 side 의 발 중심 월드 좌표 */
  _ladderFoot(s, side, out) {
    const L = this.climb.L, p = ladderPoint(L, s), c = Math.cos(L.yaw), sn = Math.sin(L.yaw);
    let u = p.u, z = p.z + CFG.footRadius;
    if (s > 0 && s < L.len) { // 가로대 위: 사다리 면의 법선 방향으로 발 반경 + 가로대 반경
      const r = CFG.footRadius + L.rungR;
      u = p.u - (L.h / L.len) * r; z = p.z + (L.run / L.len) * r;
    }
    return out.set(L.x + u * c - side * sn, L.y + u * sn + side * c, z);
  }

  _updateClimb(dt) {
    const C = this.climb, L = C.L, g = this.gait;
    // 명령: 앞뒤만, 속도 제한. 끊기면 그 자리에서 버팀
    const cv = this.time - this.cmd.t < CFG.moveTimeout ? clamp(this.cmd.vx, -CLIMB.v, CLIMB.v) : 0;
    C.v += clamp(cv - C.v, -1.0 * dt, 1.0 * dt);
    if (Math.abs(C.v) < 0.01 && cv === 0) C.v = 0;
    C.s += C.v * dt;
    C.side *= Math.exp(-2 * dt);
    this.yaw = wrapPi(this.yaw + wrapPi(L.yaw - this.yaw) * (1 - Math.exp(-4 * dt)));

    // 몸체: 앞발/뒷발 접점을 잇는 선에 평행, 법선 방향으로 CLIMB.h 만큼 띄움
    // 접점은 실제 발의 진행(스윙 중 보간)을 따라가므로 발보다 몸통이 먼저 기울지 않음
    const mid = (i, j) => {
      const q = { u: 0, z: 0 };
      for (const k of [i, j]) {
        const f = C.feet[k], e = f.t < 0 ? 1 : (1 - Math.cos(Math.PI * clamp(f.t, 0, 1))) / 2;
        const a = ladderPoint(L, f.s), b = ladderPoint(L, f.prev ?? f.s);
        q.u += (b.u + (a.u - b.u) * e) / 2; q.z += (b.z + (a.z - b.z) * e) / 2;
      }
      return q;
    };
    const F = mid(0, 1), R = mid(2, 3), chord = Math.hypot(F.u - R.u, F.z - R.z);
    const sMid = C.feet.reduce((a, f) => { const e = f.t < 0 ? 1 : (1 - Math.cos(Math.PI * clamp(f.t, 0, 1))) / 2; return a + ((f.prev ?? f.s) + (f.s - (f.prev ?? f.s)) * e) / 4; }, 0);
    const adv = clamp(C.s - sMid, -0.12, 0.12) * clamp(chord / (2 * HIP_X), 0.5, 1); // 발 중심보다 앞선 만큼 경사 방향으로
    const al = Math.atan2(F.z - R.z, F.u - R.u);
    const H = STAND_HEIGHT - CFG.footRadius + (CLIMB.h - STAND_HEIGHT + CFG.footRadius) * smooth(clamp(al / 0.6, 0, 1)) + CFG.footRadius;
    C.H = C.H === undefined ? this.bodyH : C.H + (H - C.H) * (1 - Math.exp(-dt * 6));
    const mu = (F.u + R.u) / 2 + Math.cos(al) * adv - Math.sin(al) * C.H, mz = (F.z + R.z) / 2 + Math.sin(al) * adv + Math.cos(al) * C.H;
    const c = Math.cos(L.yaw), s = Math.sin(L.yaw);
    this.pos.set(L.x + mu * c - C.side * s, L.y + mu * s + C.side * c, mz);
    this.groundRef = (F.z + R.z) / 2;
    const ka = 1 - Math.exp(-dt * 12);
    this.pitch += (-al - this.pitch) * ka;
    this.roll += (0 - this.roll) * ka;
    this.eulerCur = { r: 0, p: 0, y: 0 };
    this.vel = { vx: C.v, vy: 0, wz: 0 };
    this.terrP = -al; this.terrR = 0;
    this.blocked = false;

    // 발: 한 발씩 다음 가로대로
    const rate = clamp(Math.abs(C.v) / CLIMB.v, 0.35, 1);
    const prev = C.phase;
    if (C.v !== 0) C.phase = (C.phase + (dt / CLIMB.T) * rate) % 1;
    const n = new THREE.Vector3(-Math.sin(al) * c, -Math.sin(al) * s, Math.cos(al));
    const p = new THREE.Vector3();
    LEGS.forEach((leg, i) => {
      const f = C.feet[i], side = C.side + SIDE[leg] * (0.0465 + 0.0955);
      const o = CLIMB_PHASE[leg];
      const turn = C.v !== 0 && (prev <= C.phase ? prev < o + 1e-9 && C.phase >= o + 1e-9 : prev < o + 1e-9 || C.phase >= o + 1e-9);
      if (f.t < 0 && turn) {
        const want = ladderSnap(L, C.s + (IS_FRONT[leg] ? HIP_X : -HIP_X) + (C.v / rate) * CLIMB.T * 0.5);
        if (Math.abs(want - f.s) > 0.03) {
          f.prev = f.s; f.s = want; f.t = 0;
          f.from.copy(g.anchor[i]);
          this._ladderFoot(want, side, f.to);
        }
      }
      if (f.t >= 0) {
        f.t += dt / CLIMB.swing;
        const k = clamp(f.t, 0, 1), e = (1 - Math.cos(Math.PI * k)) / 2;
        g.anchor[i].lerpVectors(f.from, f.to, e).addScaledVector(n, CLIMB.lift * Math.sin(Math.PI * k));
        this.contact[i] = 0;
        if (k >= 1) { f.t = -1; this.contact[i] = 1; }
      } else {
        // 보행에서 넘어온 뜬 발은 빠르게 내려놓음
        this._ladderFoot(f.s, side, p);
        if (g.anchor[i].z > p.z + 1e-3 && (f.s <= 0 || f.s >= L.len)) g.anchor[i].z += (p.z - g.anchor[i].z) * (1 - Math.exp(-dt * 25));
        this.contact[i] = 1;
      }
    });
    this.gaitType = C.v !== 0 ? GAIT.TROT : GAIT.IDLE;
    this.footRaise = CLIMB.lift;
    const need = this._reachDrop();
    this.drop += (need - this.drop) * (1 - Math.exp(-dt * (need > this.drop ? 40 : 5)));
    this.pos.z -= this.drop;
    this._solveLegs();
    if (this.phys) this.phys.carryRobot(this.pos.x, this.pos.y, this.pos.z);

    // 끝: 상판 또는 지면에서 보행으로 복귀 (진행 방향일 때만)
    if ((C.s > L.len + CLIMB.engage && C.v >= 0) || (C.s < -CLIMB.engage && C.v <= 0)) this._endClimb();
  }

  _endClimb() {
    const g = this.gait, up = this.climb.s > 0;
    this.climb = null;
    this.ctrl = 'loco';
    this.groundRef = this.world.groundHeight(this.pos.x, this.pos.y);
    this.bodyH = this.pos.z - this.groundRef;
    g.active = false; g.phase = 0;
    g.swing = [false, false, false, false];
    if (this.phys) this.phys.placeRobot(this.pos.x, this.pos.y, this.groundRef);
    this._emit({ type: 'climb', state: up ? 'top' : 'bottom' });
  }

  /** 사다리에서 떨어짐: 사다리 반대쪽으로 v [m/s] */
  _fallFromLadder(v) {
    const L = this.climb.L, c = Math.cos(L.yaw), s = Math.sin(L.yaw);
    this._startFall(new THREE.Vector3(-c * v, -s * v, 0), { x: s * 1.5, y: -c * 1.5, z: 0 });
  }

  /** 등반 상태 강제 해제 */
  _clearClimb() {
    if (!this.climb) return;
    const L = this.climb.L, up = this.climb.s > L.len;
    this.climb = null;
    this.ctrl = 'joint';
    this.gait = null;
    const u = up ? L.run + 0.8 : -0.8;
    this.pos.x = L.x + Math.cos(L.yaw) * u; this.pos.y = L.y + Math.sin(L.yaw) * u;
    this.roll = 0; this.pitch = 0;
    this._sampleTerrain(0);
    if (this.phys) this.phys.placeRobot(this.pos.x, this.pos.y, this.groundRef);
  }

  // ------------------------------------------------------------ update
  update(dt) {
    if (!(dt > 1e-4)) return;
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.qPrev = this.q.slice();
    this.velWorldPrev.copy(this.velWorld);
    const yawPrev = this.yaw, rollPrev = this.roll, pitchPrev = this.pitch;
    const posPrev = this.pos.clone();

    if (this.ctrl === 'fallen') this._updateFallen(dt);
    else if (this.ctrl === 'loco') this._updateLoco(dt);
    else if (this.ctrl === 'climb') this._updateClimb(dt);
    else {
      this._sampleTerrain(dt);
      if (this.ctrl === 'joint') this._updateJoint(dt);
      else this._updateLowLevel(dt);
    }

    // 측정값
    for (let i = 0; i < 12; i++) this.dq[i] = (this.q[i] - this.qPrev[i]) / dt;
    this.velWorld.copy(this.pos).sub(posPrev).divideScalar(dt);
    this.gyro.set(wrapPi(this.roll - rollPrev) / dt, wrapPi(this.pitch - pitchPrev) / dt, wrapPi(this.yaw - yawPrev) / dt);
    const aW = this.velWorld.clone().sub(this.velWorldPrev).divideScalar(dt);
    aW.z += G;
    const qInv = this.root.quaternion.clone().invert();
    this.accBody.lerp(aW.applyQuaternion(qInv), 0.2);
    this._computeFeetAndTorque(dt);
    this._battery(dt);
    this._syncVisual();
  }

  _updateJoint(dt) {
    const a = this.anim;
    let ground = this.contact.map(Boolean);
    if (a) {
      a.t += dt;
      const keys = a.keys;
      const total = keys[keys.length - 1].t;
      let k = 0;
      while (k < keys.length - 2 && a.t > keys[k + 1].t) k++;
      const k0 = keys[k], k1 = keys[k + 1];
      const s = clamp((a.t - k0.t) / Math.max(k1.t - k0.t, 1e-6), 0, 1);
      const e = a.ease(s);
      for (let i = 0; i < 12; i++) this.q[i] = k0.q[i] + (k1.q[i] - k0.q[i]) * e;
      ground = s < 1 ? k0.g.map((g, i) => g && k1.g[i]) : k1.g;
      this.progress = clamp(a.t / total, 0, 1);
      if (a.t >= total) {
        this.anim = null;
        this.progress = 0;
        this.mode = a.endMode;
        this.contact = k1.g.map((g) => (g ? 1 : 0));
        if (a.onDone) a.onDone();
        this._emit({ type: 'mode', mode: this.mode });
      }
    }
    if (this.ctrl === 'joint') this._applyJointPose(this.q, ground);
  }

  /** 관절각으로 몸체 높이/자세 (지면 높이와 기울기 반영) */
  _applyJointPose(q, ground) {
    const g = ground.filter(Boolean).length >= 3 ? ground : [1, 1, 1, 1];
    const b = bodyFromFeet(q, g);
    this.pos.z = this.groundRef + b.height;
    this.roll = b.roll + this.terrR;
    this.pitch = b.pitch + this.terrP;
    this.contact = ground.map((x) => (x ? 1 : 0));
  }

  _updateLowLevel(dt) {
    if (this.lowcmd) {
      const { q, kp } = this.lowcmd;
      const k = 1 - Math.exp(-dt * 25);
      for (let i = 0; i < 12; i++) if (kp[i] > 0) this.q[i] += (q[i] - this.q[i]) * k;
    } else {
      // 토크 0(댐핑) 상태: 천천히 주저앉음
      const k = 1 - Math.exp(-dt * 1.5);
      for (let i = 0; i < 12; i++) this.q[i] += (DAMP_Q[i] - this.q[i]) * k;
    }
    const lim = CFG.limits;
    LEGS.forEach((leg, l) => {
      this.q[l * 3] = clamp(this.q[l * 3], lim.hip[0], lim.hip[1]);
      const tl = IS_FRONT[leg] ? lim.thighFront : lim.thighBack;
      this.q[l * 3 + 1] = clamp(this.q[l * 3 + 1], tl[0], tl[1]);
      this.q[l * 3 + 2] = clamp(this.q[l * 3 + 2], lim.calf[0], lim.calf[1]);
    });
    this._applyJointPose(this.q, [1, 1, 1, 1]);
  }

  _updateLoco(dt) {
    const g = this.gait;
    const W = this.world;
    // 명령 속도 (타임아웃 포함). 계단/코스 지형에서는 감속
    const care = this.care = W.careAt(this.pos.x, this.pos.y, 0.5);
    const lim = CFG.speedLimit[String(this.speedLevel)];
    let cvx = 0, cvy = 0, cwz = 0;
    if (this.time - this.cmd.t < CFG.moveTimeout && this.mode !== MODE.POSE) {
      cvx = clamp(this.cmd.vx, -lim[1], lim[0]);
      cvy = clamp(this.cmd.vy, -lim[2], lim[2]);
      cwz = clamp(this.cmd.wz, -lim[3], lim[3]);
      if (care) { cvx = clamp(cvx, -0.4, care.vx); cvy = clamp(cvy, -0.3, 0.3); cwz = clamp(cwz, -1.0, 1.0); }
    }
    if (this._tryClimb(cvx)) { this._updateClimb(dt); return; }
    this.footRaise = care ? care.raise : CFG.footRaise;
    const acc = CFG.accel;
    const ramp = (cur, tgt, a) => cur + clamp(tgt - cur, -a * dt, a * dt);
    this.vel.vx = ramp(this.vel.vx, cvx, acc[0]);
    this.vel.vy = ramp(this.vel.vy, cvy, acc[1]);
    this.vel.wz = ramp(this.vel.wz, cwz, acc[2]);
    const moving = Math.hypot(this.vel.vx, this.vel.vy) > 0.02 || Math.abs(this.vel.wz) > 0.05;
    if (moving && this.mode !== MODE.LOCOMOTION) this.mode = MODE.LOCOMOTION;
    if (!moving && !g.active && this.mode === MODE.LOCOMOTION && cvx === 0 && cvy === 0 && cwz === 0) {
      this.mode = MODE.BALANCE_STAND;
    }

    // 몸체 이동 + 충돌 (물리: 캐릭터 컨트롤러가 벽/계단/경사/중력 처리, 없으면 2D 충돌)
    this.yaw = wrapPi(this.yaw + this.vel.wz * dt);
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const dx = (this.vel.vx * c - this.vel.vy * s) * dt;
    const dy = (this.vel.vx * s + this.vel.vy * c) * dt;
    const ph = this.phys;
    let res;
    if (ph) {
      const pv = { x: cvx * c - cvy * s, y: cvx * s + cvy * c };
      const m = ph.moveRobot(dx, dy, dt, (x, y) => Math.max(W.groundHeight(x, y), this.groundRef), pv);
      res = { x: m.x, y: m.y, hit: m.blocked };
    } else {
      res = this.world.resolveCircle(this.pos.x + dx, this.pos.y + dy, CFG.robotRadius);
    }
    this.blocked = res.hit;
    if (res.hit) {
      const ax = res.x - this.pos.x, ay = res.y - this.pos.y;
      this.vel.vx = (ax * c + ay * s) / dt;
      this.vel.vy = (-ax * s + ay * c) / dt;
    }
    this.pos.x = res.x; this.pos.y = res.y;

    // 지형: 발 아래 높이/기울기, 낭떠러지 판정
    const support = this._sampleTerrain(dt);
    const hC = W.groundHeight(this.pos.x, this.pos.y);
    if (ph && hC < support - FALL_DROP) {
      // 몸 중심이 모서리를 넘음 -> 진행 방향으로 고꾸라짐
      const v = Math.hypot(this.velWorld.x, this.velWorld.y);
      const ux = v > 0.05 ? this.velWorld.x / v : c, uy = v > 0.05 ? this.velWorld.y / v : s;
      const w = clamp(1.5 + v * 2, 1.5, 5);
      this._startFall(new THREE.Vector3(this.velWorld.x, this.velWorld.y, 0), { x: -uy * w, y: ux * w, z: 0 });
      return;
    }

    // 자세
    let er = this.euler.r, ep = this.euler.p, ey = this.euler.y;
    if (this.dance) {
      const d = this.dance;
      d.t += dt;
      const w = 2 * Math.PI * d.f * d.t;
      er = 0.18 * Math.sin(w); ep = 0.12 * Math.sin(2 * w); ey = 0.2 * Math.sin(w * 0.5);
      this.progress = clamp(d.t / d.dur, 0, 1);
      if (d.t > d.dur) { this.dance = null; this.progress = 0; this.mode = MODE.BALANCE_STAND; }
    }
    if (moving) { er = 0; ep = 0; ey = 0; }
    const ke = 1 - Math.exp(-dt * 6);
    this.eulerCur.r += (er - this.eulerCur.r) * ke;
    this.eulerCur.p += (ep - this.eulerCur.p) * ke;
    this.eulerCur.y += (ey - this.eulerCur.y) * ke;
    const hTarget = care ? STAND_HEIGHT - 0.02 : STAND_HEIGHT;
    this.bodyH += (hTarget - this.bodyH) * (1 - Math.exp(-dt * 4));

    // 보행 위상: 빠를수록 주기를 줄여 보폭이 다리 가동 범위를 넘지 않게 함 (1 m/s 이상에서 최대 35% 단축)
    const spd = Math.hypot(this.vel.vx, this.vel.vy);
    const T = this.gaitPeriod * clamp(1.15 - 0.15 * spd, 0.65, 1) * (care ? 1.25 : 1);
    const nominalW = (i, px, py, yaw, out) => {
      const nb = nominalFoot(LEGS[i], out);
      const vxp = this.vel.vx - this.vel.wz * nb.y;
      const vyp = this.vel.vy + this.vel.wz * nb.x;
      nb.x += vxp * T * 0.25;
      nb.y += vyp * T * 0.25;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      return out.set(px + nb.x * cy - nb.y * sy, py + nb.x * sy + nb.y * cy, 0);
    };
    const tmp = new THREE.Vector3();
    if (!g.active && moving) { g.active = true; g.phase = 0; }
    if (g.active) {
      const prevPhase = g.phase;
      g.phase = (g.phase + dt / T) % 1;
      const crossed = (p0, p1, b) => (p0 <= p1 ? p0 < b && p1 >= b : p0 < b || p1 >= b);
      // 이륙 시점(쌍별 위상 0) 판정
      for (const startPhase of [0, 0.5]) {
        if (!crossed(prevPhase, g.phase, startPhase === 0 ? 1e-9 : 0.5)) continue;
        const pair = LEGS.map((l, i) => i).filter((i) => PAIR_PHASE[LEGS[i]] === startPhase);
        if (!moving) {
          const settled = LEGS.every((l, i) => {
            nominalW(i, this.pos.x, this.pos.y, this.yaw, tmp);
            return Math.hypot(tmp.x - g.anchor[i].x, tmp.y - g.anchor[i].y) < 0.025 + (care ? 0.21 : 0);
          });
          if (settled) {
            g.active = false;
            g.swing = [false, false, false, false];
            g.anchor.forEach((a) => { a.z = W.groundHeight(a.x, a.y) + CFG.footRadius; });
            break;
          }
        }
        for (const i of pair) { g.swing[i] = true; g.lift[i].copy(g.anchor[i]); if (g.hold) g.hold[i] = false; }
      }
      if (g.active) {
        LEGS.forEach((leg, i) => {
          const ph = (g.phase - PAIR_PHASE[leg] + 1) % 1;
          if (ph < 0.5 && g.swing[i]) {
            const sw = ph / 0.5;
            const tRem = (0.5 - ph) * T;
            const yawP = this.yaw + this.vel.wz * tRem;
            const cp = Math.cos(this.yaw), sp = Math.sin(this.yaw);
            const px = this.pos.x + (this.vel.vx * cp - this.vel.vy * sp) * tRem;
            const py = this.pos.y + (this.vel.vx * sp + this.vel.vy * cp) * tRem;
            nominalW(i, px, py, yawP, tmp);
            // 코스 지형에서는 스윙 후반에 디딤 위치를 고정 (모서리 근처에서 목표가 튀지 않게)
            g.target = g.target || LEGS.map(() => new THREE.Vector3());
            if (care && sw > 0.55 && g.hold && g.hold[i]) tmp.copy(g.target[i]);
            else {
              this._foothold(tmp, yawP, this.groundRef, { leg, x: px, y: py });
              g.target[i].copy(tmp); (g.hold = g.hold || [])[i] = true; }
            const z0 = g.lift[i].z, z1 = tmp.z, dz = Math.abs(z1 - z0);
            const e = (1 - Math.cos(Math.PI * sw)) / 2;
            // 올라갈 때는 먼저 높이를 올리고 앞으로 (단 모서리에 걸리지 않게)
            const ez = z1 > z0 ? smooth(clamp(sw * 1.6, 0, 1)) : e;
            const fx = g.lift[i].x + (tmp.x - g.lift[i].x) * e, fy = g.lift[i].y + (tmp.y - g.lift[i].y) * e;
            let fz = z0 + (z1 - z0) * ez + (this.footRaise + 0.6 * dz) * Math.sin(Math.PI * sw);
            if (care) {
              // 지나가는 길에 턱이 있으면 먼저 들고 나중에 내림 (사다리꼴 궤적)
              let top = 0;
              for (let k = 1; k < 8; k++) top = Math.max(top, W.groundHeight(g.lift[i].x + ((tmp.x - g.lift[i].x) * k) / 8, g.lift[i].y + ((tmp.y - g.lift[i].y) * k) / 8));
              const need = top + CFG.footRadius + 0.03;
              if (need > Math.max(z0, z1)) {
                const up = smooth(clamp(sw / 0.25, 0, 1)), dn = smooth(clamp((1 - sw) / 0.25, 0, 1));
                fz = Math.max(fz, Math.min(z0 + (need - z0) * up, z1 + (need - z1) * dn));
              }
            }
            g.anchor[i].set(fx, fy, fz);
            this.contact[i] = 0;
          } else {
            if (g.swing[i]) g.swing[i] = false;
            // 디딘 발은 지면을 따라감 (시소처럼 움직이는 지형 포함)
            g.anchor[i].z = W.groundHeight(g.anchor[i].x, g.anchor[i].y) + CFG.footRadius;
            this.contact[i] = 1;
          }
        });
      }
    }
    if (!g.active) {
      this.contact = [1, 1, 1, 1];
      g.anchor.forEach((a) => { a.z = W.groundHeight(a.x, a.y) + CFG.footRadius; });
    }
    this.gaitType = g.active ? GAIT.TROT : GAIT.IDLE;

    // 몸체 자세 적용 후 IK
    const bob = g.active ? 0.006 * Math.cos(4 * Math.PI * g.phase) : 0;
    this.pos.z = this.groundRef + this.bodyH + bob;
    this.roll = this.eulerCur.r + this.terrR;
    this.pitch = this.eulerCur.p - 0.02 * this.vel.vx + this.terrP;
    const need = care || this.drop > 1e-3 ? this._reachDrop() : 0;
    this.drop += (need - this.drop) * (1 - Math.exp(-dt * (need > this.drop ? 40 : 5)));
    this.pos.z -= this.drop;
    this._solveLegs();
    this._yawOffset = this.eulerCur.y;
  }

  /** 모든 발이 다리 길이 안에 들어오려면 몸통을 얼마나 낮춰야 하는지 [m] (최대 0.16) */
  _reachDrop() {
    const p = new THREE.Vector3(), z0 = this.pos.z;
    let drop = 0;
    for (let it = 0; it < 3; it++) {
      this.pos.z = z0 - drop;
      const inv = this._bodyMatrix().clone().invert();
      let over = 0;
      LEGS.forEach((leg, i) => {
        p.copy(this.gait.anchor[i]).applyMatrix4(inv);
        const h = CFG.hipPos[leg], x = p.x - h[0], y = p.y - h[1], z = p.z - h[2];
        const d = Math.sqrt(x * x + Math.max(y * y + z * z - CFG.thighOffset ** 2, 0));
        if (d > LEG_REACH) over = Math.max(over, ((d - LEG_REACH) * d) / Math.max(-z, 0.15));
      });
      if (over < 1e-3) break;
      drop = Math.min(0.16, drop + over);
    }
    this.pos.z = z0;
    return drop;
  }

  /** 월드 발 위치(gait.anchor) -> 관절각 */
  _solveLegs() {
    const g = this.gait, tmp = new THREE.Vector3();
    const yawSave = this.yaw;
    this.yaw = yawSave + this.eulerCur.y;
    this._bodyMatrix();
    this.yaw = yawSave;
    const inv = this._mBody.clone().invert();
    const qLeg = [0, 0, 0];
    LEGS.forEach((leg, i) => {
      tmp.copy(g.anchor[i]).applyMatrix4(inv);
      legIK(leg, tmp, qLeg);
      this.q[i * 3] = qLeg[0]; this.q[i * 3 + 1] = qLeg[1]; this.q[i * 3 + 2] = qLeg[2];
    });
  }

  _bodyMatrix() {
    this._mBody = this._mBody || new THREE.Matrix4();
    const e = new THREE.Euler(this.roll, this.pitch, this.yaw, 'ZYX');
    this._mBody.compose(this.pos, new THREE.Quaternion().setFromEuler(e), new THREE.Vector3(1, 1, 1));
    return this._mBody;
  }

  _computeFeetAndTorque(dt) {
    const nStance = Math.max(1, this.contact.reduce((a, b) => a + b, 0));
    const fz = (MASS * G) / nStance;
    const qInv = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.roll, this.pitch, 0, 'ZYX')).invert();
    const fBody = new THREE.Vector3(0, 0, -fz).applyQuaternion(qInv); // 발이 지면을 미는 힘(몸체 좌표)
    const p0 = new THREE.Vector3(), p1 = new THREE.Vector3();
    LEGS.forEach((leg, i) => {
      const ql = this.q.slice(i * 3, i * 3 + 3);
      this.footBodyPrev[i].copy(this.footBody[i]);
      legFK(leg, ql, this.footBody[i]);
      this.footSpeed[i].copy(this.footBody[i]).sub(this.footBodyPrev[i]).divideScalar(dt);
      // 정적 토크 추정: tau = J^T f (수치 야코비안)
      legFK(leg, ql, p0);
      for (let j = 0; j < 3; j++) {
        const qq = ql.slice(); qq[j] += 1e-4;
        legFK(leg, qq, p1);
        const Jj = p1.sub(p0).divideScalar(1e-4);
        this.tau[i * 3 + j] = this.contact[i] ? Jj.dot(fBody) : 0;
      }
    });
    this.footForce = this.contact.map((c) => Math.round(c * fz));
  }

  _battery(dt) {
    const b = CFG.battery;
    if (this.charging) this.soc = Math.min(100, this.soc + b.charge * dt);
    else {
      const walking = this.gait && this.gait.active;
      const lying = this.mode === MODE.LIE_DOWN || this.mode === MODE.DAMPING;
      this.soc = Math.max(0, this.soc - (lying ? b.drainIdle * 0.3 : walking ? b.drainWalk : b.drainIdle) * dt);
    }
  }

  _syncVisual() {
    this.root.position.copy(this.pos);
    const yawVis = this.yaw + (this.ctrl === 'loco' ? this.eulerCur.y : 0);
    this.root.rotation.set(this.roll, this.pitch, yawVis, 'ZYX');
    if (!this.joints) return;
    LEGS.forEach((leg, i) => {
      const [h, t, c] = this.joints[leg];
      h.rotation.set(this.q[i * 3], 0, 0);
      t.rotation.set(0, this.q[i * 3 + 1], 0);
      c.rotation.set(0, this.q[i * 3 + 2], 0);
    });
  }

  /** 위치 강제 설정 (시나리오 시작/리셋) */
  teleport(x, y, yaw) {
    this._clearFall();
    this._clearClimb();
    if (this.ctrl === 'fallen') { this.ctrl = 'joint'; this.mode = MODE.LIE_DOWN; }
    this.pos.x = x; this.pos.y = y; this.yaw = yaw;
    this._sampleTerrain(0);
    if (this.phys) this.phys.placeRobot(x, y, this.world.groundHeight(x, y));
    if (this.gait) {
      this.ctrl = 'joint';
      this.gait = null;
      this._enterLoco(this.mode);
    } else if (this.ctrl === 'joint') {
      this._applyJointPose(this.q, [1, 1, 1, 1]);
    }
    this._syncVisual();
  }

  get standing() {
    return (this.ctrl === 'loco' && !this.anim) || this.ctrl === 'climb';
  }

  get fallen() { return this.ctrl === 'fallen'; }

  /** 브리지로 보내는 상태 (SportModeState_ / LowState_ 필드 이름과 대응) */
  getState() {
    const qt = this.root.quaternion;
    return {
      robot: this.id,
      mode: this.mode,
      progress: this.progress,
      gait_type: this.gaitType,
      foot_raise_height: this.gaitType ? this.footRaise : 0,
      position: [this.pos.x, this.pos.y, this.pos.z],
      body_height: this.pos.z - this.groundRef,
      velocity: [this.velWorld.x, this.velWorld.y, this.velWorld.z],
      yaw_speed: this.gyro.z,
      quaternion: [qt.w, qt.x, qt.y, qt.z],
      rpy: [this.root.rotation.x, this.root.rotation.y, this.root.rotation.z],
      gyroscope: [this.gyro.x, this.gyro.y, this.gyro.z],
      accelerometer: [this.accBody.x, this.accBody.y, this.accBody.z],
      foot_force: this.footForce || [0, 0, 0, 0],
      foot_position_body: this.footBody.flatMap((v) => [v.x, v.y, v.z]),
      foot_speed_body: this.footSpeed.flatMap((v) => [v.x, v.y, v.z]),
      q: this.q.slice(),
      dq: this.dq.slice(),
      tau: this.tau.slice(),
      soc: Math.round(this.soc),
    };
  }
}
