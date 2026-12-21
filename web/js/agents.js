// 사람(작업자/침입자/실종자)과 이상 상황(화재/누유/낙하물) 객체.
import * as THREE from 'three';
import { planPath } from './nav.js';
import { SIM } from './config.js';
import { applyTexture } from './textures.js';

let NEXT_ID = 1;
const ROLE_STYLE = {
  worker: { shirt: 0x4a6a8f, pants: 0x2b3a55, helmet: true, label: '작업자' },
  intruder: { shirt: 0x2a2d33, pants: 0x1e2126, hood: true, sleeve: true, label: '침입자' },
  missing: { shirt: 0xc02828, pants: 0x3a4a6a, sleeve: true, label: '실종자' },
  visitor: { shirt: 0x4a7fc0, pants: 0x3b3b3b, hair: 0x5a3a20, label: '방문자' },
};

function makeHuman(style) {
  // 실제 탐지기(YOLO 등)가 사람으로 인식할 수 있도록 인체 비례/실루엣을 갖춘 모델 (키 약 1.75 m)
  const M = (c, r = 0.8) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
  const skin = M(0xd9a47e, 0.6), shirt = M(style.shirt), pants = M(style.pants), shoe = M(0x1a1a1a, 0.5);
  const hair = M(style.hair ?? 0x2a1d14, 0.9);
  const cap = (r, len, mat) => new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), mat);
  const g = new THREE.Group();
  const pelvis = new THREE.Group(); pelvis.position.z = 0.86; g.add(pelvis);
  const hip = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 10), pants);
  hip.scale.set(0.75, 1.05, 0.6); pelvis.add(hip);
  const chest = new THREE.Group(); chest.position.z = 0.3; pelvis.add(chest);
  const torso = cap(0.15, 0.32, shirt);
  torso.geometry.rotateX(Math.PI / 2); torso.scale.set(0.68, 1.2, 1);
  chest.add(torso);
  if (style.helmet) { // 안전조끼: 몸통에 밀착, 반사띠 2줄
    const vest = cap(0.153, 0.24, new THREE.MeshStandardMaterial({ color: 0xff8a1e, emissive: 0x2a1000, roughness: 0.6 }));
    vest.geometry.rotateX(Math.PI / 2); vest.scale.set(0.7, 1.21, 1); vest.position.z = 0.02; chest.add(vest);
    for (const z of [-0.08, 0.06]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.156, 0.156, 0.03, 16), new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.3 }));
      band.rotation.x = Math.PI / 2; band.scale.set(0.71, 1.22, 1); band.position.z = z; chest.add(band);
    }
  }
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.1, 10), skin);
  neck.rotation.x = Math.PI / 2; neck.position.z = 0.29; chest.add(neck);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 16, 12), skin);
  head.scale.set(1.0, 0.9, 1.18); head.position.z = 0.43; chest.add(head);
  const hairM = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hair);
  hairM.rotation.x = Math.PI / 2; hairM.scale.set(1.0, 1.18, 0.92); hairM.position.set(-0.012, 0, 0.45);
  if (style.helmet) {
    const hel = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), M(0xf5d020, 0.4));
    hel.rotation.x = Math.PI / 2; hel.position.z = 0.47; chest.add(hel);
  } else if (style.hood) {
    hairM.material = shirt; hairM.scale.set(1.15, 1.3, 1.05);
  }
  chest.add(hairM);

  // 2관절 팔/다리: pivot(어깨/엉덩이) -> 상완/허벅지 -> pivot(팔꿈치/무릎) -> 하완/정강이
  const limb2 = (r1, l1, r2, l2, m1, m2, endMesh) => {
    const top = new THREE.Group();
    const a = cap(r1, l1, m1); a.geometry.rotateX(Math.PI / 2); a.position.z = -l1 / 2 - r1 * 0.3; top.add(a);
    const joint = new THREE.Group(); joint.position.z = -l1 - r1 * 0.6; top.add(joint);
    const b = cap(r2, l2, m2); b.geometry.rotateX(Math.PI / 2); b.position.z = -l2 / 2 - r2 * 0.3; joint.add(b);
    if (endMesh) { endMesh.position.z = -l2 - r2; joint.add(endMesh); }
    return { top, joint };
  };
  const foot = () => { const f = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.1, 0.08), shoe); f.position.x = 0.06; return f; };
  const hand = () => new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), skin);
  const legL = limb2(0.08, 0.34, 0.06, 0.34, pants, pants, foot()); legL.top.position.set(0, 0.095, -0.03);
  const legR = limb2(0.08, 0.34, 0.06, 0.34, pants, pants, foot()); legR.top.position.set(0, -0.095, -0.03);
  const armL = limb2(0.05, 0.25, 0.042, 0.23, shirt, style.sleeve ? shirt : skin, hand()); armL.top.position.set(0, 0.215, 0.53);
  const armR = limb2(0.05, 0.25, 0.042, 0.23, shirt, style.sleeve ? shirt : skin, hand()); armR.top.position.set(0, -0.215, 0.53);
  armL.top.rotation.x = -0.1; armR.top.rotation.x = 0.1;
  pelvis.add(legL.top, legR.top, armL.top, armR.top);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { g, pelvis, legL: legL.top, legR: legR.top, kneeL: legL.joint, kneeR: legR.joint, armL: armL.top, armR: armR.top, elbowL: armL.joint, elbowR: armR.joint };
}

export class Person {
  constructor(scene, world, role, x, y, opts = {}) {
    this.id = NEXT_ID++;
    this.role = role;
    this.world = world;
    this.style = ROLE_STYLE[role];
    this.parts = makeHuman(this.style);
    this.obj = this.parts.g;
    this.obj.position.set(x, y, 0);
    this.yaw = Math.random() * Math.PI * 2;
    scene.add(this.obj);
    this.scene = scene;
    this.zones = opts.zones || ['site'];
    this.speed = opts.speed || 1.1;
    this.pose = opts.pose || 'walk';  // walk | stand | sit | lie | hands_up
    this.path = null; this.idx = 0;
    this.wait = Math.random() * 3;
    this.phase = 0;
    this.state = 'wander';            // wander | flee | surrendered | found | static
    this.spawnTime = SIM.now;
    this.detected = false;
    this.cls = 'person';
    this.label = `person · ${this.style.label}`;
    if (this.pose === 'sit' || this.pose === 'lie') this.state = 'static';
  }

  get size() {
    if (this.pose === 'lie') return [1.75, 0.5, 0.35];
    if (this.pose === 'sit') return [0.7, 0.5, 1.15];
    return [0.4, 0.5, 1.8];
  }

  get position() { return this.obj.position; }

  goTo(x, y) {
    const p = this.obj.position;
    this.path = planPath(this.world, p.x, p.y, x, y);
    this.idx = 1;
  }

  update(dt, robot) {
    const p = this.obj.position;
    const dR = Math.hypot(robot.pos.x - p.x, robot.pos.y - p.y);
    if (this.role === 'intruder' && this.state !== 'surrendered') {
      // 경고를 받으면 한 번 도주, 이후 로봇이 3.4m 안으로 2초 이상 붙으면 투항
      if (this.alerted && !this.fled && dR < 7) {
        this.fled = true;
        this.state = 'flee';
        const ang = Math.atan2(p.y - robot.pos.y, p.x - robot.pos.x) + (Math.random() - 0.5);
        const q = { x: p.x + Math.cos(ang) * 16, y: p.y + Math.sin(ang) * 16 };
        this.goTo(q.x, q.y);
        this.speed = 1.5;
        this.fleeT = 8;
      }
      if (this.state === 'flee') {
        this.fleeT -= dt;
        if (this.fleeT <= 0) { this.path = null; this.state = 'wander'; this.speed = 1.1; this.wait = 4; }
      } else if (this.alerted && this.fled && this.state !== 'flee' && dR < 3.4) {
        this.path = null; this.wait = 3;
        this.closeT = (this.closeT || 0) + dt;
        if (this.closeT > 2.0) { this.state = 'surrendered'; this.pose = 'hands_up'; }
      } else this.closeT = 0;
    }
    if (this.role === 'missing' && this.state === 'static' && dR < 4) {
      this.state = 'found';
    }

    let moving = false;
    if (this.state === 'wander' || this.state === 'flee') {
      if (this.path && this.idx < this.path.length) {
        const t = this.path[this.idx];
        const dx = t.x - p.x, dy = t.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d < 0.3) this.idx++;
        else {
          const v = Math.min(this.speed * dt, d);
          p.x += (dx / d) * v; p.y += (dy / d) * v;
          const ty = Math.atan2(dy, dx);
          this.yaw += Math.atan2(Math.sin(ty - this.yaw), Math.cos(ty - this.yaw)) * Math.min(1, dt * 6);
          moving = true;
          // 로봇과 겹치지 않게
          if (dR < 0.9) { p.x -= (dx / d) * v; p.y -= (dy / d) * v; moving = false; }
        }
      } else {
        this.wait -= dt;
        if (this.state === 'flee') { this.state = 'wander'; this.speed = 1.1; }
        if (this.wait <= 0) {
          const z = this.zones[Math.floor(Math.random() * this.zones.length)];
          const q = this.world.randomFreePoint(z, 1.5);
          this.goTo(q.x, q.y);
          this.wait = 2 + Math.random() * 6;
        }
      }
    }
    if (this.state === 'found' || this.state === 'surrendered') {
      const ty = Math.atan2(robot.pos.y - p.y, robot.pos.x - p.x);
      this.yaw += Math.atan2(Math.sin(ty - this.yaw), Math.cos(ty - this.yaw)) * Math.min(1, dt * 3);
    }
    this._animate(dt, moving);
  }

  _animate(dt, moving) {
    const P = this.parts;
    this.obj.rotation.set(0, 0, this.yaw);
    P.pelvis.rotation.set(0, 0, 0);
    P.pelvis.position.z = 0.86;
    for (const k of ['armL', 'armR', 'legL', 'legR', 'kneeL', 'kneeR', 'elbowL', 'elbowR']) P[k].rotation.set(0, 0, 0);
    P.armL.rotation.x = -0.1; P.armR.rotation.x = 0.1;
    if (this.pose === 'lie') {
      P.pelvis.rotation.set(0, -Math.PI / 2, 0); P.pelvis.position.z = 0.15;
      return;
    }
    if (this.pose === 'sit') { // 바닥에 앉아 무릎 세운 자세
      P.pelvis.position.z = 0.14;
      P.legL.rotation.y = P.legR.rotation.y = -1.3;
      P.kneeL.rotation.y = P.kneeR.rotation.y = 1.1;
      P.armL.rotation.y = P.armR.rotation.y = -0.5;
      P.elbowL.rotation.y = P.elbowR.rotation.y = -0.6;
      if (this.state === 'found') {
        const w = Math.sin(SIM.now * 7) * 0.35;
        P.armR.rotation.set(-2.5 + w, 0, 0);
        P.elbowR.rotation.set(0, 0, 0);
      }
      return;
    }
    if (this.pose === 'hands_up') {
      P.armL.rotation.set(2.8, 0, 0); P.armR.rotation.set(-2.8, 0, 0);
      P.elbowL.rotation.x = 0.4; P.elbowR.rotation.x = -0.4;
      return;
    }
    if (moving) this.phase += dt * this.speed * 5.5;
    const s = moving ? Math.sin(this.phase) : 0;
    const c = moving ? Math.cos(this.phase) : 0;
    P.legL.rotation.y = 0.45 * s; P.legR.rotation.y = -0.45 * s;
    P.kneeL.rotation.y = 0.1 + (moving ? 0.55 * Math.max(0, -c) : 0);
    P.kneeR.rotation.y = 0.1 + (moving ? 0.55 * Math.max(0, c) : 0);
    P.armL.rotation.y = -0.35 * s; P.armR.rotation.y = 0.35 * s;
    P.elbowL.rotation.y = P.elbowR.rotation.y = -0.25;
    P.pelvis.position.z = 0.86 + (moving ? 0.025 * Math.abs(c) : 0);
  }

  dispose() { this.scene.remove(this.obj); }
}

// ---------------------------------------------------------------- anomalies
export class Anomaly {
  constructor(scene, world, kind, x, y, rot = 0) {
    this.id = NEXT_ID++;
    this.kind = kind; this.cls = kind;
    this.scene = scene; this.world = world;
    this.obj = new THREE.Group();
    this.obj.position.set(x, y, 0);
    this.obj.rotation.z = rot;
    this.detected = false;
    this.spawnTime = SIM.now;
    if (kind === 'fire') {
      this.label = 'fire · 화재';
      this.flames = [];
      for (let i = 0; i < 5; i++) {
        const f = new THREE.Mesh(new THREE.ConeGeometry(0.25 + Math.random() * 0.15, 0.9 + Math.random() * 0.6, 8),
          new THREE.MeshBasicMaterial({ color: i % 2 ? 0xff5a10 : 0xffb020, transparent: true, opacity: 0.85 }));
        f.rotation.x = Math.PI / 2;
        f.position.set((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, 0.5);
        this.obj.add(f); this.flames.push(f);
      }
      const bin = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.3, 0.6, 12), new THREE.MeshStandardMaterial({ color: 0x333333 }));
      bin.rotation.x = Math.PI / 2; bin.position.z = 0.3;
      this.obj.add(bin);
      // 외부 불꽃 이미지(fire.png)가 있으면 원뿔 대신 카메라를 향하는 스프라이트로 표시
      const spMat = new THREE.SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0 });
      this.sprite = new THREE.Sprite(spMat);
      this.sprite.scale.set(1.2, 1.6, 1);
      this.sprite.position.z = 1.15;
      this.sprite.visible = false;
      this.obj.add(this.sprite);
      applyTexture(spMat, 'fire', {
        onLoad: (t) => {
          const ar = t.image.width / t.image.height;
          this.spriteBase = [1.6 * ar, 1.6];
          spMat.opacity = 1;
          this.sprite.visible = true;
          this.flames.forEach((f) => { f.visible = false; });
        },
      });
      this.light = new THREE.PointLight(0xff7a20, 25, 12, 1.6);
      this.light.position.z = 1.2;
      this.obj.add(this.light);
      this.size = [0.9, 0.9, 1.8];
      this.obstacle = { cx: x, cy: y, hx: 0.4, hy: 0.4, rot: 0, z0: 0, z1: 0.6, occlude: false, collide: true, kind: 'fire' };
    } else if (kind === 'spill') {
      this.label = 'spill · 누유';
      const spillMat = new THREE.MeshStandardMaterial({ color: 0x1a2430, roughness: 0.05, metalness: 0.8 });
      const m = new THREE.Mesh(new THREE.CircleGeometry(1, 24), spillMat);
      m.scale.set(1.4, 0.8, 1); m.position.z = 0.012;
      this.obj.add(m);
      // 외부 얼룩 이미지(spill.png, 투명 배경)가 있으면 2.8 m x 1.6 m 사각 decal 로 교체
      applyTexture(spillMat, 'spill', {
        onLoad: () => {
          m.geometry.dispose();
          m.geometry = new THREE.PlaneGeometry(2.8, 1.6);
          m.scale.set(1, 1, 1);
          Object.assign(spillMat, { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -20, polygonOffsetUnits: -80, metalness: 0.3, roughness: 0.15 });
          spillMat.needsUpdate = true;
        },
      });
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.88, 14), new THREE.MeshStandardMaterial({ color: 0x2060b0, metalness: 0.4 }));
      drum.position.set(1.3, 0.3, 0.3); drum.rotation.z = 0.4;
      this.obj.add(drum);
      this.size = [2.8, 1.6, 0.3];
      this.obstacle = null;
    } else { // fallen box
      this.label = 'box · 낙하물';
      const mat = new THREE.MeshStandardMaterial({ color: 0xb88a55, roughness: 0.9 });
      applyTexture(mat, 'cardboard');
      for (let i = 0; i < 3; i++) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.5), mat);
        b.position.set((Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 0.8, 0.25);
        b.rotation.set(Math.random() * 0.4, Math.random() * 0.4, Math.random() * Math.PI);
        b.castShadow = true;
        this.obj.add(b);
      }
      this.size = [1.6, 1.2, 0.6];
      this.obstacle = { cx: x, cy: y, hx: 0.8, hy: 0.6, rot, z0: 0, z1: 0.6, occlude: false, collide: true, kind: 'box' };
    }
    scene.add(this.obj);
    if (this.obstacle) world.obstacles.push(this.obstacle);
  }

  get position() { return this.obj.position; }

  update(dt) {
    if (this.flames) {
      const t = SIM.now;
      this.flames.forEach((f, i) => {
        const s = 0.8 + 0.35 * Math.sin(t * (7 + i) + i * 1.7);
        f.scale.set(1, 1, s); f.position.z = 0.5 + s * 0.35;
      });
      this.light.intensity = 20 + 8 * Math.sin(t * 13);
      if (this.spriteBase && this.sprite.visible) {
        const s = 1 + 0.08 * Math.sin(t * 11) + 0.05 * Math.sin(t * 23);
        this.sprite.scale.set(this.spriteBase[0] * (2 - s), this.spriteBase[1] * s, 1);
      }
    }
  }

  dispose() {
    this.scene.remove(this.obj);
    if (this.obstacle) {
      const i = this.world.obstacles.indexOf(this.obstacle);
      if (i >= 0) this.world.obstacles.splice(i, 1);
    }
  }
}
