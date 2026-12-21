// 로봇 내장 자율 행동 (대기/순찰/이동/추적/이상확인/복귀/수동/SDK).
// 모든 동작은 robot.sport(API_ID, param) 로만 로봇을 움직인다 = SportClient 를 쓰는 클라이언트와 같은 경로.
import { SPORT_ID } from './robot.js';
import { PathFollower } from './nav.js';
import { MODE, SIM } from './config.js';

export const AUTO_LABEL = {
  idle: '대기', patrol: '순찰', goto: '이동', track: '추적·대응', inspect: '이상 확인',
  dock: '복귀·충전', manual: '수동 조종', sdk: 'SDK 외부 제어',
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

  call(name, param = {}) { return this.robot.sport(SPORT_ID[name], param, 'auto'); }
  move(vx, vy, wz) { this.robot.sport(SPORT_ID.Move, { x: vx, y: vy, z: wz }, 'auto'); }

  /** 서 있지 않으면 일으켜 세운다. 서 있으면 true */
  ensureStanding() {
    const r = this.robot;
    if (r.standing) return true;
    // 넘어진 상태: 복구는 로봇 자체(AutoRecovery) 또는 사용자의 RecoveryStand 로만
    if (r.fallen) { this.status = r.autoRecovery ? '넘어짐 — 자동 복구 대기' : '넘어짐 — RecoveryStand 필요 (자동 복구 꺼짐)'; return false; }
    if (!r.anim && r.ctrl !== 'lowlevel') {
      if (r.mode === MODE.JOINT_LOCK) this.call('BalanceStand');
      else this.call('RecoveryStand');
    }
    return false;
  }

  setMode(mode, opts = {}) {
    const r = this.robot;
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
    this.follow.vmax = mode === 'track' ? 2.6 : 1.5;
    if (r.standing) { this.call('StopMove'); }
    if (mode === 'patrol') {
      this.route = opts.route || this.route;
      if (!this.route.length) { this.mode = 'idle'; return; }
      if (opts.wp !== undefined) this.wp = opts.wp;
      else { // 가장 가까운 지점부터
        let best = 0, bd = Infinity;
        this.route.forEach((p, i) => { const d = Math.hypot(p.x - r.pos.x, p.y - r.pos.y); if (d < bd) { bd = d; best = i; } });
        this.wp = best;
      }
      this.pending = true;
    } else if (mode === 'goto') {
      this.gotoGoal = opts;
      this.pending = true;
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
      if (!this.ensureStanding()) return;
      const m = this.manual;
      if (m.vx || m.vy || m.wz) this.move(m.vx, m.vy, m.wz);
      this.status = '방향키/WASD 이동 · QE 게걸음 · Shift 빠르게 · Space 정지';
      return;
    }
    if (this.mode === 'dock') return this._dock(dt);
    if (!this.ensureStanding()) { this.status = '기립 중...'; return; }

    // 배터리 부족 -> 복귀
    if (r.soc < 15 && ['patrol', 'idle', 'goto'].includes(this.mode)) {
      this.app.log('warn', `배터리 부족(${r.soc.toFixed(0)}%) — 충전 스테이션 복귀`);
      this.setMode('dock', { resume: this.mode === 'patrol' ? { mode: 'patrol', route: this.route, wp: this.wp } : null });
      return;
    }

    if (this.mode === 'idle') this._idle(dt);
    else if (this.mode === 'patrol') this._patrol(dt);
    else if (this.mode === 'goto') this._goto(dt);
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
      if (this.scan.k !== k) { this.call('Euler', { x: 0, y: 0, z: yaw }); this.scan.k = k; }
      this.status = `체크포인트 ${this.wp + 1}/${this.route.length} 감시 중`;
      if (this.scan.t > 3.8) { this.scan = null; this.wp = (this.wp + 1) % this.route.length; this.pending = true; }
      return;
    }
    if (this.pending) {
      this.pending = false;
      if (!this.follow.setGoal(this.robot, wp.x, wp.y)) {
        this.app.log('warn', `경로 없음: 체크포인트 ${this.wp + 1} 건너뜀`);
        this.wp = (this.wp + 1) % this.route.length; this.pending = true; return;
      }
    }
    this.status = `순찰: 체크포인트 ${this.wp + 1}/${this.route.length} 이동 (${this.world.zoneAt(wp.x, wp.y)})`;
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
