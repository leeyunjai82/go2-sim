// 로봇 선택과 생성. 우선순위: ?robot= > 이전에 고른 값(localStorage) > pidog
import { Wheeled } from './agv.js';
import { Humanoid } from './humanoid.js';
import { PiDog } from './robot.js';

export const ROBOTS = { pidog: 'pidog (4족)', pion: 'pion (휴머노이드)', 'pion-r': 'pion-r (소형 휴머노이드)', 'pion-d': 'pion-d (바퀴형 휴머노이드)', pitron: 'pitron (대형 휴머노이드)' };
const KEY = 'pidog.robot';

function pick() {
  const q = new URLSearchParams(location.search).get('robot');
  if (ROBOTS[q]) return q;
  try { const s = localStorage.getItem(KEY); if (ROBOTS[s]) return s; } catch { /* 저장소 차단 환경 */ }
  return 'pidog';
}

export const ROBOT_ID = pick();

export async function createRobot(scene, world) {
  const r = ROBOT_ID === 'pidog' ? new PiDog(scene, world) : ROBOT_ID === 'pion-d' ? new Wheeled(scene, world, ROBOT_ID) : new Humanoid(scene, world, ROBOT_ID);
  await r.load();
  return r;
}

/** 로봇을 바꾸고 새로 불러온다 */
export function setRobot(id, scenario) {
  if (!ROBOTS[id] || id === ROBOT_ID) return;
  try { localStorage.setItem(KEY, id); } catch { /* 저장소 차단 환경 */ }
  const u = new URL(location.href);
  u.searchParams.set('robot', id);
  if (scenario) u.searchParams.set('scenario', scenario);
  location.href = u.href;
}
