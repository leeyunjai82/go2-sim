// 나무/덤불: 줄기 + 가지 + 잎 뭉치 카드(leaves.png). 모양 3종을 만들어 InstancedMesh 로 한꺼번에 그린다.
// 위치/크기만 받는다. 충돌과 가림은 world.obstacles 가 따로 담당.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { applyTexture } from './textures.js';
import { GFX } from './gfx.js';

const VARIANTS = 3;
const makeRnd = (seed) => { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };

/** a -> b 로 가늘어지는 원기둥 (둘레 방향 u, v = 높이) */
function limb(a, b, ra, rb, seg) {
  const d = b.clone().sub(a), L = d.length();
  const g = new THREE.CylinderGeometry(rb, ra, L, seg, 1, true);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(ra * 6)), 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  for (let i = 0; i < uv.count; i++) uv.setY(i, g.attributes.position.getZ(i) * 0.7); // 이어진 마디끼리 무늬가 끊기지 않게
  return g;
}

/**
 * 잎 카드 묶음. blobs = [{c:중심, r:[rx,ry,rz], n:카드 수}], size = 카드 한 변 m.
 * 법선은 전체 중심에서 바깥쪽으로 -> 카드가 아니라 둥근 잎 덩어리처럼 음영이 진다. 안쪽/아래쪽은 정점 색으로 어둡게.
 */
function leafCards(blobs, center, extent, size, rnd) {
  const pos = [], nor = [], uv = [], col = [], idx = [];
  const n = new THREE.Vector3(), t = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3(), q = new THREE.Vector3(), sn = new THREE.Vector3();
  for (const B of blobs) {
    const count = Math.round(B.n * GFX.leafCards);
    for (let i = 0; i < count; i++) {
      // 덩어리 표면에 고르게 (황금각 나선) + 반지름 흔들기
      const h = 1 - (2 * (i + 0.5)) / count, a = i * 2.39996 + rnd() * 0.5, rr = Math.sqrt(1 - h * h), k = 0.62 + 0.38 * rnd();
      n.set(rr * Math.cos(a), rr * Math.sin(a), h);
      p.set(B.c.x + n.x * B.r[0] * k, B.c.y + n.y * B.r[1] * k, B.c.z + n.z * B.r[2] * k);
      // 카드 면: 바깥 방향에서 최대 약 50도 기울임
      n.x += (rnd() - 0.5) * 1.4; n.y += (rnd() - 0.5) * 1.4; n.z += (rnd() - 0.5) * 1.4;
      n.normalize();
      t.set(-n.y, n.x, 0);
      if (t.lengthSq() < 1e-4) t.set(1, 0, 0);
      t.normalize(); b.crossVectors(n, t);
      const roll = rnd() * Math.PI * 2, c = Math.cos(roll), s = Math.sin(roll), S = size * GFX.leafSize * (0.8 + rnd() * 0.45) / 2;
      const v0 = pos.length / 3;
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        q.copy(p).addScaledVector(t, (x * c - y * s) * S).addScaledVector(b, (x * s + y * c) * S);
        pos.push(q.x, q.y, q.z);
        sn.copy(q).sub(center);
        const depth = Math.min(1, Math.hypot(sn.x / extent[0], sn.y / extent[1], sn.z / extent[2]));
        const up = 0.5 + 0.5 * Math.max(-1, Math.min(1, sn.z / extent[2]));
        const ao = (0.45 + 0.55 * depth * depth) * (0.72 + 0.28 * up);
        sn.z += 0.25 * extent[2];
        sn.normalize();
        nor.push(sn.x, sn.y, sn.z);
        uv.push((x + 1) / 2, (y + 1) / 2);
        col.push(ao, ao, ao);
      }
      idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

/** 나무 (배율 1 기준: 줄기 2.4 m, 잎 중심 높이 3.2 m, 잎 반경 약 1.6 m) */
function treeVariant(seed) {
  const rnd = makeRnd(seed), V = (x, y, z) => new THREE.Vector3(x, y, z);
  const bend = V((rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.3, 1.5), top = V(bend.x * 1.4, bend.y * 1.4, 3.3);
  const wood = [limb(V(0, 0, -0.05), V(0, 0, 0.25), 0.27, 0.19, 9), limb(V(0, 0, 0.25), bend, 0.19, 0.15, 9), limb(bend, top, 0.15, 0.06, 7)];
  const c = V(bend.x, bend.y, 3.25), blobs = [{ c: V(c.x, c.y, 3.75), r: [1.0, 1.0, 0.95], n: 34 }];
  const m = 5;
  for (let i = 0; i < m; i++) {
    const a = ((i + rnd() * 0.5) / m) * Math.PI * 2, R = 0.75 + rnd() * 0.25, z = 2.65 + rnd() * 0.75;
    const e = V(c.x + Math.cos(a) * R, c.y + Math.sin(a) * R, z);
    const from = bend.clone().lerp(top, 0.05 + 0.4 * rnd());
    wood.push(limb(from, e, 0.075, 0.025, 5));
    const r = 0.72 + rnd() * 0.22;
    blobs.push({ c: e, r: [r, r, r * 0.85], n: 24 });
  }
  return { wood: mergeGeometries(wood), leaf: leafCards(blobs, c, [1.75, 1.75, 1.6], 0.95, rnd) };
}

/** 덤불 (중심 = 지면 위 0.5 m, 반경 약 1.0 x 0.75 x 0.6 m) */
function bushVariant(seed) {
  const rnd = makeRnd(seed), V = (x, y, z) => new THREE.Vector3(x, y, z);
  const blobs = [{ c: V(0, 0, 0.5), r: [0.62, 0.5, 0.42], n: 26 }];
  for (let i = 0; i < 4; i++) {
    const a = ((i + rnd() * 0.6) / 4) * Math.PI * 2, r = 0.32 + rnd() * 0.12;
    blobs.push({ c: V(Math.cos(a) * 0.5, Math.sin(a) * 0.34, 0.34 + rnd() * 0.16), r: [r, r, r], n: 11 });
  }
  return leafCards(blobs, V(0, 0, 0.35), [1.0, 0.8, 0.7], 0.5, rnd);
}

export class Foliage {
  constructor(scene) {
    this.scene = scene;
    this.trees = []; this.bushes = [];
  }

  tree(x, y, s = 1) { this.trees.push([x, y, s]); }
  bush(x, y) { this.bushes.push([x, y, 1]); }

  /** 모아 둔 나무/덤불을 메시로 만든다 */
  build() {
    const bark = new THREE.MeshStandardMaterial({ color: 0x5a3e2a, roughness: 1 });
    applyTexture(bark, 'bark', { normal: 1 });
    const leaf = new THREE.MeshStandardMaterial({ color: 0x3f7a35, roughness: 0.85, vertexColors: true, side: THREE.DoubleSide });
    // 양면 재질이 뒷면 법선을 뒤집지 않게 (둥근 음영 유지)
    leaf.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;\nfloat faceDirection = 1.0;')
        // 옆에서 본 카드는 길쭉한 줄로 보이므로 지움
        .replace('#include <alphatest_fragment>', 'vec3 gN_ = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );\ndiffuseColor.a *= smoothstep( 0.1, 0.38, abs( dot( gN_, normalize( vViewPosition ) ) ) );\n#include <alphatest_fragment>');
    };
    applyTexture(leaf, 'leaves', { onLoad: () => { leaf.alphaTest = 0.4; leaf.needsUpdate = true; } });
    const rnd = makeRnd(97);
    const put = (list, geos) => {
      for (let v = 0; v < VARIANTS; v++) {
        const mine = list.filter((_, i) => i % VARIANTS === v);
        if (!mine.length) continue;
        const meshes = geos(v).map(([g, m]) => new THREE.InstancedMesh(g, m, mine.length));
        const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1), C = new THREE.Color();
        mine.forEach(([x, y, s, yaw], i) => {
          Q.setFromAxisAngle(Z, yaw ?? rnd() * Math.PI * 2);
          M.compose(new THREE.Vector3(x, y, 0), Q, new THREE.Vector3(s, s, s * (0.94 + rnd() * 0.14)));
          // 나무마다 조금씩 다른 초록
          const w = rnd(), k = 0.78 + rnd() * 0.3;
          C.setRGB(k * (0.86 + 0.24 * w), k, k * (0.86 - 0.2 * w));
          meshes.forEach((me) => { me.setMatrixAt(i, M); if (me.material === leaf) me.setColorAt(i, C); });
        });
        for (const me of meshes) {
          me.castShadow = true; me.receiveShadow = true;
          me.computeBoundingSphere();
          this.scene.add(me);
        }
      }
    };
    put(this.trees, (v) => { const t = treeVariant(1001 + v * 77); return [[t.wood, bark], [t.leaf, leaf]]; });
    put(this.bushes.map(([x, y, s]) => [x, y, s, rnd() < 0.5 ? 0 : Math.PI]), (v) => [[bushVariant(501 + v * 31), leaf]]);
  }

  /** 사각 구역에 잔디 잎을 심는다. density = 포기/m^2, skip(x, y) 가 참이면 건너뜀. 화면 밖 구역은 그리지 않도록 나눠 만든다 */
  grass(x0, y0, x1, y1, density, skip) {
    const rnd = makeRnd(4242), pos = [], nor = [], col = [], CH = 8.4;
    for (let k = 0; k < 8; k++) { // 한 포기 = 잎 8장 (밑은 어둡고 끝은 밝게)
      const a = rnd() * Math.PI * 2, r = rnd() * 0.1, x = Math.cos(a * 3.1) * r, y = Math.sin(a * 3.1) * r;
      const h = 0.05 + rnd() * 0.06, w = 0.0045 + rnd() * 0.003, lean = 0.02 + rnd() * 0.05;
      const cx = Math.cos(a), cy = Math.sin(a);
      const base = [[x - cy * w, y + cx * w, 0], [x + cy * w, y - cx * w, 0]];
      const mid = base.map(([bx, by]) => [bx + cx * lean * 0.35, by + cy * lean * 0.35, h * 0.6]);
      const tip = [x + cx * lean, y + cy * lean, h];
      const t = [base[0], base[1], mid[1], base[0], mid[1], mid[0], mid[0], mid[1], tip];
      for (const p of t) { pos.push(...p); nor.push(cx * 0.3, cy * 0.3, 0.95); const c = 0.45 + 0.75 * (p[2] / h); col.push(c, c, c); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const mat = new THREE.MeshStandardMaterial({ color: 0x66752f, roughness: 0.8, vertexColors: true, side: THREE.DoubleSide });
    mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;\nfloat faceDirection = 1.0;');
    };
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1), C = new THREE.Color();
    this.grassChunks = [];
    for (let cx = x0; cx < x1 - 0.1; cx += CH) for (let cy = y0; cy < y1 - 0.1; cy += CH) {
      const w = Math.min(CH, x1 - cx), h = Math.min(CH, y1 - cy), n = Math.round(w * h * density);
      const me = new THREE.InstancedMesh(g, mat, n);
      let k = 0;
      for (let i = 0; i < n; i++) {
        const x = cx + rnd() * w, y = cy + rnd() * h, s = 0.7 + rnd() * 0.7;
        if (skip(x, y)) continue;
        M.compose(new THREE.Vector3(x, y, 0.004), Q.setFromAxisAngle(Z, rnd() * 6.283), new THREE.Vector3(1, 1, s));
        me.setMatrixAt(k, M);
        const v = 0.75 + rnd() * 0.5;
        me.setColorAt(k++, C.setRGB(v * (0.85 + rnd() * 0.4), v, v * 0.9));
      }
      me.count = k;
      me.receiveShadow = true;
      me.computeBoundingSphere();
      this.scene.add(me);
      this.grassChunks.push({ me, x: cx + w / 2, y: cy + h / 2 });
    }
  }
}
