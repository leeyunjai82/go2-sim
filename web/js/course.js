// 지형 코스: 험지, 통나무 허들, 블록 밭, 틈 건너기, 시소, 슬라럼, 외나무다리, 사다리 탑.
//  - 동쪽 방향 A 차로(y = 0.4)와 서쪽 방향 B 차로(y = 5.6)를 잇는 순환 코스
//  - 높이는 world.groundHeight, 물리 충돌체는 world.terrainColliders, 감속 구간은 world.careZones 에 등록
// 치수는 모두 시뮬 값. 실기가 통과할 수 있는 단 높이/틈/사다리는 확인 필요.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { onLang, tr } from './i18n.js';
import { applyTexture, weather, worldUV } from './textures.js';

const YA = 0.4, YB = 5.6, HALF = 1.0; // 차로 중심 y, 차로 반폭
const G = 9.81;

const boxG = (x0, x1, y0, y1, z0, z1) => new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0)
  .translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);

function add(W, geos, mat) {
  const g = geos.length === 1 ? geos[0] : mergeGeometries(geos);
  if (mat.userData.tile) worldUV(g, mat.userData.tile);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true; m.receiveShadow = true;
  W.scene.add(m);
  return m;
}

/** 내비 격자에서만 막음 (자율 A* 와 사람이 코스를 가로지르지 않게). 수동/코스 주행은 그대로 통과 */
function navOnly(W, x0, x1, y0, y1) {
  W.obstacles.push({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: (x1 - x0) / 2, hy: (y1 - y0) / 2, rot: 0, z0: 0, z1: 0.1, occlude: false, collide: false, navOnly: true, kind: 'course' });
}

/** 정적 직육면체 지형 */
function solid(W, x0, x1, y0, y1, h) {
  W.terrain.push({ type: 'box', x0, x1, y0, y1, h });
  W.terrainColliders.push({ type: 'box', x0, x1, y0, y1, z0: 0, z1: h });
}

/** 길가 안내판. phi = 바라보는 방향 */
export function board(W, text, x, y, phi) {
  const cv = document.createElement('canvas');
  cv.width = 384; cv.height = 112;
  const g = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  const draw = () => {
    g.fillStyle = '#1b2733'; g.fillRect(0, 0, 384, 112);
    g.strokeStyle = '#ffd23b'; g.lineWidth = 8; g.strokeRect(4, 4, 376, 104);
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 50px "Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
    g.fillText(tr(text), 192, 58, 350);
    tex.needsUpdate = true;
  };
  draw();
  onLang(draw);
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.35), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, side: THREE.DoubleSide }));
  m.rotation.order = 'ZXY';
  m.rotation.set(Math.PI / 2, 0, phi + Math.PI / 2);
  m.position.set(x, y, 1.0);
  W.scene.add(m);
  add(W, [new THREE.CylinderGeometry(0.03, 0.03, 1.0, 6).rotateX(Math.PI / 2).translate(x, y, 0.42)], W.mats.post);
  W.obstacles.push({ cx: x, cy: y, hx: 0.06, hy: 0.06, rot: 0, z0: 0, z1: 1.1, occlude: false, collide: true, kind: 'pole' });
}

// ---------------------------------------------------------------- 지형 높이 (world.groundHeight 에서 사용)
export function courseHeight(t, x, y) {
  if (t.type === 'grid') {
    const i = Math.min(t.nx - 1, Math.floor((x - t.x0) / t.cell)), j = Math.min(t.ny - 1, Math.floor((y - t.y0) / t.cell));
    return t.h[j * t.nx + i];
  }
  if (t.type === 'rough') return roughH(t, x, y);
  if (t.type === 'seesaw') return Math.max(0, t.pivot + (x - t.cx) * Math.tan(t.ang) + t.thick / 2);
  return 0;
}

function roughH(t, x, y) {
  const u = Math.min(x - t.x0, t.x1 - x, y - t.y0, t.y1 - y);
  const k = Math.min(1, Math.max(0, u / 0.35)); // 가장자리는 지면과 이어지게
  const n = Math.sin(x * 7.1 + 1.3 * Math.sin(y * 3.7)) * 0.5 + Math.sin(y * 8.3 + 0.9 * Math.sin(x * 4.9)) * 0.35 + Math.sin((x + y) * 12.7) * 0.15;
  return t.amp * k * k * (3 - 2 * k) * (0.62 + 0.38 * n);
}

// ---------------------------------------------------------------- 사다리 형상
/** 사다리 경로 좌표 s(바닥 접점 0, 위로 +)의 점. s<0 은 지면, s>len 은 상판. 반환 {u: 진행 방향 수평 거리, z} */
export function ladderPoint(L, s, out = {}) {
  if (s <= 0) { out.u = s; out.z = 0; } else if (s >= L.len) { out.u = L.run + (s - L.len); out.z = L.h; } else { out.u = (L.run * s) / L.len; out.z = (L.h * s) / L.len; }
  return out;
}

/** 발을 디딜 수 있는 s 로 맞춤: 지면 / 가로대 / 상판 */
export function ladderSnap(L, s) {
  if (s <= L.gap * 0.35) return Math.min(s, -0.04);
  if (s >= L.len - L.gap / 2) return Math.max(s, L.len + 0.05);
  return Math.min(L.n - 1, Math.max(1, Math.round(s / L.gap))) * L.gap;
}

// ---------------------------------------------------------------- 만들기
export function buildCourse(W) {
  const M = W.mats;
  const wood = M.wood, logM = M.log, conc = M.slab;
  const soil = new THREE.MeshStandardMaterial({ color: 0x8b7a60, roughness: 1.0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
  weather(soil, { blotch: 0.35, scale: 1.2 });
  soil.userData.tile = [2, 2];
  applyTexture(soil, 'dirt', { normal: 1.3 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x6d7683, roughness: 0.5, metalness: 0.5 });
  const A0 = YA - HALF, A1 = YA + HALF, B0 = YB - HALF, B1 = YB + HALF;
  const care = (x0, x1, y0, y1, label, vx, raise, clear) => W.careZones.push({ x0, x1, y0, y1, label, vx, raise, clear });
  W.course = [];
  const leg = (name, ...wps) => W.course.push({ name, wps });

  // ---- A1. 험지: 불규칙한 흙바닥 (최대 9 cm)
  {
    const x0 = -39, x1 = -35, t = { type: 'rough', x0, x1, y0: A0, y1: A1, amp: 0.09 };
    W.terrain.push(t);
    const nx = 80, ny = 40;
    const g = new THREE.PlaneGeometry(x1 - x0, A1 - A0, nx, ny);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) + (x0 + x1) / 2, y = p.getY(i) + YA;
      p.setXYZ(i, x, y, roughH(t, x, y) + 0.006);
    }
    g.computeVertexNormals();
    add(W, [g], soil);
    W.terrainColliders.push({ type: 'mesh', vertices: Array.from(p.array), indices: Array.from(g.index.array) });
    care(x0, x1, A0, A1, '험지', 0.7, 0.11, 0.33);
    navOnly(W, x0, x1, A0, A1);
    board(W, '1 험지', x0 + 0.3, A1 + 0.45, -Math.PI / 2);
    leg('험지', { x: x0 - 1.0, y: YA }, { x: x1 + 0.7, y: YA });
  }

  // ---- A2. 통나무 허들: 높이 8~14 cm
  {
    const x0 = -33.2, hs = [0.08, 0.1, 0.12, 0.14], geos = [];
    hs.forEach((h, i) => {
      const x = x0 + i * 0.95, w = 0.14;
      solid(W, x - w / 2, x + w / 2, A0, A1, h);
      geos.push(boxG(x - w / 2, x + w / 2, A0, A1, 0, h));
    });
    add(W, geos, logM);
    care(x0 - 0.2, x0 + 3.05, A0, A1, '허들', 0.6, 0.12, 0.33);
    navOnly(W, x0 - 0.2, x0 + 3.05, A0, A1);
    board(W, '2 허들', x0, A1 + 0.45, -Math.PI / 2);
    leg('허들', { x: x0 - 0.9, y: YA }, { x: x0 + 3.7, y: YA });
  }

  // ---- A3. 블록 밭: 40 cm 블록, 높이 5~20 cm
  {
    const cell = 0.4, nx = 9, ny = 5, x0 = -28.4, y0 = YA - (ny * cell) / 2;
    // 이웃 블록끼리 높이 차 10 cm 이하가 되도록 미리 정한 배치 [cm]
    const cm = [
      5, 10, 15, 10, 15, 20, 15, 10, 5,
      10, 5, 10, 15, 10, 15, 20, 10, 5,
      5, 10, 15, 20, 15, 10, 15, 15, 10,
      5, 10, 10, 15, 20, 15, 10, 5, 5,
      10, 5, 10, 10, 15, 10, 5, 10, 5];
    const h = cm.map((v) => v / 100), dark = [], lite = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const bx = x0 + i * cell, by = y0 + j * cell, z1 = h[j * nx + i];
      ((i + j) % 2 ? dark : lite).push(boxG(bx + 0.004, bx + cell - 0.004, by + 0.004, by + cell - 0.004, 0, z1));
      W.terrainColliders.push({ type: 'box', x0: bx, x1: bx + cell, y0: by, y1: by + cell, z0: 0, z1 });
    }
    const x1 = x0 + nx * cell, y1 = y0 + ny * cell;
    W.terrain.push({ type: 'grid', x0, x1, y0, y1, cell, nx, ny, h });
    add(W, lite, conc);
    const slab2 = weather(conc.clone(), conc.userData.weather); // 어두운 칸
    applyTexture(slab2, 'concrete', { normal: 0.5, onLoad: () => slab2.color.set(0xb4b9be) });
    add(W, dark, slab2);
    care(x0, x1, y0, y1, '블록', 0.5, 0.12, 0.45);
    navOnly(W, x0, x1, y0, y1);
    board(W, '3 블록', x0, A1 + 0.45, -Math.PI / 2);
    leg('블록 밭', { x: x0 - 0.8, y: YA }, { x: x1 + 0.7, y: YA });
  }

  // ---- A4. 틈 건너기: 높이 30 cm 발판 4개, 틈 15/20/25 cm
  {
    const h = 0.3, x0 = -22.8, geos = [], edge = [];
    W._ramp(x0, x0 + 1.6, A0 + 0.1, A1 - 0.1, 'x', 1, h, wood);
    let x = x0 + 1.6;
    [[1.0, 0.15], [0.9, 0.2], [0.9, 0.25], [1.0, 0]].forEach(([w, gap]) => {
      solid(W, x, x + w, A0 + 0.1, A1 - 0.1, h);
      geos.push(boxG(x, x + w, A0 + 0.1, A1 - 0.1, 0, h));
      if (gap) for (const ex of [x + w - 0.05, x + w + gap]) edge.push(boxG(ex, ex + 0.05, A0 + 0.1, A1 - 0.1, h, h + 0.004));
      x += w + gap;
    });
    add(W, geos, wood);
    add(W, edge, M.yellow);
    W._ramp(x, x + 1.6, A0 + 0.1, A1 - 0.1, 'x', -1, h, wood);
    const x1 = x + 1.6;
    care(x0 + 1.4, x + 0.2, A0, A1, '틈', 0.6, 0.1, 0.15);
    navOnly(W, x0, x1, A0, A1);
    board(W, '4 틈', x0, A1 + 0.45, -Math.PI / 2);
    leg('틈 건너기', { x: x0 - 0.7, y: YA }, { x: x1 + 0.6, y: YA });
  }

  // ---- A5. 시소: 길이 3 m, 축 높이 25 cm. 로봇 무게로 기울어짐
  {
    const half = 1.5, cx = -10.6, pivot = 0.25, thick = 0.05;
    const max = Math.asin((pivot - thick / 2) / half);
    // ang > 0: +x 쪽이 올라감 (진입하는 서쪽 끝이 바닥에 닿은 상태가 기본)
    const t = { type: 'seesaw', x0: cx - half, x1: cx + half, y0: YA - 0.6, y1: YA + 0.6, cx, half, pivot, thick, max, ang: max, w: 0 };
    W.terrain.push(t);
    W.seesaw = t;
    t.mesh = add(W, [boxG(-half, half, -0.6, 0.6, -thick / 2, thick / 2), boxG(-half, -half + 0.08, -0.6, 0.6, thick / 2, thick / 2 + 0.004), boxG(half - 0.08, half, -0.6, 0.6, thick / 2, thick / 2 + 0.004)], wood);
    t.mesh.position.set(cx, YA, pivot);
    t.mesh.rotation.y = -t.ang;
    add(W, [boxG(cx - 0.05, cx + 0.05, YA - 0.7, YA - 0.62, 0, pivot + 0.06), boxG(cx - 0.05, cx + 0.05, YA + 0.62, YA + 0.7, 0, pivot + 0.06),
      new THREE.CylinderGeometry(0.03, 0.03, 1.4, 10).translate(cx, YA, pivot - 0.05)], steel);
    care(t.x0, t.x1, t.y0, t.y1, '시소', 0.5, 0.09, 0.15);
    navOnly(W, t.x0, t.x1, t.y0, t.y1);
    board(W, '5 시소', t.x0, A1 + 0.45, -Math.PI / 2);
    leg('시소', { x: t.x0 - 0.7, y: YA }, { x: t.x1 + 0.8, y: YA }, { x: -6.0, y: YA }, { x: -6.0, y: YB, turn: true });
  }

  // ---- B1. 슬라럼: 기둥 5개 사이를 지그재그
  {
    const xs = [-8, -9.6, -11.2, -12.8, -14.4], geos = [], base = [];
    const wps = [{ x: -6.6, y: YB + 0.0 }];
    xs.forEach((x, i) => {
      geos.push(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 8).rotateX(Math.PI / 2).translate(x, YB, 0.55));
      base.push(new THREE.CylinderGeometry(0.13, 0.15, 0.05, 12).rotateX(Math.PI / 2).translate(x, YB, 0.025));
      W.obstacles.push({ cx: x, cy: YB, hx: 0.06, hy: 0.06, rot: 0, z0: 0, z1: 1.1, occlude: false, collide: true, kind: 'pole' });
      wps.push({ x, y: YB + (i % 2 ? -0.72 : 0.72), v: 0.7 });
    });
    add(W, geos, new THREE.MeshStandardMaterial({ color: 0xe2512b, roughness: 0.6 }));
    add(W, base, steel);
    wps.push({ x: -15.8, y: YB });
    navOnly(W, -14.6, -7.8, B0, B1);
    board(W, '6 슬라럼', -7.6, B1 + 0.45, -Math.PI / 2);
    leg('슬라럼', ...wps);
  }

  // ---- B2. 외나무다리: 폭 50 cm, 높이 40 cm, 길이 3 m
  {
    const h = 0.4, x1 = -16.6, y0 = YB - 0.25, y1 = YB + 0.25;
    W._ramp(x1 - 2.0, x1, y0, y1, 'x', -1, h, wood);
    solid(W, x1 - 5.0, x1 - 2.0, y0, y1, h);
    add(W, [boxG(x1 - 5.0, x1 - 2.0, y0, y1, h - 0.06, h)], wood);
    add(W, [0, 1, 2, 3].map((i) => boxG(x1 - 4.95 + i * 0.95, x1 - 4.85 + i * 0.95, y0 + 0.05, y1 - 0.05, 0, h - 0.06)), steel);
    W._ramp(x1 - 7.0, x1 - 5.0, y0, y1, 'x', 1, h, wood);
    care(x1 - 6.8, x1 - 0.2, y0 - 0.1, y1 + 0.1, '외나무다리', 0.45, 0.08, 0.15);
    navOnly(W, x1 - 7.0, x1, y0, y1);
    board(W, '7 외나무다리', x1, B1 + 0.45, -Math.PI / 2);
    leg('외나무다리', { x: x1 + 0.7, y: YB }, { x: x1 - 7.6, y: YB });
  }

  // ---- B3. 사다리 탑: 높이 1.5 m, 65° 사다리로 올라가 계단으로 내려옴
  {
    const h = 1.5, deg = 65, run = h / Math.tan((deg * Math.PI) / 180), len = Math.hypot(h, run), n = 7;
    const wall = -27.0, tx0 = wall - 2.2;                  // 상판 x 범위 [tx0, wall]
    const L = { x: wall + run, y: YB, yaw: Math.PI, h, run, len, n, gap: len / n, width: 0.72, rungR: 0.016, name: '사다리' };
    W.ladders.push(L);
    solid(W, tx0, wall, B0, B1, h);
    add(W, [boxG(tx0, wall, B0, B1, h - 0.08, h)], steel);
    const posts = [];
    for (const px of [tx0 + 0.06, (tx0 + wall) / 2, wall - 0.06]) for (const py of [B0 + 0.06, B1 - 0.06]) posts.push(boxG(px - 0.05, px + 0.05, py - 0.05, py + 0.05, 0, h - 0.08));
    for (const py of [B0 + 0.06, B1 - 0.06]) posts.push(boxG(tx0, wall, py - 0.03, py + 0.03, 0.65, 0.71));
    add(W, posts, steel);
    // 사다리: 세로대 2개(상판 위로 연장) + 가로대
    const g = [], ang = Math.atan2(h, run);
    for (const sy of [-1, 1]) {
      const l2 = len + 0.02;
      g.push(new THREE.BoxGeometry(l2, 0.035, 0.07).rotateY(ang).translate(L.x - run / 2, YB + sy * L.width / 2, h / 2));
    }
    for (let k = 1; k < n; k++) {
      const s = k * L.gap;
      g.push(new THREE.CylinderGeometry(L.rungR, L.rungR, L.width, 8).translate(L.x - (run * s) / len, YB, (h * s) / len));
    }
    add(W, g, M.yellow);
    // 충돌체: 사다리 아래 쐐기 (넘어진 로봇이 사다리 면을 따라 미끄러짐)
    const wy0 = YB - L.width / 2, wy1 = YB + L.width / 2, pts = [];
    for (const y of [wy0, wy1]) pts.push(L.x, y, 0, wall, y, 0, wall, y, h);
    W.terrainColliders.push({ type: 'hull', points: pts });
    W._stairs(tx0 - 3.0, tx0, B0 + 0.1, B1 - 0.1, 'x', 1, 10, 0.15, conc);
    // 난간 (사다리 개구부 제외)
    const rail = [];
    W._railing(tx0, B0, wall, B0, h, h, rail);
    W._railing(tx0, B1, wall, B1, h, h, rail);
    W._railing(wall, B0, wall, YB - 0.42, h, h, rail);
    W._railing(wall, YB + 0.42, wall, B1, h, h, rail);
    W._railing(tx0, B0, tx0 - 3.0, B0, h, 0.15, rail);
    W._railing(tx0, B1, tx0 - 3.0, B1, h, 0.15, rail);
    add(W, rail, M.yellow);
    navOnly(W, wall - 0.05, L.x, wy0, wy1);
    board(W, '8 사다리', L.x + 0.6, B1 + 0.45, -Math.PI / 2);
    leg('사다리', { x: L.x + 1.3, y: YB }, { x: wall - 1.3, y: YB }, { x: tx0 - 3.6, y: YB });
    W.course[W.course.length - 1].climb = true;
  }
}

// ---------------------------------------------------------------- 시소 운동
/** 로봇 무게로 시소를 기울임. d: 축에서 로봇까지 거리 */
export function updateCourse(W, dt, robot) {
  const t = W.seesaw;
  if (!t) return;
  const p = robot.pos;
  const on = !robot.fallen && p.x > t.x0 && p.x < t.x1 && p.y > t.y0 && p.y < t.y1;
  const d = on ? p.x - t.cx : 0;
  const I = (20 * (2 * t.half) ** 2) / 12;                // 판 20 kg
  const m = robot.mass;
  const tq = -m * G * d + (on ? 0 : 14) - 45 * t.w;    // 비어 있으면 진입 방향으로 되돌아감
  t.w += (tq / (I + m * d * d)) * dt;
  t.ang += t.w * dt;
  if (t.ang > t.max) { t.ang = t.max; t.w = 0; }
  if (t.ang < -t.max) { t.ang = -t.max; t.w = 0; }
  t.mesh.rotation.y = -t.ang;
}
