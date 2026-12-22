// 관광지 코스 월드: 축소 명소 8곳을 잇는 순환 도로. World 의 충돌/내비/조명 기능을 그대로 쓴다.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { World } from './world.js';
import { Foliage } from './foliage.js';
import { GFX } from './gfx.js';
import { board } from './course.js';
import { LANDMARKS, windmill } from './landmarks.js';
import { makeBenchModel } from './models.js';

const ROAD_W = 5;
// 순환 도로 기준점 (반시계 방향, 출발선 = 첫 점)
const CTRL = [[0, -44], [28, -46], [52, -36], [58, -12], [41, 4], [52, 26], [37, 45], [10, 41], [-6, 23], [-24, 30], [-44, 46], [-62, 28], [-52, 6], [-62, -16], [-48, -40], [-24, -36]];
// 명소 위치와, 도로에서 멈출 지점을 찾을 기준 좌표
const PLACE = {
  gwanghwamun: { at: [15, -27], stop: [15, -46] },
  cheomseongdae: { at: [71, -25], stop: [56, -25] },
  torii: { at: [22, 6], stop: [41, 4] },
  taj: { at: [67, 45], stop: [48, 34] },
  pyramid: { at: [21, 26], stop: [19, 44] },
  pisa: { at: [-9, 43], stop: [-7, 23] },
  eiffel: { at: [-32, 12], stop: [-54, 13] },
  bigben: { at: [-42, -15], stop: [-62, -17] },
};

const curve = new THREE.CatmullRomCurve3(CTRL.map(([x, y]) => new THREE.Vector3(x, y, 0)), true, 'centripetal');
const N = 280, LEN = curve.getLength();
/** 도로 중심선 표본 (등간격): {x, y, tx, ty, s} */
export const ROAD = Array.from({ length: N }, (_, i) => {
  const p = curve.getPointAt(i / N), t = curve.getTangentAt(i / N);
  return { x: p.x, y: p.y, tx: t.x, ty: t.y, s: (i / N) * LEN };
});
export const TOUR_LENGTH = LEN;

export function nearestRoad(x, y) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < N; i++) { const d = (ROAD[i].x - x) ** 2 + (ROAD[i].y - y) ** 2; if (d < bd) { bd = d; best = i; } }
  return { i: best, d: Math.sqrt(bd), s: ROAD[best].s };
}

/** 명소별 정차 지점 (코스 순서) */
export const STOPS = Object.entries(PLACE).map(([id, P]) => {
  const n = nearestRoad(...P.stop), r = ROAD[n.i];
  return { id, name: LANDMARKS[id].name, x: r.x, y: r.y, i: n.i, s: n.s, at: P.at, yaw: Math.atan2(P.at[1] - r.y, P.at[0] - r.x), dist: Math.hypot(P.at[0] - r.x, P.at[1] - r.y) };
});

/** 순찰 경로: 정차 지점마다 도로를 따라가는 중간점(via)을 붙인다 */
export function tourRoute() {
  const legs = [], step = 3;
  let from = 0;
  const via = (a, b) => { const v = []; for (let i = a + step; i < b - 1; i += step) v.push({ x: ROAD[i % N].x, y: ROAD[i % N].y }); return v; };
  for (const s of STOPS) { legs.push({ x: s.x, y: s.y, yaw: s.yaw, scan: true, look: -0.24, name: s.name, via: via(from, s.i) }); from = s.i; }
  legs.push({ x: ROAD[1].x, y: ROAD[1].y, name: '결승선', via: via(from, N + 1) });
  return legs;
}

export class TourWorld extends World {
  _layout() {
    this.kind = 'tour';
    this.bounds = { x0: -80, x1: 80, y0: -65.6, y1: 65.6 };
    this.dock = { x: -7, y: -35, yaw: -Math.PI / 2 };
    this.zones = { site: { x0: -70, x1: 70, y0: -52, y1: 52, name: '관광 코스' } };
    STOPS.forEach((s, i) => { // 구경하는 사람들이 도는 구역: 정차 지점과 명소 사이
      const k = Math.min(0.42, 7 / s.dist), x = s.x + (s.at[0] - s.x) * k, y = s.y + (s.at[1] - s.y) * k;
      this.zones[`v${i}`] = { x0: x - 4.5, x1: x + 4.5, y0: y - 4.5, y1: y + 4.5, name: s.name };
    });
    this.marks = [];      // {id, name, group, size, h, x, y, obstacle}
    this.animated = [];
    this.glow = [];       // 야간에 은은하게 비추는 명소 재질
  }

  /** 도로 중심선에서 a~b m 떨어진 띠 */
  _ribbon(a, b, mat, z, from = 0, to = N) {
    const pos = [], uv = [], idx = [], tile = mat.userData.tile || [1, 1];
    for (let k = from; k <= to; k++) {
      const r = ROAD[k % N];
      for (const o of [a, b]) { const x = r.x + r.ty * o, y = r.y - r.tx * o; pos.push(x, y, z); uv.push(x / tile[0], y / tile[1]); }
      if (k < to) { const i = (k - from) * 2; idx.push(i, i + 1, i + 3, i, i + 3, i + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    if (g.attributes.normal.getZ(0) < 0) { g.index.array.reverse(); g.computeVertexNormals(); }
    return g;
  }

  _flat(geos, mat, layer) {
    mat.polygonOffset = true; mat.polygonOffsetFactor = -layer; mat.polygonOffsetUnits = -layer * 4;
    const m = new THREE.Mesh(geos.length > 1 ? mergeGeometries(geos) : geos[0], mat);
    m.receiveShadow = true;
    this.scene.add(m);
  }

  _build() {
    const M = this.mats;
    this.plane(-200, -200, 200, 200, M.grass, 0);
    this._flat([this._ribbon(-ROAD_W / 2 - 0.7, ROAD_W / 2 + 0.7, M.gravel, 0.004)], M.gravel, 3);
    this._flat([this._ribbon(-ROAD_W / 2, ROAD_W / 2, M.road, 0.006)], M.road, 5);
    const dash = [];
    for (let i = 0; i < N; i += 3) dash.push(this._ribbon(-0.06, 0.06, M.line, 0.008, i, i + 1));
    for (const s of [-1, 1]) dash.push(this._ribbon(s * 2.25 - 0.05, s * 2.25 + 0.05, M.line, 0.008));
    this._flat(dash, M.line, 7);

    this._hills();
    this._landmarks();
    this._arch();
    this._dock();
    this._lampPosts(STOPS.map((s) => this._beside(s.i - 4, -3.6 * this._sideOf(s))).concat([20, 60, 100, 135, 170, 205, 232, 262].map((i) => this._beside(i, 3.6))));
    this._green();
    this.roof = null; this.indoorLights = [];
  }

  /** 도로 i 번째 점에서 오른쪽으로 off m */
  _beside(i, off) { const r = ROAD[((i % N) + N) % N]; return [r.x + r.ty * off, r.y - r.tx * off]; }

  /** 명소가 도로 오른쪽이면 1, 왼쪽이면 -1 */
  _sideOf(st) { const r = ROAD[st.i]; return Math.sign((st.at[0] - r.x) * r.ty - (st.at[1] - r.y) * r.tx) || 1; }

  _hills() {
    const seg = 120, rings = [118, 135, 152, 170, 190, 215], pos = [], idx = [];
    const hgt = (a, k) => [0, 0.3, 0.75, 1, 0.85, 0.5][k] * (15 + 9 * Math.sin(a * 3 + 1) + 6 * Math.sin(a * 7 + 2) + 3.5 * Math.sin(a * 17));
    rings.forEach((R, k) => { for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2, r = R + 5 * Math.sin(a * 9 + k); pos.push(r * Math.cos(a), r * Math.sin(a) * 0.92, Math.max(-0.2, hgt(a, k)) - (k ? 0 : 0.3)); } });
    for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < seg; i++) { const a = k * seg + i, b = k * seg + (i + 1) % seg; idx.push(a, a + seg, b + seg, a, b + seg, b); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const uv = []; for (let i = 0; i < pos.length; i += 3) uv.push(pos[i] / 6 + pos[i + 2] / 9, pos[i + 1] / 6);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    if (g.attributes.normal.getZ(seg * 3) < 0) { g.index.array.reverse(); g.computeVertexNormals(); }
    this.scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x4d6236, roughness: 1 })));
  }

  _place(made, x, y, rot, kind) {
    const owner = { kind }, c = Math.cos(rot), s = Math.sin(rot);
    made.group.position.set(x, y, 0);
    made.group.rotation.z = rot;
    this.scene.add(made.group);
    for (const o of made.colliders) {
      this.obstacles.push({ cx: x + o.x * c - o.y * s, cy: y + o.x * s + o.y * c, hx: o.hx, hy: o.hy, rot: rot + o.rot, z0: 0, z1: o.h, occlude: o.occlude, collide: true, kind, owner });
    }
    if (made.update) this.animated.push(made.update);
    return owner;
  }

  _landmarks() {
    STOPS.forEach((st, i) => {
      const L = LANDMARKS[st.id], made = L.make();
      const rot = st.yaw - Math.PI / 2; // 정면(-y) 이 정차 지점을 보게
      const owner = this._place(made, st.at[0], st.at[1], rot, 'landmark');
      made.group.traverse((o) => { if (o.isMesh && !made.glow?.includes(o.material)) this.glow.push(o.material); });
      for (const m of made.glow || []) { m.emissive.set(0xffe9b8); m.emissiveMap = m.map; m.emissiveIntensity = 0; this.windowMats.push(m); }
      this.marks.push({ id: st.id, name: L.name, h: made.h, x: st.at[0], y: st.at[1], hx: made.size[0] / 2, hy: made.size[1] / 2, rot });
      this.detectables.push({ obj: made.group, cls: 'landmark', size: made.size, label: `landmark · ${L.name}`, obstacle: owner });
      // 이름판: 정차 지점 조금 앞 길가 (달려오는 로봇을 보게)
      const r = ROAD[(st.i + 3) % N], side = this._sideOf(st);
      const [bx, by] = this._beside(st.i + 3, side * 3.5);
      board(this, `${i + 1} ${L.name}`, bx, by, Math.atan2(-r.ty, -r.tx));
    });
    for (const m of new Set(this.glow)) { m.emissive.set(0xffd9a0).multiply(m.color); m.emissiveMap = m.map; m.emissiveIntensity = 0; }
    this._place(windmill(), -16, -16, -0.25, 'building');
  }

  /** 출발/결승 아치 */
  _arch() {
    const M = this.mats, r = ROAD[0], yaw = Math.atan2(r.ty, r.tx), nx = r.ty, ny = -r.tx, w = 3.4;
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 128;
    const g = cv.getContext('2d');
    g.fillStyle = '#10212b'; g.fillRect(0, 0, 1024, 128);
    for (let x = 0; x < 1024; x += 32) for (let k = 0; k < 2; k++) { g.fillStyle = ((x / 32) + k) % 2 ? '#fff' : '#111'; g.fillRect(x, k * 12, 32, 12); }
    g.fillStyle = '#36c2a0'; g.font = '800 74px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('START  ·  FINISH', 512, 80);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = GFX.anisotropy;
    const banner = new THREE.Mesh(new THREE.BoxGeometry(2 * w, 0.18, 0.85), M.post);
    const face = new THREE.PlaneGeometry(2 * w - 0.1, 0.8).rotateX(Math.PI / 2).translate(0, -0.095, 0), fm = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    banner.add(new THREE.Mesh(face, fm), new THREE.Mesh(face.clone().rotateZ(Math.PI), fm));
    banner.position.set(r.x, r.y, 3.55); banner.rotation.z = yaw + Math.PI / 2; banner.castShadow = true;
    this.scene.add(banner);
    for (const s of [-1, 1]) this.box(r.x + nx * s * w, r.y + ny * s * w, 0.28, 0.28, 4.1, M.post, { rot: yaw, kind: 'pole', occlude: false });
    // 체크무늬 결승선
    const geos = [[], []];
    for (let i = 0; i < 10; i++) for (let k = 0; k < 2; k++) {
      const p = new THREE.PlaneGeometry(0.25, 0.5).translate((k - 0.5) * 0.25, -2.25 + i * 0.5, 0).rotateZ(yaw).translate(r.x, r.y, 0.01);
      geos[(i + k) % 2].push(p);
    }
    this._flat(geos[0], new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.7 }), 9);
    this._flat(geos[1], new THREE.MeshStandardMaterial({ color: 0x101214, roughness: 0.7 }), 9);
  }

  _green() {
    let s = 2024; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const F = new Foliage(this.scene), used = [];
    /** 도로, 명소, 정차 지점에서 명소로 가는 시야를 비워 둠 */
    const ok = (x, y, gap) => {
      if (Math.abs(x) > 78 || Math.abs(y) > 63 || nearestRoad(x, y).d < 3.4 + gap) return false;
      if (Math.hypot(x - this.dock.x, y - this.dock.y) < 4 + gap || Math.hypot(x + 16, y + 16) < 6 + gap) return false;
      for (const m of this.marks) {
        const reach = m.id === 'torii' ? 9 : m.id === 'pyramid' ? 13 : Math.hypot(m.hx, m.hy);
        if (Math.hypot(x - m.x, y - m.y) < reach + 1.5 + gap) return false;
      }
      for (const st of STOPS) {
        const dx = st.at[0] - st.x, dy = st.at[1] - st.y, L = Math.hypot(dx, dy), t = ((x - st.x) * dx + (y - st.y) * dy) / L;
        const off = Math.abs((x - st.x) * dy - (y - st.y) * dx) / L;
        if (t > -8 && t < L && off < 4.5 + 0.35 * Math.max(0, t)) return false;
      }
      return used.every(([a, b, g]) => Math.hypot(a - x, b - y) > g + gap);
    };
    const tree = (x, y, k) => {
      F.tree(x, y, k); used.push([x, y, 2.2]);
      this.obstacles.push({ cx: x, cy: y, hx: 0.3, hy: 0.3, rot: 0, z0: 0, z1: 2.2, occlude: true, collide: true, kind: 'tree' });
      this.obstacles.push({ cx: x, cy: y, hx: 1.3 * k, hy: 1.3 * k, rot: 0, z0: 2.2 * k, z1: 4.6 * k, occlude: true, collide: false, kind: 'canopy' });
    };
    for (let i = 0; i < N; i += 5) for (const side of [-1, 1]) { // 가로수
      const [x, y] = this._beside(i, side * (5.6 + rnd() * 0.8));
      if (ok(x, y, 1.2)) tree(x, y, 0.95 + rnd() * 0.3);
    }
    for (let k = 0, n = 0; k < 900 && n < 95; k++) { const x = (rnd() - 0.5) * 154, y = (rnd() - 0.5) * 124; if (ok(x, y, 2)) { tree(x, y, 0.9 + rnd() * 0.65); n++; } }
    for (let k = 0, n = 0; k < 600 && n < 70; k++) {
      const x = (rnd() - 0.5) * 150, y = (rnd() - 0.5) * 120;
      if (!ok(x, y, 0.8)) continue;
      F.bush(x, y); used.push([x, y, 1.2]); n++;
      this.obstacles.push({ cx: x, cy: y, hx: 0.85, hy: 0.65, rot: 0, z0: 0, z1: 1.1, occlude: true, collide: true, kind: 'bush' });
    }
    F.build();
    const clear = (x, y) => { const d = nearestRoad(x, y).d; return d < 3.3 || d > 9 || this.marks.some((m) => Math.hypot(x - m.x, y - m.y) < (m.id === 'pyramid' ? 12.6 : m.id === 'torii' ? 8.6 : Math.max(m.hx, m.hy) + 0.6)); };
    if (GFX.grass) F.grass(-72, -56, 70, 58, 4, clear);
    // 정차 지점 근처 벤치
    for (const st of STOPS) {
      const b = makeBenchModel(); if (!b) break;
      const side = -this._sideOf(st), [x, y] = this._beside(st.i - 2, side * 4.1), rot = st.yaw + Math.PI / 2;
      b.group.position.set(x, y, 0); b.group.rotation.z = rot;
      this.scene.add(b.group);
      this.obstacles.push({ cx: x, cy: y, hx: b.size[0] / 2, hy: b.size[1] / 2, rot, z0: 0, z1: b.size[2], occlude: false, collide: true, kind: 'bench' });
    }
  }

  setNight(night) {
    super.setNight(night);
    if (!night) { this.scene.fog.near = 90; this.scene.fog.far = 340; }
    for (const m of new Set(this.glow)) m.emissiveIntensity = night ? 0.3 : 0; // 조명을 받는 명소
  }

  updateTerrain(dt) { for (const f of this.animated) f(dt); }

  zoneAt(x, y) {
    let best = null, bd = 24;
    for (const m of this.marks) { const d = Math.hypot(m.x - x, m.y - y); if (d < bd) { bd = d; best = m; } }
    return best ? best.name : this.zones.site.name;
  }

  /** 미니맵 바탕: 도로와 명소 번호 */
  drawMap(g, w2m, scale) {
    g.fillStyle = '#2f4a2a'; g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    g.beginPath(); ROAD.forEach((r, i) => { const [x, y] = w2m(r.x, r.y); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath();
    g.lineWidth = Math.max(4, ROAD_W * scale); g.strokeStyle = '#4a4e55'; g.stroke();
  }

  drawMapMarks(g, w2m) {
    STOPS.forEach((s, i) => {
      const [x, y] = w2m(...s.at);
      g.fillStyle = '#ffd23b'; g.beginPath(); g.arc(x, y, 7, 0, 7); g.fill();
      g.fillStyle = '#14181d'; g.font = '700 10px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(i + 1, x, y + 0.5);
    });
  }
}
