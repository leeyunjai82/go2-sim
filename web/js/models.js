// 외부 3D 모델(CC0) 로더. 파일이 없거나 로딩에 실패하면 null 을 돌려주고, 호출측은 절차적 모델을 그대로 쓴다.
//   assets/models/human.glb : Quaternius "Animated Human" (CC0) — 클립 Idle/Walk/Run/Working/Death
//   assets/models/cars.glb  : Rgsdev "Free Low Poly Vehicles Pack" (CC0) — 차종별 {이름}_paint / {이름}_parts 메시
//   assets/models/bench/    : Poly Haven "Painted Wooden Bench" (CC0), 텍스처 512 px 로 축소
// 출처와 라이선스: assets/models/LICENSES.md
import { GFX } from './gfx.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const BASE = 'assets/models/';
export const MODELS = { human: null, cars: null, bench: null };

async function tryLoad(file) {
  try {
    return await new GLTFLoader().loadAsync(BASE + file);
  } catch (e) {
    console.warn(`모델 없음(절차적 모델 사용): ${file}`, e?.message || e);
    return null;
  }
}

/** 시작 시 한 번 호출. 모든 모델을 병렬로 읽고, 실패한 것은 null 로 남긴다. */
export async function preloadModels() {
  const [human, cars, bench] = await Promise.all([tryLoad('human.glb'), tryLoad('cars.glb'), tryLoad('bench/bench.gltf')]);
  if (human) MODELS.human = prepHuman(human);
  if (cars) MODELS.cars = prepCars(cars);
  if (bench) MODELS.bench = prepStatic(bench);
}

// ------------------------------------------------------------------ 사람
const HUMAN_HEIGHT = 1.75; // m
// 팔레트 텍스처(32x32) 가로 띠: 피부 / 눈·눈썹 / 머리카락 / 상의 / 하의 (원본 TextureTutorial.png 기준 행 경계)
const BANDS = [[0, 6], [6, 11], [11, 17], [17, 23], [23, 32]];
export const HUMAN_LOOK = {
  worker: { skin: '#e0ac86', hair: '#3a2a1c', shirt: '#ff7a1a', pants: '#2b3a55', helmet: '#f5d020' },
  intruder: { skin: '#c99a78', hair: '#141414', shirt: '#24272d', pants: '#1b1d22', beanie: '#18191c' },
  missing: { skin: '#e8b892', hair: '#5a3a20', shirt: '#c42222', pants: '#3a4a6a' },
  visitor: { skin: '#f0c8a0', hair: '#2a1d14', shirt: '#4a7fc0', pants: '#4a4a4a' },
};

function prepHuman(gltf) {
  const tpl = gltf.scene;
  tpl.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(tpl);
  const h = box.max.y - box.min.y;
  const clips = Object.fromEntries(gltf.animations.map((c) => [c.name, c]));
  return { tpl, scale: HUMAN_HEIGHT / h, clips, mats: new Map() };
}

function paletteMaterial(role) {
  const H = MODELS.human;
  if (H.mats.has(role)) return H.mats.get(role);
  const look = HUMAN_LOOK[role] || HUMAN_LOOK.visitor;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 32;
  const g = cv.getContext('2d');
  [look.skin, '#2a2a2a', look.hair, look.shirt, look.pants].forEach((c, i) => {
    g.fillStyle = c;
    g.fillRect(0, BANDS[i][0], 32, BANDS[i][1] - BANDS[i][0]);
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.flipY = true; // 원본 FBX UV 규약 그대로 내보냈으므로 v 위쪽이 1
  const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 });
  H.mats.set(role, m);
  return m;
}

/**
 * 역할별 사람 인스턴스. 반환 { root, mixer, actions, bones } — root 는 몸 기준 +x 전방, +z 위, 발바닥 z=0.
 * 모델이 없으면 null.
 */
export function makeHumanModel(role) {
  const H = MODELS.human;
  if (!H) return null;
  const inst = SkeletonUtils.clone(H.tpl);
  const mat = paletteMaterial(role);
  inst.traverse((o) => {
    if (o.isMesh) {
      o.material = mat;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false; // 스킨 메시는 원래 경계구가 애니메이션을 못 따라감
    }
  });
  // glTF Y-up(+z 전방) -> 시뮬 Z-up(+x 전방)
  const yUp = new THREE.Group();
  yUp.rotation.x = Math.PI / 2;
  yUp.scale.setScalar(H.scale);
  yUp.add(inst);
  const root = new THREE.Group();
  root.rotation.z = Math.PI / 2;
  root.add(yUp);
  const outer = new THREE.Group();
  outer.add(root);
  outer.updateMatrixWorld(true);

  const bones = {};
  inst.traverse((o) => { if (o.isBone) bones[o.name] = o; });
  addHeadGear(role, bones);

  const mixer = new THREE.AnimationMixer(inst);
  const actions = {};
  for (const [name, clip] of Object.entries(H.clips)) actions[name] = mixer.clipAction(clip);
  for (const n of ['Death']) {
    if (!actions[n]) continue;
    actions[n].setLoop(THREE.LoopOnce, 1);
    actions[n].clampWhenFinished = true;
  }
  return { root: outer, mixer, actions, bones };
}

function addHeadGear(role, bones) {
  const look = HUMAN_LOOK[role] || {};
  const head = bones.Head, top = bones.HeadTop_End;
  if (!head || !top || !(look.helmet || look.beanie)) return;
  const a = head.getWorldPosition(new THREE.Vector3());
  const b = top.getWorldPosition(new THREE.Vector3());
  const len = a.distanceTo(b);
  let mesh;
  if (look.helmet) { // 안전모: 반구 + 챙
    const g = new THREE.Group();
    const m = new THREE.MeshStandardMaterial({ color: look.helmet, roughness: 0.4 });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(len * 0.56, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), m);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(len * 0.66, len * 0.66, len * 0.05, 18), m);
    brim.position.y = len * 0.01;
    g.add(dome, brim);
    mesh = g;
  } else { // 비니
    mesh = new THREE.Mesh(new THREE.SphereGeometry(len * 0.5, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
      new THREE.MeshStandardMaterial({ color: look.beanie, roughness: 0.95 }));
  }
  mesh.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  // 월드 기준으로 머리 윗부분에 놓은 뒤 Head 뼈에 붙여 애니메이션을 따라가게 한다
  const up = b.clone().sub(a).normalize();
  const pos = a.clone().addScaledVector(up, len * (look.helmet ? 0.62 : 0.6));
  const world = new THREE.Group();
  world.position.copy(pos);
  world.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
  world.add(mesh);
  head.attach(world); // 월드 변환 유지한 채 Head 의 자식으로
}

// ------------------------------------------------------------------ 차량
let partsMat = null; // 유리/타이어/등: 정점 색, 전 차량 공용

function prepCars(gltf) {
  const types = {};
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((paint) => {
    if (!paint.isMesh || !paint.name.endsWith('_paint')) return;
    const name = paint.name.slice(0, -6);
    const parts = paint.parent.getObjectByName(`${name}_parts`);
    if (!parts) return;
    // 내보낼 때 미터·원점(바닥 중심)·+x 전방으로 정리해 둔 지오메트리 그대로 사용
    const box = new THREE.Box3().setFromBufferAttribute(paint.geometry.attributes.position)
      .union(new THREE.Box3().setFromBufferAttribute(parts.geometry.attributes.position));
    types[name] = { paint: toCreasedNormals(paint.geometry, 0.55), parts: parts.geometry, size: box.getSize(new THREE.Vector3()) };
  });
  if (!Object.keys(types).length) return null;
  partsMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.2 });
  return { types, names: Object.keys(types), paintMats: new Map() };
}

/**
 * 차 한 대. 길이 L(+x), 폭 W(y) 에 맞춰 크기 조정(높이는 길이 배율과 폭 배율의 평균). 반환 { group, size:[L,W,H] } 또는 null.
 */
export function makeCarModel(kind, color, L = 4.5, W = 1.95) {
  const C = MODELS.cars;
  if (!C) return null;
  const t = C.types[kind] || C.types[C.names[0]];
  let paint = C.paintMats.get(color);
  if (!paint) {
    // 자동차 도장: 화질 '높음' 은 투명 코팅층(clearcoat)으로 하늘이 비침
    paint = GFX.clearcoat
      ? new THREE.MeshPhysicalMaterial({ color, roughness: 0.45, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06 })
      : new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.35 });
    C.paintMats.set(color, paint);
  }
  const sx = L / t.size.x, sy = W / t.size.y, sz = (sx + sy) / 2;
  const g = new THREE.Group();
  for (const [geo, m] of [[t.paint, paint], [t.parts, partsMat]]) {
    const me = new THREE.Mesh(geo, m);
    me.scale.set(sx, sy, sz);
    me.castShadow = true;
    me.receiveShadow = true;
    g.add(me);
  }
  return { group: g, size: [L, W, t.size.z * sz] };
}

export function carKinds() { return MODELS.cars ? MODELS.cars.names : []; }

// ------------------------------------------------------------------ 정적 소품
/** Y-up 정적 모델을 Z-up 으로 돌리고 바닥 중심을 원점으로 맞춘 템플릿 */
function prepStatic(gltf) {
  const tpl = new THREE.Group();
  const inner = gltf.scene;
  inner.rotation.x = Math.PI / 2;
  tpl.add(inner);
  tpl.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(tpl);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -c.y, -box.min.z);
  tpl.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { tpl, size: box.getSize(new THREE.Vector3()) };
}

/** 벤치 한 개 (원본 실측 크기: 길이 1.16 m, 높이 0.89 m). 반환 { group, size } 또는 null */
export function makeBenchModel() {
  const B = MODELS.bench;
  if (!B) return null;
  const s = 1;
  const g = new THREE.Group();
  const inst = B.tpl.clone(true);
  inst.scale.setScalar(s);
  g.add(inst);
  return { group: g, size: [B.size.x * s, B.size.y * s, B.size.z * s] };
}
