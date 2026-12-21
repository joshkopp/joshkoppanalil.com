// Auto Tag engine. No DOM, so the page and the tests run the same code.
//
// The rule that keeps it honest: a chaser never reads where the red balls really are.
// It only gets what its own camera reports, which arrives late, is noisy, misses things,
// sometimes sees things that aren't there, and only covers a cone in front of it.
// Everything else (memory, prediction, choosing who to chase, finding a way around
// pillars, searching) it has to work out from that.

export const FIELD = { w: 16, h: 8 };
export const R = 0.22; // every ball, m
export const DT = 1 / 120;
export const MAX_T = 180;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const E_WALL = 0.9; // bounce off walls and pillars
const E_BALL = 0.85; // ball on ball
export const TUNE = { q: 0.25, turnWin: 0.4, turnGain: 0.5, turnKeep: 0.9, turn: true, jolt: 12, joltV: 0.8 };
let TURN_WIN = 0.4, TURN_GAIN = 0.5, TURN_KEEP = 0.9;
export function setTune(t) { Object.assign(TUNE, t); TURN_WIN = TUNE.turnWin; TURN_GAIN = TUNE.turnGain; TURN_KEEP = TUNE.turnKeep; }

export const ARENAS = {
  pillars: {
    label: 'Pillars',
    obs: [
      { k: 'c', x: 8, y: 4, r: 0.8 },
      { k: 'r', x: 4.4, y: 2.3, w: 1.8, h: 0.6 },
      { k: 'r', x: 11.6, y: 5.7, w: 1.8, h: 0.6 },
      { k: 'r', x: 3.6, y: 6.0, w: 0.6, h: 1.6 },
      { k: 'r', x: 12.4, y: 2.0, w: 0.6, h: 1.6 },
    ],
  },
  open: { label: 'Open', obs: [] },
};

// fov deg, range m, fps, latency ms, noise (x), missed detections %, false detections per second
export const CAMS = {
  good: { label: 'Good', fov: 100, range: 8, fps: 60, latency: 60, noise: 1, miss: 3, ghosts: 0.2 },
  normal: { label: 'Normal', fov: 80, range: 6.5, fps: 30, latency: 110, noise: 2, miss: 7, ghosts: 0.5 },
  cheap: { label: 'Cheap', fov: 60, range: 4.5, fps: 15, latency: 220, noise: 4, miss: 15, ghosts: 1.2 },
};

export const RUNNERS = {
  cruise: { label: 'Predictable', speed: [1.0, 1.7] },
  dodge: { label: 'Dodgy', speed: [1.0, 1.7] },
};

// ---------------- helpers ----------------
export function mulberry32(a) {
  a = a >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r) {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * r());
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export function wrap(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

// ---------------- geometry ----------------
export function prepObs(list) {
  return list.map((o) => (o.k === 'c'
    ? { k: 'c', x: o.x, y: o.y, r: o.r }
    : { k: 'r', x: o.x, y: o.y, w: o.w, h: o.h, x0: o.x - o.w / 2, y0: o.y - o.h / 2, x1: o.x + o.w / 2, y1: o.y + o.h / 2 }));
}
function segRect(ax, ay, bx, by, x0, y0, x1, y1) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const ps = [-dx, dx, -dy, dy], qs = [ax - x0, x1 - ax, ay - y0, y1 - ay];
  for (let i = 0; i < 4; i++) {
    const p = ps[i], q = qs[i];
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}
function segCircle(ax, ay, bx, by, cx, cy, r) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 > 0 ? ((cx - ax) * dx + (cy - ay) * dy) / L2 : 0;
  t = clamp(t, 0, 1);
  const px = ax + t * dx - cx, py = ay + t * dy - cy;
  return px * px + py * py <= r * r;
}
export function lineBlocked(obs, ax, ay, bx, by, pad = 0) {
  for (const o of obs) {
    if (o.k === 'c') { if (segCircle(ax, ay, bx, by, o.x, o.y, o.r + pad)) return true; } else if (segRect(ax, ay, bx, by, o.x0 - pad, o.y0 - pad, o.x1 + pad, o.y1 + pad)) return true;
  }
  return false;
}
// keep a ball (or a predicted ball) inside the field and out of pillars; true if it bounced
function bounce(p, obs, e) {
  let hit = false;
  if (p.x < R) { p.x = R; if (p.vx < 0) { p.vx = -p.vx * e; hit = true; } }
  if (p.x > FIELD.w - R) { p.x = FIELD.w - R; if (p.vx > 0) { p.vx = -p.vx * e; hit = true; } }
  if (p.y < R) { p.y = R; if (p.vy < 0) { p.vy = -p.vy * e; hit = true; } }
  if (p.y > FIELD.h - R) { p.y = FIELD.h - R; if (p.vy > 0) { p.vy = -p.vy * e; hit = true; } }
  for (const o of obs) {
    let nx, ny;
    if (o.k === 'c') {
      const dx = p.x - o.x, dy = p.y - o.y, d = Math.hypot(dx, dy), m = o.r + R;
      if (d >= m) continue;
      if (d < 1e-9) { nx = 1; ny = 0; } else { nx = dx / d; ny = dy / d; }
      p.x = o.x + nx * m; p.y = o.y + ny * m;
    } else {
      const cx = clamp(p.x, o.x0, o.x1), cy = clamp(p.y, o.y0, o.y1);
      const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy);
      if (d >= R) continue;
      if (d < 1e-9) {
        const l = p.x - o.x0, rr = o.x1 - p.x, b = p.y - o.y0, t = o.y1 - p.y, m = Math.min(l, rr, b, t);
        if (m === l) { nx = -1; ny = 0; p.x = o.x0 - R; } else if (m === rr) { nx = 1; ny = 0; p.x = o.x1 + R; } else if (m === b) { nx = 0; ny = -1; p.y = o.y0 - R; } else { nx = 0; ny = 1; p.y = o.y1 + R; }
      } else { nx = dx / d; ny = dy / d; p.x = cx + nx * R; p.y = cy + ny * R; }
    }
    const vn = p.vx * nx + p.vy * ny;
    if (vn < 0) { p.vx -= (1 + e) * vn * nx; p.vy -= (1 + e) * vn * ny; hit = true; }
  }
  return hit;
}
function freeSpot(obs, x, y, pad) {
  if (x < pad || y < pad || x > FIELD.w - pad || y > FIELD.h - pad) return false;
  for (const o of obs) {
    if (o.k === 'c') { if (Math.hypot(x - o.x, y - o.y) < o.r + pad) return false; } else if (x > o.x0 - pad && x < o.x1 + pad && y > o.y0 - pad && y < o.y1 + pad) return false;
  }
  return true;
}

// ---------------- path planning (A* on a 25 cm grid) ----------------
export const GS = 0.25;
export const GW = Math.round(FIELD.w / GS), GH = Math.round(FIELD.h / GS);
function buildGrid(obs, pad) {
  const g = new Uint8Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const x = (i + 0.5) * GS, y = (j + 0.5) * GS;
    g[j * GW + i] = freeSpot(obs, x, y, pad) ? 0 : 1;
  }
  return g;
}
const AS = { g: new Float32Array(GW * GH), f: new Float32Array(GW * GH), from: new Int32Array(GW * GH), stamp: new Uint32Array(GW * GH), closed: new Uint32Array(GW * GH), heap: new Int32Array(GW * GH * 8), gen: 0 };
function cellOf(x, y) { return [clamp(Math.floor(x / GS), 0, GW - 1), clamp(Math.floor(y / GS), 0, GH - 1)]; }
function nearestFree(grid, i, j) {
  if (!grid[j * GW + i]) return [i, j];
  for (let r = 1; r < 8; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const a = i + di, b = j + dj;
    if (a >= 0 && b >= 0 && a < GW && b < GH && !grid[b * GW + a]) return [a, b];
  }
  return [i, j];
}
export function astar(grid, sx, sy, tx, ty) {
  let [si, sj] = cellOf(sx, sy), [ti, tj] = cellOf(tx, ty);
  [si, sj] = nearestFree(grid, si, sj); [ti, tj] = nearestFree(grid, ti, tj);
  const s = sj * GW + si, goal = tj * GW + ti;
  const gen = ++AS.gen;
  const { g, f, from, stamp, closed, heap } = AS;
  let hn = 0;
  const h = (k) => { const dx = Math.abs((k % GW) - ti), dy = Math.abs(((k / GW) | 0) - tj); return (dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy)) * GS; };
  const push = (k) => { let i = hn++; heap[i] = k; while (i > 0) { const p = (i - 1) >> 1; if (f[heap[p]] <= f[k]) break; heap[i] = heap[p]; i = p; } heap[i] = k; };
  const pop = () => {
    const top = heap[0], last = heap[--hn];
    let i = 0;
    for (;;) {
      const l = 2 * i + 1; if (l >= hn) break;
      const r = l + 1, c = r < hn && f[heap[r]] < f[heap[l]] ? r : l;
      if (f[heap[c]] >= f[last]) break;
      heap[i] = heap[c]; i = c;
    }
    heap[i] = last;
    return top;
  };
  stamp[s] = gen; g[s] = 0; f[s] = h(s); from[s] = -1; push(s);
  let found = false, iter = 0;
  while (hn > 0 && iter++ < 6000) {
    const k = pop();
    if (closed[k] === gen) continue;
    closed[k] = gen;
    if (k === goal) { found = true; break; }
    const ki = k % GW, kj = (k / GW) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const a = ki + di, b = kj + dj;
      if (a < 0 || b < 0 || a >= GW || b >= GH) continue;
      const n = b * GW + a;
      if (grid[n] || closed[n] === gen) continue;
      if (di && dj && (grid[kj * GW + a] || grid[b * GW + ki])) continue; // no corner cutting
      const ng = g[k] + (di && dj ? Math.SQRT2 : 1) * GS;
      if (stamp[n] !== gen || ng < g[n]) { stamp[n] = gen; g[n] = ng; f[n] = ng + h(n); from[n] = k; if (hn < heap.length - 1) push(n); }
    }
  }
  if (!found) return null;
  const pts = [];
  for (let k = goal; k !== -1; k = from[k]) pts.push([((k % GW) + 0.5) * GS, (((k / GW) | 0) + 0.5) * GS]);
  pts.reverse();
  pts[pts.length - 1] = [tx, ty];
  return pts;
}

// time to cover distance d starting at speed v0 toward it (can be negative), accel a, top speed vm
function travelTime(d, v0, a, vm) {
  v0 = clamp(v0, -vm, vm);
  if (v0 < 0) { const tb = -v0 / a, db = (v0 * v0) / (2 * a); return tb + travelTime(d + db, 0, a, vm); }
  const t1 = (vm - v0) / a, d1 = (vm * vm - v0 * v0) / (2 * a);
  if (d1 >= d) return (-v0 + Math.sqrt(v0 * v0 + 2 * a * d)) / a;
  return t1 + (d - d1) / vm;
}

// ---------------- balls ----------------
class Ball {
  constructor(id, x, y, kind) {
    this.id = id; this.x = x; this.y = y; this.vx = 0; this.vy = 0;
    this.kind = kind; // red | chaser | out
    this.th = 0; this.s0 = 1.3; this.s = 1.3; this.om = 0; this.omT = 0; this.segT = 0;
    this.cam = 0; this.dvx = 0; this.dvy = 0; this.spin = 0;
    this.brain = null; this.tagT = null; this.tags = 0;
    this.hist = new Float32Array(64); this.hi = 0;
  }
}

// ---------------- the chaser's brain ----------------
const SX = 8, SY = 4; // 2 m patches it remembers looking at
export class Brain {
  constructor(sim, ball, seed) {
    this.sim = sim; this.b = ball;
    this.rng = mulberry32(seed);
    this.tracks = []; this.nid = 1;
    this.frames = []; this.inbox = [];
    this.nextCap = sim.t + this.rng() / sim.cam.fps;
    this.thinkAt = 0; this.planAt = 0; this.radioAt = sim.t + 0.2 * this.rng();
    this.seen = new Float32Array(SX * SY).fill(-1e3);
    this.target = null; this.aim = null; this.path = null; this.planFor = null;
    this.eta = 0; this.mode = 'search'; this.say = 'Looking around';
    this.claims = new Map();
    this.last = null; this.switches = 0; this.roll = null;
    this.q = TUNE.q; // how much it expects a ball's speed to wander, m²/s³
    this.justTagged = []; // [x, y, t]: old frames of these show a ball that's already been tagged
    this.glanceUntil = 0; this.nextGlance = 0; this.glanceDir = 0; this.glances = 0;
  }

  // ---- seeing ----
  capture() {
    const s = this.sim, b = this.b, cam = s.cam, rng = this.rng;
    const half = (cam.fov * DEG) / 2;
    const dets = [];
    for (const o of s.balls) {
      if (o === b) continue;
      const dx = o.x - b.x, dy = o.y - b.y, d = Math.hypot(dx, dy);
      if (d > cam.range || d < 1e-6) continue;
      const ang = Math.atan2(dy, dx);
      if (Math.abs(wrap(ang - b.cam)) > half) continue;
      if (lineBlocked(s.obs, b.x, b.y, o.x, o.y, 0)) continue;
      let hidden = false;
      for (const p of s.balls) {
        if (p === b || p === o) continue;
        const px = p.x - b.x, py = p.y - b.y, along = (px * dx + py * dy) / d;
        if (along <= 0 || along >= d - R) continue;
        if (Math.abs(px * dy - py * dx) / d < R * 0.9) { hidden = true; break; }
      }
      if (hidden) continue;
      const far = d / cam.range;
      if (rng() < (cam.miss / 100) * (1 + 1.5 * far * far)) continue;
      const sr = cam.noise * (0.005 + 0.006 * d), sb = cam.noise * 0.2 * DEG;
      const rr = d + gauss(rng) * sr, aa = ang + gauss(rng) * sb;
      dets.push({ x: b.x + rr * Math.cos(aa), y: b.y + rr * Math.sin(aa), c: o.kind === 'red' ? 1 : 0, who: o.id });
    }
    // false detections: glare, a red shirt at the edge, a reflection
    if (rng() < cam.ghosts / cam.fps) {
      const d = 0.8 + rng() * (cam.range - 0.8), aa = b.cam + (rng() * 2 - 1) * half;
      const gx = b.x + d * Math.cos(aa), gy = b.y + d * Math.sin(aa);
      if (gx > 0 && gy > 0 && gx < FIELD.w && gy < FIELD.h) { dets.push({ x: gx, y: gy, c: 1, who: -1 }); s.stats.ghosts++; }
    }
    this.frames.push({ t: s.t, at: s.t + cam.latency / 1000, x: b.x, y: b.y, cam: b.cam, fov: cam.fov, range: cam.range, dets });
  }

  // measurement variance for a detection at distance d (isotropic approximation)
  measVar(d) {
    const cam = this.sim.cam;
    const sr = cam.noise * (0.005 + 0.006 * d), sb = cam.noise * 0.2 * DEG * d;
    return sr * sr + sb * sb + 0.0004;
  }

  // ---- tracking ----
  predictTo(tr, t1) {
    const dt = t1 - tr.t;
    if (dt <= 0) return;
    const q = this.q, d2 = dt * dt, d3 = d2 * dt;
    tr.pxx += 2 * tr.pxv * dt + tr.pvv * d2 + (q * d3) / 3; tr.pxv += tr.pvv * dt + (q * d2) / 2; tr.pvv += q * dt;
    tr.pyy += 2 * tr.pyv * dt + tr.pww * d2 + (q * d3) / 3; tr.pyv += tr.pww * dt + (q * d2) / 2; tr.pww += q * dt;
    const p = this._p || (this._p = {});
    p.x = tr.x; p.y = tr.y; p.vx = tr.vx; p.vy = tr.vy;
    let left = dt;
    while (left > 1e-9) {
      const h = Math.min(0.05, left);
      if (tr.om && TUNE.turn) { const c = Math.cos(tr.om * h), s = Math.sin(tr.om * h), vx = p.vx; p.vx = vx * c - p.vy * s; p.vy = vx * s + p.vy * c; }
      p.x += p.vx * h; p.y += p.vy * h;
      bounce(p, this.sim.obs, E_WALL);
      left -= h;
    }
    tr.x = p.x; tr.y = p.y; tr.vx = p.vx; tr.vy = p.vy; tr.t = t1;
  }
  // a copy of where a track should be at time t (doesn't change the track)
  peek(tr, t) {
    const c = Object.assign({}, tr);
    this.predictTo(c, t);
    return c;
  }
  // future path of a track: points every 0.05 s for `secs` seconds
  rollout(tr, t, secs, out) {
    const c = this.peek(tr, t);
    const n = Math.round(secs / 0.05);
    out = out && out.length === (n + 1) * 2 ? out : new Float32Array((n + 1) * 2);
    const p = { x: c.x, y: c.y, vx: c.vx, vy: c.vy };
    out[0] = p.x; out[1] = p.y;
    const cs = Math.cos(c.om * 0.05), sn = Math.sin(c.om * 0.05);
    for (let k = 1; k <= n; k++) {
      if (c.om && TUNE.turn) { const vx = p.vx; p.vx = vx * cs - p.vy * sn; p.vy = vx * sn + p.vy * cs; }
      p.x += p.vx * 0.05; p.y += p.vy * 0.05;
      bounce(p, this.sim.obs, E_WALL);
      out[k * 2] = p.x; out[k * 2 + 1] = p.y;
    }
    return out;
  }
  update(tr, det, Rm, tf) {
    // second sighting: start the velocity from the two points instead of from zero
    if (tr.hits === 1 && tf - tr.born > 0.01) {
      const d = tf - tr.born;
      tr.vx = (det.x - tr.mx) / d; tr.vy = (det.y - tr.my) / d;
      const sp = Math.hypot(tr.vx, tr.vy);
      if (sp > 4.5) { tr.vx *= 4.5 / sp; tr.vy *= 4.5 / sp; }
      tr.x = det.x; tr.y = det.y;
      tr.pxx = tr.pyy = Rm; tr.pxv = tr.pyv = Rm / d; tr.pvv = tr.pww = (2 * Rm) / (d * d) + 0.05;
      tr.hits = 2; tr.lastSeen = tf; tr.missT = 0; tr.mx = det.x; tr.my = det.y; tr.t = tf;
      return;
    }
    // a surprise this big means it bounced or got knocked: let the velocity re-learn fast
    const nis = (det.x - tr.x) ** 2 / (tr.pxx + Rm) + (det.y - tr.y) ** 2 / (tr.pyy + Rm);
    if (nis > TUNE.jolt && tr.hits > 2) { tr.pvv += TUNE.joltV; tr.pww += TUNE.joltV; tr.om *= 0.3; tr.h = null; }
    let S = tr.pxx + Rm, kp = tr.pxx / S, kv = tr.pxv / S, y = det.x - tr.x;
    tr.x += kp * y; tr.vx += kv * y;
    tr.pvv -= kv * tr.pxv; tr.pxv *= 1 - kp; tr.pxx *= 1 - kp;
    S = tr.pyy + Rm; kp = tr.pyy / S; kv = tr.pyv / S; y = det.y - tr.y;
    tr.y += kp * y; tr.vy += kv * y;
    tr.pww -= kv * tr.pyv; tr.pyv *= 1 - kp; tr.pyy *= 1 - kp;
    tr.hits++; tr.lastSeen = tf; tr.missT = 0; tr.lost = 0; tr.mx = det.x; tr.my = det.y; tr.src = 'eye';
    if (tr.hits >= 3 && !tr.conf) { tr.conf = true; this.sim.noteConfirm(this, tr); }
    // turn rate: how much its velocity has rotated over the last ~0.4 s, pulled toward straight
    const sp = Math.hypot(tr.vx, tr.vy);
    if (sp > 0.5 && tr.hits > 8 && tr.pvv < 0.08) {
      if (tr.h === null) { tr.h = Math.atan2(tr.vy, tr.vx); tr.ht = tf; } else if (tf - tr.ht >= TURN_WIN) {
        const h = Math.atan2(tr.vy, tr.vx);
        const rate = clamp(wrap(h - tr.h) / (tf - tr.ht), -1.2, 1.2);
        tr.om = clamp(TURN_KEEP * (tr.om + TURN_GAIN * (rate - tr.om)), -0.9, 0.9);
        tr.h = h; tr.ht = tf;
      }
    } else { tr.om *= 0.9; tr.h = null; }
  }
  newTrack(det, Rm, tf) {
    const tr = {
      id: this.nid++, x: det.x, y: det.y, vx: 0, vy: 0,
      pxx: Rm, pxv: 0, pvv: 2.6, pyy: Rm, pyv: 0, pww: 2.6,
      t: tf, born: tf, lastSeen: tf, hits: 1, conf: false, missT: 0,
      om: 0, h: null, ht: tf, mx: det.x, my: det.y, src: 'eye',
    };
    this.tracks.push(tr);
    return tr;
  }
  // would the camera in this frame have seen something at (x, y)?
  inView(fr, x, y, sig) {
    const dx = x - fr.x, dy = y - fr.y, d = Math.hypot(dx, dy);
    if (d > fr.range * 0.92 || d < 0.3) return false;
    if (Math.abs(wrap(Math.atan2(dy, dx) - fr.cam)) > (fr.fov * DEG) / 2 - 4 * DEG) return false;
    if (sig > 0.8) return false;
    return !lineBlocked(this.sim.obs, fr.x, fr.y, x, y, R * 0.5);
  }
  process(fr) {
    const tf = fr.t, trs = this.tracks;
    for (const tr of trs) this.predictTo(tr, tf);
    if (this.justTagged.length) this.justTagged = this.justTagged.filter((g) => this.sim.t - g[2] < 0.5);
    const reds = fr.dets.filter((d) => d.c === 1 && !this.justTagged.some((g) => tf <= g[2] + 0.02 && Math.hypot(d.x - g[0], d.y - g[1]) < 0.9));
    const pairs = [];
    const Rms = reds.map((d) => this.measVar(Math.hypot(d.x - fr.x, d.y - fr.y)));
    for (let i = 0; i < reds.length; i++) {
      for (let j = 0; j < trs.length; j++) {
        const tr = trs[j];
        const dx = reds[i].x - tr.x, dy = reds[i].y - tr.y;
        if (dx * dx + dy * dy > 2.4) continue;
        const m = (dx * dx) / (tr.pxx + Rms[i]) + (dy * dy) / (tr.pyy + Rms[i]);
        if (m < 13.8) pairs.push([m, i, j]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const usedD = new Uint8Array(reds.length), usedT = new Uint8Array(trs.length);
    for (const [, i, j] of pairs) {
      if (usedD[i] || usedT[j]) continue;
      usedD[i] = 1; usedT[j] = 1;
      this.update(trs[j], reds[i], Rms[i], tf);
    }
    for (let i = 0; i < reds.length; i++) if (!usedD[i]) this.newTrack(reds[i], Rms[i], tf);
    // missing where it should be visible: that's information too
    const dtF = 1 / this.sim.cam.fps;
    for (let j = 0; j < trs.length; j++) {
      if (usedT[j]) continue;
      const tr = trs[j];
      if (this.inView(fr, tr.x, tr.y, Math.sqrt(tr.pxx + tr.pyy))) tr.missT += dtF;
    }
    for (const tr of trs) {
      // not where it expected: for a ball it knows, widen the guess instead of forgetting it
      if (tr.conf && tr.missT > 0.3) {
        tr.missT = 0; tr.lost = (tr.lost || 0) + 1;
        tr.pxx += 0.6; tr.pyy += 0.6; tr.pvv += 0.6; tr.pww += 0.6;
      }
    }
    this.tracks = trs.filter((tr) => {
      if (!tr.conf && tr.missT > 0.12) return this.drop(tr);
      if (tr.lost > 3) return this.drop(tr);
      if (!tr.conf && tf - tr.born > 0.6) return this.drop(tr);
      if (tf - tr.lastSeen > 6) return this.drop(tr);
      if (tr.pxx + tr.pyy > 7) return this.drop(tr);
      return true;
    });
    // remember which patches it just looked at
    for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) {
      const cx = (i + 0.5) * (FIELD.w / SX), cy = (j + 0.5) * (FIELD.h / SY);
      if (this.inView(fr, cx, cy, 0)) this.seen[j * SX + i] = tf;
    }
    this.last = fr;
  }
  drop(tr) { if (this.target === tr) this.target = null; return false; }

  // ---- talking to teammates (infection mode) ----
  broadcast() {
    const s = this.sim;
    const tracks = this.tracks.filter((tr) => tr.conf && tr.src === 'eye' && s.t - tr.lastSeen < 1.5).map((tr) => Object.assign({}, tr));
    let claim = null;
    if (this.target && this.mode === 'chase') { const p = this.peek(this.target, s.t); claim = { x: p.x, y: p.y, vx: p.vx, vy: p.vy, st: s.t, eta: this.eta }; }
    s.send(this, { tracks, claim });
  }
  receive(msgs) {
    const now = this.sim.t;
    let own = this.tracks.map((tr) => this.peek(tr, now));
    const nearest = (x, y, lim) => {
      let bi = -1, bd = lim;
      for (let i = 0; i < own.length; i++) { const d = Math.hypot(own[i].x - x, own[i].y - y); if (d < bd) { bd = d; bi = i; } }
      return bi;
    };
    for (const m of msgs) {
      if (m.tag) {
        this.justTagged.push([m.tag[0], m.tag[1], m.at - 0.12]);
        const i = nearest(m.tag[0], m.tag[1], 1.0);
        if (i >= 0) { this.drop(this.tracks[i]); this.tracks.splice(i, 1); own.splice(i, 1); }
        continue;
      }
      if (m.claim) this.claims.set(m.from, Object.assign({ t: now }, m.claim));
      for (const shared of m.tracks || []) {
        const rt = Object.assign({}, shared); // every teammate gets its own copy
        this.predictTo(rt, now);
        const i = nearest(rt.x, rt.y, 0.9);
        if (i >= 0) {
          const tr = this.tracks[i];
          if (tr.lastSeen < rt.lastSeen - 0.15) {
            this.predictTo(tr, now);
            Object.assign(tr, { x: rt.x, y: rt.y, vx: rt.vx, vy: rt.vy, pxx: rt.pxx, pxv: rt.pxv, pvv: rt.pvv, pyy: rt.pyy, pyv: rt.pyv, pww: rt.pww, om: rt.om, lastSeen: rt.lastSeen, src: 'radio', missT: 0, lost: 0 });
            own[i] = Object.assign({}, tr);
          }
        } else {
          this.tracks.push(Object.assign(rt, { id: this.nid++, conf: true, hits: 3, missT: 0, lost: 0, src: 'radio', h: null, born: now }));
          own.push(Object.assign({}, rt));
        }
      }
    }
  }

  // ---- deciding ----
  think() {
    const s = this.sim, b = this.b, now = s.t;
    const vm = s.speed, am = s.accel;
    for (const [k, c] of this.claims) if (now - c.t > 0.6) this.claims.delete(k);
    const cands = this.tracks.filter((tr) => tr.conf);
    if (!cands.length) { this.searchMode(); return; }
    let best = null, bestScore = Infinity, bestAim = null, bestEta = 0;
    const sp = Math.hypot(b.vx, b.vy);
    for (const tr of cands) {
      const age = now - tr.lastSeen;
      let ax, ay, eta;
      if (!s.predict) {
        ax = tr.mx; ay = tr.my;
        const d = Math.hypot(ax - b.x, ay - b.y);
        eta = travelTime(Math.max(0, d - 2 * R), sp ? (b.vx * (ax - b.x) + b.vy * (ay - b.y)) / Math.max(d, 1e-6) : 0, am, vm);
      } else if (s.pick === 'near') {
        const p = this.peek(tr, now);
        ax = p.x; ay = p.y;
        const d = Math.hypot(ax - b.x, ay - b.y);
        eta = travelTime(Math.max(0, d - 2 * R), (b.vx * (ax - b.x) + b.vy * (ay - b.y)) / Math.max(d, 1e-6), am, vm);
      } else {
        // smart: walk along where it's going and find the first spot we can get to in time
        const roll = this.rollout(tr, now, 4, this._roll);
        this._roll = roll;
        const detour = lineBlocked(s.obs, b.x, b.y, roll[0], roll[1], R) ? 1.3 : 1;
        eta = Infinity;
        const n = roll.length / 2;
        for (let k = 0; k < n; k++) {
          const px = roll[k * 2], py = roll[k * 2 + 1], d = Math.hypot(px - b.x, py - b.y);
          const v0 = (b.vx * (px - b.x) + b.vy * (py - b.y)) / Math.max(d, 1e-6);
          const need = travelTime(Math.max(0, d - 2 * R), v0, am, vm) * detour;
          if (need <= k * 0.05 + 0.02) { eta = k * 0.05; ax = px; ay = py; break; }
        }
        if (eta === Infinity) {
          ax = roll[(n - 1) * 2]; ay = roll[(n - 1) * 2 + 1];
          eta = 4 + Math.hypot(ax - b.x, ay - b.y) / vm;
        }
      }
      const fuzz = Math.sqrt(tr.pxx + tr.pyy);
      let score = s.pick === 'near' || !s.predict ? Math.hypot(ax - b.x, ay - b.y) / vm : eta + 0.25 * age + 0.6 * fuzz;
      // a teammate already going for it and getting there first? leave it
      if (this.claims.size) {
        const p = this.peek(tr, now);
        for (const [from, c] of this.claims) {
          const k = now - c.st, cx = c.x + c.vx * k, cy = c.y + c.vy * k;
          if (Math.hypot(cx - p.x, cy - p.y) > 0.8) continue;
          if (c.eta + 0.2 < eta || (Math.abs(c.eta - eta) <= 0.2 && from < b.id)) score += 4;
        }
      }
      if (tr === this.target) score -= this.eta < 0.8 ? 1.2 : 0.6; // stick with it, especially when close
      if (score < bestScore) { bestScore = score; best = tr; bestAim = [ax, ay]; bestEta = eta; }
    }
    if (best !== this.target) { if (this.target) this.switches++; this.target = best; s.stats.decisions++; }
    // last moment: aim at where it is now, slightly ahead
    if (s.predict && bestEta < 0.25) {
      const p = this.peek(best, now + 0.08);
      bestAim = [p.x, p.y];
    }
    this.aim = bestAim; this.eta = bestEta; this.mode = 'chase';
    const age = now - best.lastSeen;
    this.say = age > 0.6 ? `Chasing #${best.id} from memory (${age.toFixed(1)} s old)` : `Going for #${best.id}, there in ${bestEta.toFixed(1)} s`;
    if (s.predict) this.roll = this.rollout(best, now, 2.5, this.roll);
    else this.roll = null;
  }
  searchMode() {
    const s = this.sim, b = this.b, now = s.t;
    this.target = null; this.roll = null;
    // pick the spot it could see the most long-unseen ground from (in range, not behind a pillar)
    const pw = FIELD.w / SX, ph = FIELD.h / SY, range = s.cam.range * 0.9;
    let best = -Infinity, ax = b.x, ay = b.y;
    for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) {
      let vx = (i + 0.5) * pw, vy = (j + 0.5) * ph;
      if (!freeSpot(s.obs, vx, vy, R + 0.2)) { vx += 0.8; if (!freeSpot(s.obs, vx, vy, R + 0.2)) continue; }
      let gain = 0;
      for (let jj = 0; jj < SY; jj++) for (let ii = 0; ii < SX; ii++) {
        const cx = (ii + 0.5) * pw, cy = (jj + 0.5) * ph;
        if (Math.hypot(cx - vx, cy - vy) > range) continue;
        const stale = Math.min(20, now - this.seen[jj * SX + ii]);
        if (stale < 1) continue;
        if (lineBlocked(s.obs, vx, vy, cx, cy, 0)) continue;
        gain += stale;
      }
      const v = gain - 1.8 * Math.hypot(vx - b.x, vy - b.y);
      if (v > best) { best = v; ax = vx; ay = vy; }
    }
    this.aim = [ax, ay]; this.eta = 0; this.mode = 'search';
    this.say = 'No red in memory. Heading where it can see the most unchecked ground';
  }

  // ---- moving: every physics step ----
  control() {
    const s = this.sim, b = this.b, now = s.t;
    if (!this.aim) { b.dvx = 0; b.dvy = 0; return; }
    const [ax, ay] = this.aim;
    const moved = this.planFor ? Math.hypot(this.planFor[0] - ax, this.planFor[1] - ay) : 99;
    if (now >= this.planAt || moved > 0.6) {
      this.path = lineBlocked(s.obs, b.x, b.y, ax, ay, R + 0.06) ? astar(s.grid, b.x, b.y, ax, ay) : null;
      this.planAt = now + 0.2; this.planFor = [ax, ay];
    }
    let sx = ax, sy = ay;
    if (this.path) {
      for (let i = this.path.length - 1; i >= 0; i--) {
        const [px, py] = this.path[i];
        if (i === 0 || !lineBlocked(s.obs, b.x, b.y, px, py, R + 0.04)) { sx = px; sy = py; break; }
      }
    }
    const dx = sx - b.x, dy = sy - b.y, d = Math.hypot(dx, dy) || 1e-6;
    let v = s.speed;
    if (this.mode === 'search') v = Math.min(v * 0.8, d * 1.5);
    b.dvx = (dx / d) * v; b.dvy = (dy / d) * v;
    // where to point the camera
    if (this.mode === 'chase' && this.target) {
      b.spin = 0;
      if (now < this.glanceUntil) { b.camDes = this.glanceDir; return; }
      const p = s.predict ? this.peek(this.target, now) : { x: this.target.mx, y: this.target.my };
      const toT = Math.atan2(p.y - b.y, p.x - b.x);
      b.camDes = toT;
      // trusting its prediction, it can look away for a moment to refresh what else is out there
      if (s.predict && now >= this.nextGlance && this.eta > 1.0 && now - this.target.lastSeen < 0.15) {
        let dir = null, best = 0.8;
        for (const tr of this.tracks) {
          if (!tr.conf || tr === this.target) continue;
          const age = now - tr.lastSeen;
          if (age <= best) continue;
          const q = this.peek(tr, now), a = Math.atan2(q.y - b.y, q.x - b.x);
          if (Math.abs(wrap(a - toT)) < 110 * DEG && Math.hypot(q.x - b.x, q.y - b.y) < s.cam.range) { best = age; dir = a; }
        }
        if (dir === null) {
          let bv = 4;
          for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) {
            const cx = (i + 0.5) * (FIELD.w / SX), cy = (j + 0.5) * (FIELD.h / SY), a = Math.atan2(cy - b.y, cx - b.x);
            const v = now - this.seen[j * SX + i];
            if (v > bv && Math.abs(wrap(a - toT)) < 110 * DEG && Math.hypot(cx - b.x, cy - b.y) < s.cam.range) { bv = v; dir = a; }
          }
        }
        if (dir !== null) {
          this.glanceDir = dir;
          this.glanceUntil = now + Math.abs(wrap(dir - b.cam)) / s.camRate + 0.1;
          this.nextGlance = now + 1.4;
          this.glances++;
          b.camDes = dir;
        } else this.nextGlance = now + 0.5;
      }
    } else {
      b.spin = 1;
    }
  }

  tick() {
    const s = this.sim, now = s.t;
    while (now >= this.nextCap) { this.capture(); this.nextCap += 1 / s.cam.fps; }
    while (this.frames.length && this.frames[0].at <= now) this.process(this.frames.shift());
    if (this.inbox.length && this.inbox[0].at <= now) {
      const ready = [], keep = [];
      for (const m of this.inbox) (m.at <= now ? ready : keep).push(m);
      this.inbox = keep;
      this.receive(ready);
    }
    if (s.mode === 'infect' && s.radio && now >= this.radioAt) { this.broadcast(); this.radioAt = now + 0.2; }
    if (now >= this.thinkAt) { this.think(); this.thinkAt = now + 0.05; }
    this.control();
  }
  onTag(x, y) {
    this.justTagged.push([x, y, this.sim.t]);
    let best = null, bd = 1.0;
    for (const tr of this.tracks) { const p = this.peek(tr, this.sim.t), d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = tr; } }
    if (best) { this.drop(best); this.tracks = this.tracks.filter((t) => t !== best); }
    this.thinkAt = 0;
  }
}

// ---------------- the world ----------------
export class Sim {
  constructor(o = {}) {
    this.o = o = Object.assign({ seed: 1, reds: 8, mode: 'solo', arena: 'pillars', runners: 'cruise', cam: 'normal', predict: true, pick: 'smart', radio: true, speed: 3.0 }, o);
    this.seed = o.seed >>> 0;
    this.rng = mulberry32((this.seed * 2654435761) >>> 0);
    this.arena = ARENAS[o.arena] ? o.arena : 'pillars';
    this.obs = prepObs(ARENAS[this.arena].obs);
    this.grid = buildGrid(this.obs, R + 0.08);
    this.cam = Object.assign({}, typeof o.cam === 'string' ? CAMS[o.cam] || CAMS.normal : o.cam);
    this.mode = o.mode; this.runners = o.runners; this.predict = o.predict; this.pick = o.pick; this.radio = o.radio;
    this.speed = o.speed; this.accel = 5.5; this.camRate = 270 * DEG;
    this.t = 0; this.tick = 0; this.done = false; this.clearT = null;
    this.balls = [];
    this.events = [];
    this.stats = { decisions: 0, ghosts: 0, ghostTracks: 0, confirmed: 0, errSq: 0, errN: 0, predSq: 0, predN: 0 };
    this.preds = [];
    const r = this.rng;
    // the first chaser starts on the left, facing in
    const c = new Ball(0, 1.2, FIELD.h / 2, 'chaser');
    c.cam = 0; c.th = 0;
    this.balls.push(c);
    const spd = (RUNNERS[this.runners] || RUNNERS.cruise).speed;
    for (let i = 0; i < o.reds; i++) {
      let x = 0, y = 0;
      for (let tries = 0; tries < 200; tries++) {
        x = 4 + r() * (FIELD.w - 4.6); y = 0.6 + r() * (FIELD.h - 1.2);
        if (!freeSpot(this.obs, x, y, R + 0.2)) continue;
        if (this.balls.every((bb) => Math.hypot(bb.x - x, bb.y - y) > 4 * R)) break;
      }
      const b = new Ball(i + 1, x, y, 'red');
      b.th = r() * TAU; b.s0 = b.s = spd[0] + r() * (spd[1] - spd[0]);
      b.vx = Math.cos(b.th) * b.s; b.vy = Math.sin(b.th) * b.s;
      this.newSeg(b);
      this.balls.push(b);
    }
    c.brain = new Brain(this, c, (this.seed * 7919 + 1) >>> 0);
  }

  get chasers() { return this.balls.filter((b) => b.kind === 'chaser'); }
  get redsLeft() { let n = 0; for (const b of this.balls) if (b.kind === 'red') n++; return n; }

  // runners drive in long straights and gentle arcs, easing between them: random, but readable
  newSeg(b) {
    const r = this.rng;
    b.omT = r() < 0.5 ? 0 : (r() < 0.5 ? -1 : 1) * (0.2 + r() * 0.45);
    b.segT = 2.5 + r() * 3.5;
    b.s = clamp(b.s + gauss(r) * 0.08, b.s0 * 0.85, b.s0 * 1.15);
  }

  send(from, m) {
    const at = this.t + 0.12;
    for (const c of this.balls) if (c.kind === 'chaser' && c.brain && c.brain !== from) c.brain.inbox.push(Object.assign({ at, from: from.b.id }, m));
  }

  noteConfirm(brain, tr) {
    this.stats.confirmed++;
    let near = Infinity;
    for (const b of this.balls) if (b.kind === 'red') near = Math.min(near, Math.hypot(b.x - tr.x, b.y - tr.y));
    if (near > 0.8) this.stats.ghostTracks++;
  }

  tag(red, chaser) {
    red.tagT = this.t;
    chaser.tags++;
    this.events.push({ t: this.t, x: red.x, y: red.y, by: chaser.id, who: red.id });
    chaser.brain.onTag(red.x, red.y);
    if (this.mode === 'infect') {
      red.kind = 'chaser';
      red.cam = Math.atan2(red.vy, red.vx);
      red.brain = new Brain(this, red, (this.seed * 7919 + red.id * 104729 + 1) >>> 0);
      if (this.radio) this.send(chaser.brain, { tag: [red.x, red.y] });
    } else {
      red.kind = 'out';
      if (this.radio) this.send(chaser.brain, { tag: [red.x, red.y] });
    }
    if (!this.redsLeft) { this.done = true; this.clearT = this.t; }
  }

  step() {
    if (this.done) return;
    const dt = DT;
    this.t += dt; this.tick++;
    const balls = this.balls;
    // chasers think
    for (const b of balls) if (b.kind === 'chaser') b.brain.tick();
    // runners move on their own
    const dodge = this.runners === 'dodge';
    for (const b of balls) {
      if (b.kind === 'red') {
        b.segT -= dt;
        if (b.segT <= 0) this.newSeg(b);
        b.om += clamp(b.omT - b.om, -1.2 * dt, 1.2 * dt);
        let th = b.th + b.om * dt, boost = 1;
        if (dodge) {
          let fx = 0, fy = 0;
          for (const c of balls) {
            if (c.kind !== 'chaser') continue;
            const k = (c.hi + 64 - 2 * 30) % 64; // where it was ~0.25 s ago (reaction time)
            const cx = c.hist[k] || c.x, cy = c.hist[k + 1] || c.y;
            const dx = b.x - cx, dy = b.y - cy, d = Math.hypot(dx, dy);
            if (d < 2.6 && d > 1e-6) { const w = 1 - d / 2.6; fx += (dx / d) * w; fy += (dy / d) * w; }
          }
          if (fx || fy) { th += clamp(wrap(Math.atan2(fy, fx) - th), -3 * dt, 3 * dt); boost = 1.3; }
        }
        b.th = th;
        const k = Math.min(1, dt / 0.2), v = b.s * boost;
        b.vx += (Math.cos(th) * v - b.vx) * k;
        b.vy += (Math.sin(th) * v - b.vy) * k;
      } else if (b.kind === 'chaser') {
        let ax = (b.dvx - b.vx) / 0.08, ay = (b.dvy - b.vy) / 0.08;
        const an = Math.hypot(ax, ay);
        if (an > this.accel) { ax *= this.accel / an; ay *= this.accel / an; }
        b.vx += ax * dt; b.vy += ay * dt;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp > this.speed) { b.vx *= this.speed / sp; b.vy *= this.speed / sp; }
        if (b.spin) b.cam = wrap(b.cam + 2.4 * dt);
        else b.cam = wrap(b.cam + clamp(wrap(b.camDes - b.cam), -this.camRate * dt, this.camRate * dt));
        b.hist[b.hi] = b.x; b.hist[b.hi + 1] = b.y; b.hi = (b.hi + 2) % 64;
      } else {
        const f = Math.max(0, 1 - 1.6 * dt);
        b.vx *= f; b.vy *= f;
      }
    }
    // integrate and collide
    for (const b of balls) {
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (bounce(b, this.obs, E_WALL) && b.kind === 'red') b.th = Math.atan2(b.vy, b.vx);
    }
    const n = balls.length;
    for (let i = 0; i < n; i++) {
      const a = balls[i];
      for (let j = i + 1; j < n; j++) {
        const b = balls[j];
        const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 >= (2 * R + 0.01) * (2 * R + 0.01)) continue;
        const d = Math.sqrt(d2) || 1e-6, nx = dx / d, ny = dy / d;
        if (a.kind === 'chaser' && b.kind === 'red') this.tag(b, a);
        else if (b.kind === 'chaser' && a.kind === 'red') this.tag(a, b);
        if (d < 2 * R) {
          const push = (2 * R - d) / 2;
          a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
          const vr = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
          if (vr < 0) {
            const jj = (-(1 + E_BALL) * vr) / 2;
            a.vx -= jj * nx; a.vy -= jj * ny; b.vx += jj * nx; b.vy += jj * ny;
            if (a.kind === 'red') a.th = Math.atan2(a.vy, a.vx);
            if (b.kind === 'red') b.th = Math.atan2(b.vy, b.vx);
          }
        }
      }
    }
    if (this.tick % 30 === 0) this.measure();
    if (this.t >= MAX_T) { this.done = true; }
  }

  // how good are the brains, checked against the truth (only for the stats, never fed back)
  measure() {
    const now = this.t;
    const reds = this.balls.filter((b) => b.kind === 'red');
    for (const c of this.balls) {
      if (c.kind !== 'chaser') continue;
      const br = c.brain;
      for (const tr of br.tracks) {
        if (!tr.conf) continue;
        const p = br.peek(tr, now);
        let best = Infinity;
        for (const r of reds) best = Math.min(best, Math.hypot(r.x - p.x, r.y - p.y));
        if (best < 1.0) { this.stats.errSq += best * best; this.stats.errN++; }
      }
      if (this.predict && br.mode === 'chase' && br.target && now - br.target.lastSeen < 0.3 && this.tick % 60 === 0) {
        const p = br.peek(br.target, now);
        let who = null, bd = 0.8;
        for (const r of reds) { const d = Math.hypot(r.x - p.x, r.y - p.y); if (d < bd) { bd = d; who = r; } }
        if (who) { const f = br.peek(br.target, now + 1); this.preds.push({ at: now + 1, x: f.x, y: f.y, who }); }
      }
    }
    if (this.preds.length) {
      const keep = [];
      for (const q of this.preds) {
        if (q.at > now) { keep.push(q); continue; }
        if (q.who.kind === 'red') { const e = Math.hypot(q.who.x - q.x, q.who.y - q.y); this.stats.predSq += e * e; this.stats.predN++; }
      }
      this.preds = keep;
    }
  }

  advance(sec) {
    const n = Math.round(sec / DT);
    for (let i = 0; i < n && !this.done; i++) this.step();
  }

  summary() {
    const s = this.stats;
    return {
      t: this.clearT ?? this.t,
      cleared: this.clearT !== null,
      tagged: this.events.length,
      total: this.o.reds,
      trackErr: s.errN ? Math.sqrt(s.errSq / s.errN) : 0,
      predErr: s.predN ? Math.sqrt(s.predSq / s.predN) : 0,
      ghosts: s.ghosts,
      ghostTracks: s.ghostTracks,
      decisions: s.decisions,
    };
  }
}

// play a whole round with no graphics (for comparisons)
export function runRound(o, limit = MAX_T) {
  const s = new Sim(o);
  const n = Math.round(limit / DT);
  for (let i = 0; i < n && !s.done; i++) s.step();
  return s.summary();
}
