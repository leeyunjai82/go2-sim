// 시나리오 "세계 명소 투어": 순환 코스를 달리며 명소마다 스탬프와 기념사진을 모은다.
// 자동(순찰), 방향키, SDK 어느 방법으로 달려도 위치만 보고 기록한다.
import * as THREE from 'three';
import { Person } from './agents.js';
import { SIM } from './config.js';
import { LANDMARKS } from './landmarks.js';
import { ROAD, STOPS, TOUR_LENGTH, nearestRoad, tourRoute } from './tour_world.js';

const STAMP_R = 3.2;     // 정차 지점에서 이 거리 안이면 도착 [m]
const PHOTO_DELAY = 2.6; // 지나가면서 찍을 때 도착 후 사진까지 [s]
const mmss = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** 거리/속도/스탬프 표시줄과 도착 카드 */
class TourHud {
  constructor() {
    const v = document.getElementById('view');
    this.hud = document.createElement('div');
    this.hud.id = 'tourHud';
    this.hud.innerHTML = `<div class="nums"><div><b data-k="dist"></b><i>km</i><span>거리</span></div><div><b data-k="speed"></b><i>km/h</i><span>속도</span></div><div><b data-k="time"></b><span>시간</span></div><div><b data-k="n"></b><span>스탬프</span></div></div>
      <div class="track"><div class="fill"></div>${STOPS.map((s, i) => `<button data-i="${i}" style="left:${((s.s / TOUR_LENGTH) * 100).toFixed(1)}%" title="${s.name}">${i + 1}</button>`).join('')}</div>
      <div class="next"><span class="lbl">다음 명소</span><b data-k="next"></b><i data-k="left"></i></div>`;
    this.card = document.createElement('div');
    this.card.id = 'tourCard';
    this.card.className = 'hidden';
    v.append(this.hud, this.card);
    this.el = Object.fromEntries([...this.hud.querySelectorAll('[data-k]')].map((e) => [e.dataset.k, e]));
    this.dots = [...this.hud.querySelectorAll('button')];
    for (const b of this.dots) b.onclick = () => { if (this.photos[+b.dataset.i]) this.show(+b.dataset.i); };
    this.reset();
  }

  reset() {
    this.photos = [];
    this.dots.forEach((b) => b.classList.remove('on'));
    this.card.classList.add('hidden');
  }

  _set(k, v) { if (this.el[k].textContent !== v) this.el[k].textContent = v; }

  update(s, speed, next, left) {
    this._set('dist', (s.dist / 1000).toFixed(2));
    this._set('speed', (speed * 3.6).toFixed(1));
    this._set('time', mmss(s.time));
    this._set('n', `${s.stamps.filter(Boolean).length}/${STOPS.length}`);
    this._set('next', next);
    this._set('left', left);
    this.hud.querySelector('.fill').style.width = `${Math.min(100, (s.prog / TOUR_LENGTH) * 100)}%`;
  }

  stamp(i, photo) { this.photos[i] = photo; this.dots[i].classList.add('on'); this.show(i); }

  show(i) {
    const L = LANDMARKS[STOPS[i].id], c = this.card;
    c.innerHTML = `<img alt=""><div class="body"><h4>${L.name}</h4><span class="where">${L.country}</span><p>${L.facts}</p><a download="pidog_tour_${i + 1}.jpg">사진 저장</a><button class="ghost tiny">닫기</button></div>`;
    c.querySelector('img').src = c.querySelector('a').href = this.photos[i];
    c.querySelector('button').onclick = () => c.classList.add('hidden');
    c.classList.remove('hidden');
    clearTimeout(this.t);
    this.t = setTimeout(() => c.classList.add('hidden'), 9000);
  }
}

/** 로봇 뒤쪽 낮은 위치에서 로봇과 명소를 함께 담는 카메라 */
function photoCamera(robot, st, h) {
  const p = robot.pos, dx = st.at[0] - p.x, dy = st.at[1] - p.y, D = Math.hypot(dx, dy), ux = dx / D, uy = dy / D, tall = robot.viewH > 0.5, back = tall ? 3.4 : 2.3, side = tall ? 1.1 : 0.75, z = tall ? 1.0 : 0.5;
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 400);
  const x = p.x - ux * back + uy * side, y = p.y - uy * back - ux * side;
  const top = (Math.atan2(h - z, D + back) * 180) / Math.PI + 5, bottom = tall ? -20 : -13;
  cam.fov = Math.min(82, Math.max(44, top - bottom));
  cam.updateProjectionMatrix();
  const mid = (((top + bottom) / 2) * Math.PI) / 180;
  cam.position.set(x, y, z);
  cam.up.set(0, 0, 1);
  cam.lookAt(x + (st.at[0] - x), y + (st.at[1] - y), z + Math.tan(mid) * Math.hypot(st.at[0] - x, st.at[1] - y));
  cam.updateMatrixWorld(true);
  return cam;
}

export const tour = {
  name: '세계 명소 투어',
  world: 'tour',
  night: false,
  desc: '세계 명소 8곳의 축소 모형을 잇는 순환 코스입니다. 명소마다 스탬프와 기념사진을 모읍니다. 수동으로 바꿔 방향키로 달리거나 SDK 로 조종해도 똑같이 기록됩니다.',
  autoStart: 'patrol',
  start: { x: ROAD[0].x - ROAD[0].tx * 1.6, y: ROAD[0].y - ROAD[0].ty * 1.6, yaw: Math.atan2(ROAD[0].ty, ROAD[0].tx) },
  route: tourRoute(),
  speed: 2.0,        // 자동 주행 속도 [m/s]
  casual: true,      // 구경하는 사람은 로그에 남기지 않음

  setup(app) {
    this.hud ||= new TourHud();
    this._begin(app);
    for (const d of app.world.detectables) d.logged = false;
    for (let i = 0; i < 8; i++) {
      const z = `v${i}`, q = app.world.randomFreePoint(z, 0.8);
      app.addAgent(new Person(app.scene, app.world, 'visitor', q.x, q.y, { zones: [z], speed: 0.8 }));
    }
  },

  _begin(app) {
    const p = app.robot.pos;
    this.state = { dist: 0, time: 0, prog: 0, stamps: STOPS.map(() => null), pending: [], done: false, last: { x: p.x, y: p.y }, ui: 0, v: 0 };
    this.hud.reset();
  },

  /** 순찰을 다시 누르면 아직 안 간 명소부터. 완주한 뒤면 새 바퀴 */
  nextWp(app) {
    if (this.state.done) this._begin(app);
    const i = this.state.stamps.findIndex((x) => !x);
    return i < 0 ? STOPS.length : i;
  },

  update(app, dt) {
    const s = this.state, p = app.robot.pos;
    const step = Math.hypot(p.x - s.last.x, p.y - s.last.y);
    s.last = { x: p.x, y: p.y };
    if (dt > 0) s.v += (Math.min(step / dt, 4) - s.v) * Math.min(1, dt * 3);
    if (!s.done) {
      if (step < 0.5) s.dist += step > 0.002 ? step : 0; // 순간이동 제외
      if (s.dist > 0.5) s.time += dt;
      const n = nearestRoad(p.x, p.y);
      if (n.d < 6 && n.s > s.prog && n.s < s.prog + 25) s.prog = n.s; // 코스를 벗어나거나 가로지르면 진행도는 그대로
      STOPS.forEach((st, i) => {
        if (s.stamps[i] || Math.hypot(st.x - p.x, st.y - p.y) > STAMP_R) return;
        s.stamps[i] = { t: s.time };
        s.prog = Math.max(s.prog, st.s);
        s.pending.push({ i, at: SIM.now + PHOTO_DELAY });
      });
    }
    // 자동 주행이면 멈춰서 명소를 바라본 뒤에, 직접 조종 중이면 지나가면서 찍는다
    const A = app.auto, ready = (q) => SIM.now >= q.at && (A.mode !== 'patrol' || (A.scan && A.scan.t > 1.6) || SIM.now > q.at + 8);
    while (s.pending.length && ready(s.pending[0])) {
      const { i } = s.pending.shift(), st = STOPS[i];
      const url = app.perception.photo(photoCamera(app.robot, st, app.world.marks[i].h));
      this.hud.stamp(i, url);
      app.log('done', `스탬프 획득: ${st.name} (${s.stamps.filter(Boolean).length}/${STOPS.length})`, { thumb: url });
    }
    const all = s.stamps.every(Boolean), D0 = Math.hypot(p.x - ROAD[0].x, p.y - ROAD[0].y);
    if (all && !s.done && !s.pending.length && D0 < 2) {
      s.done = true; s.prog = TOUR_LENGTH;
      app.log('done', `완주! ${(s.dist / 1000).toFixed(2)} km, ${mmss(s.time)}`);
      if (app.auto.mode === 'patrol') app.auto.setMode('idle');
    }
    if ((s.ui += dt) > 0.2) {
      s.ui = 0;
      const i = s.stamps.findIndex((x) => !x), t = i < 0 ? ROAD[0] : STOPS[i];
      this.hud.update(s, s.v, s.done ? '완주' : i < 0 ? '결승선' : t.name, s.done ? '' : `${Math.hypot(t.x - p.x, t.y - p.y).toFixed(0)} m`);
    }
  },

  onDetect(app, d) {
    if (d.ref.cls === 'landmark' && !d.ref.logged) app.log('info', `명소 발견: ${d.ref.label.split(' · ')[1]} · ${d.dist.toFixed(1)} m`, { thumb: app.perception.thumbnail(d) });
  },

  objectives() {
    const s = this.state;
    return [['스탬프', `${s.stamps.filter(Boolean).length} / ${STOPS.length}`], ['거리', `${s.dist.toFixed(0)} / ${TOUR_LENGTH.toFixed(0)} m`], ['시간', mmss(s.time)]];
  },
};
