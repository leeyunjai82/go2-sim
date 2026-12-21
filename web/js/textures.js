// 외부 이미지 텍스처(선택): web/assets/textures/<이름>.jpg|.png 가 있으면 적용, 없으면 코드 생성 텍스처 유지.
// 목록과 이미지 규격은 docs/asset_prompts.md 참고.
import * as THREE from 'three';
import { GFX } from './gfx.js';

const BASE = 'assets/textures/';
const loader = new THREE.TextureLoader();
const cache = new Map();
const ALPHA = new Set(['fire', 'spill', 'fence', 'leaves']); // 투명 배경 PNG 우선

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
  // 아래는 tools/make_textures.py 가 만든 파일 (CC0 재질 가공)
  road: '도로 아스팔트 (반복, 5 m 타일)',
  gravel: '공원 산책로 자갈 (반복, 2.5 m 타일)',
  dirt: '험지 흙바닥 (반복, 2 m 타일)',
  wood: '지형 코스 나무 판자 (반복, 2 m 타일)',
  bark: '나무껍질 (반복)',
  leaves: '잎 뭉치 (투명 배경 PNG)',
  lawn: '잔디 (반복, 2.5 m 타일. 없으면 grass/park)',
  floor: '창고 바닥 콘크리트 (반복, 4 m 타일. 없으면 concrete)',
  sky_photo: '낮 하늘 사진 파노라마 (없으면 sky_day)',
};
// <이름>_n.jpg = 요철(normal map), office_r.jpg = 사무동 유리창 거칠기. 화질 '높음' 에서만 내려받는다.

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
        t.anisotropy = GFX.anisotropy;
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
 * normal=세기 이면 <이름>_n 요철 맵도 같은 반복으로 적용 (화질 '높음' 에서만).
 * keepRepeat=true 이면 기존 map 의 repeat 값을 이어받는다 (바닥 plane 용).
 */
export function applyTexture(mat, name, { prop = 'map', keepColor = false, keepRepeat = false, normal = 0, onLoad, onMissing } = {}) {
  const mats = Array.isArray(mat) ? mat : [mat];
  return loadTexture(name, { srgb: prop === 'map' || prop === 'emissiveMap' }).then((tex) => {
    if (!tex) { onMissing?.(); return null; }
    for (const m of mats) {
      let t = tex;
      const old = m[prop];
      if (keepRepeat && old) { t = tex.clone(); t.repeat.copy(old.repeat); t.needsUpdate = true; }
      m[prop] = t;
      if (prop === 'map' && !keepColor) m.color.set(0xffffff);
      m.needsUpdate = true;
    }
    if (normal && GFX.normals) mats.forEach((m) => applyNormal(m, name, normal));
    onLoad?.(tex);
    return tex;
  });
}

/** 요철 맵 <이름>_n 적용. map 의 반복 값을 그대로 따른다 */
export function applyNormal(m, name, scale = 1) {
  if (!GFX.normals) return;
  loadTexture(`${name}_n`, { srgb: false }).then((tex) => {
    if (!tex) return;
    let t = tex;
    if (m.map && (m.map.repeat.x !== 1 || m.map.repeat.y !== 1)) { t = tex.clone(); t.repeat.copy(m.map.repeat); t.needsUpdate = true; }
    m.normalMap = t;
    m.normalScale.set(scale, scale);
    m.needsUpdate = true;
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

/**
 * 이미 월드 좌표에 놓인 지오메트리의 UV 를 월드 좌표 기준으로 계산 (uv 가 없으면 새로 만듦).
 * 면 방향은 boxWorldUV 와 같은 규칙. 여러 조각을 이어 붙여도 무늬가 이어진다.
 */
export function worldUV(geom, tile) {
  const pos = geom.attributes.position, nor = geom.attributes.normal, uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
    let u, v;
    if (az >= ax && az >= ay) { u = x; v = y; } else if (ax >= ay) { u = y; v = z; } else { u = x; v = z; }
    uv[i * 2] = u / tile[0]; uv[i * 2 + 1] = v / tile[1];
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geom;
}

/**
 * 풍화 효과: 넓은 얼룩(반복 무늬가 눈에 띄지 않게)과 벽 아래 흙때/빗물 자국을 셰이더에서 곱한다.
 * blotch = 얼룩 세기, scale = 얼룩 크기 m, grime = 벽 때 세기(0 이면 바닥용). 화질 '높음' 에서만.
 */
export function weather(mat, { blotch = 0.3, scale = 9, grime = 0 } = {}) {
  if (!GFX.weather) return mat;
  mat.userData.weather = { blotch, scale, grime };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.wx = { value: new THREE.Vector3(blotch, 1 / scale, grime) };
    sh.vertexShader = `varying vec3 vWp;\n${sh.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec4 wp_ = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        wp_ = instanceMatrix * wp_;
      #endif
      vWp = (modelMatrix * wp_).xyz;`);
    sh.fragmentShader = `varying vec3 vWp; uniform vec3 wx;
      float h2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p) { return 0.5 * vn(p) + 0.27 * vn(p * 2.3 + 7.1) + 0.15 * vn(p * 5.1 + 3.7) + 0.08 * vn(p * 11.7); }
      ${sh.fragmentShader}`.replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec2 wq = wx.z > 0.0 ? vec2(vWp.x + vWp.y, vWp.z) : vWp.xy;
        float wn = fbm(wq * wx.y);
        diffuseColor.rgb *= 1.0 + wx.x * (wn - 0.5) * 2.0;
        if (wx.z > 0.0) {
          float streak = vn(vec2(wq.x * 2.6, vWp.z * 0.22)) * vn(vec2(wq.x * 7.0, vWp.z * 0.5 + 9.0));
          float low = exp(-max(vWp.z, 0.0) / 0.5) * (0.35 + 0.65 * fbm(wq * 2.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.52, 0.46, 0.38), clamp(wx.z * (streak * 0.9 + low), 0.0, 0.85));
        }
      }`);
  };
  mat.customProgramCacheKey = () => 'weather';
  return mat;
}
