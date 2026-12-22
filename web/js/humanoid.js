// 휴머노이드 로봇 (pion, pion-r, pitron): URDF 기구학, 이족 보행, 넘어짐/복구, LocoClient API 상태기계.
//  - 관절/링크 값은 assets/<이름>.json (tools/convert_humanoid.py 가 unitree_ros URDF 에서 그대로 추출)
//  - 보행은 기구학 모델: 몸통은 속도 명령을 적분하고, 발은 디딤 위치를 계획해 6자유도 다리 IK 로 맞춘다.
//    관절 토크로 균형을 잡는 동역학 보행이 아니다. 넘어진 뒤에만 몸 전체가 동역학 강체로 바뀐다.
//  - 외부 인터페이스(pos, yaw, sport, cmd, update, getState ...)는 robot.js 의 PiDog 와 같다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { CFG, GAIT, MODE } from './config.js';

const G = 9.81;
const STEP_REACH = 0.35;   // 몸 기준 지면에서 이만큼까지 오르내려 디딤 [m] (시뮬 값)
const PUSH_FALL = 1.1;     // 이보다 세게 밀리면 넘어짐 [m/s] (시뮬 값)
const SHIFT = [0, -0.03, 0.03, -0.06, 0.06, -0.1, 0.1, -0.14, 0.14, -0.18, 0.18, -0.22, 0.22];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (s) => { const x = clamp(s, 0, 1); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// SDK 모터 순서 (unitree_sdk2_python example/g1, example/h2 의 JointIndex). 머리 관절은 pitron 만 있음
const SIDE_LEG = ['hip_pitch', 'hip_roll', 'hip_yaw', 'knee', 'ankle_pitch', 'ankle_roll'];
const SIDE_ARM = ['shoulder_pitch', 'shoulder_roll', 'shoulder_yaw', 'elbow', 'wrist_roll', 'wrist_pitch', 'wrist_yaw'];
const SDK_JOINTS = [
  ...SIDE_LEG.map((n) => `left_${n}`), ...SIDE_LEG.map((n) => `right_${n}`),
  'waist_yaw', 'waist_roll', 'waist_pitch',
  ...SIDE_ARM.map((n) => `left_${n}`), ...SIDE_ARM.map((n) => `right_${n}`),
  'head_pitch', 'head_yaw',
];

// unitree_sdk2py g1/loco/g1_loco_api.py, h2/loco/h2_loco_api.py 와 같은 번호
export const LOCO_API = {
  7001: 'GetFsmId', 7002: 'GetFsmMode', 7003: 'GetBalanceMode', 7004: 'GetSwingHeight', 7005: 'GetStandHeight',
  7101: 'SetFsmId', 7102: 'SetBalanceMode', 7103: 'SetSwingHeight', 7104: 'SetStandHeight', 7105: 'SetVelocity',
  7106: 'SetTaskId', 7107: 'SetSpeedMode', 7109: 'SetArmSdkStatus', 7007: 'GetArmSdkStatus', 7008: 'GetAvailableFsmIds',
};
// pion-r: unitree_sdk2py r1/loco 와 C++ r1_loco_api.hpp 에 있는 것만
const R_API = [7001, 7002, 7101, 7105, 7106, 7107];
const R_ARM = ['shoulder_pitch', 'shoulder_roll', 'shoulder_yaw', 'elbow', 'wrist_roll'];
const R_JOINTS = [ // example/r1/low_level/r1_low_level_example.py 의 R1JointIndex 순서 (DDS 모터 칸은 띄엄띄엄 있어 브리지가 맞춘다)
  ...SIDE_LEG.map((n) => `left_${n}`), ...SIDE_LEG.map((n) => `right_${n}`), 'waist_roll', 'waist_yaw',
  ...R_ARM.map((n) => `left_${n}`), ...R_ARM.map((n) => `right_${n}`), 'head_pitch', 'head_yaw',
];
const ID = Object.fromEntries(Object.entries(LOCO_API).map(([k, v]) => [v, +k]));
const ERR_NOT_IMPL = 3203, ERR_FSM = 7302, ERR_TASK = 7303;
const UINT32_MAX = 4294967295;

/** 로봇별 설정. "시뮬 값" 은 실기 사양이 아니라 화면에서 자연스럽게 보이도록 정한 값 */
const SPECS = {
  pion: {
    foot: 'ankle_roll_link',
    // 기립 순서 1(Damp) -> 4(StandUp) -> 501(밸런싱). 501 은 SDK 의 LocoClient 에는 없는 번호로, 500 과의 차이는 확인 필요 (시뮬은 같은 보행)
    // LocoClient (g1): Start 500, Squat2StandUp/StandUp2Squat 706, Lie2StandUp 702. Squat 2, StandUp 4 는 C++ SDK 의 LocoClient 에 있음.
    // 706 은 누를 때마다 서기/앉기가 바뀌므로 자동 동작에는 방향이 정해진 4, 2 를 쓴다
    fsm: { start: 501, stand: 4, squat: 2, lie: 702 }, loco: [500, 501],
    fsmNames: { 0: 'ZeroTorque', 1: 'Damp', 2: 'Squat', 3: 'Sit', 4: 'StandUp', 500: 'Start', 501: 'Balance', 702: 'Lie2StandUp', 706: 'Squat2StandUp' },
    armSdkApi: false,         // rt/arm_sdk 를 따로 켜는 API 없음
    cam: { link: 'd435_link', tilt: 0.17, forward: 0.03 }, // 위치는 URDF, 기울기는 시뮬 값 (URDF 의 장착각은 아래로 0.83 rad)
    crouch: 0.56, kcc: { r: 0.27, hh: 0.5, clear: 0.2 }, height: 1.32,
    gaitT: 0.92, raise: 0.055, vmax: 1.5,
    own: [['보행 시작', 'Start 500', 7101, { data: 500 }], ['앉기/서기 전환', 'Squat2StandUp 706', 7101, { data: 706 }]],
  },
  'pion-r': {
    foot: 'ankle_roll_link',
    // LocoClient (r1): StandUp 4, Start 811, GetUp 701(누운 상태에서 일어남), LieDown 702. 쪼그림(2)과 앉기(3)는 SDK 에서 막혀 있음.
    // 같은 702 가 pion 에서는 "일어나기", 여기서는 "눕기" 이므로 번호를 섞어 쓰지 않도록 주의
    fsm: { start: 811, stand: 4, squat: 702, lie: 701 }, loco: [811], lies: true,
    fsmNames: { 0: 'ZeroTorque', 1: 'Damp', 4: 'StandUp', 701: 'GetUp', 702: 'LieDown', 811: 'Start' },
    armSdkApi: false, apis: R_API, joints: R_JOINTS,
    cam: { link: 'camera_link', tilt: 0.349, forward: 0.03 }, // URDF 의 장착각 그대로 (아래로 약 20°)
    headPitch: 0.05,
    crouch: 0.6, kcc: { r: 0.24, hh: 0.42, clear: 0.2 }, height: 1.2,
    gaitT: 0.84, raise: 0.05, vmax: 1.3,
    own: [],
  },
  pitron: {
    foot: 'ankle_pitch_link',
    // 기립 순서 1(Damp) -> 4(StandUp) -> 703. 703 은 SDK 에서 rt/arm_sdk 예제에만 나오며 601(Start)과의 차이는 확인 필요 (시뮬은 같은 보행)
    // LocoClient (h2): Start 601, Squat 2, Sit 3, StandUp 4. 누운 상태에서 일어나는 전용 API 는 확인 필요 (시뮬은 StandUp 으로 복구)
    fsm: { start: 703, stand: 4, squat: 2, lie: 4 }, loco: [601, 703],
    fsmNames: { 0: 'ZeroTorque', 1: 'Damp', 2: 'Squat', 3: 'Sit', 4: 'StandUp', 601: 'Start', 703: 'Balance' },
    armSdkApi: true,          // SetArmSdkStatus(7109) 로 켜고, FSM 4, 703 에서만 받음 (example/h2/high_level/h2_arm_sdk_dds_example.py)
    cam: { link: 'camera', tilt: 0, forward: 0.03 },
    headPitch: 0.16,          // 평소 살짝 아래를 봄 (시뮬 값)
    toeOut: 0.25,             // 깊이 앉을 때 발끝을 벌림: 나란히 두면 hip_roll 가동범위를 넘음
    crouch: 0.54, kcc: { r: 0.3, hh: 0.72, clear: 0.22 }, height: 1.82,
    gaitT: 1.04, raise: 0.065, vmax: 1.5,
    own: [['보행 시작', 'Start 601', 7101, { data: 601 }]],
  },
};
const OWN_BUTTONS = [['돌아서 인사', 'WaveHand 1', 7106, { data: 1 }], ['악수', 'ShakeHand 2', 7106, { data: 2 }], ['악수 끝', 'ShakeHand 3', 7106, { data: 3 }]];
const HEIGHT_BUTTONS = [['높게 서기', 'HighStand', 7104, { data: UINT32_MAX }], ['낮게 서기', 'LowStand', 7104, { data: 0 }]];

// SetSpeedMode 별 최고 전진 속도 [m/s] (Unitree 개발자 문서의 G1 표. pion-r, pitron 도 같은 표를 쓰며 확인 필요)
const SPEED_MODE = [1.0, 2.0, 2.7, 3.0];
const VX_SIM_MAX = 2.4;     // 발이 모두 뜨는 달리기 동작이 없어 시뮬에서는 여기까지

// ---------------------------------------------------------------- 다리 기구학
/** 6자유도 다리: FK 와 감쇠 최소제곱 IK (직전 해에서 시작해 몇 번 반복) */
class Leg {
  constructor(joints) {
    this.J = joints.map((j) => ({ o: originMatrix(j), axis: V(...j.axis), lim: j.name.includes('knee') ? [0.03, j.lim[1]] : j.lim })); // 무릎은 뒤로 꺾이지 않게
    this.tool = new THREE.Matrix4();
    this.T = new THREE.Matrix4();
    this.P = joints.map(() => V()); this.Z = joints.map(() => V());
    this._r = new THREE.Matrix4(); this._qa = new THREE.Quaternion(); this._qb = new THREE.Quaternion(); this._pt = V(); this._c = V();
    this.A = Array.from({ length: 6 }, () => new Float64Array(7));
    this.jac = Array.from({ length: 6 }, () => new Float64Array(6));
  }

  fk(q) {
    const T = this.T.identity();
    this.J.forEach((j, i) => {
      T.multiply(j.o);
      this.P[i].setFromMatrixPosition(T);
      this.Z[i].copy(j.axis).transformDirection(T);
      T.multiply(this._r.makeRotationAxis(j.axis, q[i]));
    });
    return T.multiply(this.tool);
  }

  /** 발바닥 목표 자세 M (골반 좌표계) 에 맞는 관절각. q 를 직접 고친다. 반환: 위치 오차 [m] */
  ik(M, q, maxIt = 14) {
    const WR = 0.3;
    const tq = this._qb.setFromRotationMatrix(M).clone(), tx = M.elements[12], ty = M.elements[13], tz = M.elements[14];
    let err = 0;
    for (let it = 0; it < maxIt; it++) {
      const T = this.fk(q), pt = this._pt.setFromMatrixPosition(T);
      const qe = this._qa.setFromRotationMatrix(T).invert().premultiply(tq);
      const s = qe.w < 0 ? -2 : 2;
      const e = [tx - pt.x, ty - pt.y, tz - pt.z, s * qe.x * WR, s * qe.y * WR, s * qe.z * WR];
      err = Math.hypot(e[0], e[1], e[2]);
      if (err < 2e-4 && Math.hypot(e[3], e[4], e[5]) < 4e-4) break;
      const L2 = 4e-6 + 0.03 * e.reduce((a, x) => a + x * x, 0); // 멀수록 감쇠를 키워 무릎이 다 펴진 근처에서 튀지 않게
      const J = this.jac;
      for (let i = 0; i < 6; i++) {
        const z = this.Z[i], c = this._c.copy(pt).sub(this.P[i]);
        J[0][i] = z.y * c.z - z.z * c.y; J[1][i] = z.z * c.x - z.x * c.z; J[2][i] = z.x * c.y - z.y * c.x;
        J[3][i] = z.x * WR; J[4][i] = z.y * WR; J[5][i] = z.z * WR;
      }
      const A = this.A;
      for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 6; c++) { let v = r === c ? L2 : 0; for (let k = 0; k < 6; k++) v += J[r][k] * J[c][k]; A[r][c] = v; }
        A[r][6] = e[r];
      }
      for (let c = 0; c < 6; c++) {
        let p = c;
        for (let r = c + 1; r < 6; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
        [A[c], A[p]] = [A[p], A[c]];
        for (let r = 0; r < 6; r++) {
          if (r === c) continue;
          const f = A[r][c] / A[c][c];
          if (f) for (let k = c; k < 7; k++) A[r][k] -= f * A[c][k];
        }
      }
      const d = [0, 0, 0, 0, 0, 0];
      let big = 0;
      for (let i = 0; i < 6; i++) {
        for (let k = 0; k < 6; k++) d[i] += J[k][i] * (A[k][6] / A[k][k]);
        big = Math.max(big, Math.abs(d[i]));
      }
      const f = Math.min(1, 0.4 / big);
      for (let i = 0; i < 6; i++) q[i] = clamp(q[i] + d[i] * f, this.J[i].lim[0], this.J[i].lim[1]);
    }
    return err;
  }
}

function originMatrix(j) {
  return new THREE.Matrix4().compose(V(...j.xyz), new THREE.Quaternion().setFromEuler(new THREE.Euler(...j.rpy, 'ZYX')), V(1, 1, 1));
}

// ---------------------------------------------------------------- 로봇
export class Humanoid {
  constructor(scene, world, id) {
    this.id = id;
    this.scene = scene;
    this.world = world;
    this.spec = SPECS[id];
    this.root = new THREE.Group();
    this.root.name = id;
    scene.add(this.root);

    // 다른 모듈이 읽는 로봇별 값
    this.kind = 'humanoid';
    this.kcc = this.spec.kcc;
    this.vmax = this.spec.vmax;
    this.teleSpeed = { vx: 1.0, vxBack: 0.5, vy: 0.35, wz: 1.0, boost: 1.6 };
    this.standDelay = 2800;
    this.viewH = this.spec.height * 0.62;
    this.canClimb = false;
    this.client = 'LocoClient';
    this.moveLabel = 'SetVelocity';
    this.recoverName = this.spec.fsmNames[this.spec.fsm.lie];
    // 버튼 [화면 문구, 작은 글씨(SDK 이름과 번호), api_id, param]. common 은 모든 로봇이 같은 순서
    const F = this.spec.fsm, fsm = (label, id) => [label, `${this.spec.fsmNames[id]} ${id}`, ID.SetFsmId, { data: id }];
    this.buttons = {
      common: [fsm('기립', F.stand), fsm('밸런싱', F.start), fsm(this.spec.lies ? '눕기' : '쪼그림', F.squat),
        this.spec.lies ? ['앉기', '지원 안 함'] : fsm('앉기', 3), ['인사', 'WaveHand 0', ID.SetTaskId, { data: 0 }],
        fsm('넘어짐 복구', F.lie), ['정지', 'StopMove', ID.SetVelocity, { velocity: [0, 0, 0], duration: 1 }], fsm('힘 풀기', 1)],
      ownTitle: '휴머노이드 전용',
      own: [...this.spec.own, ...OWN_BUTTONS, ...(this.allows(7104) ? HEIGHT_BUTTONS : [])],
    };
    this.downLabel = this.spec.lies ? ['눕기', 'LieDown'] : ['쪼그림', 'Squat'];
    this.speedModes = SPEED_MODE.map((v, i) => [i, `SpeedMode ${i}`]);

    this.pos = V(); this.yaw = 0; this.roll = 0; this.pitch = 0;
    this.quat = new THREE.Quaternion();
    this.velWorld = V(); this.velWorldPrev = V(); this.accBody = V(0, 0, G); this.gyro = V();
    this.eulerCur = { r: 0, p: 0, y: 0 };
    this.lookAt = { p: 0, y: 0 };
    this.time = 0;
    this.soc = 100; this.charging = false;
    this.autoRecovery = true;
    this.speedLevel = 1;
    this.motionMode = 'normal';
    this.balanceMode = 0;
    this.swingHeight = this.spec.raise;
    this.standLevel = 1;           // 1 = HighStand, 0 = LowStand
    this.standK = 1;
    this.armSdk = null; this.armSdkOn = !this.spec.armSdkApi;
    this.listeners = new Set();
    this.groundRef = 0; this.vz = 0; this.drop = 0;
    this.care = null; this.blocked = false; this.climb = null;
  }

  allows(api) { return this.spec.apis ? this.spec.apis.includes(api) : this.spec.armSdkApi || ![7007, 7008, 7109].includes(api); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(ev) { for (const fn of this.listeners) fn(ev); }
  get phys() { const p = this.world.physics; return p && p.robot ? p : null; }
  get standing() { return this.ctrl === 'loco' && !this.post; }
  get fallen() { return this.ctrl === 'fallen'; }
  get lying() { return this.ctrl === 'lying'; }
  /** 자세 전환 또는 손동작 중이면 참 */
  get anim() { return this.post || (this.lying && this.lie.rec) || (this.gesture && this.gesture.busy) || null; }

  // ------------------------------------------------------------ 모델
  async load() {
    const [spec, gltf] = await Promise.all([
      fetch(`assets/${this.id}.json`).then((r) => r.json()),
      new GLTFLoader().loadAsync(`assets/${this.id}.glb`),
    ]);
    const geo = {};
    gltf.scene.traverse((o) => { if (o.isMesh) geo[o.name] = o.geometry; });
    const mat = {
      white: new THREE.MeshStandardMaterial({ color: 0xdfe2e5, metalness: 0.15, roughness: 0.38 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x1b1c1f, metalness: 0.35, roughness: 0.42 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x17181a, metalness: 0, roughness: 0.85 }),
    };
    this.mass = spec.mass;
    this.link = { [spec.root]: new THREE.Group() };
    const jointOf = {}, byChild = {};
    for (const j of spec.joints) byChild[j.child] = j;
    const get = (n) => (this.link[n] ||= new THREE.Group());
    const order = (this.spec.joints || SDK_JOINTS).filter((n) => spec.joints.some((j) => j.axis && j.name === `${n}_joint`));
    this.drive = []; // {g, q0, axis, i}
    for (const j of spec.joints) {
      const g = get(j.child);
      const o = originMatrix(j);
      o.decompose(g.position, g.quaternion, g.scale);
      get(j.parent).add(g);
      if (j.axis) {
        const n = j.name.replace('_joint', ''), i = order.indexOf(n);
        jointOf[n] = { ...j, i };
        this.drive.push({ g, q0: g.quaternion.clone(), axis: V(...j.axis), i });
      }
    }
    this.root.add(this.link[spec.root]);
    for (const [n, m] of Object.entries(spec.links)) {
      if (!geo[n]) continue;
      const foot = n.endsWith(this.spec.foot) && this.id !== 'pion-r';
      const me = new THREE.Mesh(toCreasedNormals(geo[n], 0.7), foot ? mat.rubber : mat[m.mat] || mat.white);
      me.castShadow = me.receiveShadow = true;
      this.link[n].add(me);
    }
    this.n = order.length; // pion 29, pion-r 26, pitron 31
    this.lim = order.map((n) => jointOf[n].lim);
    this.J = Object.fromEntries(order.map((n, i) => [n, i]));
    this.com = Object.entries(spec.links).filter(([, l]) => l.com && l.mass > 0).map(([n, l]) => ({ g: this.link[n], c: V(...l.com), m: l.mass }));
    // 넘어짐/복구 때 지면에 닿는 점: 링크 경계 상자의 꼭짓점
    this.hullPts = [];
    for (const [n, g] of Object.entries(geo)) {
      g.computeBoundingBox();
      const b = g.boundingBox;
      if (this.link[n]) for (let k = 0; k < 8; k++) this.hullPts.push({ arm: /shoulder|elbow|wrist|hand/.test(n), g: this.link[n], p: V(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).multiplyScalar(0.92) });
    }

    // 다리: 골반 -> 발 링크 사슬과 발바닥 중심
    this.legs = ['left', 'right'].map((side) => {
      const chain = [];
      for (let n = `${side}_${this.spec.foot}`; n !== spec.root; n = byChild[n].parent) chain.unshift(byChild[n]);
      const leg = new Leg(chain);
      const b = geo[`${side}_${this.spec.foot}`].boundingBox;
      leg.tool.makeTranslation((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.min.z);
      leg.idx = chain.map((j) => this.J[j.name.replace('_joint', '')]);
      leg.half = (b.max.x - b.min.x) / 2;
      return leg;
    });
    this.q = new Array(this.n).fill(0);
    this.qPrev = this.q.slice(); this.dq = this.q.slice(); this.tau = this.q.slice();
    this.qt = this.q.slice(); // 상체 목표
    this._measure();

    // 전방 카메라: 카메라 -Z = 링크 +X
    const c = CFG.cam, sc = this.spec.cam;
    this.camera = new THREE.PerspectiveCamera(1, c.width / c.height, c.near, c.far);
    this.camera.fov = (2 * Math.atan(Math.tan((c.hfov * Math.PI) / 360) / (c.width / c.height)) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.camera.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(0, -1, 0), V(0, 0, 1), V(-1, 0, 0)));
    const mount = new THREE.Group(), camLink = this.link[sc.link];
    mount.position.copy(camLink.position).add(V(sc.forward, 0, 0));
    mount.rotation.set(0, sc.tilt, 0);
    mount.add(this.camera);
    camLink.parent.add(mount);

    this.headlight = new THREE.SpotLight(0xfff4e0, 0, 28, 0.6, 0.5, 1.2);
    this.headlight.position.set(0.1, 0, 0);
    this.headlight.target.position.set(4, 0, -1.1);
    mount.add(this.headlight, this.headlight.target);
    this.reset();
  }

  /** 다리 길이, 기본 서기 높이, 쪼그린 자세의 균형 위치를 모델에서 계산 */
  _measure() {
    const L = this.legs[0], q0 = [0, 0, 0, 0, 0, 0];
    L.fk(q0);
    this.hipP = this.legs.map((l) => { l.fk(q0); return l.P[1].clone(); });
    const kneeQ = q0.slice(); kneeQ[3] = 0.14;
    L.fk(kneeQ);
    this.legMax = L.P[4].distanceTo(L.P[1]);                 // hip roll ~ 발목 최대 거리
    this.ankleP = this.legs.map((l) => { // 발바닥 중심 좌표계에서 본 발목
      const T = l.fk(q0); return l.P[4].clone().applyMatrix4(T.clone().invert());
    });
    const zero = L.fk(q0).elements;
    this.H = -zero[14] - (this.id === 'pitron' ? 0.03 : 0.022);      // 무릎을 살짝 굽힌 서기 높이 (골반 원점 ~ 발바닥)
    this.footX = zero[12];
    this.footY = Math.abs(zero[13]);
    // 무게중심이 발 중심 위에 오는 골반 앞뒤 위치
    this.balance = [0, 0.25, 0.5, 0.75, 1].map((c) => {
      let dx = 0;
      for (let it = 0; it < 6; it++) {
        const b = { x: 0, y: 0, z: this._heightOf(c), p: this._pitchOf(c) };
        const q = this.q.map(() => 0);
        this._armPose(c, q);
        this._setRoot(V(b.x, b.y, b.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, b.p, 0, 'ZYX')));
        this.legs.forEach((leg, i) => {
          const M = new THREE.Matrix4().makeRotationZ(this._toe(i, c)).setPosition(dx, (i ? -1 : 1) * this.footY, 0).premultiply(this._base.clone().invert());
          const ql = [-0.4, 0, 0, 0.8, -0.4, 0]; if (leg.idx[4] === 5) { ql[4] = 0; ql[5] = -0.4; }
          leg.ik(M, ql, 60);
          leg.idx.forEach((k, m) => { q[k] = ql[m]; });
        });
        this._pose(q);
        const m = V(); let sum = 0;
        for (const l of this.com) { m.addScaledVector(l.c.clone().applyMatrix4(l.g.matrixWorld), l.m); sum += l.m; }
        dx += (m.x / sum - dx) * 0.9;
        this._q0 = this._q0 || {}; this._q0[c] = q.slice();
      }
      return dx;
    });
  }

  _toe(i, c) { return (i ? -1 : 1) * (this.spec.toeOut || 0) * c; }
  _heightOf(c) { return this.H * lerp(1, this.spec.crouch, c); }
  _pitchOf(c) { return 0.42 * c; }
  _balanceOf(c) { const x = clamp(c, 0, 1) * 4, i = Math.min(3, Math.floor(x)); return lerp(this.balance[i], this.balance[i + 1], x - i); }

  _armPose(c, q) {
    const J = this.J;
    for (const [s, k] of [['left', 1], ['right', -1]]) {
      q[J[`${s}_shoulder_pitch`]] = lerp(0.22, -0.75, c);
      q[J[`${s}_shoulder_roll`]] = k * lerp(0.17, 0.2, c);
      q[J[`${s}_shoulder_yaw`]] = 0;
      q[J[`${s}_elbow`]] = lerp(1.08, 0.75, c);
      q[J[`${s}_wrist_roll`]] = k * 0.1;
      if (`${s}_wrist_yaw` in J) { q[J[`${s}_wrist_pitch`]] = 0; q[J[`${s}_wrist_yaw`]] = 0; }
    }
    q[J.waist_yaw] = 0; q[J.waist_roll] = 0;
    if ('waist_pitch' in J) q[J.waist_pitch] = 0.3 * c;
    if ('head_pitch' in J) { q[J.head_pitch] = (this.spec.headPitch || 0) - 0.4 * c; q[J.head_yaw] = 0; }
  }

  /** 골반 자세 (행렬 갱신) */
  _setRoot(p, quat) { (this._base ||= new THREE.Matrix4()).compose(p, quat, V(1, 1, 1)); this.root.position.copy(p); this.root.quaternion.copy(quat); }
  _pose(q) {
    const r = this._qr ||= new THREE.Quaternion();
    for (const d of this.drive) d.g.quaternion.copy(d.q0).multiply(r.setFromAxisAngle(d.axis, q[d.i]));
    this.root.updateMatrixWorld(true);
  }

  setHeadlight(on) { if (this.headlight) this.headlight.intensity = on ? 40 : 0; }

  /** 시나리오 시작 자세: 쪼그려 앉음 (pion-r 은 누워 있음) */
  reset() {
    this._clearFall();
    this.ctrl = 'joint';
    this.mode = MODE.LIE_DOWN; // 앉음 = 아직 서지 않음
    this.fsm = 1;
    this.c = 1; this.post = null; this.gesture = null; this.fall = null;
    this.cmdv = { vx: 0, vy: 0, wz: 0, until: -1 };
    this.vel = { vx: 0, vy: 0, wz: 0 };
    this.lookAt = { p: 0, y: 0 }; this.eulerCur = { r: 0, p: 0, y: 0 };
    this.roll = this.pitch = 0;
    this.walk = 0;           // 보행 동작 크기 0~1
    this.gaitType = GAIT.IDLE; this.progress = 0; this.contact = [1, 1];
    this.phase = 0; this.active = false;
    this.standLevel = this.standK = 1; this.balanceMode = 0; this.speedLevel = 1;
    this.q = this._q0[1].slice();
    this.off = { x: 0, y: 0, z: 0, r: 0, p: 0, y2: 0 };
    this._plant();
    this._solve(1);
    if (this.spec.lies) this._layDown();
    this.qPrev = this.q.slice();
  }

  /** 두 발을 몸 아래 기본 자리에 놓음 */
  _plant() {
    this.feet = [0, 1].map((i) => {
      const f = { a: V(), yaw: this.yaw, sp: 0, sr: 0, r: 0, sw: false, from: null, to: V(), toYaw: this.yaw };
      this._nominal(i, this.pos.x, this.pos.y, this.yaw, 0, f.a);
      this._ground(f, this.groundRef);
      return f;
    });
  }

  // ------------------------------------------------------------ 명령
  /** 공통 이름(StandUp, Move ...) -> 이 로봇의 SDK 요청 {api_id, param}. LocoClient 에 없는 것은 null (시뮬 내부 동작) */
  toCmd(name, p = {}) {
    const F = this.spec.fsm;
    switch (name) {
      case 'Move': return { api_id: ID.SetVelocity, param: { velocity: [p.x || 0, p.y || 0, p.z || 0], duration: 1 } };
      case 'StopMove': return { api_id: ID.SetVelocity, param: { velocity: [0, 0, 0], duration: 1 } };
      case 'StandUp': return { api_id: ID.SetFsmId, param: { data: this.fallen || this.lying ? F.lie : F.stand } };
      case 'BalanceStand': return { api_id: ID.SetFsmId, param: { data: F.start } };
      case 'RecoveryStand': return { api_id: ID.SetFsmId, param: { data: this.fallen || this.lying ? F.lie : F.stand } };
      case 'StandDown': return { api_id: ID.SetFsmId, param: { data: F.squat } };
      case 'Damp': return { api_id: ID.SetFsmId, param: { data: 1 } };
      case 'Sit': return { api_id: ID.SetFsmId, param: { data: this.spec.lies ? F.squat : 3 } };
      case 'Hello': return { api_id: ID.SetTaskId, param: { data: 0 } };
      case 'SpeedLevel': return { api_id: ID.SetSpeedMode, param: { data: clamp((+p.data || 0) + 1, 0, 3) } };
      default: return null;
    }
  }

  /** 기립 순서 1 -> 4 -> 501|703|811 의 FSM 번호와 다음 단계까지 기다릴 시간. fsm: 지금 상태.
   *  1(Damp)은 힘을 푸는 명령이라 이미 서 있거나 상태를 모르면 보내지 않는다 (보내면 쓰러짐) */
  standSequence(fsm, lying = false) {
    const F = this.spec.fsm, seq = [[F.stand, this.standDelay], [F.start, 0]];
    if (this.spec.loco.includes(fsm)) return [];
    if (this.spec.lies && (lying || fsm === F.squat)) return [[F.stand, 3000], [F.lie, 5200], [F.start, 0]]; // 누워 있음: C++ SDK 의 GetUp() 처럼 4 -> 701
    if (this.spec.lies && fsm === F.lie) return seq.slice(1);
    if (this.spec.lies && fsm < 2) return [[1, 600], [F.stand, 0]]; // 매달려 있는지 누워 있는지 알 수 없어 여기까지만
    if (fsm === F.stand) return seq.slice(1);
    return [0, 1, 2, 3].includes(fsm) ? [[1, 600], ...seq] : seq;
  }

  /** SDK 에 대응하는 요청이 없는 동작: 시선 돌리기(Euler), 자동 복구 설정 */
  local(name, p = {}) {
    if (name === 'Euler') this.lookAt = { p: clamp(+p.y || 0, -0.5, 0.5), y: clamp(+p.z || 0, -0.9, 0.9) };
    else if (name === 'AutoRecoverySet') this.autoRecovery = !!p.data;
  }

  act(name, p = {}, source = 'auto') {
    const c = this.toCmd(name, p);
    if (!c) { this.local(name, p); return { code: 0 }; }
    return this.sport(c.api_id, c.param, source);
  }

  /** LocoClient 요청 처리. 반환 {code, data} 는 브리지 RPC 응답으로 그대로 전달 */
  sport(apiId, param = {}, source = 'local') {
    const name = LOCO_API[apiId];
    if (!name || !this.allows(+apiId)) return { code: ERR_NOT_IMPL };
    let code = 0, data, label = name;
    const v = param.data;
    switch (name) {
      case 'GetFsmId': data = { data: this.fsm }; break;
      case 'GetFsmMode': data = { data: this.contact[0] || this.contact[1] ? 0 : 1 }; break;
      case 'GetBalanceMode': data = { data: this.balanceMode }; break;
      case 'GetSwingHeight': data = { data: this.swingHeight }; break;
      case 'GetStandHeight': data = { data: this.pos.z - this.groundRef }; break;
      case 'GetArmSdkStatus': data = { data: this.armSdkOn }; break;
      case 'GetAvailableFsmIds': data = { ids: Object.keys(this.spec.fsmNames).map(Number), names: Object.values(this.spec.fsmNames) }; break;
      case 'SetFsmId':
        label = `SetFsmId ${this.spec.fsmNames[v] || ''}`.trim();
        code = this._setFsm(+v);
        break;
      case 'SetVelocity': {
        const [x, y, z] = param.velocity || [];
        if (this.ctrl === 'loco') this.cmdv = { vx: +x || 0, vy: +y || 0, wz: +z || 0, until: this.time + (param.duration === undefined ? 1 : +param.duration) };
        else if (!x && !y && !z) this.cmdv = { vx: 0, vy: 0, wz: 0, until: -1 };
        break;
      }
      case 'SetBalanceMode': this.balanceMode = +v ? 1 : 0; break;
      case 'SetSwingHeight': this.swingHeight = clamp(+v || 0, 0.03, 0.15); break;
      case 'SetStandHeight': { // 0 = 최저, UINT32_MAX = 최고, 그 사이는 골반 높이 [m] 로 해석 (실기 단위 확인 필요)
        const h = +v || 0;
        this.standLevel = h > 100 ? 1 : h <= 0 ? 0 : clamp((h / this.H - 0.86) / 0.14, 0, 1);
        break;
      }
      case 'SetTaskId': code = this._setTask(+v); break;
      case 'SetSpeedMode': this.speedLevel = clamp(Math.round(+v || 0), 0, 3); break;
      case 'SetArmSdkStatus': this.armSdkOn = !!v; if (!v) this.armSdk = null; break;
      default: code = ERR_NOT_IMPL;
    }
    if (name !== 'SetVelocity' && !name.startsWith('Get')) this._emit({ type: 'sport', api: label, apiId, param, source, code });
    return data === undefined ? { code } : { code, data };
  }

  _setFsm(id) {
    if (!(id in this.spec.fsmNames)) return ERR_FSM;
    const F = this.spec.fsm;
    if (this.ctrl === 'fallen') {
      if (id === F.lie || id === F.stand) this._requestRecovery();
      if (id === 0 || id === 1) { this.fall.hold = true; this.fsm = id; }
      return 0;
    }
    if (this.lying) return this._setFsmLying(id);
    const up = this.c < 0.5 && !(this.post && this.post.to > 0.5);
    if (id === 706) id = up ? 2 : 4;
    if (id === F.lie && id > 4) id = 4; // 이미 서 있으면 그대로
    if (this.spec.lies && id === F.squat) { this.fsm = id; this._posture(1, MODE.LIE_DOWN); if (this.post) this.post.lie = true; else this._layDown(1.6); return 0; }
    switch (id) {
      case 0: case 1:
        this.fsm = id;
        if (this.c < 0.6 || this.ctrl === 'loco') this._collapse();
        else { this.post = null; this.mode = MODE.DAMPING; this.ctrl = 'joint'; }
        break;
      case 2: case 3:
        this.fsm = id;
        this._posture(1, id === 3 ? MODE.SIT : MODE.LIE_DOWN);
        break;
      case 4:
        if (this.ctrl === 'loco') { this.vel = { vx: 0, vy: 0, wz: 0 }; if (!this.active) { this.ctrl = 'joint'; this.mode = MODE.JOINT_LOCK; this.fsm = 4; } break; }
        this.fsm = 4;
        this._posture(0, MODE.JOINT_LOCK);
        break;
      default: // Start
        if (this.c > 0.05 && !(this.post && this.post.to === 0)) return 0; // 앉은 상태에서는 먼저 일어서야 함
        this.fsm = id;
        if (this.post) this.post.start = id; else { this._enterLoco(); this.fsm = id; }
    }
    return 0;
  }

  // ------------------------------------------------------------ 눕기 / 일어나기 (pion-r)
  /** 누운 상태에서 받은 FSM: 701 만 일어남. 4 는 누운 채 관절만 고정 (SDK 의 GetUp() 도 4 를 보내고 3초 뒤 701 을 보냄) */
  _setFsmLying(id) {
    const L = this.lie, F = this.spec.fsm;
    if (id === F.lie) { this.fsm = id; if (!L.up) this._getUp(); return 0; }
    if (id === F.start) { if (L.up) L.start = id; return 0; }
    if (L.up) return 0;
    this.fsm = id;
    this.mode = id === F.stand ? MODE.RECOVERY_STAND : id < 2 ? MODE.DAMPING : MODE.LIE_DOWN;
    return 0;
  }

  /** 누운 자세들. d 만큼 뒤로 물러나 앉았다가 등을 댐. {mid, flat}: 관절각 */
  _lieKeys() {
    const J = this.J, mid = this._q0[1].slice(), flat = this._q0[0].slice();
    const set = (q, hip, knee, ankle, sh, el) => { for (const l of ['left', 'right']) { q[J[`${l}_hip_pitch`]] = hip; q[J[`${l}_knee`]] = knee; q[J[`${l}_ankle_pitch`]] = ankle; q[J[`${l}_shoulder_pitch`]] = sh; q[J[`${l}_elbow`]] = el; } };
    set(mid, -1.5, 1.5, -0.1, 0.75, 1.2);
    set(flat, -0.06, 0.12, 0.2, 0.1, 1.0);
    for (const q of [mid, flat]) this.lim.forEach((l, i) => { q[i] = clamp(q[i], l[0], l[1]); });
    return { mid, flat };
  }

  /** 쪼그린 자세에서 뒤로 앉아 눕는다. dur 이 없으면 바로 누운 자세로 둔다 */
  _layDown(dur = 0) {
    const at = { x: this.pos.x, y: this.pos.y }, g = this.groundRef, yaw = this.yaw, d = V(Math.cos(yaw), Math.sin(yaw), 0), { mid, flat } = this._lieKeys();
    const e = (p) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p, yaw, 'ZYX')), p0 = V(at.x, at.y, g).addScaledVector(d, -this._balanceOf(1));
    const end = { t: dur * 2, p: p0.clone().addScaledVector(d, -0.32), r: e(-Math.PI / 2), q: flat };
    this.lie = { at, g, yaw, up: false, start: false, rec: null };
    this.ctrl = 'lying'; this.c = 1; this.post = null; this.gesture = null; this.active = false;
    this.mode = MODE.LIE_DOWN; this.fsm = this.spec.fsm.squat;
    this.contact = [0, 0]; this.vel = { vx: 0, vy: 0, wz: 0 }; this.velWorld.set(0, 0, 0);
    if (dur) {
      this.lie.rec = { t: 0, g, keys: [{ t: 0, p: this.root.position.clone(), r: this.root.quaternion.clone(), q: this.q.slice() },
        { t: dur, p: p0.clone().addScaledVector(d, -0.3), r: e(-0.45), q: mid }, end] };
      return;
    }
    this._playRec(0, { t: 0, g, keys: [end, { ...end, t: 1 }] });
  }

  _getUp() {
    const L = this.lie, { mid } = this._lieKeys(), d = V(Math.cos(L.yaw), Math.sin(L.yaw), 0), p0 = V(L.at.x, L.at.y, L.g).addScaledVector(d, -this._balanceOf(1));
    const e = (p) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p, L.yaw, 'ZYX'));
    L.up = true;
    L.rec = { t: 0, g: L.g, keys: [{ t: 0, p: this.root.position.clone(), r: this.root.quaternion.clone(), q: this.q.slice() },
      { t: 1.3, p: p0.clone().addScaledVector(d, -0.3), r: e(-0.35), q: mid }, { t: 2.6, p: p0, r: e(this._pitchOf(1)), q: this._q0[1].slice() }] };
    this.mode = MODE.RECOVERY_STAND;
  }

  _updateLying(dt) {
    const L = this.lie;
    this.contact = [0, 0];
    this.groundRef = L.g;
    if (!L.rec || !this._playRec(dt, L.rec)) return;
    L.rec = null;
    if (!L.up) return;
    this.pos.set(L.at.x, L.at.y, 0);
    this.yaw = L.yaw; this.roll = this.pitch = 0;
    this.ctrl = 'joint'; this.c = 1;
    this._plant();
    this._posture(0, MODE.JOINT_LOCK, 1.6);
    this.post.start = L.start;
  }

  /** 핵심 자세들을 이어 재생. 매 순간 몸의 가장 낮은 점이 지면에 닿게 함. 끝나면 true */
  _playRec(dt, r) {
    r.t += dt;
    const k = r.t < r.keys[1].t || r.keys.length < 3 ? 0 : 1, A = r.keys[k], B = r.keys[k + 1], s = smooth((r.t - A.t) / (B.t - A.t));
    this.q = A.q.map((v, i) => lerp(v, B.q[i], s));
    const p = A.p.clone().lerp(B.p, s), quat = A.r.clone().slerp(B.r, s);
    this._setRoot(p, quat); this._pose(this.q);
    const z0 = p.z; p.z -= this._lowest(r.g);
    if (k === 0 && r.t > 0) p.z = lerp(Math.max(z0, p.z), p.z, smooth(s * 3)); // 시작 순간 높이가 튀지 않게
    this._setRoot(p, quat);
    this.root.updateMatrixWorld(true);
    this.pos.z = p.z;
    if (this.fallen) { this.pos.x = p.x; this.pos.y = p.y; }
    const e = new THREE.Euler().setFromQuaternion(quat, 'ZYX');
    this.roll = e.x; this.pitch = e.y;
    if (this.fallen) this.yaw = e.z;
    return r.t >= r.keys[r.keys.length - 1].t;
  }

  _setTask(t) {
    if (![0, 1, 2, 3].includes(t)) return ERR_TASK;
    if (this.ctrl === 'fallen' || this.c > 0.5) return 0;
    if (t === 3) { if (this.gesture && this.gesture.kind === 'shake') this.gesture = { kind: 'end', t: 0, dur: 0.7, busy: true }; return 0; }
    this.gesture = t === 2 ? { kind: 'shake', t: 0, dur: Infinity, busy: true } : { kind: 'wave', t: 0, dur: 3.4, busy: true, turn: t === 1, yaw0: this.yaw };
    return 0;
  }

  /** rt/arm_sdk: 상체 관절 목표 (SDK 순서 배열)와 가중치 0~1 */
  applyArmSdk(q, weight) {
    const fsmOk = !this.spec.armSdkApi || [4, 703].includes(this.fsm);
    if (!this.armSdkOn || !fsmOk || this.ctrl === 'fallen' || this.lying) return;
    this.armSdk = { q, w: clamp(weight, 0, 1), t: this.time };
  }

  applyLowCmd() { /* 전신 저수준 제어(rt/lowcmd)는 균형 동역학이 없어 휴머노이드에서는 지원하지 않음 */ }
  setMotionMode(name) { this.motionMode = name || 'normal'; }

  push(vx, vy) {
    const v = Math.hypot(vx, vy);
    if (this.ctrl === 'fallen' || this.lying || v < 1e-3) return 'ignored';
    if (this.phys && (v >= PUSH_FALL || (this.ctrl !== 'loco' && v >= 0.8 && this.c < 0.5))) {
      const k = clamp(v * 1.1, 1.2, 3) / v;
      this._startFall(V(this.velWorld.x + vx * 0.5, this.velWorld.y + vy * 0.5, 0.1), { x: -vy * k, y: vx * k, z: 0 });
      return 'fall';
    }
    if (this.ctrl === 'loco') {
      const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
      this.vel.vx += vx * c + vy * s;
      this.vel.vy += -vx * s + vy * c;
      return 'stagger';
    }
    return 'ignored';
  }

  // ------------------------------------------------------------ 자세 전환
  _posture(to, endMode, dur = 2.0) {
    if (this.ctrl === 'loco') this._settleFeet();
    this.ctrl = 'joint';
    this.gesture = null;
    this.vel = { vx: 0, vy: 0, wz: 0 };
    this.cmdv = { vx: 0, vy: 0, wz: 0, until: -1 };
    if (Math.abs(this.c - to) < 1e-3) { this.mode = endMode; this.post = null; return; }
    this.post = { from: this.c, to, t: 0, dur: dur * Math.max(0.4, Math.abs(this.c - to)), endMode, start: false };
    this.mode = to < 0.5 ? MODE.RECOVERY_STAND : this.mode;
  }

  _settleFeet() { for (const f of this.feet) { f.sw = false; f.r = 0; this._ground(f, this.groundRef); } this.active = false; this.contact = [1, 1]; }

  _enterLoco() {
    this.post = null;
    this.ctrl = 'loco';
    this.mode = MODE.BALANCE_STAND;
    this.c = 0;
  }

  /** 관절 힘이 빠짐: 무릎이 접히며 주저앉다가 쓰러짐 */
  _collapse() {
    if (!this.phys) { this._posture(1, MODE.DAMPING, 0.8); return; }
    if (this.ctrl === 'loco') this._settleFeet();
    this.ctrl = 'joint'; this.gesture = null;
    this.mode = MODE.DAMPING;
    this.post = { from: this.c, to: 0.75, t: 0, dur: 0.5, endMode: MODE.DAMPING, collapse: true };
  }

  // ------------------------------------------------------------ 넘어짐 / 복구
  _startFall(lin, ang, hold = false) {
    const ph = this.phys;
    if (!ph || this.fall) return;
    const h = Math.max(0.25, this.pos.z - this.groundRef), up = this.spec.height - this.H;
    ph.startFall(this.root.position, this.root.quaternion, lin, ang, {
      mass: this.mass,
      boxes: [{ h: [0.1, 0.17, up / 2], c: [0, 0, up / 2] }, { h: [0.08, 0.13, (h - 0.03) / 2], c: [0.02, 0, -(h - 0.03) / 2] }],
    });
    this.fall = { t: 0, still: 0, settled: false, rec: null, recoverReq: false, hold };
    this.ctrl = 'fallen'; this.post = null; this.gesture = null; this.active = false;
    this.cmdv = { vx: 0, vy: 0, wz: 0, until: -1 };
    this.vel = { vx: 0, vy: 0, wz: 0 };
    this.lookAt = { p: 0, y: 0 };
    this.mode = MODE.DAMPING; this.gaitType = GAIT.IDLE; this.progress = 0; this.walk = 0;
    this._emit({ type: 'fall', state: 'start' });
  }

  _requestRecovery() {
    const f = this.fall;
    if (!f || f.rec) return;
    if (f.settled) this._beginRecovery(); else f.recoverReq = true;
  }

  _beginRecovery() {
    const f = this.fall, W = this.world;
    const up = V(0, 0, 1).applyQuaternion(this.root.quaternion), front = V(1, 0, 0).applyQuaternion(this.root.quaternion);
    const prone = front.z < 0; // 엎드림: 머리 쪽을 보고 일어남. 누움: 발 쪽을 보고 일어남
    const s = prone ? 1 : -1, yaw = Math.hypot(up.x, up.y) > 0.2 ? Math.atan2(up.y * s, up.x * s) : this.yaw;
    const at = this.phys.findFree(this.pos.x, this.pos.y, (x, y) => W.groundHeight(x, y));
    const g = W.groundHeight(at.x, at.y), d = V(Math.cos(yaw), Math.sin(yaw), 0);
    const J = this.J, mid = this._q0[1].slice(), end = this._q0[1].slice();
    const setLeg = (hip, knee, ankle) => { for (const l of ['left', 'right']) { mid[J[`${l}_hip_pitch`]] = hip; mid[J[`${l}_knee`]] = knee; mid[J[`${l}_ankle_pitch`]] = ankle; } };
    const setArm = (sh, el) => { for (const l of ['left', 'right']) { mid[J[`${l}_shoulder_pitch`]] = sh; mid[J[`${l}_elbow`]] = el; } };
    if (prone) { setLeg(-1.75, 1.95, -0.2); setArm(-1.35, 1.45); } else { setLeg(-1.35, 1.35, -0.1); setArm(0.75, 1.4); }
    this.lim.forEach((l, i) => { mid[i] = clamp(mid[i], l[0], l[1]); });
    const e = (p) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p, yaw, 'ZYX'));
    const pEnd = V(at.x, at.y, g).addScaledVector(d, -this._balanceOf(1));
    f.rec = {
      t: 0, yaw, at, g, end,
      keys: [
        { t: 0, p: this.root.position.clone(), r: this.root.quaternion.clone(), q: this.q.slice() },
        { t: 1.3, p: pEnd.clone().addScaledVector(d, prone ? -0.28 : -0.34), r: e(prone ? 1.2 : -0.3), q: mid },
        { t: 2.7, p: pEnd, r: e(this._pitchOf(1)), q: end },
      ],
    };
    this.mode = MODE.RECOVERY_STAND;
    this.fsm = this.spec.fsm.lie;
    this.phys.endFall();
    this._emit({ type: 'fall', state: 'recover' });
  }

  /** 현재 관절/자세에서 가장 낮은 점의 월드 높이 - 지면 */
  _lowest(g, arms = true) {
    let m = Infinity; const v = this._lv ||= V();
    for (const h of this.hullPts) if (arms || !h.arm) m = Math.min(m, v.copy(h.p).applyMatrix4(h.g.matrixWorld).z);
    return m - g;
  }

  _updateFallen(dt) {
    const f = this.fall, ph = this.phys;
    f.t += dt;
    this.contact = [0, 0];
    if (f.rec) {
      const r = f.rec;
      if (this._playRec(dt, r)) {
        this.fall = null;
        this.pos.set(r.at.x, r.at.y, 0);
        this.yaw = r.yaw; this.roll = this.pitch = 0;
        this.groundRef = r.g;
        if (ph) ph.placeRobot(this.pos.x, this.pos.y, r.g);
        this.ctrl = 'joint'; this.c = 1;
        this._plant();
        this._posture(0, MODE.JOINT_LOCK, 1.6);
        this.post.start = this.spec.fsm.start;
        this._emit({ type: 'fall', state: 'recovered' });
      }
      return;
    }
    const fp = ph && ph.fallenPose();
    if (!fp) return;
    // 팔은 앞으로 뻗다가 엎드리면 머리 위로, 누우면 몸 옆으로. 다리는 힘이 빠져 살짝 굽음
    const k = 1 - Math.exp(-dt * 6), J = this.J, tgt = this.q.slice();
    const front = V(1, 0, 0).applyQuaternion(fp.quat).z; // -1 엎드림 ~ 1 누움
    for (const [s, m] of [['left', 1], ['right', -1]]) {
      tgt[J[`${s}_shoulder_pitch`]] = front < -0.6 ? -2.5 : front > 0.6 ? 0.1 : -0.9; tgt[J[`${s}_shoulder_roll`]] = m * 0.45; tgt[J[`${s}_elbow`]] = front < -0.6 ? 1.2 : 0.9;
      if (fp.speed < 0.8) { tgt[J[`${s}_hip_pitch`]] = -0.12; tgt[J[`${s}_knee`]] = 0.25; tgt[J[`${s}_ankle_pitch`]] = 0.2; }
    }
    for (let i = 0; i < this.n; i++) this.q[i] += (tgt[i] - this.q[i]) * k;
    this._setRoot(fp.pos, fp.quat); this._pose(this.q);
    this.groundRef = this.world.groundHeight(fp.pos.x, fp.pos.y);
    const low = this._lowest(this.groundRef, false);
    if (low < 0 && low > -0.4) { fp.pos.z -= low; this._setRoot(fp.pos, fp.quat); }
    this.pos.copy(fp.pos);
    this._eulerFrom(fp.quat);
    if (fp.speed < 0.06 && fp.spin < 0.12) f.still += dt; else f.still = 0;
    if (!f.settled && f.still > 0.5) { f.settled = true; this._emit({ type: 'fall', state: 'settled' }); }
    if (f.settled && (f.recoverReq || (this.autoRecovery && !f.hold && f.still > 1.5))) this._beginRecovery();
  }

  _eulerFrom(quat) {
    const e = new THREE.Euler().setFromQuaternion(quat, 'ZYX');
    this.roll = e.x; this.pitch = e.y; this.yaw = e.z;
  }

  _clearFall() {
    if (!this.fall) return;
    if (this.phys) this.phys.endFall();
    this.fall = null;
    this.roll = this.pitch = 0;
  }

  // ------------------------------------------------------------ 발 디딤
  /** 몸 위치 (px, py, yaw) 에서 발 i 의 기본 자리. w: 보행 중이면 폭을 좁힘 */
  _nominal(i, px, py, yaw, w, out) {
    const x = 0, y = (i ? -1 : 1) * lerp(this.footY, Math.max(0.062, this.footY * 0.74), w);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return out.set(px + x * c - y * s, py + x * s + y * c, 0);
  }

  /** 발바닥 아래 높이와 기울기. 경사면이면 기울이고, 모서리/요철이면 가장 높은 곳에 평평하게 */
  _ground(f, ref) {
    const W = this.world, c = Math.cos(f.yaw), s = Math.sin(f.yaw), L = this.legs[0].half * 0.72, B = 0.03;
    const h = (u, v) => W.groundHeight(f.a.x + u * c - v * s, f.a.y + u * s + v * c);
    const m = h(0, 0), t = h(L, 0), b = h(-L, 0), l = h(0, B), r = h(0, -B);
    const near = (x) => Math.abs(x - m) < 0.35;
    const T = near(t) ? t : m, H = near(b) ? b : m;
    if (Math.abs(T + H - 2 * m) < 0.012 && Math.abs(T - H) < 0.8 * L) {
      f.sp = -Math.atan2(T - H, 2 * L); f.a.z = m;
    } else { f.sp = 0; f.a.z = Math.min(Math.max(m, T, H), ref + STEP_REACH + 0.05); }
    f.sr = Math.abs(l - r) < 0.03 ? Math.atan2(l - r, 2 * B) * 0.8 : 0;
    return f.a.z;
  }

  /** 디딤 위치: 진행 방향 앞뒤로 옮겨 보며 발바닥 전체가 고르게 닿는 자리를 고름 */
  _foothold(p, yaw, ref) {
    const W = this.world, x0 = p.x, y0 = p.y;
    if (!W.careAt(x0, y0, 0.5) && Math.abs(W.groundHeight(x0, y0) - ref) <= STEP_REACH) return p;
    const c = Math.cos(yaw), s = Math.sin(yaw), L = this.legs[0].half;
    let best = Infinity, bx = null, by = 0;
    for (const d of SHIFT) for (const e of this.care && this.care.label === '블록' ? [0, 0.05, -0.05] : [0]) {
      const x = x0 + c * d - s * e, y = y0 + s * d + c * e, h = W.groundHeight(x, y);
      if (Math.abs(h - ref) > STEP_REACH) continue;
      const hs = [-0.85, -0.45, 0.45, 0.85].map((k) => W.groundHeight(x + c * k * L, y + s * k * L) - h);
      const slope = (hs[3] - hs[0]) / (1.7 * L);
      let cost = Math.abs(d) * 0.6 + Math.abs(e);
      [-0.85, -0.45, 0.45, 0.85].forEach((k, i) => {
        const dev = hs[i] - clamp(slope, -0.35, 0.35) * k * L;
        if (dev > 0.015) cost += 0.25 + dev;                 // 앞/뒤가 턱에 걸림
        else if (dev < -0.03) cost += Math.abs(k) > 0.6 ? 0.06 : 0.22; // 허공에 뜸
      });
      if (cost < best) { best = cost; bx = x; by = y; }
    }
    if (bx !== null) return p.set(bx, by, 0);
    for (let k = 1; k <= 10; k++) { // 닿을 수 있는 곳까지 몸 쪽으로
      const x = lerp(x0, this.pos.x, k * 0.1), y = lerp(y0, this.pos.y, k * 0.1);
      if (Math.abs(W.groundHeight(x, y) - ref) <= STEP_REACH) return p.set(x, y, 0);
    }
    return p;
  }

  // ------------------------------------------------------------ 매 스텝
  update(dt) {
    if (!(dt > 1e-4)) return;
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.qPrev = this.q.slice();
    this.velWorldPrev.copy(this.velWorld);
    const p0 = this.root.position.clone(), q0 = this.root.quaternion.clone();
    if (this.ctrl === 'fallen') this._updateFallen(dt);
    else if (this.lying) this._updateLying(dt);
    else {
      if (this.ctrl === 'loco') this._updateLoco(dt); else this._updatePosture(dt);
      if (this.ctrl !== 'fallen') { this._upperBody(dt); this._solve(dt); }
    }
    for (let i = 0; i < this.n; i++) this.dq[i] = (this.q[i] - this.qPrev[i]) / dt;
    const jump = this.root.position.distanceTo(p0) > 1;
    this.velWorld.copy(this.root.position).sub(p0).divideScalar(jump ? Infinity : dt);
    const inv = q0.invert(), dqr = inv.multiply(this.root.quaternion), sg = dqr.w < 0 ? -2 : 2;
    this.gyro.set(sg * dqr.x, sg * dqr.y, sg * dqr.z).divideScalar(dt);
    const a = this.velWorld.clone().sub(this.velWorldPrev).divideScalar(dt); a.z += G;
    this.accBody.lerp(a.applyQuaternion(this.root.quaternion.clone().invert()), 0.2);
    const b = CFG.battery;
    if (this.charging) this.soc = Math.min(100, this.soc + b.charge * dt);
    else this.soc = Math.max(0, this.soc - (this.active ? b.drainWalk : this.c > 0.9 ? b.drainIdle * 0.3 : b.drainIdle) * dt);
  }

  _updatePosture(dt) {
    const P = this.post;
    this.walk = Math.max(0, this.walk - dt * 3);
    if (P) {
      P.t += dt;
      const s = clamp(P.t / P.dur, 0, 1);
      this.c = lerp(P.from, P.to, P.collapse ? s * s : smooth(s));
      this.progress = s;
      if (s >= 1) {
        this.post = null; this.progress = 0; this.mode = P.endMode;
        if (P.lie) { this._solve(dt); this._layDown(1.6); return; }
        if (P.collapse) {
          this._solve(dt);
          const c = Math.cos(this.yaw), sn = Math.sin(this.yaw);
          this._startFall(V(0.25 * c, 0.25 * sn, -0.5), { x: -1.3 * sn, y: 1.3 * c, z: 0 }, true);
          return;
        }
        if (P.start) { this._enterLoco(); this.fsm = P.start; }
        this._emit({ type: 'mode', mode: this.mode });
      }
    }
    for (const f of this.feet) this._ground(f, this.groundRef);
    this._terrain(dt);
  }

  /** 두 발 높이로 몸의 기준 지면 높이 갱신 */
  _terrain(dt) {
    const [a, b] = this.feet, lo = Math.min(this._stanceZ(a), this._stanceZ(b)), hi = Math.max(this._stanceZ(a), this._stanceZ(b));
    const t = Math.min((lo + hi) / 2, lo + 0.12);
    if (t < this.groundRef - 0.14) { // 내려섬
      this.vz -= G * dt;
      this.groundRef = Math.max(t, this.groundRef + Math.max(this.vz, -1.2) * dt);
    } else { this.vz = 0; this.groundRef += (t - this.groundRef) * (1 - Math.exp(-dt * 7)); }
  }
  _stanceZ(f) { return f.sw ? lerp(f.from.z, f.to.z, smooth(f.k || 0)) : f.a.z; }

  _updateLoco(dt) {
    const W = this.world, care = this.care = W.careAt(this.pos.x, this.pos.y, 0.4);
    const vm = Math.min(SPEED_MODE[this.speedLevel], VX_SIM_MAX);
    let vx = 0, vy = 0, wz = 0;
    if (this.time < this.cmdv.until) {
      vx = clamp(this.cmdv.vx, -0.8, vm); vy = clamp(this.cmdv.vy, -0.5, 0.5); wz = clamp(this.cmdv.wz, -1.6, 1.6);
      if (care) { vx = clamp(vx, -0.3, Math.min(care.vx, 0.55)); vy = clamp(vy, -0.2, 0.2); wz = clamp(wz, -0.8, 0.8); }
    }
    const g = this.gesture;
    if (g && g.kind === 'wave' && g.turn) wz = clamp(2 * wrapPi(g.yaw0 + Math.PI - this.yaw), -1.2, 1.2); // 돌아서며 손 흔들기
    const ramp = (cur, tgt, a) => cur + clamp(tgt - cur, -a * dt, a * dt);
    const v = this.vel;
    v.vx = ramp(v.vx, vx, 1.6); v.vy = ramp(v.vy, vy, 1.4); v.wz = ramp(v.wz, wz, 4);
    const spd = Math.hypot(v.vx, v.vy);
    const moving = spd > 0.02 || Math.abs(v.wz) > 0.05 || this.balanceMode === 1;
    if (moving) this.mode = MODE.LOCOMOTION;
    else if (!this.active && this.mode === MODE.LOCOMOTION) this.mode = MODE.BALANCE_STAND;

    // 몸통 이동 + 충돌
    this.yaw = wrapPi(this.yaw + v.wz * dt);
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw), ph = this.phys;
    const dx = (v.vx * c - v.vy * s) * dt, dy = (v.vx * s + v.vy * c) * dt;
    const res = ph ? ph.moveRobot(dx, dy, dt, (x, y) => Math.max(W.groundHeight(x, y), this.groundRef), { x: vx * c - vy * s, y: vx * s + vy * c })
      : (({ x, y, hit }) => ({ x, y, blocked: hit }))(W.resolveCircle(this.pos.x + dx, this.pos.y + dy, this.kcc.r + 0.03));
    this.blocked = res.blocked;
    if (res.blocked) {
      const ax = res.x - this.pos.x, ay = res.y - this.pos.y;
      v.vx = (ax * c + ay * s) / dt; v.vy = (-ax * s + ay * c) / dt;
    }
    this.pos.x = res.x; this.pos.y = res.y;

    // 낭떠러지: 몸 중심 아래가 디딘 발보다 많이 낮으면 고꾸라짐
    const stand = Math.max(...this.feet.map((f) => (f.sw ? -Infinity : f.a.z)));
    if (ph && W.groundHeight(this.pos.x, this.pos.y) < stand - CFG.fallDrop) {
      const k = spd > 0.05 ? 1 : 0, ux = k ? dx / (spd * dt) : c, uy = k ? dy / (spd * dt) : s, w = clamp(1.2 + spd, 1.2, 2.5);
      this._startFall(V(ux * Math.max(spd, 0.4), uy * Math.max(spd, 0.4), 0), { x: -uy * w, y: ux * w, z: 0 });
      return;
    }

    // 보행 위상. 빠를수록 걸음을 재게, 두 발 지지 구간을 짧게
    const T = this.T = this.spec.gaitT * clamp(1.12 - 0.22 * spd, 0.62, 1) * (care ? 1.12 : 1);
    const sw = this.sw = clamp(0.38 + 0.05 * spd, 0.38, 0.48);
    const stepL = (spd * T) / 2, k = this.stepK = clamp(stepL / 0.45, 0, 1.25) * (care ? 0.35 : 1) * (v.vx < -0.02 ? 0.3 : 1);
    this.walk += ((this.active ? 1 : 0) - this.walk) * (1 - Math.exp(-dt * 6));
    if (!this.active && moving) { this.active = true; this.phase = v.vy < -0.1 || v.wz < -0.1 ? 0.499 : 0.999; } // 도는 쪽 발부터
    const tmp = this._tmp ||= V();
    if (this.active) {
      const prev = this.phase;
      this.phase = (prev + dt / T) % 1;
      for (let i = 0; i < 2; i++) {
        const f = this.feet[i], o = i * 0.5, crossed = o === 0 ? this.phase < prev : prev < o && this.phase >= o;
        if (crossed) {
          if (!moving) { // 두 발이 제자리면 멈춤
            const ok = this.feet.every((g2, m) => { this._nominal(m, this.pos.x, this.pos.y, this.yaw, 0, tmp); return Math.hypot(tmp.x - g2.a.x, tmp.y - g2.a.y) < 0.03 + (care ? 0.2 : 0) && Math.abs(wrapPi(g2.yaw - this.yaw)) < 0.1; });
            if (ok) { this._settleFeet(); break; }
          }
          f.sw = true; f.k = 0; f.from = { x: f.a.x, y: f.a.y, z: f.a.z, yaw: f.yaw, r: f.r, sp: f.sp, sr: f.sr }; f.hold = false;
        }
        const p = (this.phase - o + 1) % 1;
        if (f.sw && p < sw) this._swing(f, i, p / sw, T, moving, care);
        else {
          if (f.sw) { f.sw = false; f.a.set(f.to.x, f.to.y, f.to.z); f.yaw = f.toYaw; }
          this._ground(f, this.groundRef);
          const u = (p - sw) / (1 - sw); // 0 착지 ~ 1 이륙
          f.r = u < 0.14 ? -0.2 * k * (1 - u / 0.14) : u > 0.62 ? 0.62 * k * smooth((u - 0.62) / 0.38) * (moving ? 1 : 0) : 0;
          this.contact[i] = 1;
        }
      }
    }
    if (!this.active) { this.contact = [1, 1]; for (const f of this.feet) { f.r *= Math.exp(-dt * 15); this._ground(f, this.groundRef); } }
    this.gaitType = this.active ? GAIT.TROT : GAIT.IDLE;
    this._terrain(dt);
  }

  _swing(f, i, u, T, moving, care) {
    const v = this.vel, tRem = (1 - u) * this.sw * T, tSt = (1 - this.sw) * T;
    const yawL = this.yaw + v.wz * (tRem + tSt * 0.5), c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const ahead = tRem + tSt * 0.5;
    const F = f.from;
    if (!f.hold) {
      this._nominal(i, this.pos.x + (v.vx * c - v.vy * s) * ahead, this.pos.y + (v.vx * s + v.vy * c) * ahead, yawL, moving ? this.walk * clamp(Math.abs(v.vx) * 2, 0, 1) : 0, f.to);
      this._foothold(f.to, yawL, this.groundRef);
      f.toYaw = yawL;
      const t = { a: f.to.clone(), yaw: yawL }; this._ground(t, this.groundRef);
      f.to.z = t.a.z; f.toSp = t.sp; f.toSr = t.sr;
      if (care && u > 0.5) f.hold = true; // 모서리 근처에서 목표가 튀지 않게
    }
    const e = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI), dz = f.to.z - F.z; // 양 끝에서 속도 0
    const raise = Math.max(care ? care.raise * 0.9 : 0, this.swingHeight * (0.75 + 0.4 * Math.min(1, this.stepK)));
    const ez = dz > 0 ? smooth(u * 1.7) : smooth((u - 0.35) / 0.65);
    f.a.x = lerp(F.x, f.to.x, e); f.a.y = lerp(F.y, f.to.y, e);
    let z = F.z + dz * ez + raise * Math.sin(Math.PI * u) ** 1.3;
    if (care) { // 지나가는 길에 턱이 있으면 넘어가도록 먼저 듦
      let top = -Infinity; const L = this.legs[0].half;
      for (let k = 0; k <= 8; k++) {
        const x = lerp(F.x, f.to.x, k / 8), y = lerp(F.y, f.to.y, k / 8);
        top = Math.max(top, this.world.groundHeight(x + c * L, y + s * L), this.world.groundHeight(x - c * L * 0.8, y - s * L * 0.8));
      }
      const need = Math.min(top, this.groundRef + STEP_REACH + 0.05) + 0.035;
      if (need > Math.max(F.z, f.to.z)) z = Math.max(z, Math.min(lerp(F.z, need, smooth(u / 0.28)), lerp(f.to.z, need, smooth((1 - u) / 0.28))));
    }
    f.a.z = z; f.k = u;
    f.yaw = F.yaw + wrapPi(f.toYaw - F.yaw) * smooth(u);
    f.sp = lerp(F.sp, f.toSp, smooth(u)); f.sr = lerp(F.sr, f.toSr, smooth(u));
    f.r = u < 0.6 ? F.r * (1 - smooth(u / 0.6)) : -0.2 * this.stepK * smooth((u - 0.6) / 0.4);
    this.contact[i] = 0;
  }

  // ------------------------------------------------------------ 상체와 IK
  _upperBody(dt) {
    const J = this.J, qt = this.qt, w = this.walk, k = Math.min(1, this.stepK || 0) * w, th = 2 * Math.PI * (this.phase - (this.sw || 0.4) / 2);
    this._armPose(this.c, qt);
    // 걷는 동안 골반/허리/팔: 왼발이 앞으로 갈 때 오른팔이 앞으로
    const S = Math.sin(th), C = Math.cos(th), o = this.off;
    o.y = -w * lerp(0.034, 0.018, Math.min(1, k)) * C;
    o.z = -w * (0.006 + 0.016 * k) + w * (0.006 + 0.012 * k) * Math.cos(2 * th);
    o.r = -0.028 * w * C; o.y2 = -0.1 * k * S;
    o.p = 0.02 * w + 0.035 * Math.max(0, this.vel.vx) * w;
    qt[J.waist_yaw] += -1.9 * o.y2; qt[J.waist_roll] += -0.9 * o.r;
    const bend = (v) => { if ('waist_pitch' in J) qt[J.waist_pitch] += v; }; // pion-r 은 허리 숙임 관절이 없음
    bend(0.03 * Math.max(0, this.vel.vx) * w);
    const A = 0.07 * w + 0.36 * k, run = clamp((Math.hypot(this.vel.vx, this.vel.vy) - 1.2) / 1.0, 0, 1) * w;
    for (const [s, m] of [['left', 1], ['right', -1]]) {
      qt[J[`${s}_shoulder_pitch`]] += m * A * S - 0.05 * run;
      qt[J[`${s}_elbow`]] += -0.24 * k * (1 - m * S) * 0.5 - 0.5 * run;
    }
    // 시선: pitron, pion-r 은 머리, pion 은 머리 관절이 없어 허리로 돌림
    const L = this.lookAt, ke = 1 - Math.exp(-dt * 4), stop = this.active || this.ctrl !== 'loco' ? 0 : 1;
    this.eulerCur.y += (L.y * stop - this.eulerCur.y) * ke;
    this.eulerCur.p += (L.p * stop - this.eulerCur.p) * ke;
    if ('head_yaw' in J) { qt[J.head_yaw] += this.eulerCur.y; qt[J.head_pitch] += this.eulerCur.p; } else { qt[J.waist_yaw] += this.eulerCur.y; bend(this.eulerCur.p); }
    if (!this.active && this.c < 0.5) bend(0.006 * Math.sin(this.time * 1.7)); // 서 있을 때 미세한 움직임

    const g = this.gesture;
    if (g) {
      g.t += dt;
      const inOut = smooth(g.t / 0.7) * (g.dur === Infinity ? 1 : smooth((g.dur - g.t) / 0.7));
      const mix = (n, v) => { qt[J[n]] = lerp(qt[J[n]], v, inOut); };
      if (g.kind === 'wave') {
        mix('right_shoulder_pitch', -1.35); mix('right_shoulder_roll', -0.55); mix('right_elbow', -0.35);
        mix('right_shoulder_yaw', 0.42 * Math.sin((g.t - 0.6) * 8.5));
      } else if (g.kind === 'shake') {
        mix('right_shoulder_pitch', -0.62); mix('right_shoulder_roll', -0.02); mix('right_elbow', 0.55 + (g.t > 1 ? 0.12 * Math.sin((g.t - 1) * 7) : 0));
        mix('right_wrist_roll', 0);
        if (g.t > 1.2) g.busy = false;
      }
      if (g.t > g.dur) this.gesture = null;
    }
    const a = this.armSdk;
    if (a) {
      if (this.time - a.t > 0.5) this.armSdk = null; // 명령이 끊기면 내부 제어로 복귀
      else for (let i = 12; i < this.n; i++) if (Number.isFinite(a.q[i])) qt[i] = lerp(qt[i], a.q[i], a.w);
    }
    const kq = 1 - Math.exp(-dt * 14);
    for (let i = 12; i < this.n; i++) this.q[i] = clamp(this.q[i] + (qt[i] - this.q[i]) * kq, this.lim[i][0], this.lim[i][1]);
  }

  /** 골반 위치/자세를 정하고 두 다리 IK */
  _solve(dt) {
    const o = this.off, c = this.c;
    this.standK += (this.standLevel - this.standK) * (1 - Math.exp(-dt * 3));
    const h = this._heightOf(c) * lerp(lerp(0.86, 1, this.standK), 1, c) - 0.012 * this.walk;
    const bx = -this._balanceOf(c) + 0.02 * this.walk * clamp(this.vel.vx, -1, 1);
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    this.pitch = this._pitchOf(c) + o.p; this.roll = o.r;
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.roll, this.pitch, this.yaw + o.y2, 'ZYX'));
    const p = V(this.pos.x + bx * cy - o.y * sy, this.pos.y + bx * sy + o.y * cy, this.groundRef + h + o.z);
    const foot = this.feet.map((f, i) => this._footMatrix(f, this._toe(i, c)));
    // 다리가 닿도록 골반을 낮춤
    let need = 0;
    for (let it = 0; it < 3; it++) {
      let over = 0;
      this.legs.forEach((leg, i) => {
        const hip = this.hipP[i].clone().applyQuaternion(quat).add(p), an = this.ankleP[i].clone().applyMatrix4(foot[i]);
        const d = hip.distanceTo(an);
        if (d - need > 0 && d > this.legMax) {
          const hz = hip.z - need - an.z, r2 = (hip.x - an.x) ** 2 + (hip.y - an.y) ** 2;
          const want = Math.sqrt(Math.max(0.01, this.legMax ** 2 - r2));
          over = Math.max(over, hz - want);
        }
      });
      if (over < 1e-4) break;
      need = Math.min(this.H * 0.35, need + over);
    }
    this.drop += (need - this.drop) * (1 - Math.exp(-dt * (need > this.drop ? 60 : 9)));
    p.z -= Math.max(this.drop, need * 0.98);
    this._setRoot(p, quat);
    this.pos.z = p.z;
    const inv = this._base.clone().invert();
    this.ikErr = 0;
    this.legs.forEach((leg, i) => {
      const ql = leg.idx.map((k) => this.q[k]);
      if (ql[3] < 0.05) ql[3] = 0.1; // 무릎이 다 펴진 특이 자세에서 출발하지 않게
      const M = foot[i].premultiply(inv);
      let e = leg.ik(M, ql);
      if (e > 0.02) { // 엉뚱한 해로 빠졌으면 살짝 굽힌 기본 자세에서 다시 풂
        const q2 = leg.idx.map((_, m) => (m === 0 ? -0.5 : m === 3 ? 0.9 : 0)), e2 = leg.ik(M, q2, 40);
        if (e2 < e) { q2.forEach((v, m) => { ql[m] = v; }); e = e2; }
      }
      this.ikErr = Math.max(this.ikErr, e);
      leg.idx.forEach((k, m) => { this.q[k] = ql[m]; });
    });
    this._pose(this.q);
  }

  /** 발바닥 자세 행렬 (월드). r > 0 이면 발끝을 축으로 뒤꿈치를 들고, r < 0 이면 뒤꿈치를 축으로 발끝을 듦 */
  _footMatrix(f, toe) {
    const L = this.legs[0].half * (f.r > 0 ? 0.62 : -0.8);
    const M = new THREE.Matrix4().compose(f.a, new THREE.Quaternion().setFromEuler(new THREE.Euler(f.sr, f.sp, f.yaw + toe, 'ZYX')), V(1, 1, 1));
    if (Math.abs(f.r) < 1e-4) return M;
    return M.multiply(new THREE.Matrix4().makeTranslation(L, 0, 0)).multiply(new THREE.Matrix4().makeRotationY(f.r)).multiply(new THREE.Matrix4().makeTranslation(-L, 0, 0));
  }

  teleport(x, y, yaw) {
    this._clearFall();
    if (this.ctrl === 'fallen') { this.ctrl = 'joint'; this.mode = MODE.LIE_DOWN; this.c = 1; }
    this.pos.x = x; this.pos.y = y; this.yaw = yaw;
    this.groundRef = this.world.groundHeight(x, y); this.vz = 0; this.drop = 0;
    this.vel = { vx: 0, vy: 0, wz: 0 }; this.active = false; this.walk = 0;
    if (this.phys) this.phys.placeRobot(x, y, this.groundRef);
    if (this.lying) { this._layDown(); return; }
    this._plant();
    this._solve(1);
    this.velWorld.set(0, 0, 0);
  }

  // ------------------------------------------------------------ 상태
  /** 상태 칸 표시 */
  speedCmd(v) { return { api_id: ID.SetSpeedMode, param: { data: v } }; }
  statusRows() {
    return [['fsm_id', `${this.fsm} ${this.spec.fsmNames[this.fsm] || ''}`], ['balance_mode', this.balanceMode], ['SpeedMode', this.speedLevel]];
  }

  getState() {
    const qt = this.root.quaternion, e = new THREE.Euler().setFromQuaternion(qt, 'ZYX'), w = this.mass * G, n = this.contact[0] + this.contact[1];
    return {
      robot: this.id, fsm_id: this.fsm,
      mode: this.mode, progress: this.progress, gait_type: this.gaitType, foot_raise_height: this.active ? this.swingHeight : 0,
      position: [this.pos.x, this.pos.y, this.pos.z], body_height: this.pos.z - this.groundRef,
      velocity: [this.velWorld.x, this.velWorld.y, this.velWorld.z], yaw_speed: this.gyro.z,
      quaternion: [qt.w, qt.x, qt.y, qt.z], rpy: [e.x, e.y, e.z],
      gyroscope: [this.gyro.x, this.gyro.y, this.gyro.z], accelerometer: [this.accBody.x, this.accBody.y, this.accBody.z],
      foot_force: this.contact.map((x) => Math.round(n ? (x * w) / n : 0)),
      q: this.q.slice(), dq: this.dq.slice(), tau: this.tau.slice(), soc: Math.round(this.soc),
    };
  }
}

