// 외부 이미지 텍스처(선택): web/assets/textures/<이름>.jpg|.png 가 있으면 적용, 없으면 코드 생성 텍스처 유지.
// 목록과 이미지 규격은 docs/asset_prompts.md 참고.
import * as THREE from 'three';

const BASE = 'assets/textures/';
const loader = new THREE.TextureLoader();
const cache = new Map();
const ALPHA = new Set(['fire', 'spill', 'fence']); // 투명 배경 PNG 우선

/** 이름 -> 설명 (docs/asset_prompts.md 와 동일한 목록) */
export const TEXTURE_FILES = {
  asphalt: '아스팔트 바닥 (반복, 약 3.5 m 타일)',
  grass: '외곽 잔디 (반복, 약 6.7 m 타일)',
  park: '공원 잔디 (반복, 약 3.6 m 타일)',
  concrete: '창고 콘크리트 바닥 (반복, 약 4 m 타일)',
  wall: '창고/경비실 외벽 골강판 (반복, 3 m 타일)',
  roof: '창고 지붕 (반복, 4 m 타일)',
  office_day: '사무동 외벽+창문 낮 (반복, 4 m x 4 m = 1개 층)',
  office_night: '사무동 창문 야간 발광 마스크 (office_day 와 같은 배치)',
  container: '컨테이너 측면 골판 (회색조, 색은 코드에서 입힘)',
  cardboard: '골판지 상자 한 면',
  fire: '불꽃 (투명 배경 PNG)',
  spill: '바닥 기름 얼룩 (투명 배경 PNG)',
  dock_sign: '충전 스테이션 표지판',
  sky_day: '낮 하늘 파노라마 (equirectangular)',
  sky_night: '밤 하늘 파노라마 (equirectangular)',
  tank: '저장 탱크 외피 (원통 둘레로 감김)',
  container_door: '컨테이너 문 쪽 끝면 (회색조)',
  cardboard2: '두 번째 골판지 상자 무늬',
  pallet: '나무 팔레트 윗면',
  fence: '철망 펜스 (투명 배경 PNG, 반복)',
  dock_pad: '충전 패드 바닥면',
  sign_warehouse: '창고 간판 (하역문 위)',
  sign_forklift: '지게차 주의 표지',
  sign_ppe: '안전모·안전조끼 착용 표지',
  sign_nosmoking: '금연 표지',
  sign_exit: '비상구 표지',
  sign_office: '사무동 간판',
  sign_gate: '경비실 표지',
};

/**
 * 텍스처를 비동기로 불러온다. .jpg -> .png 순서로 시도 (fire/spill 은 .png 먼저), 둘 다 없으면 onMissing 호출.
 * 같은 이름은 한 번만 내려받아 공유한다.
 */
export function loadTexture(name, { srgb = true } = {}) {
  if (!cache.has(name)) {
    cache.set(name, new Promise((resolve) => {
      const done = (t) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.anisotropy = 4;
        resolve(t);
      };
      const [e1, e2] = ALPHA.has(name) ? ['.png', '.jpg'] : ['.jpg', '.png'];
      loader.load(BASE + name + e1, done, undefined,
        () => loader.load(BASE + name + e2, done, undefined, () => resolve(null)));
    }));
  }
  return cache.get(name);
}

/**
 * 재질의 map(또는 emissiveMap 등)을 외부 텍스처로 교체.
 * keepColor=false 이면 재질 색을 흰색으로 바꿔 이미지 색을 그대로 보이게 한다.
 * keepRepeat=true 이면 기존 map 의 repeat 값을 이어받는다 (바닥 plane 용).
 */
export function applyTexture(mat, name, { prop = 'map', keepColor = false, keepRepeat = false, onLoad, onMissing } = {}) {
  const mats = Array.isArray(mat) ? mat : [mat];
  return loadTexture(name, { srgb: prop !== 'roughnessMap' }).then((tex) => {
    if (!tex) { onMissing?.(); return null; }
    for (const m of mats) {
      let t = tex;
      const old = m[prop];
      if (keepRepeat && old) { t = tex.clone(); t.repeat.copy(old.repeat); t.needsUpdate = true; }
      m[prop] = t;
      if (prop === 'map' && !keepColor) m.color.set(0xffffff);
      m.needsUpdate = true;
    }
    onLoad?.(tex);
    return tex;
  });
}

/**
 * 박스 지오메트리 UV 를 실제 크기(m) 기준으로 다시 계산.
 * 벽면은 u=수평, v=수직(z), 윗면/아랫면은 u=x, v=y. tile=[u 방향 m, v 방향 m].
 * 크기가 다른 박스끼리 같은 재질을 써도 무늬 크기가 일정하게 유지된다.
 */
export function boxWorldUV(geom, tile) {
  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  const pos = geom.attributes.position, nor = geom.attributes.normal, uv = geom.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - bb.min.x, y = pos.getY(i) - bb.min.y, z = pos.getZ(i) - bb.min.z;
    const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
    let u, v;
    if (az >= ax && az >= ay) { u = x; v = y; } else if (ax >= ay) { u = y; v = z; } else { u = x; v = z; }
    uv.setXY(i, u / tile[0], v / tile[1]);
  }
  uv.needsUpdate = true;
  return geom;
}
