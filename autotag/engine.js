// Auto Tag engine. No DOM, so the page and the tests run the same code.
//
// The rule that keeps it honest: a chaser never reads where the red balls really are.
// For each ball its camera can see, it only gets how far away it is (range), which way
// (bearing) and how high (elevation). Those reports arrive late, are a little off, sometimes
// miss a ball and sometimes show one that isn't there, and they only cover what's in front
// of the camera. Pillars, hills and other balls block the view. Memory, prediction, choosing
// who to chase, routes and searching all come from those reports. The working is kept in
// `brain.math` so the page can show it.

export const FIELD = { w: 16, h: 8 };
export const R = 0.22; // every ball, m
export const DT = 1 / 120;
export const MAX_T = 180;
export const CAM_UP = 0.27; // a chaser's camera sits on a pod on top, this far above its centre
export const GATE = 13.8; // chi-square with 2 degrees of freedom, 99.9%
export const G_ROLL = (9.81 * 5) / 7; // a rolling ball feels 5/7 of gravity along a slope
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const E_WALL = 0.9; // bounce off walls and pillars
const E_BALL = 0.85; // ball on ball

// tracker settings (tests can change them)
export const TUNE = { qCV: 0.6, qCA: 1, tauA: 1.0, sw: 1.5, vmax: 3.5, turn: true, amax: 2.5, wmax: 1.2, tauR: 1.0, aScale: 1 };
export function setTune(t) { Object.assign(TUNE, t); }

// obs: pillars (k 'c' circle, 'r' rectangle). ground: 'mesa' = flat top (2hw x 2hh) with
// ramps of length l all round, 'hill' = round bump. Heights in m.
export const ARENAS = {
  hills: {
    label: 'Hills',
    obs: [
      { k: 'r', x: 3.6, y: 2.2, w: 0.6, h: 1.8 },
      { k: 'r', x: 12.4, y: 5.8, w: 0.6, h: 1.8 },
    ],
    ground: [
      { k: 'mesa', x: 8, y: 4, hw: 1.1, hh: 0.6, l: 2.0, h: 0.45 },
      { k: 'hill', x: 13.4, y: 2.3, r: 1.8, h: 0.45 },
      { k: 'hill', x: 2.6, y: 5.7, r: 1.8, h: 0.45 },
    ],
  },
  pillars: {
    label: 'Pillars',
    obs: [
      { k: 'c', x: 8, y: 4, r: 0.8 },
      { k: 'r', x: 4.4, y: 2.3, w: 1.8, h: 0.6 },
      { k: 'r', x: 11.6, y: 5.7, w: 1.8, h: 0.6 },
      { k: 'r', x: 3.6, y: 6.0, w: 0.6, h: 1.6 },
      { k: 'r', x: 12.4, y: 2.0, w: 0.6, h: 1.6 },
    ],
    ground: [],
  },
  open: { label: 'Open', obs: [], ground: [] },
};

// fov deg (wide), range m, fps, latency ms, noise (x), missed detections %, false detections per second
export const CAMS = {
  good: { label: 'Good', fov: 100, range: 8, fps: 60, latency: 60, noise: 1, miss: 3, ghosts: 0.2 },
  normal: { label: 'Normal', fov: 80, range: 6.5, fps: 30, latency: 110, noise: 2, miss: 7, ghosts: 0.5 },
  cheap: { label: 'Cheap', fov: 60, range: 4.5, fps: 15, latency: 220, noise: 4, miss: 15, ghosts: 1.2 },
};

export const RUNNERS = {
  cruise: { label: 'Their own way', speed: [1.0, 1.6] },
  dodge: { label: 'Dodge the blues', speed: [1.0, 1.6] },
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
// vertical half-angle of a 4:3 camera with this horizontal field of view
export function vHalf(fovDeg) { return Math.atan(Math.tan((fovDeg * DEG) / 2) * 0.75); }

// ---------------- the ground ----------------
export function makeTerrain(list) {
  const S = list.map((s) => Object.assign({}, s));
  const n = S.length;
  let maxH = 0;
  for (const s of S) maxH = Math.max(maxH, s.h);
  function h(x, y) {
    let best = 0;
    for (let i = 0; i < n; i++) {
      const s = S[i];
      let v;
      if (s.k === 'hill') {
        const dx = x - s.x, dy = y - s.y, d2 = dx * dx + dy * dy;
        if (d2 >= s.r * s.r) continue;
        v = s.h * 0.5 * (1 + Math.cos((Math.PI * Math.sqrt(d2)) / s.r));
      } else {
        const ex = Math.max(0, Math.abs(x - s.x) - s.hw), ey = Math.max(0, Math.abs(y - s.y) - s.hh), e2 = ex * ex + ey * ey;
        if (e2 >= s.l * s.l) continue;
        v = e2 === 0 ? s.h : s.h * 0.5 * (1 + Math.cos((Math.PI * Math.sqrt(e2)) / s.l));
      }
      if (v > best) best = v;
    }
    return best;
  }
  // slope (dh/dx, dh/dy) of whatever is tallest here
  function grad(x, y, out) {
    let best = 0, gx = 0, gy = 0;
    for (let i = 0; i < n; i++) {
      const s = S[i];
      let v, ax = 0, ay = 0;
      if (s.k === 'hill') {
        const dx = x - s.x, dy = y - s.y, d2 = dx * dx + dy * dy;
        if (d2 >= s.r * s.r) continue;
        const d = Math.sqrt(d2), k = (Math.PI * d) / s.r;
        v = s.h * 0.5 * (1 + Math.cos(k));
        if (d > 1e-9) { const dv = ((-s.h * 0.5 * Math.PI) / s.r) * Math.sin(k); ax = (dv * dx) / d; ay = (dv * dy) / d; }
      } else {
        const ux = Math.abs(x - s.x) - s.hw, uy = Math.abs(y - s.y) - s.hh;
        const ex = Math.max(0, ux), ey = Math.max(0, uy), e2 = ex * ex + ey * ey;
        if (e2 >= s.l * s.l) continue;
        if (e2 === 0) v = s.h;
        else {
          const e = Math.sqrt(e2), k = (Math.PI * e) / s.l;
          v = s.h * 0.5 * (1 + Math.cos(k));
          const dv = ((-s.h * 0.5 * Math.PI) / s.l) * Math.sin(k);
          ax = ((dv * ex) / e) * Math.sign(x - s.x); ay = ((dv * ey) / e) * Math.sign(y - s.y);
        }
      }
      if (v > best) { best = v; gx = ax; gy = ay; }
    }
    out[0] = gx; out[1] = gy;
    return best;
  }
  return { shapes: S, h, grad, maxH, flat: n === 0 };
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
// a straight 3D sight line: blocked by a pillar (they're tall) or by the ground rising above it?
export function sightBlocked(sim, ax, ay, az, bx, by, bz, pad = 0) {
  if (lineBlocked(sim.obs, ax, ay, bx, by, pad)) return true;
  const T = sim.ter;
  if (T.flat || Math.min(az, bz) > T.maxH + 0.03) return false;
  const n = Math.max(4, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.25));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (T.h(ax + (bx - ax) * t, ay + (by - ay) * t) > az + (bz - az) * t - 0.03) return true;
  }
  return false;
}
// push a point out of walls/pillars; returns the outward normal of what it hit (or null)
function contact(p, obs) {
  let n = null;
  if (p.x < R) { p.x = R; n = [1, 0]; }
  if (p.x > FIELD.w - R) { p.x = FIELD.w - R; n = [-1, 0]; }
  if (p.y < R) { p.y = R; n = [0, 1]; }
  if (p.y > FIELD.h - R) { p.y = FIELD.h - R; n = [0, -1]; }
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
    n = [nx, ny];
  }
  return n;
}
function bounce(p, obs, e) {
  let hit = false;
  for (let k = 0; k < 2; k++) {
    const n = contact(p, obs);
    if (!n) break;
    const vn = p.vx * n[0] + p.vy * n[1];
    if (vn < 0) { p.vx -= (1 + e) * vn * n[0]; p.vy -= (1 + e) * vn * n[1]; hit = true; }
  }
  return hit;
}
export function freeSpot(obs, x, y, pad) {
  if (x < pad || y < pad || x > FIELD.w - pad || y > FIELD.h - pad) return false;
  for (const o of obs) {
    if (o.k === 'c') { if (Math.hypot(x - o.x, y - o.y) < o.r + pad) return false; } else if (x > o.x0 - pad && x < o.x1 + pad && y > o.y0 - pad && y < o.y1 + pad) return false;
  }
  return true;
}

// ---------------- route planning (A* on a 25 cm grid) ----------------
export const GS = 0.25;
export const GW = Math.round(FIELD.w / GS), GH = Math.round(FIELD.h / GS);
function buildGrid(obs, pad) {
  const g = new Uint8Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) g[j * GW + i] = freeSpot(obs, (i + 0.5) * GS, (j + 0.5) * GS, pad) ? 0 : 1;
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
  const push = (k) => { let i = hn++; while (i > 0) { const p = (i - 1) >> 1; if (f[heap[p]] <= f[k]) break; heap[i] = heap[p]; i = p; } heap[i] = k; };
  const pop = () => {
    const top = heap[0], last = heap[--hn];
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= hn) break;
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
      if (di && dj && (grid[kj * GW + a] || grid[b * GW + ki])) continue;
      const ng = g[k] + (di && dj ? Math.SQRT2 : 1) * GS;
      if (stamp[n] !== gen || ng < g[n]) { stamp[n] = gen; g[n] = ng; f[n] = ng + h(n); from[n] = k; if (hn < heap.length - 1) push(n); }
    }
  }
  if (!found) return null;
  const pts = [];
  for (let k = goal; k !== -1; k = from[k]) pts.push([((k % GW) + 0.5) * GS, (((k / GW) | 0) + 0.5) * GS]);
  pts.reverse();
  pts[pts.length - 1] = [tx, ty];
  pts.cells = iter;
  return pts;
}

// time to cover distance d starting at speed v0 toward it (can be negative), accel a, top speed vm
export function travelTime(d, v0, a, vm) {
  v0 = clamp(v0, -vm, vm);
  if (v0 < 0) { const tb = -v0 / a, db = (v0 * v0) / (2 * a); return tb + travelTime(d + db, 0, a, vm); }
  const d1 = (vm * vm - v0 * v0) / (2 * a);
  if (d1 >= d) return (-v0 + Math.sqrt(v0 * v0 + 2 * a * d)) / a;
  return (vm - v0) / a + (d - d1) / vm;
}

// ---------------- the tracker's maths ----------------
// A ball's state is x = [px, py, vx, vy, ax, ay] on the ground (its height comes from the map).
// Two motion models, run side by side by an IMM filter (interacting multiple models):
//   0 "steady": keeps its velocity, no acceleration (constant velocity, CV)
//   1 "changing": keeps accelerating, with the acceleration fading over TUNE.tauA s (Singer model)
// Each camera report updates both; the one that explains the reports better gets more weight.
const SC = { F: new Float64Array(36), Q: new Float64Array(36), A: new Float64Array(36), x: new Float64Array(6) };
function fillF(F, dt, cv) {
  F.fill(0);
  for (let i = 0; i < 6; i++) F[i * 7] = 1;
  F[2] = dt; F[9] = dt; // p += v dt
  if (cv) { F[28] = 0; F[35] = 0; return; }
  const b = 1 / TUNE.tauA, e = Math.exp(-dt * b);
  const pa = (b * dt - 1 + e) / (b * b), va = (1 - e) / b;
  F[4] = pa; F[11] = pa; F[16] = va; F[23] = va; F[28] = e; F[35] = e;
}
function fillQ(Q, dt, cv) {
  Q.fill(0);
  for (let k = 0; k < 2; k++) {
    const p = k, v = k + 2, a = k + 4;
    if (cv) {
      const q = TUNE.qCV;
      Q[p * 6 + p] = (q * dt ** 3) / 3; Q[p * 6 + v] = Q[v * 6 + p] = (q * dt * dt) / 2; Q[v * 6 + v] = q * dt; Q[a * 6 + a] = 1e-4;
    } else {
      const q = TUNE.qCA;
      Q[p * 6 + p] = (q * dt ** 5) / 20; Q[p * 6 + v] = Q[v * 6 + p] = (q * dt ** 4) / 8; Q[p * 6 + a] = Q[a * 6 + p] = (q * dt ** 3) / 6;
      Q[v * 6 + v] = (q * dt ** 3) / 3; Q[v * 6 + a] = Q[a * 6 + v] = (q * dt * dt) / 2; Q[a * 6 + a] = q * dt;
    }
  }
}
function predictModel(m, dt, cv) {
  const { F, Q, A, x } = SC;
  fillF(F, dt, cv); fillQ(Q, dt, cv);
  for (let i = 0; i < 6; i++) { let s = 0; for (let j = 0; j < 6; j++) s += F[i * 6 + j] * m.x[j]; x[i] = s; }
  m.x.set(x);
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { let s = 0; for (let k = 0; k < 6; k++) s += F[i * 6 + k] * m.P[k * 6 + j]; A[i * 6 + j] = s; }
  for (let i = 0; i < 6; i++) for (let j = i; j < 6; j++) {
    let s = Q[i * 6 + j];
    for (let k = 0; k < 6; k++) s += A[i * 6 + k] * F[j * 6 + k];
    m.P[i * 6 + j] = s; m.P[j * 6 + i] = s;
  }
}
// what it knows about the field: walls and pillars bounce things back, and nothing goes faster than vmax
function reflectState(x, obs) {
  const p = { x: x[0], y: x[1] };
  for (let k = 0; k < 2; k++) {
    const n = contact(p, obs);
    if (!n) break;
    const vn = x[2] * n[0] + x[3] * n[1];
    if (vn < 0) { x[2] -= (1 + E_WALL) * vn * n[0]; x[3] -= (1 + E_WALL) * vn * n[1]; }
    const an = x[4] * n[0] + x[5] * n[1];
    if (an < 0) { x[4] -= 2 * an * n[0]; x[5] -= 2 * an * n[1]; }
  }
  x[0] = p.x; x[1] = p.y;
  const sp = Math.hypot(x[2], x[3]);
  if (sp > TUNE.vmax) { x[2] *= TUNE.vmax / sp; x[3] *= TUNE.vmax / sp; }
}
function predictLong(m, dt, cv, obs) {
  while (dt > 1e-9) {
    const h = Math.min(0.05, dt);
    predictModel(m, h, cv);
    reflectState(m.x, obs);
    dt -= h;
  }
}
// Kalman update with a position report z and its 2x2 covariance Rm (H picks out px, py)
function updateModel(m, z, Rm) {
  const P = m.P, x = m.x;
  const s00 = P[0] + Rm[0], s01 = P[1] + Rm[1], s11 = P[7] + Rm[3];
  const det = s00 * s11 - s01 * s01;
  const i00 = s11 / det, i01 = -s01 / det, i11 = s00 / det;
  const y0 = z[0] - x[0], y1 = z[1] - x[1];
  const K = new Float64Array(12);
  for (let i = 0; i < 6; i++) {
    const a = P[i * 6], b = P[i * 6 + 1];
    K[i * 2] = a * i00 + b * i01; K[i * 2 + 1] = a * i01 + b * i11;
  }
  for (let i = 0; i < 6; i++) x[i] += K[i * 2] * y0 + K[i * 2 + 1] * y1;
  const H0 = P.slice(0, 6), H1 = P.slice(6, 12);
  for (let i = 0; i < 6; i++) for (let j = i; j < 6; j++) {
    const v = P[i * 6 + j] - (K[i * 2] * H0[j] + K[i * 2 + 1] * H1[j]);
    P[i * 6 + j] = v; P[j * 6 + i] = v;
  }
  const d2 = y0 * (i00 * y0 + i01 * y1) + y1 * (i01 * y0 + i11 * y1);
  const like = Math.exp(-0.5 * d2) / (TAU * Math.sqrt(Math.max(det, 1e-12)));
  return { d2, like, S: [s00, s01, s01, s11], K, y: [y0, y1] };
}
function newModel(x, P) { return { x: Float64Array.from(x), P: Float64Array.from(P) }; }
// the filter's single best guess: the models blended by how likely each is
export function combine(tr) {
  const ms = tr.m, mu = tr.mu;
  const x = new Float64Array(6), P = new Float64Array(36);
  for (let k = 0; k < ms.length; k++) for (let i = 0; i < 6; i++) x[i] += mu[k] * ms[k].x[i];
  for (let k = 0; k < ms.length; k++) {
    const mx = ms[k].x, mP = ms[k].P;
    for (let i = 0; i < 6; i++) {
      const di = mx[i] - x[i];
      for (let j = 0; j < 6; j++) P[i * 6 + j] += mu[k] * (mP[i * 6 + j] + di * (mx[j] - x[j]));
    }
  }
  return { x, P };
}
// IMM mixing step, then every model predicted forward to time t1
function stepTrack(tr, t1, obs) {
  const dt = t1 - tr.t;
  if (dt <= 0) return;
  if (tr.m.length === 1) predictLong(tr.m[0], dt, true, obs);
  else {
    const s = 1 - Math.exp(-TUNE.sw * dt), mu = tr.mu;
    const c0 = (1 - s) * mu[0] + s * mu[1], c1 = s * mu[0] + (1 - s) * mu[1];
    const w = [[((1 - s) * mu[0]) / c0, (s * mu[1]) / c0], [(s * mu[0]) / c1, ((1 - s) * mu[1]) / c1]];
    const mixed = [0, 1].map((j) => {
      const x = new Float64Array(6), P = new Float64Array(36);
      for (let i = 0; i < 2; i++) for (let a = 0; a < 6; a++) x[a] += w[j][i] * tr.m[i].x[a];
      for (let i = 0; i < 2; i++) {
        const mx = tr.m[i].x, mP = tr.m[i].P;
        for (let a = 0; a < 6; a++) {
          const da = mx[a] - x[a];
          for (let b = 0; b < 6; b++) P[a * 6 + b] += w[j][i] * (mP[a * 6 + b] + da * (mx[b] - x[b]));
        }
      }
      return { x, P };
    });
    tr.m[0] = mixed[0]; tr.m[1] = mixed[1];
    tr.mu[0] = c0; tr.mu[1] = c1;
    predictLong(tr.m[0], dt, true, obs);
    predictLong(tr.m[1], dt, false, obs);
  }
  tr.t = t1; tr.ver++;
}

// smallest-total-cost matching (Hungarian algorithm). cost: n rows x m cols, n <= m.
export function hungarian(cost, n, m) {
  const INF = 1e18;
  const u = new Float64Array(n + 1), v = new Float64Array(m + 1), p = new Int32Array(m + 1), way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(INF), used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = INF, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[(i0 - 1) * m + (j - 1)] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const ans = new Int32Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) ans[p[j] - 1] = j - 1;
  return ans;
}

// ---------------- balls ----------------
class Ball {
  constructor(id, x, y, kind) {
    this.id = id; this.x = x; this.y = y; this.vx = 0; this.vy = 0;
    this.kind = kind; // red | chaser | out
    this.th = 0; this.s0 = 1.3; this.s = 1.3; this.sT = 1.3; this.aMax = 1; this.om = 0; this.omT = 0; this.segT = 0;
    this.cam = 0; this.camDes = 0; this.dvx = 0; this.dvy = 0; this.spin = 0;
    this.brain = null; this.tagT = null; this.tags = 0; this.joined = 0;
    this.hist = new Float32Array(64); this.hi = 0;
  }
}

// ---------------- the chaser's brain ----------------
export const SX = 8, SY = 4; // 2 m patches it remembers looking at
export class Brain {
  constructor(sim, ball, seed) {
    this.sim = sim; this.b = ball;
    this.rng = mulberry32(seed);
    this.tracks = []; this.nid = 1;
    this.frames = []; this.inbox = [];
    this.nextCap = sim.t + this.rng() / sim.cam.fps;
    this.thinkAt = 0; this.planAt = 0; this.radioAt = sim.t + 0.2 * this.rng();
    this.seen = new Float32Array(SX * SY).fill(-1e3);
    this.target = null; this.aim = null; this.path = null; this.planFor = null; this.tp = null;
    this.eta = 0; this.mode = 'search'; this.say = 'Looking around';
    this.claims = new Map();
    this.last = null; this.lastT = sim.t; this.switches = 0; this.roll = null; this._roll = null;
    this.justTagged = [];
    this.glanceUntil = 0; this.nextGlance = 0; this.glanceDir = 0; this.glances = 0;
    this.frameN = 0;
    this.math = { frame: null, match: null, upd: null, pred: null, choose: null, move: null };
  }
  get imm() { return this.sim.tracker !== 'kf'; }
  get watched() { return this.b.id === this.sim.watch; }

  // ---- seeing: range, bearing (relative to where the camera points) and elevation ----
  capture() {
    const s = this.sim, b = this.b, cam = s.cam, rng = this.rng, T = s.ter;
    const half = (cam.fov * DEG) / 2, vh = cam.vfov ? (cam.vfov * DEG) / 2 : vHalf(cam.fov);
    const cz = T.h(b.x, b.y) + R + CAM_UP;
    const dets = [];
    for (const o of s.balls) {
      if (o === b) continue;
      const oz = T.h(o.x, o.y) + R;
      const dx = o.x - b.x, dy = o.y - b.y, dz = oz - cz;
      const g = Math.hypot(dx, dy), r = Math.hypot(g, dz);
      if (r > cam.range || g < 1e-6) continue;
      const ang = Math.atan2(dy, dx);
      if (Math.abs(wrap(ang - b.cam)) > half) continue;
      const el = Math.atan2(dz, g);
      if (Math.abs(el) > vh) continue;
      if (sightBlocked(s, b.x, b.y, cz, o.x, o.y, oz, 0)) continue;
      let hidden = false;
      for (const p of s.balls) {
        if (p === b || p === o) continue;
        const px = p.x - b.x, py = p.y - b.y, pz = T.h(p.x, p.y) + R - cz;
        const along = (px * dx + py * dy + pz * dz) / r;
        if (along <= 0 || along >= r - R) continue;
        const qx = px - (dx * along) / r, qy = py - (dy * along) / r, qz = pz - (dz * along) / r;
        if (qx * qx + qy * qy + qz * qz < R * R * 0.81) { hidden = true; break; }
      }
      if (hidden) continue;
      const far = r / cam.range;
      if (rng() < (cam.miss / 100) * (1 + 1.5 * far * far)) continue;
      const sr = cam.noise * (0.005 + 0.006 * r), sa = cam.noise * 0.2 * DEG;
      dets.push({ r: Math.max(0.05, r + gauss(rng) * sr), b: wrap(ang - b.cam + gauss(rng) * sa), e: el + gauss(rng) * sa, c: o.kind === 'red' ? 1 : 0, who: o.id });
    }
    // false detections: half look like something red up in the air (a light, a shirt),
    // half like a ball on the floor (a reflection)
    if (rng() < cam.ghosts / cam.fps) {
      const bb = (rng() * 2 - 1) * half;
      let r = -1, e = 0;
      if (rng() < 0.5) { r = 1 + rng() * (cam.range - 1); e = (0.15 + rng() * 0.8) * vh; } else {
        const g = 0.8 + rng() * (cam.range - 0.8), th = b.cam + bb;
        const gx = b.x + g * Math.cos(th), gy = b.y + g * Math.sin(th);
        if (gx > 0 && gy > 0 && gx < FIELD.w && gy < FIELD.h) { const gz = T.h(gx, gy) + R - cz; e = Math.atan2(gz, g); r = Math.hypot(g, gz); }
      }
      if (r > 0) { dets.push({ r, b: bb, e, c: 1, who: -1 }); s.stats.ghosts++; }
    }
    this.frames.push({ t: s.t, at: s.t + cam.latency / 1000, x: b.x, y: b.y, z: cz, cam: b.cam, fov: cam.fov, vh, range: cam.range, dets });
  }

  // a report (r, b, e) to field coordinates, with the right uncertainty shape: long along the
  // line of sight (range error), thin across it (bearing error)
  toField(fr, det) {
    const cam = this.sim.cam, T = this.sim.ter;
    const th = fr.cam + det.b, c = Math.cos(th), s = Math.sin(th), ce = Math.cos(det.e), se = Math.sin(det.e), r = det.r;
    const g = r * ce;
    det.th = th;
    det.x = fr.x + g * c; det.y = fr.y + g * s; det.z = fr.z + r * se;
    const sr = cam.noise * (0.005 + 0.006 * r) + 0.01, sa = cam.noise * 0.2 * DEG + 0.002;
    const a = sr * sr * ce * ce + sa * sa * r * r * se * se, q = sa * sa * g * g;
    det.R = [a * c * c + q * s * s, (a - q) * s * c, (a - q) * s * c, a * s * s + q * c * c];
    det.sr = sr; det.sa = sa;
    // real balls sit on the ground: compare its height with the map's
    det.zg = T.h(det.x, det.y) + R;
    det.dz = det.z - det.zg;
    det.sz = Math.sqrt(sr * sr * se * se + sa * sa * g * g) + 0.02;
    det.ground = Math.abs(det.dz) < 3 * det.sz + 0.05;
    return det;
  }

  // ---- tracks ----
  newTrack(det, tf) {
    const Rm = det.R, P = new Float64Array(36);
    P[0] = Rm[0]; P[1] = Rm[1]; P[6] = Rm[2]; P[7] = Rm[3];
    P[14] = 2.5; P[21] = 2.5; P[28] = 1; P[35] = 1;
    const x = [det.x, det.y, 0, 0, 0, 0];
    const tr = {
      id: this.nid++, m: this.imm ? [newModel(x, P), newModel(x, P)] : [newModel(x, P)], mu: this.imm ? [0.7, 0.3] : [1],
      t: tf, born: tf, lastSeen: tf, hits: 1, conf: false, missT: 0, lost: 0, mx: det.x, my: det.y, src: 'eye', ver: 0,
    };
    this.tracks.push(tr);
    return tr;
  }
  predictTo(tr, t) { stepTrack(tr, t, this.sim.obs); }
  // best guess for a track at time t, without changing the track
  peek(tr, t, nocache) {
    if (!nocache && tr._pk && tr._pkT === t && tr._pkV === tr.ver) return tr._pk;
    let x, P, mu;
    if (t <= tr.t + 1e-9) { const c = combine(tr); x = c.x; P = c.P; mu = tr.mu.slice(); } else {
      const c = { t: tr.t, m: tr.m.map((m) => newModel(m.x, m.P)), mu: tr.mu.slice(), ver: 0 };
      stepTrack(c, t, this.sim.obs);
      const cc = combine(c);
      x = cc.x; P = cc.P; mu = c.mu;
    }
    const out = { x: x[0], y: x[1], vx: x[2], vy: x[3], ax: x[4], ay: x[5], sig: Math.sqrt(Math.max(0, P[0] + P[7])), mu, X: x, P };
    if (!nocache) { tr._pk = out; tr._pkT = t; tr._pkV = tr.ver; }
    return out;
  }
  // where it thinks a track goes. The acceleration is split into speeding up/slowing (along the
  // velocity) and turning (across it), both fading; walls and pillars bounce it back.
  rollout(tr, t, secs, out) {
    const c = this.peek(tr, t), obs = this.sim.obs;
    const n = Math.round(secs / 0.05);
    out = out && out.length === (n + 1) * 2 ? out : new Float32Array((n + 1) * 2);
    let x = c.x, y = c.y, sp = Math.hypot(c.vx, c.vy), hd, at, om = 0;
    if (sp > 0.05) {
      const ux = c.vx / sp, uy = c.vy / sp;
      hd = Math.atan2(uy, ux); at = c.ax * ux + c.ay * uy;
      if (TUNE.turn) om = (ux * c.ay - uy * c.ax) / Math.max(sp, 0.3);
    } else { hd = Math.atan2(c.ay, c.ax); at = Math.hypot(c.ax, c.ay); }
    // nothing on this field speeds up or turns harder than this for long
    at = clamp(at * TUNE.aScale, -TUNE.amax, TUNE.amax); om = clamp(om * TUNE.aScale, -TUNE.wmax, TUNE.wmax);
    const fade = Math.exp(-0.05 / TUNE.tauR), p = { x: 0, y: 0 };
    out[0] = x; out[1] = y;
    for (let k = 1; k <= n; k++) {
      sp = clamp(sp + at * 0.05, 0, TUNE.vmax);
      hd += om * 0.05; at *= fade; om *= fade;
      x += sp * Math.cos(hd) * 0.05; y += sp * Math.sin(hd) * 0.05;
      p.x = x; p.y = y;
      for (let q = 0; q < 2; q++) {
        const nrm = contact(p, obs);
        if (!nrm) break;
        let vx = sp * Math.cos(hd), vy = sp * Math.sin(hd);
        const vn = vx * nrm[0] + vy * nrm[1];
        if (vn < 0) { vx -= (1 + E_WALL) * vn * nrm[0]; vy -= (1 + E_WALL) * vn * nrm[1]; sp = Math.hypot(vx, vy); hd = Math.atan2(vy, vx); }
      }
      x = p.x; y = p.y;
      out[k * 2] = x; out[k * 2 + 1] = y;
    }
    return out;
  }
  update(tr, det, tf) {
    const Rm = det.R;
    if (tr.hits === 1 && tf - tr.born > 0.01) {
      // second sighting: start the velocity from the two points instead of from zero
      const d = tf - tr.born;
      let vx = (det.x - tr.mx) / d, vy = (det.y - tr.my) / d;
      const sp = Math.hypot(vx, vy);
      if (sp > TUNE.vmax) { vx *= TUNE.vmax / sp; vy *= TUNE.vmax / sp; }
      const P = new Float64Array(36);
      P[0] = Rm[0]; P[1] = Rm[1]; P[6] = Rm[2]; P[7] = Rm[3];
      const vv = (2 * Math.max(Rm[0], Rm[3])) / (d * d) + 0.05;
      P[14] = vv; P[21] = vv; P[2] = P[12] = Rm[0] / d; P[9] = P[19] = Rm[3] / d; P[28] = 1; P[35] = 1;
      const x = [det.x, det.y, vx, vy, 0, 0];
      tr.m = tr.m.map(() => newModel(x, P));
      tr.hits = 2; tr.lastSeen = tf; tr.missT = 0; tr.lost = 0; tr.mx = det.x; tr.my = det.y; tr.t = tf; tr.ver++;
      return null;
    }
    const xm = tr.m.map((m) => Array.from(m.x));
    const z = [det.x, det.y];
    const res = tr.m.map((m) => updateModel(m, z, Rm));
    const muPrev = tr.mu.slice();
    if (tr.m.length > 1) {
      let tot = 0;
      for (let k = 0; k < tr.m.length; k++) { tr.mu[k] = Math.max(1e-6, res[k].like * tr.mu[k]); tot += tr.mu[k]; }
      for (let k = 0; k < tr.m.length; k++) tr.mu[k] = clamp(tr.mu[k] / tot, 0.002, 0.998);
      const t2 = tr.mu[0] + tr.mu[1];
      tr.mu[0] /= t2; tr.mu[1] /= t2;
    }
    // a big surprise (a knock from another ball): loosen up so it re-learns fast
    if (res.every((q) => q.d2 > 30)) for (const m of tr.m) { m.P[14] += 0.8; m.P[21] += 0.8; m.P[28] += 0.8; m.P[35] += 0.8; }
    tr.hits++; tr.lastSeen = tf; tr.missT = 0; tr.lost = 0; tr.mx = det.x; tr.my = det.y; tr.src = 'eye'; tr.ver++;
    if (tr.hits >= 3 && !tr.conf) { tr.conf = true; this.sim.noteConfirm(this, tr); }
    return { xm, res, muPrev };
  }
  // would the camera in this frame have seen a ball at (x, y)?
  inView(fr, x, y, sig) {
    const dx = x - fr.x, dy = y - fr.y, g = Math.hypot(dx, dy);
    if (g > fr.range * 0.92 || g < 0.3 || sig > 0.8) return false;
    if (Math.abs(wrap(Math.atan2(dy, dx) - fr.cam)) > (fr.fov * DEG) / 2 - 4 * DEG) return false;
    const z = this.sim.ter.h(x, y) + R;
    if (Math.abs(Math.atan2(z - fr.z, g)) > fr.vh - 3 * DEG) return false;
    return !sightBlocked(this.sim, fr.x, fr.y, fr.z, x, y, z, R * 0.5);
  }
  process(fr) {
    const s = this.sim, tf = fr.t, watched = this.watched;
    this.frameN++;
    for (const tr of this.tracks) this.predictTo(tr, tf);
    if (this.justTagged.length) this.justTagged = this.justTagged.filter((g) => s.t - g[2] < 0.5);
    for (const d of fr.dets) this.toField(fr, d);
    let floating = 0, skipped = 0;
    const reds = [];
    for (const d of fr.dets) {
      d.row = -1;
      if (d.c !== 1) continue;
      if (!d.ground) { floating++; continue; }
      if (this.justTagged.some((g) => tf <= g[2] + 0.02 && Math.hypot(d.x - g[0], d.y - g[1]) < 0.9)) { skipped++; continue; }
      d.row = reds.length;
      reds.push(d);
    }
    const trs = this.tracks, n = reds.length, m = trs.length;
    // cost of explaining report i with track j: squared Mahalanobis distance d² = yᵀ S⁻¹ y
    const pred = trs.map((tr) => combine(tr));
    const d2 = new Float64Array(n * m).fill(Infinity);
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
      const P = pred[j].P, Rm = reds[i].R;
      const y0 = reds[i].x - pred[j].x[0], y1 = reds[i].y - pred[j].x[1];
      if (y0 * y0 + y1 * y1 > 2.6) continue;
      const s00 = P[0] + Rm[0], s01 = P[1] + Rm[1], s11 = P[7] + Rm[3], det = s00 * s11 - s01 * s01;
      d2[i * m + j] = (y0 * (s11 * y0 - s01 * y1) + y1 * (s00 * y1 - s01 * y0)) / det;
    }
    const assign = new Int32Array(n).fill(-1);
    if (n && m) {
      // each report can also start a new track, which costs the gate value
      const M = m + n, cost = new Float64Array(n * M);
      for (let i = 0; i < n; i++) for (let j = 0; j < M; j++) cost[i * M + j] = j < m ? (d2[i * m + j] < GATE ? d2[i * m + j] : 1e6) : j - m === i ? GATE : 1e6;
      const a = hungarian(cost, n, M);
      for (let i = 0; i < n; i++) assign[i] = a[i] < m ? a[i] : -1;
    }
    const usedT = new Uint8Array(m);
    let upd = null;
    for (let i = 0; i < n; i++) {
      const j = assign[i];
      if (j < 0) continue;
      usedT[j] = 1;
      const r = this.update(trs[j], reds[i], tf);
      if (r && (trs[j] === this.target || !upd)) upd = { tr: trs[j], det: reds[i], r };
    }
    const born = [];
    for (let i = 0; i < n; i++) if (assign[i] < 0) born.push(this.newTrack(reds[i], tf).id);
    // not there where it should have been visible: that's information too
    const dtF = 1 / s.cam.fps;
    for (let j = 0; j < m; j++) {
      if (usedT[j]) continue;
      const tr = trs[j], c = pred[j];
      if (this.inView(fr, c.x[0], c.x[1], Math.sqrt(c.P[0] + c.P[7]))) tr.missT += dtF;
      if (tr.conf && tr.missT > 0.3) {
        // not where it expected: widen the guess instead of forgetting it
        tr.missT = 0; tr.lost++;
        for (const md of tr.m) { md.P[0] += 0.6; md.P[7] += 0.6; md.P[14] += 0.6; md.P[21] += 0.6; }
        tr.ver++;
      }
    }
    this.tracks = this.tracks.filter((tr) => {
      if (!tr.conf && tr.missT > 0.12) return this.drop(tr);
      if (tr.lost > 3) return this.drop(tr);
      if (!tr.conf && tf - tr.born > 0.6) return this.drop(tr);
      if (tf - tr.lastSeen > 6) return this.drop(tr);
      if (tr.m[0].P[0] + tr.m[0].P[7] > 7) return this.drop(tr);
      return true;
    });
    for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) {
      if (this.inView(fr, (i + 0.5) * (FIELD.w / SX), (j + 0.5) * (FIELD.h / SY), 0)) this.seen[j * SX + i] = tf;
    }
    this.last = fr; this.lastT = tf;
    if (!watched) return;
    // keep the working for the maths panel
    let focus = -1;
    for (let i = 0; i < n; i++) if (assign[i] >= 0 && trs[assign[i]] === this.target) focus = fr.dets.indexOf(reds[i]);
    if (focus < 0) focus = fr.dets.findIndex((d) => d.row >= 0);
    if (focus < 0) focus = fr.dets.length ? 0 : -1;
    this.math.frame = {
      t: tf, n: this.frameN, pose: [fr.x, fr.y, fr.z, fr.cam], focus, floating, skipped,
      dets: fr.dets.map((d) => ({ r: d.r, b: d.b, e: d.e, th: d.th, x: d.x, y: d.y, z: d.z, zg: d.zg, dz: d.dz, sz: d.sz, ground: d.ground, c: d.c, sr: d.sr, sa: d.sa, row: d.row })),
    };
    this.math.match = { ids: trs.slice(0, m).map((t) => t.id), d2: Array.from(d2, (v) => (v === Infinity ? null : v)), n, m, assign: Array.from(assign), born, tgt: this.target ? this.target.id : null };
    if (upd) {
      const tr = upd.tr, q = upd.r, k = tr.m.length > 1 && tr.mu[1] > tr.mu[0] ? 1 : 0, r = q.res[k];
      this.math.upd = {
        id: tr.id, t: tf, k, models: tr.m.length, xm: q.xm[k], z: [upd.det.x, upd.det.y], y: r.y.slice(), S: r.S.slice(), R: upd.det.R.slice(),
        K: Array.from(r.K), xk: Array.from(tr.m[k].x), xc: Array.from(combine(tr).x), muPrev: q.muPrev, mu: tr.mu.slice(), like: q.res.map((v) => v.like), d2: q.res.map((v) => v.d2),
      };
    }
  }
  drop(tr) { if (this.target === tr) this.target = null; return false; }

  // ---- talking to teammates (tagged-join-in mode) ----
  broadcast() {
    const s = this.sim;
    const tracks = this.tracks.filter((tr) => tr.conf && tr.src === 'eye' && s.t - tr.lastSeen < 1.5).map((tr) => {
      const c = combine(tr);
      return { x: c.x, P: c.P, mu: tr.mu.slice(), t: tr.t, lastSeen: tr.lastSeen };
    });
    let claim = null;
    if (this.target && this.mode === 'chase') { const p = this.peek(this.target, s.t); claim = { x: p.x, y: p.y, vx: p.vx, vy: p.vy, st: s.t, eta: this.eta }; }
    s.send(this, { tracks, claim });
  }
  receive(msgs) {
    const now = this.sim.t, imm = this.imm;
    const own = this.tracks.map((tr) => this.peek(tr, now));
    const nearest = (x, y, lim) => {
      let bi = -1, bd = lim;
      for (let i = 0; i < own.length; i++) { const d = Math.hypot(own[i].x - x, own[i].y - y); if (d < bd) { bd = d; bi = i; } }
      return bi;
    };
    for (const msg of msgs) {
      if (msg.tag) {
        this.justTagged.push([msg.tag[0], msg.tag[1], msg.at - 0.12]);
        const i = nearest(msg.tag[0], msg.tag[1], 1.0);
        if (i >= 0) { this.drop(this.tracks[i]); this.tracks.splice(i, 1); own.splice(i, 1); }
        continue;
      }
      if (msg.claim) this.claims.set(msg.from, Object.assign({ t: now }, msg.claim));
      for (const sh of msg.tracks || []) {
        const tr = { id: 0, m: imm ? [newModel(sh.x, sh.P), newModel(sh.x, sh.P)] : [newModel(sh.x, sh.P)], mu: imm ? (sh.mu.length === 2 ? sh.mu.slice() : [0.7, 0.3]) : [1], t: sh.t, born: sh.t, lastSeen: sh.lastSeen, hits: 3, conf: true, missT: 0, lost: 0, mx: sh.x[0], my: sh.x[1], src: 'radio', ver: 0 };
        const c = this.peek(tr, now);
        const i = nearest(c.x, c.y, 0.9);
        if (i >= 0) {
          if (this.tracks[i].lastSeen < sh.lastSeen - 0.15) {
            tr.id = this.tracks[i].id;
            if (this.target === this.tracks[i]) this.target = tr;
            this.tracks[i] = tr; own[i] = c;
          }
        } else { tr.id = this.nid++; this.tracks.push(tr); own.push(c); }
      }
    }
  }

  // ---- deciding ----
  think() {
    const s = this.sim, b = this.b, now = s.t, watched = this.watched;
    const vm = s.speed, am = s.accel;
    for (const [k, c] of this.claims) if (now - c.t > 0.6) this.claims.delete(k);
    const cands = this.tracks.filter((tr) => tr.conf);
    if (!cands.length) { this.searchMode(); return; }
    let best = null, bestScore = Infinity, bestAim = null, bestEta = 0;
    const rows = watched ? [] : null;
    for (const tr of cands) {
      const age = now - tr.lastSeen;
      const pk = this.peek(tr, now);
      let ax, ay, eta;
      if (!s.predict) {
        ax = tr.mx; ay = tr.my;
        const d = Math.hypot(ax - b.x, ay - b.y);
        eta = travelTime(Math.max(0, d - 2 * R), (b.vx * (ax - b.x) + b.vy * (ay - b.y)) / Math.max(d, 1e-6), am, vm);
      } else if (s.pick === 'near') {
        ax = pk.x; ay = pk.y;
        const d = Math.hypot(ax - b.x, ay - b.y);
        eta = travelTime(Math.max(0, d - 2 * R), (b.vx * (ax - b.x) + b.vy * (ay - b.y)) / Math.max(d, 1e-6), am, vm);
      } else {
        // walk along where it's going and find the first spot it can get to in time
        const roll = (this._roll = this.rollout(tr, now, 4, this._roll));
        const detour = lineBlocked(s.obs, b.x, b.y, roll[0], roll[1], R) ? 1.3 : 1;
        const n = roll.length / 2;
        eta = Infinity;
        for (let k = 0; k < n; k++) {
          const px = roll[k * 2], py = roll[k * 2 + 1], d = Math.hypot(px - b.x, py - b.y);
          const v0 = (b.vx * (px - b.x) + b.vy * (py - b.y)) / Math.max(d, 1e-6);
          if (travelTime(Math.max(0, d - 2 * R), v0, am, vm) * detour <= k * 0.05 + 0.02) { eta = k * 0.05; ax = px; ay = py; break; }
        }
        if (eta === Infinity) { ax = roll[(n - 1) * 2]; ay = roll[(n - 1) * 2 + 1]; eta = 4 + Math.hypot(ax - b.x, ay - b.y) / vm; }
      }
      let score = s.pick === 'near' || !s.predict ? Math.hypot(ax - b.x, ay - b.y) / vm : eta + 0.25 * age + 0.6 * pk.sig;
      let claimed = false;
      if (this.claims.size) {
        for (const [from, c] of this.claims) {
          const k = now - c.st, cx = c.x + c.vx * k, cy = c.y + c.vy * k;
          if (Math.hypot(cx - pk.x, cy - pk.y) > 0.8) continue;
          if (c.eta + 0.2 < eta || (Math.abs(c.eta - eta) <= 0.2 && from < b.id)) { score += 4; claimed = true; }
        }
      }
      const cur = tr === this.target;
      if (cur) score -= this.eta < 0.8 ? 1.2 : 0.6; // stick with it, especially when close
      if (rows) rows.push({ id: tr.id, eta, age, sig: pk.sig, score, cur, claimed, d: Math.hypot(pk.x - b.x, pk.y - b.y) });
      if (score < bestScore) { bestScore = score; best = tr; bestAim = [ax, ay]; bestEta = eta; }
    }
    if (best !== this.target) { if (this.target) this.switches++; this.target = best; s.stats.decisions++; }
    if (s.predict && bestEta < 0.25) { const p = this.peek(best, now + 0.08, true); bestAim = [p.x, p.y]; }
    this.aim = bestAim; this.eta = bestEta; this.mode = 'chase';
    const pk = this.peek(best, now);
    this.tp = s.predict ? { t: now, x: pk.x, y: pk.y, vx: pk.vx, vy: pk.vy } : { t: now, x: best.mx, y: best.my, vx: 0, vy: 0 };
    const age = now - best.lastSeen;
    this.say = age > 0.6 ? `Chasing #${best.id} from memory (${age.toFixed(1)} s old)` : `Going for #${best.id}, there in ${bestEta.toFixed(1)} s`;
    this.roll = s.predict ? this.rollout(best, now, 2.5, this.roll) : null;
    if (!watched) return;
    rows.sort((a, c) => a.score - c.score);
    this.math.choose = { rows: rows.slice(0, 5), more: Math.max(0, rows.length - 5), pick: best.id, rule: !s.predict ? 'last' : s.pick, aim: bestAim.slice(), eta: bestEta };
    if (s.predict) {
      const T = s.ter, pts = [];
      for (const k of [0, 10, 20, 30, 40]) {
        const i = k * 2, j = Math.min(k + 1, this.roll.length / 2 - 1) * 2;
        const sig = k ? this.peek(best, now + k * 0.05, true).sig : pk.sig;
        pts.push([k * 0.05, this.roll[i], this.roll[i + 1], T.h(this.roll[i], this.roll[i + 1]) + R, Math.hypot(this.roll[j] - this.roll[i], this.roll[j + 1] - this.roll[i + 1]) / 0.05, sig]);
      }
      const sp = Math.hypot(pk.vx, pk.vy), ux = sp > 0.05 ? pk.vx / sp : 1, uy = sp > 0.05 ? pk.vy / sp : 0;
      this.math.pred = { id: best.id, X: Array.from(pk.X), mu: pk.mu.slice(), sp, at: pk.ax * ux + pk.ay * uy, om: TUNE.turn ? (ux * pk.ay - uy * pk.ax) / Math.max(sp, 0.3) : 0, pts, tau: TUNE.tauR };
    } else this.math.pred = null;
  }
  searchMode() {
    const s = this.sim, b = this.b, now = s.t, NP = SX * SY;
    this.target = null; this.roll = null; this.tp = null;
    // go where it could see the most ground it hasn't checked for a while (in range, not blocked)
    let best = -Infinity, bi = -1, gainBest = 0;
    for (let i = 0; i < NP; i++) {
      const vp = s.views[i];
      if (!vp) continue;
      let gain = 0;
      for (let j = 0; j < NP; j++) {
        if (!s.vis[i * NP + j]) continue;
        const stale = Math.min(20, now - this.seen[j]);
        if (stale >= 1) gain += stale;
      }
      const v = gain - 1.8 * Math.hypot(vp[0] - b.x, vp[1] - b.y);
      if (v > best) { best = v; bi = i; gainBest = gain; }
    }
    const vp = bi >= 0 ? s.views[bi] : [b.x, b.y];
    this.aim = [vp[0], vp[1]]; this.eta = 0; this.mode = 'search';
    this.say = 'No red in memory. Going where it can check the most ground';
    if (this.watched) { this.math.choose = { rows: [], pick: null, search: { x: vp[0], y: vp[1], gain: gainBest } }; this.math.pred = null; }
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
    let camNote = 'sweeping';
    if (this.mode === 'chase' && this.target && this.tp) {
      b.spin = 0;
      if (now < this.glanceUntil) { b.camDes = this.glanceDir; camNote = 'glancing'; } else {
        const k = now - this.tp.t, px = this.tp.x + this.tp.vx * k, py = this.tp.y + this.tp.vy * k;
        const toT = Math.atan2(py - b.y, px - b.x);
        b.camDes = toT; camNote = 'on target';
        // when it trusts its guess, glance at the ball it has gone longest without seeing
        if (s.predict && now >= this.nextGlance && this.eta > 1.0 && now - this.target.lastSeen < 0.15) {
          let dir = null, bestAge = 0.8;
          for (const tr of this.tracks) {
            if (!tr.conf || tr === this.target) continue;
            const age = now - tr.lastSeen;
            if (age <= bestAge) continue;
            const q = this.peek(tr, now), a = Math.atan2(q.y - b.y, q.x - b.x);
            if (Math.abs(wrap(a - toT)) < 110 * DEG && Math.hypot(q.x - b.x, q.y - b.y) < s.cam.range) { bestAge = age; dir = a; }
          }
          if (dir === null) {
            let bv = 4;
            for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) {
              const cx = (i + 0.5) * (FIELD.w / SX), cy = (j + 0.5) * (FIELD.h / SY), a = Math.atan2(cy - b.y, cx - b.x);
              const val = now - this.seen[j * SX + i];
              if (val > bv && Math.abs(wrap(a - toT)) < 110 * DEG && Math.hypot(cx - b.x, cy - b.y) < s.cam.range) { bv = val; dir = a; }
            }
          }
          if (dir !== null) {
            this.glanceDir = dir;
            this.glanceUntil = now + Math.abs(wrap(dir - b.cam)) / s.camRate + 0.1;
            this.nextGlance = now + 1.4;
            this.glances++;
            b.camDes = dir; camNote = 'glancing';
          } else this.nextGlance = now + 0.5;
        }
      }
    } else b.spin = 1;
    if (this.watched && now >= (this._mvAt || 0)) {
      this._mvAt = now + 0.1;
      this.math.move = { pos: [b.x, b.y, s.ter.h(b.x, b.y) + R], vel: [b.vx, b.vy], steer: [sx, sy], cmd: [b.dvx, b.dvy], cells: this.path ? this.path.cells || 0 : 0, wps: this.path ? this.path.length : 0, cam: b.cam, camDes: b.spin ? null : b.camDes, camNote, mode: this.mode };
    }
  }

  tick() {
    const s = this.sim, now = s.t;
    while (now >= this.nextCap) { this.capture(); this.nextCap += 1 / s.cam.fps; }
    while (this.frames.length && this.frames[0].at <= now) this.process(this.frames.shift());
    if (this.inbox.length && this.inbox[0].at <= now) {
      const ready = [], keep = [];
      for (const msg of this.inbox) (msg.at <= now ? ready : keep).push(msg);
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
    this.o = o = Object.assign({ seed: 1, reds: 8, mode: 'solo', arena: 'hills', runners: 'cruise', cam: 'normal', predict: true, pick: 'smart', radio: true, speed: 3.0, tracker: 'imm' }, o);
    this.seed = o.seed >>> 0;
    this.rng = mulberry32((this.seed * 2654435761) >>> 0);
    this.arena = ARENAS[o.arena] ? o.arena : 'hills';
    this.obs = prepObs(ARENAS[this.arena].obs);
    this.ter = makeTerrain(ARENAS[this.arena].ground);
    this.grid = buildGrid(this.obs, R + 0.08);
    this.cam = Object.assign({}, typeof o.cam === 'string' ? CAMS[o.cam] || CAMS.normal : o.cam);
    this.mode = o.mode; this.runners = o.runners; this.predict = o.predict; this.pick = o.pick; this.radio = o.radio; this.tracker = o.tracker;
    this.speed = o.speed; this.accel = 5.5; this.camRate = 270 * DEG;
    this.watch = null;
    this.t = 0; this.tick = 0; this.done = false; this.clearT = null;
    this.balls = []; this.events = []; this.preds = []; this.trackE = []; this.predE = [];
    this.stats = { decisions: 0, ghosts: 0, ghostTracks: 0, confirmed: 0, errSq: 0, errN: 0, predSq: 0, predN: 0 };
    this._gr = new Float64Array(2);
    // which 2 m patches can be seen from where (for searching); the map doesn't change
    const NP = SX * SY, pw = FIELD.w / SX, ph = FIELD.h / SY, reach = this.cam.range * 0.9;
    this.views = []; this.vis = new Uint8Array(NP * NP);
    for (let i = 0; i < NP; i++) {
      let vx = ((i % SX) + 0.5) * pw;
      const vy = (((i / SX) | 0) + 0.5) * ph;
      if (!freeSpot(this.obs, vx, vy, R + 0.2)) { vx += 0.8; if (!freeSpot(this.obs, vx, vy, R + 0.2)) { this.views.push(null); continue; } }
      this.views.push([vx, vy]);
      const vz = this.ter.h(vx, vy) + R + CAM_UP;
      for (let j = 0; j < NP; j++) {
        const cx = ((j % SX) + 0.5) * pw, cy = (((j / SX) | 0) + 0.5) * ph;
        if (Math.hypot(cx - vx, cy - vy) > reach) continue;
        if (!sightBlocked(this, vx, vy, vz, cx, cy, this.ter.h(cx, cy) + R, 0)) this.vis[i * NP + j] = 1;
      }
    }
    const r = this.rng;
    const c = new Ball(0, 1.2, FIELD.h / 2, 'chaser');
    c.joined = 1;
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
      b.th = r() * TAU; b.s0 = b.s = b.sT = spd[0] + r() * (spd[1] - spd[0]);
      b.vx = Math.cos(b.th) * b.s; b.vy = Math.sin(b.th) * b.s;
      this.newSeg(b);
      this.balls.push(b);
    }
    this.joinN = 1;
    c.brain = new Brain(this, c, (this.seed * 7919 + 1) >>> 0);
  }

  get chasers() { return this.balls.filter((b) => b.kind === 'chaser'); }
  get redsLeft() { let n = 0; for (const b of this.balls) if (b.kind === 'red') n++; return n; }

  // runners drive in straights and gentle arcs and change speed: cruise, slow down, sprint, nearly stop
  newSeg(b) {
    const r = this.rng;
    b.omT = r() < 0.5 ? 0 : (r() < 0.5 ? -1 : 1) * (0.2 + r() * 0.45);
    b.segT = 1.6 + r() * 3.0;
    const k = r();
    if (k < 0.12) { b.sT = 0.12 + r() * 0.2; b.aMax = 1.2; b.gait = 'stop'; } else if (k < 0.32) { b.sT = b.s0 * (0.35 + r() * 0.3); b.aMax = 1.0; b.gait = 'slow'; } else if (k < 0.54) { b.sT = Math.min(2.5, b.s0 * (1.5 + r() * 0.4)); b.aMax = 1.8; b.gait = 'sprint'; } else { b.sT = b.s0 * (0.85 + r() * 0.3); b.aMax = 1.0; b.gait = 'cruise'; }
  }

  send(from, m) {
    const at = this.t + 0.12;
    for (const c of this.balls) if (c.kind === 'chaser' && c.brain && c.brain !== from) c.brain.inbox.push(Object.assign({ at, from: from.b.id }, m));
  }

  noteConfirm(brain, tr) {
    this.stats.confirmed++;
    const c = combine(tr);
    let near = Infinity;
    for (const b of this.balls) if (b.kind === 'red') near = Math.min(near, Math.hypot(b.x - c.x[0], b.y - c.x[1]));
    if (near > 0.8) this.stats.ghostTracks++;
  }

  tag(red, chaser) {
    red.tagT = this.t;
    chaser.tags++;
    this.events.push({ t: this.t, x: red.x, y: red.y, by: chaser.id, who: red.id });
    chaser.brain.onTag(red.x, red.y);
    if (this.mode === 'infect') {
      red.kind = 'chaser';
      red.joined = ++this.joinN;
      red.cam = Math.atan2(red.vy, red.vx);
      red.brain = new Brain(this, red, (this.seed * 7919 + red.id * 104729 + 1) >>> 0);
    } else red.kind = 'out';
    if (this.radio) this.send(chaser.brain, { tag: [red.x, red.y] });
    if (!this.redsLeft) { this.done = true; this.clearT = this.t; }
  }

  step() {
    if (this.done) return;
    const dt = DT, T = this.ter, gr = this._gr;
    this.t += dt; this.tick++;
    const balls = this.balls;
    for (const b of balls) if (b.kind === 'chaser') b.brain.tick();
    const dodge = this.runners === 'dodge';
    for (const b of balls) {
      // slopes: a rolling ball is pulled downhill
      let gx = 0, gy = 0;
      if (!T.flat) { T.grad(b.x, b.y, gr); gx = -G_ROLL * gr[0]; gy = -G_ROLL * gr[1]; }
      if (b.kind === 'red') {
        b.segT -= dt;
        if (b.segT <= 0) this.newSeg(b);
        b.om += clamp(b.omT - b.om, -1.2 * dt, 1.2 * dt);
        b.s += clamp(b.sT - b.s, -b.aMax * dt, b.aMax * dt);
        let th = b.th + b.om * dt, boost = 1;
        if (dodge) {
          let fx = 0, fy = 0;
          for (const c of balls) {
            if (c.kind !== 'chaser') continue;
            const k = (c.hi + 64 - 60) % 64; // where it was ~0.25 s ago (reaction time)
            const cx = c.hist[k] || c.x, cy = c.hist[k + 1] || c.y;
            const dx = b.x - cx, dy = b.y - cy, d = Math.hypot(dx, dy);
            if (d < 2.6 && d > 1e-6) { const w = 1 - d / 2.6; fx += (dx / d) * w; fy += (dy / d) * w; }
          }
          if (fx || fy) { th += clamp(wrap(Math.atan2(fy, fx) - th), -3 * dt, 3 * dt); boost = Math.max(1, 1.6 / Math.max(b.s, 0.3)); }
        }
        b.th = th;
        // its motor pushes toward the speed and heading it wants (limited), the slope adds its pull
        const v = b.s * boost;
        let ax = (Math.cos(th) * v - b.vx) / 0.2, ay = (Math.sin(th) * v - b.vy) / 0.2;
        const an = Math.hypot(ax, ay);
        if (an > 3) { ax *= 3 / an; ay *= 3 / an; }
        b.vx += (ax + gx) * dt; b.vy += (ay + gy) * dt;
      } else if (b.kind === 'chaser') {
        let ax = (b.dvx - b.vx) / 0.08, ay = (b.dvy - b.vy) / 0.08;
        const an = Math.hypot(ax, ay);
        if (an > this.accel) { ax *= this.accel / an; ay *= this.accel / an; }
        b.vx += (ax + gx) * dt; b.vy += (ay + gy) * dt;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp > this.speed) { b.vx *= this.speed / sp; b.vy *= this.speed / sp; }
        if (b.spin) b.cam = wrap(b.cam + 2.4 * dt);
        else b.cam = wrap(b.cam + clamp(wrap(b.camDes - b.cam), -this.camRate * dt, this.camRate * dt));
        b.hist[b.hi] = b.x; b.hist[b.hi + 1] = b.y; b.hi = (b.hi + 2) % 64;
      } else {
        const f = Math.max(0, 1 - 1.6 * dt);
        b.vx = b.vx * f + gx * dt; b.vy = b.vy * f + gy * dt;
      }
    }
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
    if (this.t >= MAX_T) this.done = true;
  }

  // how good the brains are, checked against the truth (only for the stats, never fed back)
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
        if (best < 1.0) { this.stats.errSq += best * best; this.stats.errN++; if (this.trackE.length < 6000) this.trackE.push(best); }
      }
      // check its 1 s guesses for every ball it has seen in the last 0.3 s (not just the one it chases,
      // which would mostly be the ones it failed to catch)
      if (this.predict && this.tick % 60 === 0) {
        let k = 0;
        for (const tr of br.tracks) {
          if (!tr.conf || now - tr.lastSeen > 0.3 || k >= 6) continue;
          const p = br.peek(tr, now);
          let who = null, bd = 0.6;
          for (const r of reds) { const d = Math.hypot(r.x - p.x, r.y - p.y); if (d < bd) { bd = d; who = r; } }
          if (!who) continue;
          const roll = br.rollout(tr, now, 1);
          this.preds.push({ at: now + 1, x: roll[roll.length - 2], y: roll[roll.length - 1], who });
          k++;
        }
      }
    }
    if (this.preds.length) {
      const keep = [];
      for (const q of this.preds) {
        if (q.at > now) { keep.push(q); continue; }
        if (q.who.kind === 'red') { const e = Math.hypot(q.who.x - q.x, q.who.y - q.y); this.stats.predSq += e * e; this.stats.predN++; this.predE.push(e); }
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
    const med = (a) => { if (!a.length) return 0; const b = a.slice().sort((p, q) => p - q); return b[b.length >> 1]; };
    return {
      trackMed: med(this.trackE),
      predMed: med(this.predE),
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

export function runRound(o, limit = MAX_T) {
  const s = new Sim(o);
  const n = Math.round(limit / DT);
  for (let i = 0; i < n && !s.done; i++) s.step();
  return s.summary();
}
