// 시나리오 정의: 순찰 경로, 등장 객체, 목표.
import { Person, Anomaly } from './agents.js';
import { SIM } from './config.js';
import { tour } from './tour.js';

const P = (x, y, scan = false) => ({ x, y, scan });

export const SCENARIOS = {
  security: {
    name: '야간 보안 순찰',
    night: true,
    desc: '야간에 단지 외곽과 창고 내부를 순찰합니다. 침입자가 무작위로 나타나며, 탐지 시 접근·경고(Hello)·확보 순서로 대응합니다.',
    autoStart: 'patrol',
    route: [
      P(5, -12, true), P(-9.5, -14.2), P(-16, -13.8, true), P(-17.6, -5.4), // 점검 데크: 계단으로 올라 경사로로 내려옴
      P(-25, -5), P(-66, -6, true), P(-47, 7), P(-47, 11, true), // 사무동 정문 단상 (계단 3단)
      P(-66, 40, true), P(-28, 41), P(4, 41, true),
      P(6, 20), P(6, -3), P(33.5, -3), P(35, 3, true), P(35, 31, true), P(35, 3), P(33.5, -3),
      P(64, -3), P(64, 40, true), P(65, -40, true), P(15, -32, true),
    ],
    setup(app) {
      this.state = { spawnT: 12, spawned: 0, detected: 0, secured: 0, detectTimes: [] };
    },
    update(app, dt) {
      const s = this.state;
      s.spawnT -= dt;
      const active = app.agents.filter((a) => a.role === 'intruder').length;
      if (s.spawnT <= 0 && active < 2) {
        s.spawnT = 45 + Math.random() * 40;
        const zone = ['containers', 'parking', 'tanks', 'park', 'site'][Math.floor(Math.random() * 5)];
        const q = app.world.randomFreePoint(zone, 1.5);
        const a = new Person(app.scene, app.world, 'intruder', q.x, q.y, { zones: ['containers', 'parking', 'tanks', 'park'], speed: 1.0 });
        app.addAgent(a);
        s.spawned++;
        app.log('sys', `[시뮬] 침입자 출현 (${app.world.zoneAt(q.x, q.y)}) — 로봇에게는 보이지 않는 정보`);
      }
    },
    onDetect(app, d) {
      if (d.ref.role === 'intruder' && !d.ref.counted) {
        d.ref.counted = true;
        this.state.detected++;
        this.state.detectTimes.push(SIM.now - d.ref.spawnTime);
      }
    },
    onSecured() { this.state.secured++; },
    objectives() {
      const s = this.state;
      const avg = s.detectTimes.length ? (s.detectTimes.reduce((a, b) => a + b, 0) / s.detectTimes.length).toFixed(0) : '-';
      return [
        ['침입자 출현', s.spawned], ['탐지', s.detected], ['확보', s.secured], ['평균 탐지 소요', `${avg} s`],
      ];
    },
  },

  warehouse: {
    name: '물류창고 이상 점검',
    night: false,
    desc: '창고 랙 통로를 지그재그로 점검합니다. 화재·누유·낙하물이 무작위 위치에 배치되며 작업자(인가 인원)는 경보 대상이 아닙니다.',
    autoStart: 'patrol',
    route: [
      P(33.5, -3), P(35, 3), P(12.3, 3, true), P(12.3, 8.75), P(57.8, 8.75, true), P(57.8, 14.25),
      P(12.3, 14.25, true), P(12.3, 19.75), P(57.8, 19.75, true), P(57.8, 25.25), P(12.3, 25.25, true),
      P(12.3, 31.5), P(57.8, 31.5, true), P(57.8, 3), P(35, 3),
    ],
    setup(app) {
      const aisles = [3, 8.75, 14.25, 19.75, 25.25, 31.5];
      const kinds = ['fire', 'spill', 'box', 'spill', 'box'];
      const n = 4;
      this.state = { total: n, found: 0, items: [] };
      const used = new Set();
      for (let i = 0; i < n; i++) {
        let ay;
        do { ay = aisles[Math.floor(Math.random() * aisles.length)]; } while (used.has(ay) && used.size < aisles.length);
        used.add(ay);
        const x = 16 + Math.random() * 38;
        const a = new Anomaly(app.scene, app.world, kinds[i % kinds.length], x, ay + (Math.random() - 0.5) * 0.8, Math.random() * Math.PI);
        app.addAnomaly(a);
        this.state.items.push(a);
      }
      app.world.buildNavGrid(0.5, 0.58);
      for (let i = 0; i < 3; i++) {
        const q = app.world.randomFreePoint('warehouse', 1.5);
        app.addAgent(new Person(app.scene, app.world, 'worker', q.x, q.y, { zones: ['warehouse'], speed: 0.9 }));
      }
    },
    update() {},
    onDetect(app, d) {
      if (d.ref.kind && !d.ref.counted) { d.ref.counted = true; this.state.found++; }
      if (this.state.found === this.state.total && !this.state.done) {
        this.state.done = true;
        app.log('done', `점검 완료: 이상 ${this.state.total}건 모두 발견`);
      }
    },
    objectives() {
      const s = this.state;
      return [['이상 발견', `${s.found} / ${s.total}`], ['상태', s.done ? '완료' : '점검 중']];
    },
  },

  search: {
    name: '실종자 수색 (공원)',
    night: false,
    desc: '공원 녹지에 실종자가 앉아 있습니다. 지그재그 수색 경로로 탐색하고, 발견하면 접근해 곁에서 대기합니다.',
    autoStart: 'patrol',
    route: [
      P(20, -14), P(66, -14, true), P(66, -19), P(20, -19, true), P(20, -24), P(66, -24, true),
      P(66, -30), P(20, -30, true), P(20, -35), P(66, -35, true), P(66, -41), P(20, -41, true),
    ],
    setup(app) {
      let q;
      do { q = app.world.randomFreePoint('park', 2); } while (Math.hypot(q.x - 20, q.y + 14) < 10);
      const m = new Person(app.scene, app.world, 'missing', q.x, q.y, { pose: 'sit' });
      app.addAgent(m);
      this.state = { t0: SIM.now, found: false, time: null, target: m };
      for (let i = 0; i < 2; i++) {
        const w = app.world.randomFreePoint('park', 2);
        app.addAgent(new Person(app.scene, app.world, 'visitor', w.x, w.y, { zones: ['park'], speed: 0.8 }));
      }
    },
    update() {},
    onDetect(app, d) {
      if (d.ref.role === 'missing' && !this.state.found) {
        this.state.found = true;
        this.state.time = SIM.now - this.state.t0;
        app.log('done', `실종자 발견! 소요 ${this.state.time.toFixed(0)} s, 위치 (${d.pos.x.toFixed(1)}, ${d.pos.y.toFixed(1)})`);
      }
    },
    objectives() {
      const s = this.state;
      const el = s.found ? s.time : SIM.now - s.t0;
      return [['상태', s.found ? '발견' : '수색 중'], ['경과', `${el.toFixed(0)} s`]];
    },
  },

  course: {
    name: '지형 코스 (장애물·사다리)',
    night: false,
    desc: '험지, 허들, 블록, 틈, 시소, 슬라럼, 외나무다리, 사다리 탑을 차례로 통과합니다. 수동으로 바꿔 직접 지나갈 수도 있습니다. 사다리는 정면으로 다가가면 오르기 시작합니다.',
    autoStart: 'course',
    start: { x: -41.5, y: 0.4, yaw: 0 },
    route: [P(-41.5, 0.4, true), P(-25, -5, true)],
    setup() { this.state = {}; },
    update() {},
    onDetect() {},
    onCourseDone(app, cs) { this.state.last = cs; },
    objectives(app) {
      const cs = app.auto.mode === 'course' ? app.auto.cs : this.state.last;
      if (!cs) return [['상태', '대기']];
      const n = app.world.course.length;
      return [['통과', `${cs.results.filter((r) => r.ok).length} / ${cs.only ? 1 : n}`], ['넘어짐', `${cs.falls}회`], ['시간', `${cs.t.toFixed(0)} s`]];
    },
  },

  free: {
    name: '자유 주행 (주간)',
    night: false,
    desc: '이벤트 없이 단지를 자유롭게 조종하거나 SDK 클라이언트를 연결해 테스트합니다. 작업자 몇 명이 돌아다닙니다.',
    autoStart: 'idle',
    route: [P(5, -12, true), P(33.5, -3), P(64, -3, true), P(6, 20, true), P(-25, -5, true)],
    setup(app) {
      for (let i = 0; i < 4; i++) {
        const q = app.world.randomFreePoint('site', 3);
        app.addAgent(new Person(app.scene, app.world, 'worker', q.x, q.y, { zones: ['site', 'warehouse'] }));
      }
      this.state = {};
    },
    update() {},
    onDetect() {},
    objectives() { return [['모드', '자유']]; },
  },

  tour, // tour.js: 세계 명소 투어 (별도 월드)
};
