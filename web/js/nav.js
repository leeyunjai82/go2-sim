// 격자 A* 경로계획 + 경로 추종기. 출력은 SportClient.Move(vx, vy, vyaw) 와 같은 속도 명령.

class Heap {
  constructor() { this.a = []; }
  push(n, f) {
    const a = this.a; a.push([f, n]);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top[1];
  }
  get size() { return this.a.length; }
}

export function planPath(world, sx, sy, gx, gy) {
  const n = world.nav;
  const toCell = (x, y) => [Math.floor((x - n.x0) / n.res), Math.floor((y - n.y0) / n.res)];
  const free = (i, j) => i >= 0 && j >= 0 && i < n.W && j < n.H && n.grid[j * n.W + i] === 0;
  const nearestFree = (i, j) => {
    if (free(i, j)) return [i, j];
    for (let r = 1; r < 12; r++) {
      for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        if (free(i + di, j + dj)) return [i + di, j + dj];
      }
    }
    return null;
  };
  const s = nearestFree(...toCell(sx, sy));
  const g = nearestFree(...toCell(gx, gy));
  if (!s || !g) return null;
  const W = n.W;
  const sid = s[1] * W + s[0], gid = g[1] * W + g[0];
  const gScore = new Float32Array(n.W * n.H).fill(Infinity);
  const came = new Int32Array(n.W * n.H).fill(-1);
  const closed = new Uint8Array(n.W * n.H);
  const h = (i, j) => {
    const dx = Math.abs(i - g[0]), dy = Math.abs(j - g[1]);
    return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
  };
  const open = new Heap();
  gScore[sid] = 0;
  open.push(sid, h(s[0], s[1]));
  const N8 = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  let found = false, iter = 0;
  while (open.size && iter++ < 400000) {
    const id = open.pop();
    if (closed[id]) continue;
    if (id === gid) { found = true; break; }
    closed[id] = 1;
    const i = id % W, j = (id - i) / W;
    for (const [di, dj, c] of N8) {
      const ni = i + di, nj = j + dj;
      if (!free(ni, nj)) continue;
      if (di && dj && (!free(i + di, j) || !free(i, j + dj))) continue;
      const nid = nj * W + ni;
      const ng = gScore[id] + c;
      if (ng < gScore[nid]) {
        gScore[nid] = ng; came[nid] = id;
        open.push(nid, ng + h(ni, nj));
      }
    }
  }
  if (!found) return null;
  const cells = [];
  for (let id = gid; id !== -1; id = came[id]) cells.push(id);
  cells.reverse();
  const pts = cells.map((id) => {
    const i = id % W, j = (id - i) / W;
    return { x: n.x0 + (i + 0.5) * n.res, y: n.y0 + (j + 0.5) * n.res };
  });
  pts[pts.length - 1] = { x: gx, y: gy };
  if (pts.length === 1) pts.unshift({ x: sx, y: sy });
  return smoothPath(world, pts);
}

function lineFree(world, a, b) {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.ceil(d / (world.nav.res * 0.5));
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    if (!world.isFree(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
  }
  return true;
}

function smoothPath(world, pts) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    while (j > i + 1 && !lineFree(world, pts[i], pts[j])) j--;
    out.push(pts[j]);
    i = j;
  }
  return out;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** 경로 추종: 매 스텝 {vx, vy, wz, done} 반환 */
export class PathFollower {
  constructor(world) {
    this.world = world;
    this.path = null;
    this.idx = 1;
    this.goal = null;
    this.vmax = 1.5;
    this.blockedT = 0;
    this.side = null;      // 비켜 가기 {t, dir}: 막히면 잠깐 물러나며 옆걸음
    this.dir = 1;
    this.status = 'idle';
  }

  /** via = 거쳐 갈 점들(도로 중심선 등). 로봇에서 가장 가까운 점부터 이어 달리며, 그 점까지만 A* 로 찾는다 */
  setGoal(robot, x, y, finalYaw = null, via = null) {
    this.goal = { x, y, yaw: finalYaw, via };
    const p = robot.pos;
    let rest = [];
    if (via && via.length) {
      const d = via.map((q) => Math.hypot(q.x - p.x, q.y - p.y)), k = d.indexOf(Math.min(...d));
      if (d[k] < Math.hypot(x - p.x, y - p.y)) rest = [...via.slice(k + (d[k] < 1.5 ? 1 : 0)), { x, y }];
    }
    const first = rest[0] || { x, y };
    this.path = planPath(this.world, p.x, p.y, first.x, first.y);
    if (this.path) this.path.push(...rest.slice(1));
    this.idx = 1;
    this.blockedT = 0;
    this.status = this.path ? 'moving' : 'no_path';
    return !!this.path;
  }

  clear() { this.side = null; this.path = null; this.goal = null; this.status = 'idle'; }

  step(robot, dt) {
    if (!this.path) return { vx: 0, vy: 0, wz: 0, done: this.status !== 'moving' };
    const p = robot.pos;
    this.idx = Math.min(this.idx, this.path.length - 1);
    // 현재 세그먼트 진행
    while (this.idx < this.path.length - 1 && Math.hypot(this.path[this.idx].x - p.x, this.path[this.idx].y - p.y) < Math.max(0.8, 0.3 + 0.45 * this.vmax)) this.idx++;
    const tgt = this.path[this.idx];
    const last = this.idx === this.path.length - 1;
    const dist = Math.hypot(tgt.x - p.x, tgt.y - p.y);
    if (last && dist < 0.35) {
      if (this.goal.yaw !== null) {
        const e = wrapPi(this.goal.yaw - robot.yaw);
        if (Math.abs(e) > 0.08) return { vx: 0, vy: 0, wz: clamp(2.0 * e, -1.2, 1.2), done: false };
      }
      this.path = null;
      this.status = 'arrived';
      return { vx: 0, vy: 0, wz: 0, done: true };
    }
    if (this.side) {
      const s = this.side;
      s.t += dt;
      if (robot.turnIn && s.t < 2.4) return { vx: s.t < 1.4 ? -0.4 : 0, vy: 0, wz: s.t < 1.4 ? 0 : 0.6 * s.dir, done: false }; // 옆걸음이 없는 바퀴형
      if (s.t < 1.8 && !robot.turnIn) return { vx: s.t < 0.6 ? -0.4 : 0.15, vy: 0.5 * s.dir, wz: 0, done: false };
      this.side = null;
      this.setGoal(robot, this.goal.x, this.goal.y, this.goal.yaw, this.goal.via);
      return { vx: 0, vy: 0, wz: 0, done: !this.path };
    }
    const e = wrapPi(Math.atan2(tgt.y - p.y, tgt.x - p.x) - robot.yaw);
    const wz = clamp(2.2 * e, -2.0, 2.0);
    let vx = Math.abs(e) > (robot.turnIn || 0.9) ? 0 : this.vmax * Math.cos(e) ** 2;
    if (last) vx = Math.min(vx, 0.25 + dist * 0.6);
    // 정체 감지 -> 옆으로 비켜서 재계획 (방향은 번갈아)
    if (robot.blocked && vx > 0.1) this.blockedT += dt; else this.blockedT = Math.max(0, this.blockedT - dt);
    if (this.blockedT > 1.5) {
      this.blockedT = 0;
      this.dir = -this.dir;
      this.side = { t: 0, dir: this.dir };
    }
    return { vx, vy: 0, wz, done: false };
  }
}
