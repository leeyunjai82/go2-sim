// 물리 엔진 (Rapier 3D, Apache-2.0, vendor/rapier). 중력 z = -9.81.
//  - 정적 충돌체: 지면, 월드 장애물(OBB), 지형(데크/계단/경사로)
//  - 로봇 보행 중: 키네마틱 캐릭터 컨트롤러(KCC) — 몸통 높이 충돌/미끄러짐, 동적 소품 밀기. 높이는 발 디딤 지형식
//  - 로봇 넘어짐: 동역학 강체로 전환해 중력/충돌로 쓰러짐 -> RecoveryStand 로 복구
//  - 사람: 키네마틱 캡슐 (로봇이 밀고 지나가지 못함)
//  - 동적 소품: 콘, 낙하물 상자 (로봇이 밀면 밀려남)
import RAPIER from 'rapier';
import * as THREE from 'three';
import { CFG } from './config.js';

// 로봇 KCC 충돌체: 몸통 높이에 뜬 수직 원기둥 (크기는 로봇의 kcc 값). 다리는 충돌체 없이 발 디딤(지형 해석식)으로 계단/경사를 오르고,
// 원기둥은 벽·난간·사람·콘·상자 같은 몸통 높이 장애물과의 충돌만 담당
// kcc.clear: 발 아래 지면 ~ 원기둥 아래면 [m]. 콘/상자 같은 낮은 물체도 밀도록 낮게.
// 계단/블록 근처에서는 world.careZones 의 clear 로 더 띄움 (원기둥 앞쪽 끝이 계단 2단(0.30 m) 위를 지나도록)
export const FALL_DROP = CFG.fallDrop;
const Y2Z = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }; // Rapier 원기둥/캡슐/원뿔 축(y) -> z

const yq = (rot) => ({ x: 0, y: Math.sin(rot / 2), z: 0, w: Math.cos(rot / 2) });
const zq = (rot) => ({ x: 0, y: 0, z: Math.sin(rot / 2), w: Math.cos(rot / 2) });

export class Physics {
  static async create(world) {
    await RAPIER.init();
    return new Physics(world);
  }

  constructor(world) {
    this.R = RAPIER;
    this.world = world;
    this.w = new RAPIER.World({ x: 0, y: 0, z: -9.81 });
    this.statics = new Map();   // 장애물 객체 -> collider
    this.agents = new Map();    // Person -> body
    this.dynamics = [];         // {body, mesh, owner}
    this.robot = null;

    const ground = this.w.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, -0.5));
    this.w.createCollider(RAPIER.ColliderDesc.cuboid(400, 400, 0.5).setFriction(0.9), ground);
    this.fixed = this.w.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const o of world.obstacles) this.addStatic(o);
    for (const t of world.terrainColliders) this._addTerrain(t);
    for (const p of world.props) this.addDynamic(p.mesh, p);
    const ss = world.seesaw;
    if (ss) { // 시소 판: 각도는 course.js 가 계산, 여기서는 충돌체만 따라감
      this.seesaw = this.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(ss.cx, (ss.y0 + ss.y1) / 2, ss.pivot).setRotation(yq(-ss.ang)));
      this.w.createCollider(RAPIER.ColliderDesc.cuboid(ss.half, (ss.y1 - ss.y0) / 2, ss.thick / 2).setFriction(1.0), this.seesaw);
    }
    world.physics = this;
  }

  // ------------------------------------------------------------ 정적
  /** 장애물 OBB -> 고정 직육면체. 계단으로 오르지 않도록 최소 높이 0.6 m */
  addStatic(o) {
    if (!o.collide || o.phys === false || this.statics.has(o)) return;
    const h = Math.max(o.z1, 0.6) - o.z0;
    const d = RAPIER.ColliderDesc.cuboid(o.hx, o.hy, h / 2)
      .setTranslation(o.cx, o.cy, o.z0 + h / 2).setRotation(zq(o.rot)).setFriction(0.7);
    this.statics.set(o, this.w.createCollider(d, this.fixed));
  }

  removeStatic(o) {
    const c = this.statics.get(o);
    if (c) { this.w.removeCollider(c, false); this.statics.delete(o); }
  }

  _addTerrain(t) {
    let d;
    if (t.type === 'box') {
      d = RAPIER.ColliderDesc.cuboid((t.x1 - t.x0) / 2, (t.y1 - t.y0) / 2, (t.z1 - t.z0) / 2)
        .setTranslation((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2, (t.z0 + t.z1) / 2);
    } else if (t.type === 'hull') {
      d = RAPIER.ColliderDesc.convexHull(new Float32Array(t.points));
    } else if (t.type === 'mesh') {
      d = RAPIER.ColliderDesc.trimesh(new Float32Array(t.vertices), new Uint32Array(t.indices));
    }
    if (d) this.w.createCollider(d.setFriction(1.0), this.fixed);
  }

  // ------------------------------------------------------------ 동적 소품
  /** mesh 를 동적 강체로. opts: {shape:'box'|'cone', half:[x,y,z] | r,h, mass} — mesh 위치/회전이 초기 자세 */
  addDynamic(mesh, opts) {
    const p = mesh.getWorldPosition(new THREE.Vector3());
    const q = mesh.getWorldQuaternion(new THREE.Quaternion());
    const body = this.w.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(p.x, p.y, p.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.2).setAngularDamping(0.4).setCanSleep(true));
    let d;
    if (opts.shape === 'cone') {
      // 메시 원점이 원뿔 중심(높이 절반)이라고 가정
      d = RAPIER.ColliderDesc.cone(opts.h / 2, opts.r).setRotation(Y2Z);
    } else {
      d = RAPIER.ColliderDesc.cuboid(...opts.half);
    }
    const vol = opts.shape === 'cone' ? (Math.PI * opts.r * opts.r * opts.h) / 3 : 8 * opts.half[0] * opts.half[1] * opts.half[2];
    d.setDensity((opts.mass || 2) / vol).setFriction(0.8).setRestitution(0.1);
    this.w.createCollider(d, body);
    if (mesh.parent && mesh.parent.type !== 'Scene') {
      // 그룹 안의 메시면 씬 직속으로 옮겨 월드 좌표로 동기화
      const scene = this.world.scene;
      scene.attach(mesh);
    }
    const rec = { body, mesh, owner: opts.owner || null };
    this.dynamics.push(rec);
    return rec;
  }

  removeOwner(owner) {
    this.dynamics = this.dynamics.filter((r) => {
      if (r.owner !== owner) return true;
      this.w.removeRigidBody(r.body);
      if (r.mesh.parent) r.mesh.parent.remove(r.mesh);
      return false;
    });
  }

  // ------------------------------------------------------------ 사람
  addAgent(person) {
    const p = person.position;
    const body = this.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z + 0.9));
    this.w.createCollider(RAPIER.ColliderDesc.capsule(0.6, 0.25).setRotation(Y2Z), body);
    this.agents.set(person, body);
  }

  moveAgent(person) {
    const b = this.agents.get(person);
    if (!b) return;
    const p = person.position;
    const lying = person.pose === 'lie';
    b.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z + (lying ? -2 : 0.9) }); // 누운 사람은 충돌 제외(밟지 않도록 내비가 피함)
  }

  removeAgent(person) {
    const b = this.agents.get(person);
    if (b) { this.w.removeRigidBody(b); this.agents.delete(person); }
  }

  // ------------------------------------------------------------ 로봇: 보행 (KCC)
  initRobot(x, y, groundZ, kcc) {
    this.kcc = kcc;
    const body = this.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(x, y, groundZ + kcc.clear + kcc.hh));
    const col = this.w.createCollider(RAPIER.ColliderDesc.cylinder(kcc.hh, kcc.r).setRotation(Y2Z).setFriction(0.5), body);
    const ctl = this.w.createCharacterController(0.01);
    ctl.setUp({ x: 0, y: 0, z: 1 });
    ctl.setSlideEnabled(true);
    this.robot = { body, col, kcc: ctl, fallen: null };
  }

  /** 위치 강제 이동 (텔레포트/복구) */
  placeRobot(x, y, groundZ) {
    const r = this.robot;
    if (!r) return;
    r.body.setEnabled(true);
    const p = { x, y, z: groundZ + this.kcc.clear + this.kcc.hh };
    r.body.setTranslation(p, true);
    r.body.setNextKinematicTranslation(p);
    this.w.propagateModifiedBodyPositionsToColliders();
  }

  /**
   * 보행 이동 한 스텝: 수평 변위 (dx, dy) 를 충돌과 미끄러짐을 반영해 처리하고, 높이는 새 위치의 지면(groundZ(x,y))에 맞춤.
   * pushV: 동적 물체를 미는 속도(월드, 보통 명령 속도).
   * 반환 {x, y, blocked}
   */
  moveRobot(dx, dy, dt, groundZ, pushV) {
    const r = this.robot;
    const t = r.body.translation();
    r.kcc.computeColliderMovement(r.col, { x: dx, y: dy, z: 0 }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = r.kcc.computedMovement();
    const x = t.x + m.x, y = t.y + m.y;
    // 부딪힌 동적 물체 밀기: 로봇 진행 속도를 법선 방향으로 전달 (몸통 높이에 가해 콘은 넘어지고 상자는 밀림)
    const vx = pushV ? pushV.x : dx / dt, vy = pushV ? pushV.y : dy / dt; // 막혀도 미는 힘은 명령 속도 기준
    for (let i = 0; i < r.kcc.numComputedCollisions(); i++) {
      const c = r.kcc.computedCollision(i);
      const b = c && c.collider && c.collider.parent();
      if (!b || !b.isDynamic()) continue;
      const p = b.translation();
      let nx = p.x - t.x, ny = p.y - t.y;
      const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      const vn = vx * nx + vy * ny;
      if (vn <= 0.02) continue;
      const bv = b.linvel();
      const dv = Math.max(0, vn * 1.15 - (bv.x * nx + bv.y * ny));
      const J = b.mass() * dv;
      const hz = t.z - this.kcc.hh + 0.03;
      b.applyImpulseAtPoint({ x: nx * J, y: ny * J, z: 0 }, { x: p.x - nx * 0.1, y: p.y - ny * 0.1, z: Math.min(hz, p.z + 0.2) }, true);
    }
    const zone = this.world.careAt(x, y, 0.7);
    const clear = zone ? zone.clear : this.kcc.clear;
    r.body.setNextKinematicTranslation({ x, y, z: groundZ(x, y) + clear + this.kcc.hh });
    const want = Math.hypot(dx, dy), got = Math.hypot(m.x, m.y);
    return { x, y, blocked: want > 1e-4 && got < want * 0.6 };
  }

  /** 충돌 없이 따라 옮김 (사다리 등반 중: 몸통 중심 위치로) */
  carryRobot(x, y, z) { this.robot.body.setNextKinematicTranslation({ x, y, z }); }

  /** (x, y) 에서 가장 가까운, 정적 충돌체와 겹치지 않는 자리 (같은 높이의 지면만) */
  findFree(x, y, groundZ) {
    const shape = new RAPIER.Cylinder(this.kcc.hh, this.kcc.r + 0.02), g0 = groundZ(x, y);
    const hit = (px, py) => {
      let h = false;
      this.w.intersectionsWithShape({ x: px, y: py, z: g0 + this.kcc.clear + this.kcc.hh }, Y2Z, shape, () => { h = true; return false; }, RAPIER.QueryFilterFlags.ONLY_FIXED);
      return h;
    };
    for (let r = 0; r <= 1.5; r += 0.1) {
      const n = r === 0 ? 1 : 16;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * 2 * Math.PI, px = x + r * Math.cos(a), py = y + r * Math.sin(a);
        if (Math.abs(groundZ(px, py) - g0) < 0.1 && !hit(px, py)) return { x: px, y: py };
      }
    }
    return { x, y };
  }

  // ------------------------------------------------------------ 로봇: 넘어짐 (동적 강체)
  /** pos, quat(THREE.Quaternion), 선속도/각속도(월드) 로 쓰러지는 몸체 생성. shape {mass, boxes:[{h: 절반 크기, c: 중심}]}, 없으면 4족 */
  startFall(pos, quat, linvel, angvel, shape = null) {
    const r = this.robot;
    if (r.fallen) return;
    r.body.setEnabled(false); // KCC 원기둥은 잠시 끔
    const body = this.w.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setLinvel(linvel.x, linvel.y, linvel.z).setAngvel(angvel)
      .setLinearDamping(0.05).setAngularDamping(0.6).setCcdEnabled(true));
    if (shape) {
      const vol = shape.boxes.reduce((a, b) => a + 8 * b.h[0] * b.h[1] * b.h[2], 0);
      for (const b of shape.boxes) this.w.createCollider(RAPIER.ColliderDesc.cuboid(...b.h).setTranslation(...b.c).setDensity(shape.mass / vol).setFriction(0.9).setRestitution(0.03), body);
      r.fallen = body;
      return;
    }
    // 몸통 + 접힌 다리(아래쪽) 2개 상자, 합계 약 15 kg
    const trunk = RAPIER.ColliderDesc.cuboid(0.33, 0.14, 0.08).setDensity(300).setFriction(0.9).setRestitution(0.05);
    const legs = RAPIER.ColliderDesc.cuboid(0.28, 0.17, 0.06).setTranslation(0, 0, -0.13).setDensity(300).setFriction(0.9).setRestitution(0.05);
    this.w.createCollider(trunk, body);
    this.w.createCollider(legs, body);
    r.fallen = body;
  }

  fallenPose() {
    const b = this.robot && this.robot.fallen;
    if (!b) return null;
    const t = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
    return { pos: new THREE.Vector3(t.x, t.y, t.z), quat: new THREE.Quaternion(q.x, q.y, q.z, q.w), speed: Math.hypot(v.x, v.y, v.z), spin: Math.hypot(w.x, w.y, w.z), vel: new THREE.Vector3(v.x, v.y, v.z) };
  }

  endFall() {
    const r = this.robot;
    if (!r || !r.fallen) return;
    this.w.removeRigidBody(r.fallen);
    r.fallen = null;
  }

  // ------------------------------------------------------------ step
  step(dt) {
    this.w.timestep = Math.min(Math.max(dt, 1e-3), 1 / 30);
    if (this.seesaw) this.seesaw.setNextKinematicRotation(yq(-this.world.seesaw.ang));
    this.w.step();
    for (const d of this.dynamics) {
      if (d.body.isSleeping()) continue;
      const t = d.body.translation(), q = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z);
      d.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
  }
}
