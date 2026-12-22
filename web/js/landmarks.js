// 세계 명소 축소 모형 (코드로 만든 모델, 외부 파일 없음).
// 로컬 좌표: 정면 = -y, 바닥 중심 = 원점, z 위. 각 함수는 {group, size, colliders, h} 를 돌려준다.
// colliders = [{x, y, hx, hy, rot, h, occlude}] (로컬 좌표)
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GFX } from './gfx.js';
import { applyTexture, weather, worldUV } from './textures.js';

const PI = Math.PI;
const makeRnd = (seed) => { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- 재질
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = GFX.anisotropy;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 돌쌓기 무늬. cols x rows 장, 줄마다 반 칸 어긋남. 색 지도와 줄눈 높이 지도를 함께 만든다 */
function blocks(rgb, cols, rows, { vary = 0.14, joint = 0.02, seed = 7, offset = true, dark = 0.55 } = {}) {
  const S = 512, draw = (bump) => (g) => {
    const rnd = makeRnd(seed), cw = S / cols, rh = S / rows, j = Math.max(1, S * joint / cols);
    const shade = (k) => (bump ? `rgb(${[0, 0, 0].map(() => Math.round(200 * k)).join()})` : `rgb(${rgb.map((c) => Math.min(255, Math.round(c * k))).join()})`);
    g.fillStyle = bump ? '#303030' : shade(dark); g.fillRect(0, 0, S, S);
    for (let r = 0; r < rows; r++) for (let c = -1; c <= cols; c++) {
      const k = 1 + (makeRnd(1 + ((r * 131 + ((c + cols) % cols) * 17 + seed) % 9973))() * 7919 % 1 - 0.5) * 2 * vary;
      g.fillStyle = shade(bump ? 1 : k);
      g.fillRect((c + (offset && r % 2 ? 0.5 : 0)) * cw + j / 2, r * rh + j / 2, cw - j, rh - j);
    }
    for (let i = 0; i < 9000; i++) {
      const d = rnd() < 0.5 ? 0 : 255;
      g.fillStyle = `rgba(${d},${d},${d},${rnd() * 0.1})`;
      g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 3, 1 + rnd() * 3);
    }
  };
  return { map: canvasTex(S, S, draw(false)), bumpMap: canvasTex(S, S, draw(true), false) };
}

function stone(rgb, cols, rows, tile, opt = {}, w = {}) {
  const m = new THREE.MeshStandardMaterial({ ...blocks(rgb, cols, rows, opt), bumpScale: opt.bump ?? 2, roughness: opt.rough ?? 0.9 });
  m.userData.tile = tile;
  return weather(m, { blotch: 0.22, scale: 2.5, grime: 0.55, ...w });
}

const plain = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...o });

/** 기와: 골이 내려가는 줄무늬 (u = 처마 방향, v = 경사 방향) */
function giwa() {
  const draw = (bump) => (g, S) => {
    const n = 4, w = S / n;
    for (let i = 0; i < n; i++) {
      const gr = g.createLinearGradient(i * w, 0, (i + 1) * w, 0);
      const c = bump ? ['#101010', '#202020', '#f0f0f0', '#f0f0f0', '#202020', '#101010'] : ['#26292d', '#34383d', '#6a7077', '#5d636a', '#34383d', '#26292d'];
      [0, 0.28, 0.42, 0.58, 0.72, 1].forEach((p, k) => gr.addColorStop(p, c[k]));
      g.fillStyle = gr; g.fillRect(i * w, 0, w, S);
    }
    for (let r = 0; r < 8; r++) { g.fillStyle = bump ? 'rgba(0,0,0,.6)' : 'rgba(0,0,0,.35)'; g.fillRect(0, r * S / 8, S, S / 90); }
  };
  return new THREE.MeshStandardMaterial({ map: canvasTex(512, 512, draw(false)), bumpMap: canvasTex(512, 512, draw(true), false), bumpScale: 5, roughness: 0.7, side: THREE.DoubleSide });
}

/** 단청 띠: 초록 바탕에 반복 무늬 */
function dancheong() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.7, map: canvasTex(256, 128, (g, w, h) => {
    g.fillStyle = '#2f6b57'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#17352c'; g.fillRect(0, h * 0.46, w, h * 0.05);
    for (let i = 0; i < 4; i++) {
      const x = (i + 0.5) * w / 4;
      for (const [r, c] of [[26, '#c8553a'], [19, '#e7e0c8'], [13, '#2c5f9a'], [6, '#e2a93b']]) { g.fillStyle = c; g.beginPath(); g.arc(x, h * 0.24, r, 0, 7); g.fill(); }
      g.fillStyle = '#b8452f'; g.fillRect(x - 9, h * 0.52, 18, h * 0.48);
      g.fillStyle = '#e7e0c8'; g.fillRect(x - 9, h * 0.8, 18, 5);
    }
  }) });
  m.userData.tile = [1.6, 0.8];
  return m;
}

// ---------------------------------------------------------------- 형상 도구
const box = (w, d, h, x = 0, y = 0, z = 0, rot = 0) => new THREE.BoxGeometry(w, d, h).rotateZ(rot).translate(x, y, z + h / 2);
const cyl = (rt, rb, h, seg, x = 0, y = 0, z = 0, open = false) => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open).rotateX(PI / 2).translate(x, y, z + h / 2);
const ball = (r, x, y, z, seg = 14) => new THREE.SphereGeometry(r, seg, Math.round(seg * 0.7)).translate(x, y, z);
/** 회전체: pts = [[반지름, z], ...]. uv = [둘레 반복, 높이 반복] 을 주면 그 무늬를 유지 */
function lathe(pts, seg, uv = null) {
  const g = new THREE.LatheGeometry(pts.map(([r, z]) => new THREE.Vector2(r, z)), seg).rotateX(PI / 2);
  if (uv) { // LatheGeometry 의 v 는 점 번호 기준이므로 실제 높이로 바꿈
    const a = g.attributes.uv, p = g.attributes.position, z0 = pts[0][1], H = pts.at(-1)[1] - z0;
    for (let i = 0; i < a.count; i++) a.setXY(i, a.getX(i) * uv[0], ((p.getZ(i) - z0) / H) * uv[1]);
    g.userData.keepUV = true;
  }
  return g;
}
/** 각진 면 그대로 음영 */
const flat = (g0) => { const g = g0.toNonIndexed(); g.computeVertexNormals(); return g; };
/** 두 점을 잇는 각목 */
function strut(a, b, t) {
  const d = b.clone().sub(a), L = d.length();
  return new THREE.BoxGeometry(t, t, L).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), d.normalize())).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}
/** 아치 구멍이 난 벽: x-z 평면 도형을 y 두께 d 로. holes = [{x, w, h, point}] (h = 꼭대기 높이) */
function archWall(w, h, d, holes, y = 0, z = 0) {
  const s = new THREE.Shape([[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]].map(([a, b]) => new THREE.Vector2(a, b)));
  for (const o of holes) s.holes.push(archPath(o, new THREE.Path()));
  return new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments: 10 }).rotateX(PI / 2).translate(0, y + d / 2, z);
}
function archPath({ x = 0, w, h, z = 0.001, point = false }, p) {
  const r = w / 2, sh = h - (point ? r * 1.25 : r);
  p.moveTo(x - r, z); p.lineTo(x + r, z); p.lineTo(x + r, sh);
  if (point) { p.quadraticCurveTo(x + r, sh + r * 0.75, x, h); p.quadraticCurveTo(x - r, sh + r * 0.75, x - r, sh); } else p.absarc(x, sh, r, 0, PI, false);
  p.lineTo(x - r, z);
  return p;
}
const archPanel = (o, y) => new THREE.ShapeGeometry(archPath(o, new THREE.Shape()), 10).rotateX(PI / 2).translate(0, y, 0);

/** 같은 재질끼리 합쳐 드로콜을 줄임 */
class Kit {
  constructor() { this.by = new Map(); this.group = new THREE.Group(); this.colliders = []; }
  add(mat, ...geos) { if (!this.by.has(mat)) this.by.set(mat, []); this.by.get(mat).push(...geos); return this; }
  /** 정면(-y) 기준으로 만든 조각을 4방향으로 */
  four(mat, make) { for (let i = 0; i < 4; i++) this.add(mat, ...[make()].flat().map((g) => g.rotateZ(i * PI / 2))); return this; }
  solid(x, y, hx, hy, h, rot = 0, occlude = true) { this.colliders.push({ x, y, hx, hy, h, rot, occlude }); return this; }
  build(size, h) {
    for (const [mat, list] of this.by) {
      const geos = list.map((g0) => {
        const keep = g0.userData.keepUV, g = g0.index ? g0.toNonIndexed() : g0;
        for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
        if (mat.userData.tile && !keep) worldUV(g, mat.userData.tile);
        g.clearGroups();
        return g;
      });
      const m = new THREE.Mesh(mergeGeometries(geos), mat);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
    }
    return { group: this.group, size, h, colliders: this.colliders };
  }
}

/** 한옥 우진각 지붕: 처마 W x D, 용마루 길이 ridge, 높이 H, 귀솟음 lift. 곡면 위쪽 + 처마 두께 */
function hanokRoof(K, roof, trim, W, D, H, ridge, lift, z) {
  const NU = 28, NV = 10;
  const side = (len, dep, r0, sgn, alongX) => {
    const pos = [], uv = [], idx = [];
    for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
      const u = (i / NU) * 2 - 1, v = j / NV;
      const c = Math.abs(u) ** 5 * (1 - v) ** 2;
      const a = u * ((len / 2) * (1 - v) + (r0 / 2) * v), b = sgn * (alongX ? (dep / 2) * (1 - v) : ridge / 2 + (dep / 2 - ridge / 2) * (1 - v));
      const kx = 1 + 0.03 * c, ky = 1 + 0.05 * c; // 네 면이 같은 값을 써야 추녀에서 틈이 안 생김
      const zz = H * (0.55 * v + 0.45 * v * v * v) + lift * c;
      pos.push(...(alongX ? [a * kx, b * ky, zz] : [b * kx, a * ky, zz]));
      uv.push(a, (v * Math.hypot(H, dep / 2)) / 2.4);
    }
    for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
      const p = j * (NU + 1) + i, q = p + NU + 1;
      const t = [p, p + 1, q + 1, p, q + 1, q];
      if ((sgn > 0) === alongX) t.reverse();
      idx.push(...t);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    g.userData.keepUV = true;
    return g.translate(0, 0, z);
  };
  const parts = () => [side(W, D, ridge, -1, true), side(W, D, ridge, 1, true), side(D, W, 0, -1, false), side(D, W, 0, 1, false)];
  K.add(roof, ...parts());
  for (const g of parts()) { g.userData.keepUV = false; K.add(trim.under, g.translate(0, 0, -0.14)); }
  // 용마루와 추녀마루 (흰 양성바름)
  K.add(trim.ridge, box(ridge + 0.5, 0.28, 0.42, 0, 0, z + H - 0.08));
  for (const sx of [-1, 1]) {
    K.add(trim.dark, box(0.3, 0.34, 0.75, sx * (ridge / 2 + 0.2), 0, z + H - 0.05)); // 취두
    for (const sy of [-1, 1]) {
      let prev = null;
      for (let j = 0; j <= 8; j++) {
        const v = j / 8, c = (1 - v) ** 2;
        const p = V(sx * ((W / 2) * (1 - v) + (ridge / 2) * v) * (1 + 0.03 * c), sy * (D / 2) * (1 - v) * (1 + 0.05 * c), z + H * (0.55 * v + 0.45 * v ** 3) + lift * c + 0.08);
        if (prev) K.add(trim.ridge, strut(prev, p, 0.2));
        prev = p;
      }
    }
  }
}

// ---------------------------------------------------------------- 1. 광화문
function gwanghwamun() {
  const K = new Kit();
  const granite = stone([196, 190, 178], 4, 5, [3.4, 2.3], { vary: 0.1 });
  const roof = giwa(), band = dancheong(), red = plain(0x7d2f22), green = plain(0x2d5b48), white = plain(0xd9d5ca, { roughness: 0.9 }), dark = plain(0x2c2f33), brick = stone([120, 112, 102], 10, 14, [2, 1.2]);
  red.side = green.side = THREE.DoubleSide;
  const trim = { under: green, ridge: white, dark };
  const holes = [{ w: 2.6, h: 3.2 }, { x: -4.7, w: 2.1, h: 2.7 }, { x: 4.7, w: 2.1, h: 2.7 }];
  K.add(granite, archWall(16, 4.1, 6.4, holes), box(16.4, 6.8, 0.22, 0, 0, 4.1));
  // 홍예문 테두리
  for (const o of holes) for (const y of [-3.24, 3.24]) {
    let a = null;
    for (let i = 0; i <= 12; i++) {
      const t = (i / 12) * PI, r = o.w / 2 + 0.12, p = V((o.x || 0) + r * Math.cos(t), y, o.h - o.w / 2 + r * Math.sin(t));
      if (a) K.add(white, strut(a, p, 0.2));
      a = p;
    }
  }
  for (const y of [-3.2, 3.2]) K.add(brick, box(16.2, 0.28, 0.62, 0, y, 4.32));
  for (const x of [-8, 8]) K.add(brick, box(0.28, 6.4, 0.62, x, 0, 4.32));
  const storey = (w, d, z, h, nx) => {
    K.add(red, box(w - 0.5, d - 0.5, h, 0, 0, z));
    for (let i = 0; i <= nx; i++) for (const y of [-d / 2, d / 2]) K.add(red, cyl(0.17, 0.19, h, 10, -w / 2 + (i * w) / nx, y, z));
    for (const x of [-w / 2, w / 2]) K.add(red, cyl(0.17, 0.19, h, 10, x, 0, z));
    // 창호 살
    for (let i = 0; i < nx; i++) for (const y of [-(d / 2 - 0.22), d / 2 - 0.22]) K.add(green, box(w / nx - 0.55, 0.05, h * 0.62, -w / 2 + ((i + 0.5) * w) / nx, y, z + h * 0.2));
    K.add(band, box(w + 0.5, d + 0.5, 0.55, 0, 0, z + h - 0.05), box(w + 1.1, d + 1.1, 0.25, 0, 0, z + h + 0.5));
  };
  storey(12.6, 4.2, 4.3, 1.75, 6);
  hanokRoof(K, roof, trim, 16.4, 7.8, 1.7, 9.6, 0.65, 6.65);
  storey(10.6, 3.0, 7.7, 1.15, 5);
  hanokRoof(K, roof, trim, 14.2, 6.4, 2.5, 7.4, 0.6, 9.4);
  // 현판
  const sign = plain(0xffffff, { map: canvasTex(256, 96, (g) => {
    g.fillStyle = '#14110f'; g.fillRect(0, 0, 256, 96); g.strokeStyle = '#7d2f22'; g.lineWidth = 8; g.strokeRect(4, 4, 248, 88);
    g.fillStyle = '#d9b25a'; g.font = '700 62px "Noto Serif KR", "Batang", serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('광화문', 128, 52);
  }) });
  K.add(sign, new THREE.PlaneGeometry(1.9, 0.7).rotateX(PI / 2 + 0.12).translate(0, -1.95, 8.55));
  for (const [a, b] of [[-8, -5.75], [-3.65, -1.3], [1.3, 3.65], [5.75, 8]]) K.solid((a + b) / 2, 0, (b - a) / 2, 3.2, 4.3);
  return K.build([16, 6.8, 11.9], 11.9);
}

// ---------------------------------------------------------------- 2. 첨성대 (실물 크기)
function cheomseongdae() {
  const K = new Kit();
  const g = stone([178, 166, 146], 8, 9, [2.4, 2.7], { vary: 0.16, seed: 21 }, { grime: 0.8 });
  g.map.repeat.set(1, 1);
  K.add(g, box(5.4, 5.4, 0.4, 0, 0, 0), box(5.0, 5.0, 0.4, 0, 0, 0.4));
  const prof = [[2.46, 0.8], [2.42, 1.6], [2.34, 2.5], [2.2, 3.4], [2.02, 4.3], [1.82, 5.2], [1.62, 6.1], [1.5, 6.9], [1.43, 7.6], [1.42, 8.2]];
  K.add(g, lathe(prof, 40, [3, 3]));
  K.add(g, cyl(1.42, 1.42, 0.02, 32, 0, 0, 8.19));
  for (const z of [8.2, 8.52]) { // 우물 정(井)자 돌 두 단
    const o = z > 8.4 ? 0 : 1;
    for (const s of [-1, 1]) K.add(g, box(3.1, 0.34, 0.32, 0, s * 1.05, z), box(0.34, 3.1, 0.32, s * 1.05, 0, z + (o ? 0 : 0)));
  }
  // 남쪽 창
  const dark = plain(0x0d0b09), y = -2.06;
  K.add(dark, box(0.92, 0.3, 0.95, 0, y, 4.1));
  for (const s of [-1, 1]) K.add(g, box(0.16, 0.34, 1.2, s * 0.54, y - 0.06, 3.98));
  K.add(g, box(1.3, 0.34, 0.16, 0, y - 0.06, 5.05), box(1.3, 0.34, 0.16, 0, y - 0.06, 3.94));
  K.solid(0, 0, 2.7, 2.7, 8.8);
  return K.build([5.0, 5.0, 8.8], 8.8);
}

// ---------------------------------------------------------------- 3. 이쓰쿠시마 도리이 + 연못
function torii() {
  const K = new Kit();
  const red = weather(plain(0xc2401c, { roughness: 0.6 }), { blotch: 0.18, scale: 1.2, grime: 0.5 }), bark = plain(0x4a3a2c, { roughness: 1 }), cap = plain(0x2a2320), rock = stone([128, 124, 116], 3, 3, [1.6, 1.6], { vary: 0.2 });
  const H = 7.6;
  for (const s of [-1, 1]) {
    const x = s * 3.6;
    K.add(red, lathe([[0.62, 0], [0.52, 0.5], [0.46, 2.5], [0.42, 5.6], [0.44, H - 0.9]], 18).translate(x, 0, 0));
    for (const y of [-1.75, 1.75]) {
      K.add(red, cyl(0.21, 0.27, 4.0, 14, x, y, 0));
      K.add(cap, cyl(0.02, 0.36, 0.22, 4, x, y, 4.0));
    }
    for (const z of [1.5, 3.3]) K.add(red, box(0.16, 4.2, 0.3, x, 0, z));
  }
  K.add(red, box(9.0, 0.3, 0.5, 0, 0, 5.2), box(0.5, 0.34, 0.75, 0, 0, 5.7));
  // 위쪽 휘어진 보: 끝이 올라감
  const beam = (len, d, h, z, rise, mat) => {
    const g = new THREE.BoxGeometry(len, d, h, 24, 1, 1), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const t = Math.abs(p.getX(i)) / (len / 2); p.setZ(i, p.getZ(i) + rise * t ** 2.6); p.setX(i, p.getX(i) * (1 + 0.02 * Math.sign(p.getZ(i)))); }
    g.computeVertexNormals();
    K.add(mat, g.translate(0, 0, z));
  };
  beam(11.0, 0.62, 0.42, H - 0.75, 0.55, red);
  beam(11.7, 0.75, 0.36, H - 0.36, 0.62, red);
  beam(12.3, 1.35, 0.2, H - 0.06, 0.7, bark);
  beam(12.4, 0.35, 0.22, H + 0.13, 0.72, cap);
  const plate = plain(0x1d1712);
  K.add(plate, box(0.75, 0.12, 1.0, 0, -0.24, 5.62));
  // 연못
  const R = 8.2;
  const ripple = canvasTex(256, 256, (g, S) => {
    g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
    const rnd = makeRnd(5);
    for (let i = 0; i < 420; i++) {
      const x = rnd() * S, y = rnd() * S, r = 5 + rnd() * 16, k = rnd() < 0.5 ? 255 : 0;
      for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
        const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        gr.addColorStop(0, `rgba(${k},${k},${k},.16)`); gr.addColorStop(1, `rgba(${k},${k},${k},0)`);
        g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, 2 * r, 2 * r);
      }
    }
  }, false);
  const water = new THREE.MeshStandardMaterial({ color: 0x1f3d3a, roughness: 0.06, metalness: 0.35, bumpMap: ripple, bumpScale: 1.4 });
  water.userData.tile = [3.2, 3.2];
  K.add(water, new THREE.CircleGeometry(R, 48).translate(0, 0, 0.09));
  const rnd = makeRnd(31);
  for (let i = 0; i < 54; i++) {
    const a = (i / 54) * PI * 2, s = 0.42 + rnd() * 0.26;
    K.add(rock, new THREE.IcosahedronGeometry(s, 1).scale(1, 0.8 + rnd() * 0.4, 0.55).rotateZ(rnd() * 6).translate(Math.cos(a) * (R + rnd() * 0.25), Math.sin(a) * (R + rnd() * 0.25), 0.1));
  }
  for (let i = 0; i < 4; i++) K.solid(0, 0, R + 0.4, 3.5, 0.45, (i * PI) / 4, false);
  for (const s of [-1, 1]) K.solid(s * 3.6, 0, 0.45, 0.45, H);
  const out = K.build([12, 4, 8.6], 8.4);
  out.update = (dt) => { ripple.offset.x += dt * 0.018; ripple.offset.y += dt * 0.011; };
  return out;
}

// ---------------------------------------------------------------- 4. 타지마할
function tajMahal() {
  const K = new Kit();
  const marble = stone([222, 216, 205], 4, 6, [3, 3], { vary: 0.035, dark: 0.86, bump: 0.6, rough: 0.45 }, { blotch: 0.07, grime: 0.15 });
  const shade = plain(0xa9a196, { roughness: 0.8, side: THREE.DoubleSide }), inlay = plain(0x8a7a66), gold = plain(0xc79a3a, { metalness: 0.9, roughness: 0.3 }), red = stone([158, 96, 74], 5, 6, [3, 2.4]);
  const water = new THREE.MeshStandardMaterial({ color: 0x24484c, roughness: 0.05, metalness: 0.35 });
  const onion = (r, h, z, x = 0, y = 0) => {
    const pr = [[0.86, 0], [0.97, 0.12], [1.0, 0.26], [0.95, 0.42], [0.8, 0.57], [0.58, 0.7], [0.36, 0.81], [0.17, 0.91], [0.05, 1.0], [0, 1.02]];
    K.add(marble, lathe(pr.map(([a, b]) => [a * r, b * h]), 32).translate(x, y, z));
    K.add(gold, cyl(0.02 * r + 0.01, 0.05 * r + 0.01, h * 0.28, 8, x, y, z + h), ball(0.075 * r + 0.015, x, y, z + h * 1.1, 8));
  };
  K.add(red, box(17.4, 17.4, 0.35, 0, 0, 0));
  const P = 1.25;
  K.add(marble, box(15.6, 15.6, P - 0.35, 0, 0, 0.35));
  K.four(shade, () => Array.from({ length: 13 }, (_, i) => archPanel({ x: -7 + i * 1.166, w: 0.7, h: 0.72, point: true }, -7.815).translate(0, 0, 0.42)));
  // 본체: 모서리를 깎은 정사각형
  const B = 4.5, C = 1.5, H = 5.0;
  const s = new THREE.Shape([[-B + C, -B], [B - C, -B], [B, -B + C], [B, B - C], [B - C, B], [-B + C, B], [-B, B - C], [-B, -B + C]].map(([x, y]) => new THREE.Vector2(x, y)));
  K.add(marble, new THREE.ExtrudeGeometry(s, { depth: H, bevelEnabled: false }).translate(0, 0, P));
  K.four(marble, () => [archWall(3.7, 5.9, 0.35, [{ w: 2.35, h: 4.7, point: true }], -B - 0.35, P), ...[-1.72, 1.72].map((x) => cyl(0.07, 0.07, 6.6, 8, x, -B - 0.5, P))]);
  K.four(shade, () => {
    const out = [archPanel({ w: 2.4, h: 4.75, point: true }, -B - 0.04).translate(0, 0, P)];
    for (const x of [-2.42, 2.42]) for (const z of [0.25, 2.55]) out.push(archPanel({ x, w: 0.82, h: 1.95, point: true }, -B - 0.015).translate(0, 0, P + z));
    return out;
  });
  K.four(shade, () => [0.25, 2.55].map((z) => archPanel({ w: 1.05, h: 1.95, point: true }, -((2 * B - C) / Math.SQRT2) - 0.015).rotateZ(PI / 4).translate(0, 0, P + z)));
  K.four(inlay, () => [archPanel({ w: 0.8, h: 1.7, point: true }, -B - 0.06).translate(0, 0, P + 0.05), box(3.72, 0.02, 0.1, 0, -B - 0.535, P + 5.35)]);
  K.add(marble, box(2 * B + 0.12, 2 * (B - C), 0.28, 0, 0, P + H), box(2 * (B - C), 2 * B + 0.12, 0.28, 0, 0, P + H));
  K.add(marble, cyl(2.05, 2.05, 1.5, 32, 0, 0, P + H), cyl(2.16, 2.16, 0.14, 32, 0, 0, P + H + 1.42));
  onion(2.42, 3.9, P + H + 1.5);
  for (const x of [-2.75, 2.75]) for (const y of [-2.75, 2.75]) {
    for (let i = 0; i < 8; i++) K.add(marble, cyl(0.055, 0.055, 0.8, 6, x + 0.62 * Math.cos(i * PI / 4), y + 0.62 * Math.sin(i * PI / 4), P + H));
    K.add(marble, cyl(0.85, 0.85, 0.09, 16, x, y, P + H + 0.8));
    onion(0.74, 1.05, P + H + 0.89, x, y);
  }
  for (const x of [-7.1, 7.1]) for (const y of [-7.1, 7.1]) {
    K.add(marble, cyl(0.36, 0.52, 7.2, 18, x, y, P));
    for (const z of [2.4, 4.8, 7.1]) K.add(marble, cyl(0.62, 0.45, 0.2, 18, x, y, P + z));
    for (let i = 0; i < 6; i++) K.add(marble, cyl(0.04, 0.04, 0.62, 6, x + 0.36 * Math.cos(i * PI / 3), y + 0.36 * Math.sin(i * PI / 3), P + 7.3));
    K.add(marble, cyl(0.54, 0.54, 0.07, 16, x, y, P + 7.92));
    onion(0.42, 0.62, P + 7.99, x, y);
  }
  // 앞쪽 수로
  K.add(red, box(3.0, 5.6, 0.16, 0, -11.9, 0)); K.add(water, box(2.4, 5.0, 0.04, 0, -11.9, 0.15));
  K.solid(0, 0, 8.7, 8.7, 6).solid(0, -11.9, 1.5, 2.8, 0.2, 0, false);
  return K.build([15.6, 15.6, 12.4], 12.4);
}

// ---------------------------------------------------------------- 5. 피라미드
function pyramid() {
  const K = new Kit();
  const lime = stone([205, 178, 132], 8, 16, [5.2, 5.76], { vary: 0.13, seed: 11, dark: 0.6 }, { blotch: 0.16, scale: 5, grime: 0.15 });
  const sand = plain(0xcdb081, { roughness: 1 });
  applyTexture(sand, 'gravel', { keepColor: true, normal: 0.8 });
  sand.userData.tile = [2.5, 2.5];
  const rnd = makeRnd(77);
  const pile = (x, y, half, h, step) => {
    const n = Math.round(h / step);
    for (let i = 0; i < n; i++) {
      const w = 2 * half * (1 - i / n) + (rnd() - 0.5) * 0.05;
      K.add(lime, box(w, w, step, x + (rnd() - 0.5) * 0.04, y + (rnd() - 0.5) * 0.04, i * step));
    }
  };
  K.add(sand, new THREE.CircleGeometry(12.6, 40).translate(0, 0, 0.03));
  pile(0, 0, 8, 10.2, 0.36);
  pile(9.6, -5.4, 1.7, 2.1, 0.3);
  // 입구
  const dark = plain(0x17110a);
  K.add(lime, box(1.7, 1.1, 1.5, 0, -7.6, 0.4)); K.add(dark, box(0.7, 0.05, 0.95, 0, -8.17, 0.45));
  // 기울어진 면에 맞춰 층층이 충돌체
  for (let i = 0; i < 5; i++) K.solid(0, 0, 8 * (1 - i * 0.19), 8 * (1 - i * 0.19), 10.2 * (i + 1) * 0.19);
  K.solid(9.6, -5.4, 1.7, 1.7, 2.1);
  return K.build([15, 15, 10.2], 10.2);
}

// ---------------------------------------------------------------- 6. 피사의 사탑
function pisa() {
  const K = new Kit(), T = new Kit();
  const marble = stone([228, 220, 204], 10, 12, [2.4, 2.4], { vary: 0.06, dark: 0.8, bump: 0.8, rough: 0.6 }, { blotch: 0.12, grime: 0.3 });
  const inner = plain(0xb9ae9b, { roughness: 0.85 }), dark = plain(0x3a322a), lawn = plain(0x9c9486);
  const R = 2.05, colonnade = (z, h, r, n, rc, open) => {
    const w = (2 * PI * r) / n, ar = w / 2;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * PI, b = ((i + 0.5) / n) * 2 * PI;
      T.add(marble, cyl(rc, rc, h - ar, 8, r * Math.cos(a), r * Math.sin(a), z));
      T.add(marble, box(rc * 3, rc * 3, 0.06, r * Math.cos(a), r * Math.sin(a), z + h - ar - 0.03, a));
      T.add(marble, new THREE.TorusGeometry(ar, rc * 0.85, 5, 8, PI).rotateX(PI / 2).rotateZ(b + PI / 2).translate(r * Math.cos(b), r * Math.sin(b), z + h - ar));
    }
    if (open) T.add(marble, cyl(r + rc, r + rc, 0.12, 40, 0, 0, z + h), cyl(r + rc + 0.12, r + rc + 0.12, 0.1, 40, 0, 0, z + h + 0.1));
  };
  T.add(marble, cyl(R + 0.35, R + 0.45, 0.35, 40));
  T.add(marble, cyl(R, R, 2.35, 40, 0, 0, 0.35));
  colonnade(0.35, 2.3, R + 0.06, 15, 0.09, true);
  let z = 2.87;
  for (let k = 0; k < 6; k++) { T.add(inner, cyl(1.62, 1.62, 1.44, 36, 0, 0, z)); colonnade(z, 1.22, R, 30, 0.052, true); z += 1.44; }
  T.add(marble, cyl(1.42, 1.42, 1.9, 32, 0, 0, z)); colonnade(z, 1.7, 1.47, 12, 0.06, true);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * 2 * PI + 0.26; T.add(dark, box(0.5, 0.06, 1.0, 1.43 * Math.cos(a), 1.43 * Math.sin(a), z + 0.25, a + PI / 2)); }
  const top = z + 1.95;
  const tower = T.build([1, 1, 1], 1).group;
  tower.rotation.y = 3.97 * PI / 180; // 실제 기울기 약 4도
  tower.position.z = -0.12;
  K.add(lawn, cyl(3.3, 3.3, 0.12, 40));
  K.solid(0, 0, 2.5, 2.5, 7).solid(0.62, 0, 2.2, 2.2, top);
  const out = K.build([4.8, 4.8, top], top);
  out.group.add(tower);
  return out;
}

// ---------------------------------------------------------------- 7. 에펠탑
function eiffel() {
  const K = new Kit();
  const iron = plain(0x6e5540, { roughness: 0.55, metalness: 0.45 }), deck = plain(0x5a4534, { roughness: 0.6, metalness: 0.4 }), stoneM = stone([190, 180, 160], 4, 3, [1.6, 1.2]);
  const S = 1 / 16, lv = [[0, 62.5, 25], [57, 35, 16], [115, 18.5, 9.5], [276, 6.5, 6.5]].map(([z, w, l]) => [z * S, w * S, l * S]);
  const Z = (t) => t, mix = (a, b, t) => a + (b - a) * t;
  // 각 층 사이 곡선 보간: 아래로 갈수록 벌어짐
  const at = (z) => {
    for (let i = 0; i < 3; i++) if (z <= lv[i + 1][0] || i === 2) {
      const t = (z - lv[i][0]) / (lv[i + 1][0] - lv[i][0]), e = i === 2 ? 1 - (1 - t) ** 1.9 : 1 - (1 - t) ** 1.25;
      return [mix(lv[i][1], lv[i + 1][1], e), mix(lv[i][2], lv[i + 1][2], e)];
    }
    return null;
  };
  const cell = (pa, pb, t, inner) => { // pa/pb = 아래/위 4 꼭짓점
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      K.add(iron, strut(pa[i], pb[i], t), strut(pa[i], pb[j], t * inner), strut(pa[j], pb[i], t * inner), strut(pb[i], pb[j], t * inner));
    }
  };
  const quad = (sx, sy, z) => { const [w, l] = at(Z(z)); return [[w, w], [w - l, w], [w - l, w - l], [w, w - l]].map(([x, y]) => V(sx * x, sy * y, z)); };
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    for (const [a, b, n] of [[0.25, lv[1][0], 6], [lv[1][0], lv[2][0], 6]]) for (let i = 0; i < n; i++) cell(quad(sx, sy, mix(a, b, i / n)), quad(sx, sy, mix(a, b, (i + 1) / n)), 0.085, 0.6);
    const c = 3.12; K.add(stoneM, box(1.95, 1.95, 0.3, sx * c, sy * c, 0));
    K.solid(sx * c, sy * c, 0.98, 0.98, 3.4);
  }
  const sq = (z) => { const [w] = at(z); return [V(w, w, z), V(-w, w, z), V(-w, -w, z), V(w, -w, z)]; };
  for (let i = 0; i < 22; i++) {
    const f = (k) => mix(lv[2][0], lv[3][0], 1 - (1 - k / 22) ** 1.15);
    cell(sq(f(i)), sq(f(i + 1)), 0.085 - i * 0.0018, 0.6);
  }
  // 전망층
  for (const [z, w, h] of [[lv[1][0], 2.42, 0.34], [lv[2][0], 1.42, 0.26], [lv[3][0], 0.6, 0.3]]) {
    K.add(deck, box(2 * w, 2 * w, h * 0.4, 0, 0, z - 0.05), box(2 * w - 0.25, 2 * w - 0.25, h, 0, 0, z));
    K.four(iron, () => [box(2 * w, 0.03, 0.03, 0, -w, z + h * 0.95), ...Array.from({ length: Math.round(w * 9) }, (_, i, a) => box(0.02, 0.02, h * 0.95, -w + ((i + 0.5) * 2 * w) / Math.round(w * 9), -w, z))]);
  }
  // 1층 아래 장식 아치
  K.four(iron, () => {
    const g = [], y = -3.05, p = (r, t) => V(r * Math.cos(t) * 1.02, y + 0.72 * Math.sin(t) * 1.0, 0.75 + (r - 0.0) * Math.sin(t) * 1.02);
    let a = null, b = null;
    for (let i = 0; i <= 18; i++) {
      const t = 0.12 + (i / 18) * (PI - 0.24), c = p(2.28, t), d = p(2.56, t);
      if (a) g.push(strut(a, c, 0.06), strut(b, d, 0.06), strut(a, d, 0.03), strut(c, d, 0.03));
      a = c; b = d;
    }
    return g;
  });
  const T = lv[3][0];
  K.add(iron, lathe([[0.42, 0.3], [0.4, 0.55], [0.22, 0.85], [0.1, 1.0]], 12).translate(0, 0, T), cyl(0.03, 0.08, 2.2, 8, 0, 0, T + 0.95));
  return K.build([7.8, 7.8, 20.4], 20.4);
}

// ---------------------------------------------------------------- 8. 빅벤 (엘리자베스 타워)
function bigBen() {
  const K = new Kit();
  const lime = stone([201, 172, 122], 8, 12, [1.6, 1.6], { vary: 0.08, bump: 1 }, { blotch: 0.2, grime: 0.5 });
  const trim = plain(0xb99a62, { roughness: 0.8 }), dark = plain(0x3c3a36), slate = plain(0x3f474c, { roughness: 0.5, metalness: 0.35 }), gold = plain(0xc79a3a, { metalness: 0.9, roughness: 0.35 });
  const W = 1.3, H = 9.4;
  K.add(lime, box(2 * W, 2 * W, H), box(2 * W + 0.3, 2 * W + 0.3, 0.5));
  K.four(trim, () => {
    const g = [];
    for (let i = 0; i <= 6; i++) g.push(box(0.09, 0.1, H - 0.5, -W + (i * 2 * W) / 6, -W - 0.04, 0.5));
    for (let z = 1.9; z < H; z += 1.5) g.push(box(2 * W + 0.1, 0.12, 0.1, 0, -W - 0.04, z));
    return g;
  });
  K.four(dark, () => {
    const g = [];
    for (let i = 0; i < 6; i++) for (let z = 0.75; z < H - 1; z += 1.5) g.push(archPanel({ x: -W + ((i + 0.5) * 2 * W) / 6, w: 0.15, h: 0.95, point: true }, -W - 0.012).translate(0, 0, z));
    return g;
  });
  for (const x of [-W, W]) for (const y of [-W, W]) K.add(lime, cyl(0.2, 0.2, H + 2.9, 8, x, y, 0)), K.add(trim, cyl(0.01, 0.2, 0.75, 8, x, y, H + 2.9));
  // 시계층
  const C = 1.48;
  K.add(trim, box(2 * C + 0.2, 2 * C + 0.2, 0.18, 0, 0, H), box(2 * C + 0.2, 2 * C + 0.2, 0.18, 0, 0, H + 2.75));
  K.add(lime, box(2 * C, 2 * C, 2.6, 0, 0, H + 0.15));
  const face = new THREE.MeshStandardMaterial({ roughness: 0.4, map: canvasTex(512, 512, (g, S) => {
    const c = S / 2, ring = (r, col) => { g.fillStyle = col; g.beginPath(); g.arc(c, c, r, 0, 7); g.fill(); };
    g.fillStyle = '#c79a3a'; g.fillRect(0, 0, S, S); g.fillStyle = '#1d2a44'; g.fillRect(14, 14, S - 28, S - 28);
    ring(246, '#c79a3a'); ring(236, '#1d2a44'); ring(226, '#f3eedd');
    g.strokeStyle = '#1d2a44'; g.fillStyle = '#1d2a44';
    g.lineWidth = 4; g.beginPath(); g.arc(c, c, 150, 0, 7); g.stroke();
    for (let i = 0; i < 60; i++) { g.save(); g.translate(c, c); g.rotate((i * PI) / 30); g.fillRect(-2, -222, i % 5 ? 3 : 7, i % 5 ? 12 : 20); g.restore(); }
    g.font = '700 40px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'].forEach((t, i) => { g.save(); g.translate(c, c); g.rotate((i * PI) / 6); g.fillText(t, 0, -176); g.restore(); });
  }) });
  K.four(face, () => { const g = new THREE.PlaneGeometry(2.3, 2.3).rotateX(PI / 2).translate(0, -C - 0.015, H + 1.45); g.userData.keepUV = true; return g; });
  // 종루
  const Z0 = H + 2.93;
  K.add(dark, box(2 * W - 0.5, 2 * W - 0.5, 1.2, 0, 0, Z0));
  K.four(trim, () => archWall(2 * W, 1.25, 0.14, [-0.98, -0.49, 0, 0.49, 0.98].map((x) => ({ x, w: 0.36, h: 1.05, point: true })), -W + 0.07, Z0));
  const pyr = (w0, w1, h, z, m) => K.add(m, flat(new THREE.CylinderGeometry(w1 * Math.SQRT2, w0 * Math.SQRT2, h, 4, 1).rotateY(PI / 4).rotateX(PI / 2).translate(0, 0, z + h / 2)));
  pyr(W + 0.12, 0.72, 1.35, Z0 + 1.25, slate);
  K.add(gold, box(1.55, 1.55, 0.08, 0, 0, Z0 + 2.58));
  K.add(dark, box(1.0, 1.0, 0.55, 0, 0, Z0 + 2.64)); K.four(gold, () => [-0.5, -0.25, 0, 0.25, 0.5].map((x) => box(0.05, 0.05, 0.55, x, -0.52, Z0 + 2.64)));
  pyr(0.68, 0.02, 1.9, Z0 + 3.19, slate);
  K.add(gold, cyl(0.015, 0.03, 0.7, 6, 0, 0, Z0 + 5.0), ball(0.09, 0, 0, Z0 + 5.25, 8));
  // 이어진 낮은 건물
  K.add(lime, box(6.4, 2.4, 2.7, 4.6, 0.6, 0));
  K.add(slate, flat(new THREE.CylinderGeometry(1.35, 1.35, 6.3, 3, 1).rotateZ(PI / 2).scale(1, 1, 0.6).translate(4.6, 0.6, 3.1)));
  for (let i = 0; i < 9; i++) {
    const x = 1.75 + i * 0.72;
    K.add(trim, box(0.12, 0.14, 3.0, x, -0.62, 0)); K.add(trim, cyl(0.005, 0.09, 0.4, 4, x, -0.62, 3.0));
    if (i < 8) K.add(dark, archPanel({ x: x + 0.36, w: 0.34, h: 1.0, point: true }, -0.61).translate(0, 0, 0.3), archPanel({ x: x + 0.36, w: 0.34, h: 0.95, point: true }, -0.61).translate(0, 0, 1.55));
  }
  const top = Z0 + 5.4;
  K.solid(0, 0, 1.55, 1.55, top).solid(4.6, 0.6, 3.2, 1.25, 3.3);
  const out = K.build([3.1, 3.1, top], top);
  // 시곗바늘: 접속한 사람의 현재 시각
  const hands = [], hm = plain(0x141c30);
  for (let i = 0; i < 4; i++) for (const [L, w, kind] of [[0.62, 0.075, 'h'], [0.98, 0.05, 'm']]) {
    const holder = new THREE.Group(); holder.rotation.z = (i * PI) / 2;
    const h = new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, L).translate(0, 0, L / 2 - 0.12), hm);
    h.position.set(0, -C - (kind === 'h' ? 0.035 : 0.055), H + 1.45);
    holder.add(h); out.group.add(holder); hands.push([h, kind]);
  }
  let t = 9;
  out.update = (dt) => {
    if ((t += dt) < 5) return;
    t = 0;
    const d = new Date(), m = d.getMinutes(), h = (d.getHours() % 12) + m / 60;
    for (const [o, k] of hands) o.rotation.y = k === 'h' ? (h * PI) / 6 : (m * PI) / 30;
  };
  out.glow = [face];
  return out;
}

/** 배경 장식: 풍차 (날개가 돌아감) */
export function windmill() {
  const K = new Kit();
  const brick = stone([140, 92, 70], 10, 16, [1.6, 1.4], { vary: 0.14 }), thatch = plain(0x6d6250, { roughness: 1 }), wood = plain(0x4a3524), white = plain(0xe6e1d3), sail = plain(0xd8d2c0, { side: THREE.DoubleSide }), dark = plain(0x20262c);
  K.add(brick, lathe([[2.0, 0], [1.85, 1.6], [1.8, 1.7]], 8, [8, 1.2]));
  K.add(thatch, lathe([[1.85, 1.7], [1.35, 4.6], [1.15, 5.8]], 8));
  K.add(white, cyl(2.3, 2.3, 0.1, 24, 0, 0, 1.75), cyl(1.25, 1.25, 0.14, 24, 0, 0, 5.78));
  K.add(wood, ball(1.15, 0, 0, 5.95, 16).scale(1, 1.15, 1), box(0.22, 1.6, 0.22, 0, -1.0, 6.2));
  K.add(dark, box(0.7, 0.1, 1.3, 0, -1.86, 0), box(0.45, 0.12, 0.6, 0, -1.55, 2.8));
  K.solid(0, 0, 2.0, 2.0, 7);
  const out = K.build([4, 4, 7], 7);
  const rotor = new THREE.Group(), R = new Kit();
  for (let i = 0; i < 4; i++) {
    const a = (i * PI) / 2, g = [box(0.1, 0.08, 4.1, 0, 0, 0)], s = [];
    for (let z = 0.9; z < 4.1; z += 0.35) g.push(box(0.75, 0.04, 0.04, 0.32, 0, z));
    g.push(box(0.04, 0.04, 3.2, 0.69, 0, 0.85));
    s.push(new THREE.PlaneGeometry(0.66, 3.1).rotateX(PI / 2).translate(0.35, 0.03, 2.45));
    R.add(wood, ...g.map((x) => x.rotateY(a))); R.add(sail, ...s.map((x) => x.rotateY(a)));
  }
  rotor.add(R.build([1, 1, 1], 1).group);
  rotor.position.set(0, -1.75, 6.3);
  out.group.add(rotor);
  out.update = (dt) => { rotor.rotation.y += dt * 0.55; };
  return out;
}

/** id 순서 = 코스 순서. facts 는 도착 카드 문구 */
export const LANDMARKS = {
  gwanghwamun: { make: gwanghwamun, name: '광화문', country: '대한민국 서울', facts: '경복궁의 정문입니다. 1395년에 처음 세워졌고 지금 모습은 2010년에 복원됐습니다.' },
  cheomseongdae: { make: cheomseongdae, name: '첨성대', country: '대한민국 경주', facts: '7세기 신라 때 쌓은 천문 관측대입니다. 높이는 약 9 m이고 이 모형은 실물 크기에 가깝습니다.' },
  torii: { make: torii, name: '이쓰쿠시마 도리이', country: '일본 히로시마', facts: '밀물 때 바다 위에 떠 있는 듯 보이는 문입니다. 높이 약 16.6 m, 지금의 문은 1875년에 세워졌습니다.' },
  taj: { make: tajMahal, name: '타지마할', country: '인도 아그라', facts: '무굴 황제 샤자한이 왕비를 위해 지은 묘당입니다. 1632년에 착공했고 높이는 약 73 m입니다.' },
  pyramid: { make: pyramid, name: '피라미드', country: '이집트 기자', facts: '쿠푸 왕의 대피라미드입니다. 기원전 2560년경에 세워졌고 처음 높이는 약 147 m였습니다.' },
  pisa: { make: pisa, name: '피사의 사탑', country: '이탈리아 피사', facts: '1173년에 착공한 종탑입니다. 무른 땅 때문에 기울었고 지금은 약 4도 기울어 있습니다.' },
  eiffel: { make: eiffel, name: '에펠탑', country: '프랑스 파리', facts: '1889년 파리 만국박람회 때 세운 철탑입니다. 안테나를 포함한 높이는 330 m입니다.' },
  bigben: { make: bigBen, name: '빅벤', country: '영국 런던', facts: '1859년에 완공된 시계탑으로 정식 이름은 엘리자베스 타워입니다. 높이는 약 96 m입니다.' },
};
