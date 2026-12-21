// 화질 설정. 우선순위: ?quality=high|low > 이전에 고른 값(localStorage) > 자동(터치 기기/저사양 CPU 는 low)
const PRESETS = {
  high: { pixelRatio: 2, shadow: 4096, anisotropy: 16, normals: true, weather: true, post: true, grass: true, clearcoat: true, leafCards: 1.7, leafSize: 0.8 },
  low: { pixelRatio: 1, shadow: 1024, anisotropy: 4, normals: false, weather: false, post: false, grass: false, clearcoat: false, leafCards: 0.6, leafSize: 1.2 },
};

function pick() {
  const q = new URLSearchParams(location.search).get('quality');
  if (PRESETS[q]) return q;
  try {
    const s = localStorage.getItem('pidog.quality');
    if (PRESETS[s]) return s;
  } catch { /* 저장소 차단 환경 */ }
  return matchMedia('(pointer: coarse)').matches || (navigator.hardwareConcurrency || 8) < 4 ? 'low' : 'high';
}

const name = pick();
export const GFX = { name, ...PRESETS[name] };

/** 화질을 바꾸고 새로 불러온다 (텍스처/나무/재질을 다시 만들어야 해서 새로고침 필요) */
export function setQuality(q, scenario) {
  if (!PRESETS[q] || q === GFX.name) return;
  try { localStorage.setItem('pidog.quality', q); } catch { /* 저장소 차단 환경 */ }
  const u = new URL(location.href);
  u.searchParams.set('quality', q);
  if (scenario) u.searchParams.set('scenario', scenario);
  location.href = u.href;
}
