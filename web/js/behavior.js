// 로봇 내장 자율 행동 (대기/순찰/이동/추적/이상확인/복귀/수동/SDK).
// 모든 동작은 robot.act(이름, param) -> robot.sport(API_ID, param) 로만 로봇을 움직인다 = SportClient/LocoClient 를 쓰는 클라이언트와 같은 경로.
import { PathFollower } from './nav.js';
import { MODE, SIM } from './config.js';

export const AUTO_LABEL = {
  idle: '대기', patrol: '순찰', goto: '이동', track: '추적·대응', inspect: '이상 확인',
  dock: '복귀·충전', course: '지형 코스', manual: '수동 조종', sdk: 'SDK 외부 제어',
};

const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Autonomy {
  constructor(app) {
    this.app = app;
    this.robot = app.robot;
    this.world = app.world;
    this.follow = new PathFollower(app.world);
    this.mode = 'idle';
    this.route = [];
    this.wp = 0;
    this.autoRespond = true;
    this.status = '';
    this.scan = null;
    this.prev = null;
    this.target = null;
    this.t = 0;
    this.manual = { vx: 0, vy: 0, wz: 0 };
    this.resumeAfterCharge = null;
  }

  call(name, param = {}) { return this.robot.act(name, param, 'auto'); }
  move(vx, vy, wz) { this.robot.act('Move', { x: vx, y: vy, z: wz }, 'auto'); }

  /** 서 있지 않으면 일으켜 세운다. 서 있으면 true */
  ensureStanding() {
    const r = this.robot;
    if (r.standing) return true;
    // 넘어진 상태: 복구는 로봇 자체(AutoRecovery) 또는 사용자의 RecoveryStand 로만
    if (r.fallen) { this.status = r.fall && r.fall.hold ? `관절 힘 풀림 — ${r.recoverName} 필요` : r.autoRecovery ? '넘어짐 — 자동 복구 대기' : `넘어짐 — ${r.recoverName} 필요 (자동 복구 꺼짐)`; return false; }
    if (!r.anim && r.ctrl !== 'lowlevel') {
      if (r.mode === MODE.JOINT_LOCK) this.call('BalanceStand');
      else this.call('RecoveryStand');
    }
    return false;
  }

  setMode(mode, opts = {}) {
    const r = this.robot;
    this.held = false; // 수동 모드에서 사용자가 버튼으로 누른 자세(앉기, Damp 등)를 유지할지
    if (mode !== 'dock') r.charging = false;
    if (mode === 'track' || mode === 'inspect') {
      if (this.mode !== 'track' && this.mode !== 'inspect') this.prev = { mode: this.mode, wp: this.wp, route: this.route };
      this.target = opts.target;
      this.target.handled = true;
      this.phase = 'approach';
      this.t = 0;
      this.lastSeen = SIM.now;
      this.lastPos = { x: opts.target.position.x, y: opts.target.position.y };
      this.replanT = 0;
      if (mode === 'track') this.call('SpeedLevel', { data: 1 });
    } else if (this.mode === 'track') {
      this.call('SpeedLevel', { data: 0 });
    }
    this.mode = mode;
    this.follow.clear();
    this.scan = null;
    this.follow.vmax = mode === 'track' ? (r.vmax < 2 ? 2.0 : 2.6) : Math.min(r.vmax, mode === 'patrol' ? this.app.scenario.speed || 1.5 : 1.5);
    if (r.standing) { this.call('StopMove'); }
    if (mode === 'patrol') {
      this.route = opts.route || this.route;
      if (!this.route.length) { this.mode = 'idle'; return; }
      if (opts.wp !== undefined) this.wp = opts.wp;
      else if (this.app.scenario.nextWp) this.wp = this.app.scenario.nextWp(this.app);
      else { // 가장 가까운 지점부터
        let best = 0, bd = Infinity;
        this.route.forEach((p, i) => { const d = Math.hypot(p.x - r.pos.x, p.y - r.pos.y); if (d < bd) { bd = d; best = i; } });
        this.wp = best;
      }
      this.pending = true;
    } else if (mode === 'goto') {
      this.gotoGoal = opts;
      this.pending = true;
    } else if (mode === 'course') {
      // 구간 i 부터 (기본 0). loop=false 면 한 바퀴 뒤 대기
      this.cs = { leg: opts.leg || 0, wp: -1, t: 0, legT: 0, falls: 0, tries: 0, results: [], only: !!opts.only, loop: !!opts.loop };
    } else if (mode === 'dock') {
      this.pending = true;
      this.resumeAfterCharge = opts.resume || null;
    }
    this.app.log('mode', `자율 모드: ${AUTO_LABEL[mode]}`);
  }

  resumePrev(reason) {
    const p = this.prev;
    this.prev = null;
    this.target = null;
    if (reason) this.app.log('info', reason);
    if (p && p.mode === 'patrol') this.setMode('patrol', { route: p.route, wp: p.wp });
    else this.setMode(p ? p.mode : 'idle');
  }

  onDetections(newly) {
    for (const d of newly) this.app.onDetection(d);
  }

  update(dt, detections) {
    const r = this.robot;
    this.t += dt;
    if (this.mode === 'sdk') { this.status = 'SDK 클라이언트 명령 대기/수행'; return; }
    if (this.mode === 'manual') {
      if (this.held && !r.standing && !r.fallen) { this.status = '누른 자세 유지 중 — 방향키를 누르면 일어섭니다'; return; }
      if (!this.ensureStanding()) return;
      const m = this.manual;
      if (m.vx || m.vy || m.wz) this.move(m.vx, m.vy, m.wz);
      this.status = '방향키/WASD 이동 · QE 게걸음 · Shift 빠르게 · Space 정지';
      return;
    }
    if (this.mode === 'dock') return this._dock(dt);
    if (this.mode === 'course' && r.fallen && this.cs.wp >= 0) { this.cs.falls++; this.cs.tries++; this.cs.wp = -1; }
    if (!this.ensureStanding()) { if (!r.fallen) this.status = '기립 중...'; return; }

    // 배터리 부족 -> 복귀
    if (r.soc < 15 && ['patrol', 'idle', 'goto', 'course'].includes(this.mode) && r.ctrl !== 'climb') {
      this.app.log('warn', `배터리 부족(${r.soc.toFixed(0)}%) — 충전 스테이션 복귀`);
      this.setMode('dock', { resume: this.mode === 'patrol' ? { mode: 'patrol', route: this.route, wp: this.wp } : null });
      return;
    }

    if (this.mode === 'idle') this._idle(dt);
    else if (this.mode === 'patrol') this._patrol(dt);
    else if (this.mode === 'goto') this._goto(dt);
    else if (this.mode === 'course') this._course(dt);
    else if (this.mode === 'track' || this.mode === 'inspect') this._engage(dt, detections);
  }

  _drive(dt) {
    const c = this.follow.step(this.robot, dt);
    if (!c.done) this.move(c.vx, c.vy, c.wz);
    return c.done;
  }

  _idle() {
    // 제자리 경계: 몸체 yaw 를 좌우로 천천히 돌려 주변 감시 (Euler API)
    const ph = Math.floor(this.t / 4) % 4;
    const yaw = [0, 0.35, 0, -0.35][ph];
    if (this._lastIdleYaw !== yaw) { this.call('Euler', { x: 0, y: 0, z: yaw }); this._lastIdleYaw = yaw; }
    this.status = '제자리 경계 (좌우 감시)';
  }

  _patrol(dt) {
    const wp = this.route[this.wp];
    if (this.scan) {
      this.scan.t += dt;
      const k = Math.floor(this.scan.t / 1.2);
      const yaw = [0.4, -0.4, 0][Math.min(k, 2)];
      if (this.scan.k !== k) { this.call('Euler', { x: 0, y: wp.look || 0, z: wp.look ? yaw * 0.4 : yaw }); this.scan.k = k; } // look < 0: 위를 올려다봄
      this.status = wp.name ? `${wp.name} 관람 중` : `체크포인트 ${this.wp + 1}/${this.route.length} 감시 중`;
      if (this.scan.t > 3.8) { this.scan = null; this.wp = (this.wp + 1) % this.route.length; this.pending = true; }
      return;
    }
    if (this.pending) {
      this.pending = false;
      if (!this.follow.setGoal(this.robot, wp.x, wp.y, wp.yaw ?? null, wp.via)) {
        this.app.log('warn', `경로 없음: 체크포인트 ${this.wp + 1} 건너뜀`);
        this.wp = (this.wp + 1) % this.route.length; this.pending = true; return;
      }
    }
    this.status = wp.name ? `${wp.name}(으)로 달리는 중` : `순찰: 체크포인트 ${this.wp + 1}/${this.route.length} 이동 (${this.world.zoneAt(wp.x, wp.y)})`;
    if (this._drive(dt)) {
      if (wp.scan) { this.scan = { t: 0, k: -1 }; this.call('StopMove'); } else { this.wp = (this.wp + 1) % this.route.length; this.pending = true; }
      if (wp.scan) this.app.onCheckpoint(this.wp);
    }
  }

  _goto(dt) {
    const g = this.gotoGoal;
    if (this.pending) {
      this.pending = false;
      if (!this.follow.setGoal(this.robot, g.x, g.y, g.yaw ?? null)) {
        this.app.log('warn', '목표 지점까지 경로가 없습니다');
        this.setMode('idle'); return;
      }
    }
    this.status = `목표 (${g.x.toFixed(1)}, ${g.y.toFixed(1)}) 이동 중`;
    if (this._drive(dt)) { this.app.log('info', '목표 지점 도착'); this.setMode('idle'); }
  }

  /** 지형 코스: 구간 시작점까지는 A*, 구간 안에서는 중심선을 따라 직접 주행 (출력은 Move) */
  _course(dt) {
    const S = this.cs, r = this.robot, legs = this.world.course;
    const leg = legs[S.leg];
    S.t += dt;
    const finish = (ok, skip = false) => {
      S.results.push({ name: leg.name, ok, t: S.legT });
      this.app.log(ok || skip ? 'info' : 'warn', `코스 ${S.leg + 1}/${legs.length} ${leg.name}: ${ok ? `통과 ${S.legT.toFixed(0)} s` : skip ? '건너뜀 (이 로봇은 지나갈 수 없음)' : '실패, 다음 구간으로'}`);
      S.tries = 0; S.legT = 0; S.blockT = 0;
      const last = S.leg === legs.length - 1;
      if (S.only || (last && !S.loop)) {
        const good = S.results.filter((x) => x.ok).length;
        this.app.log('done', `지형 코스 종료: ${good}/${S.results.length} 구간 통과, 넘어짐 ${S.falls}회, ${S.t.toFixed(0)} s`);
        this.app.onCourseDone(S);
        this.setMode('idle');
        return;
      }
      S.leg = last ? 0 : S.leg + 1;
      if (last) S.results = [];
      // 이어진 구간이면 바로, 아니면(실패, 한 바퀴 끝) A* 로 시작점까지
      S.wp = ok && !last ? 0 : -1;
      S.from = { x: r.pos.x, y: r.pos.y };
      this.follow.clear();
    };
    if (S.tries >= 3) return finish(false);
    if ((leg.climb && !r.canClimb) || (r.canCross && (leg.pass ??= r.canCross(leg.wps)) === false)) return finish(false, true);
    const a0 = leg.wps[0];
    this.status = `${S.leg + 1}/${legs.length} ${leg.name}${S.wp < 0 ? ' 시작점으로 이동' : r.ctrl === 'climb' ? ' 등반 중' : ' 통과 중'}`;
    if (S.wp < 0) {
      if (!this.follow.path) {
        const b = leg.wps[1];
        if (!this.follow.setGoal(r, a0.x, a0.y, Math.atan2(b.y - a0.y, b.x - a0.x))) return finish(false);
      }
      if (this._drive(dt)) { S.wp = 1; S.legT = 0; S.blockT = 0; S.from = a0; }
      return;
    }
    S.legT += dt;
    // 막힘/시간 초과 -> 다시 시작점부터
    S.blockT = r.blocked ? (S.blockT || 0) + dt : Math.max(0, (S.blockT || 0) - dt);
    if (S.blockT > 3 || S.legT > 90) { S.tries++; S.wp = -1; S.blockT = 0; S.legT = 0; this.follow.clear(); return; }
    const b = leg.wps[S.wp], a = S.wp > 0 ? leg.wps[S.wp - 1] : S.from;
    const L = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1e-3), ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    const along = (r.pos.x - a.x) * ux + (r.pos.y - a.y) * uy;
    if (Math.hypot(b.x - r.pos.x, b.y - r.pos.y) < 0.2 || along > L - 0.05) {
      S.wp++;
      if (S.wp >= leg.wps.length) finish(true);
      return;
    }
    const look = Math.min(L, along + 0.6);
    const e = wrapPi(Math.atan2(a.y + uy * look - r.pos.y, a.x + ux * look - r.pos.x) - r.yaw);
    const vx = Math.abs(e) > 0.5 ? 0 : Math.min(b.v || 0.8, 0.25 + 1.2 * (L - along)) * Math.cos(e) ** 2;
    this.move(vx, 0, clamp(2.4 * e, -1.4, 1.4));
  }

  _dock(dt) {
    const r = this.robot, d = this.world.dock;
    if (r.charging) {
      this.status = `충전 중 ${r.soc.toFixed(0)}%`;
      if (r.soc >= 95 && this.resumeAfterCharge) {
        const res = this.resumeAfterCharge; this.resumeAfterCharge = null;
        this.app.log('info', '충전 완료 — 순찰 재개');
        this.setMode(res.mode, res);
      }
      return;
    }
    if (!this.ensureStanding()) { this.status = '기립 중...'; return; }
    if (this.pending) {
      this.pending = false;
      if (!this.follow.setGoal(r, d.x, d.y + 0.15, d.yaw)) { this.app.log('warn', '충전 스테이션 경로 없음'); this.setMode('idle'); return; }
    }
    this.status = '충전 스테이션으로 복귀 중';
    if (this._drive(dt)) {
      this.call('StandDown');
      r.charging = true;
      this.app.log('info', '충전 스테이션 도킹 — 충전 시작');
    }
  }

  _engage(dt, detections) {
    const r = this.robot, tg = this.target;
    const now = SIM.now;
    const det = detections.find((d) => d.ref === tg);
    if (det) { this.lastSeen = now; this.lastPos = { x: tg.position.x, y: tg.position.y }; }
    const isPerson = tg.cls === 'person';
    const lost = now - this.lastSeen;
    if (isPerson && lost > 7 && this.phase !== 'hold') {
      this.app.log('warn', `${tg.label} 시야에서 놓침 — 이전 임무 복귀`);
      tg.handled = false;
      this.resumePrev();
      return;
    }
    const p = isPerson && lost < 1.5 ? tg.position : this.lastPos;
    const dx = p.x - r.pos.x, dy = p.y - r.pos.y;
    const dist = Math.hypot(dx, dy);
    const standoff = tg.cls === 'fire' ? 3.5 : isPerson ? 2.4 : 2.2;
    const face = wrapPi(Math.atan2(dy, dx) - r.yaw);

    if (this.phase === 'approach') {
      this.status = `${tg.label} 접근 중 (${dist.toFixed(1)} m)`;
      if (dist < standoff + 0.4) {
        this.follow.clear();
        if (Math.abs(face) > 0.15) { this.move(0, 0, clamp(2.2 * face, -1.5, 1.5)); return; }
        this.call('StopMove');
        this.phase = 'act'; this.t = 0; this.acted = false;
        return;
      }
      this.replanT -= dt;
      if (this.replanT <= 0) {
        this.replanT = 1.0;
        // 목표를 정지거리보다 안쪽(1m)으로 잡아 감속 없이 따라붙고, 정지는 위의 거리 조건으로 처리
        const k = Math.max(0, dist - 1.0) / dist;
        if (!this.follow.setGoal(r, r.pos.x + dx * k, r.pos.y + dy * k)) {
          this.app.log('warn', `${tg.label} 까지 경로 없음`);
          this.resumePrev();
          return;
        }
      }
      this._drive(dt);
      return;
    }
    if (this.phase === 'act') {
      if (Math.abs(face) > 0.25) this.move(0, 0, clamp(2.0 * face, -1.2, 1.2));
      if (!this.acted) {
        this.acted = true;
        if (isPerson && !tg.alerted) {
          this.call('Hello');
          tg.alerted = true;
          if (tg.role === 'intruder') this.app.log('alert', `${tg.label}에게 경고 동작(Hello) 수행`);
        }
        if (!tg.engaged) { tg.engaged = true; this.app.onEngage(tg); }
      }
      this.status = isPerson ? `${tg.label} 대응 중` : `${tg.label} 현장 확인 중`;
      if (isPerson && tg.role === 'intruder') {
        if (tg.state === 'surrendered') { this.phase = 'hold'; this.t = 0; this.app.onSecured(tg); return; }
        if (dist > standoff + 1.2 && !r.anim) { this.phase = 'approach'; this.replanT = 0; return; }
        return;
      }
      if (isPerson && tg.role === 'missing') {
        if (this.t > 4) { this.phase = 'hold'; this.t = 0; }
        return;
      }
      if (this.t > 3 && !r.anim) this.resumePrev(`${tg.label} 확인 완료`);
      return;
    }
    if (this.phase === 'hold') {
      this.status = tg.role === 'missing' ? '실종자 곁에서 대기 (구조 요청됨)' : '침입자 확보 — 보안요원 인계 대기';
      if (Math.abs(face) > 0.25) this.move(0, 0, clamp(2.0 * face, -1.0, 1.0));
      if (tg.role === 'intruder' && this.t > 6) { this.app.removeAgent(tg); this.resumePrev('보안요원 인계 완료 — 순찰 복귀'); }
    }
  }
}
