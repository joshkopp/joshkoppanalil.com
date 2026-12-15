/* Room Mapper signal processing.
   Makes the chirp, turns a recording of it into the room's impulse response, finds the echoes,
   and measures how fast the room fades (RT60, Schroeder backward integration + Lundeby noise handling).
   Works as a normal script (window.RoomDSP), as a Web Worker (postMessage a recording), or in Node. */
(function (root) {
'use strict';

const SPEED = 343;                         // speed of sound in m/s, about 20 °C
const BANDS = [250, 500, 1000, 2000, 4000];
const SQ2 = Math.SQRT2;

/* the measurement plan: quiet lead-in, the chirp, then time for the room to ring out */
function plan(fs) {
  return { pre: 0.5, tail: 2.6, chirp: chirpParams(fs) };
}
function chirpParams(fs) {
  return { f1: 60, f2: Math.min(18000, 0.45 * fs), T: 3, fadeIn: 0.05, fadeOut: 0.02, amp: 0.8 };
}

/* exponential sine sweep (Farina): spends equal time per octave, and any speaker distortion
   lands *before* the main spike after deconvolution, so it can't fake an echo */
function makeChirp(fs, p) {
  p = p || chirpParams(fs);
  const n = Math.round(p.T * fs), L = p.T / Math.log(p.f2 / p.f1), w = 2 * Math.PI * p.f1 * L;
  const fi = Math.max(1, Math.round(p.fadeIn * fs)), fo = Math.max(1, Math.round(p.fadeOut * fs));
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    let v = Math.sin(w * (Math.exp(t / L) - 1));
    if (i < fi) v *= 0.5 - 0.5 * Math.cos(Math.PI * i / fi);
    if (i > n - fo) v *= 0.5 - 0.5 * Math.cos(Math.PI * (n - i) / fo);
    x[i] = v * p.amp;
  }
  return x;
}

/* ---------- FFT (iterative radix-2, cached tables) ---------- */
const TABLES = new Map();
function tables(n) {
  let t = TABLES.get(n);
  if (t) return t;
  const h = n >> 1, cos = new Float64Array(h), sin = new Float64Array(h), rev = new Uint32Array(n), bits = Math.round(Math.log2(n));
  for (let i = 0; i < h; i++) { const a = -2 * Math.PI * i / n; cos[i] = Math.cos(a); sin[i] = Math.sin(a); }
  for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  t = { cos, sin, rev };
  if (TABLES.size > 4) TABLES.clear();
  TABLES.set(n, t);
  return t;
}
function fft(re, im, inverse) {
  const n = re.length, T = tables(n), cos = T.cos, sin = T.sin, rev = T.rev, sg = inverse ? -1 : 1;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, wr = cos[k], wi = sg * sin[k];
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
function nextPow2(n) { let p = 1; while (p < n) p <<= 1; return p; }

/* zero-phase filter shapes (Butterworth magnitudes) */
const hp = (f, fc, n) => f <= 0 ? 0 : 1 / Math.sqrt(1 + Math.pow(fc / f, 2 * n));
const lp = (f, fc, n) => 1 / Math.sqrt(1 + Math.pow(f / fc, 2 * n));
function bp(f, lo, hi, n) {
  if (f <= 0) return 0;
  const fc = Math.sqrt(lo * hi), q = fc / (hi - lo), x = q * (f / fc - fc / f);
  return 1 / Math.sqrt(1 + Math.pow(x * x, n));
}
const octave = fc => f => bp(f, fc / SQ2, fc * SQ2, 3);

/* filter a spectrum and come back to time. analytic=true returns the Hilbert envelope instead */
function shaped(Sre, Sim, fs, gain, analytic) {
  const M = Sre.length, h = M >> 1, df = fs / M, re = new Float64Array(M), im = new Float64Array(M);
  for (let k = 0; k <= h; k++) {
    const g = gain(k * df);
    if (!g) continue;
    if (analytic) {
      const a = (k === 0 || k === h) ? g : 2 * g;
      re[k] = Sre[k] * a; im[k] = Sim[k] * a;
    } else {
      re[k] = Sre[k] * g; im[k] = Sim[k] * g;
      if (k > 0 && k < h) { re[M - k] = re[k]; im[M - k] = -im[k]; }
    }
  }
  fft(re, im, true);
  if (!analytic) return re;
  for (let i = 0; i < M; i++) re[i] = Math.hypot(re[i], im[i]);
  return re;
}

/* ---------- small stats helpers ---------- */
function linreg(xs, ys) {
  const n = xs.length;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { slope, icpt: my - slope * mx, r2: sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : 0 };
}
function blockAvg(e, n, w) {
  const nb = Math.floor(n / w), out = new Float64Array(nb);
  for (let b = 0; b < nb; b++) { let s = 0; const o = b * w; for (let i = 0; i < w; i++) s += e[o + i]; out[b] = s / w; }
  return out;
}
function meanRange(e, a, b) { let s = 0; for (let i = a; i < b; i++) s += e[i]; return s / Math.max(1, b - a); }
function argmax(a, from, to) { let m = -Infinity, k = from; for (let i = from; i < to; i++) if (a[i] > m) { m = a[i]; k = i; } return k; }

/* ---------- reverb time ---------- */
/* Lundeby et al. (1995): find where the decay sinks into the background noise, iterating
   the noise estimate and the decay line, and how much energy the cut-off tail would have had */
function lundeby(e, n, fs) {
  if (n < 0.08 * fs) return null;
  let w = Math.max(1, Math.round(0.01 * fs));
  let env = blockAvg(e, n, w);
  const ref = env[argmax(env, 0, env.length)];
  if (!(ref > 0)) return null;
  const db = v => 10 * Math.log10(v / ref + 1e-30);
  let noiseDb = db(meanRange(e, Math.floor(n * 0.9), n));
  if (noiseDb > -15) return null;                       // the chirp never got clear of the noise
  const fitDown = stop => {
    // from the loudest block down to where the level drops below `stop` and stays there (a gap after the
    // first spike shouldn't end the fit)
    const pk = argmax(env, 0, env.length), xs = [], ys = [];
    let end = env.length;
    for (let b = pk + 1; b < env.length; b++) {
      if (db(env[b]) < stop && (b + 1 >= env.length || db(env[b + 1]) < stop) && (b + 2 >= env.length || db(env[b + 2]) < stop)) { end = b; break; }
    }
    for (let b = pk; b < end; b++) { xs.push((b + 0.5) * w / fs); ys.push(db(env[b])); }
    if (xs.length < 3) return null;
    const r = linreg(xs, ys);
    return r.slope < 0 ? r : null;
  };
  let reg = fitDown(noiseDb + 10);
  if (!reg) return null;
  let cross = (noiseDb - reg.icpt) / reg.slope;
  for (let it = 0; it < 6; it++) {
    const dt = 10 / (5 * Math.abs(reg.slope));        // about 5 blocks per 10 dB of decay
    w = Math.max(Math.round(0.002 * fs), Math.min(Math.round(0.1 * fs), Math.round(dt * fs)));
    env = blockAvg(e, n, w);
    let ns = Math.round((cross + 7.5 / Math.abs(reg.slope)) * fs);
    ns = Math.max(0, Math.min(ns, Math.floor(n * 0.9)));  // noise from 5–10 dB past the crossing, at least the last 10 %
    noiseDb = db(meanRange(e, ns, n));
    const r2 = fitDown(noiseDb + 7.5);
    if (!r2) break;
    const c2 = (noiseDb - r2.icpt) / r2.slope;
    const done = Math.abs(c2 - cross) < 0.002;
    reg = r2; cross = c2;
    if (done) break;
  }
  if (!(cross > 0) || !(reg.slope < 0)) return null;
  cross = Math.min(cross, n / fs);
  const k = Math.abs(reg.slope) * Math.LN10 / 10;
  const level = ref * Math.pow(10, (reg.icpt + reg.slope * cross) / 10);
  return { cross, crossIdx: Math.round(cross * fs), noiseDb, slope: reg.slope, icpt: reg.icpt, C: level * fs / k, ref };
}

/* Schroeder backward integration, then straight-line fits over -5..-15 / -25 / -35 dB */
function decay(e, n, fs, withPlot) {
  const L = lundeby(e, n, fs);
  if (!L) return null;
  const m = Math.max(2, Math.min(n, L.crossIdx));
  const S = new Float64Array(m + 1);
  for (let i = m - 1; i >= 0; i--) S[i] = S[i + 1] + e[i];
  const tot = S[0] + L.C, step = Math.max(1, Math.round(0.001 * fs));
  const ts = [], ds = [];
  for (let i = 0; i < m; i += step) { ts.push(i / fs); ds.push(10 * Math.log10((S[i] + L.C) / tot)); }
  const fit = (a, b) => {
    const xs = [], ys = [];
    let reached = false;
    for (let j = 0; j < ds.length; j++) {
      if (ds[j] <= b) { reached = true; break; }
      if (ds[j] <= a) { xs.push(ts[j]); ys.push(ds[j]); }
    }
    if (!reached || xs.length < 5) return null;
    const r = linreg(xs, ys);
    if (!(r.slope < 0)) return null;
    return { rt: -60 / r.slope, r2: r.r2, slope: r.slope, icpt: r.icpt, t0: xs[0], t1: xs[xs.length - 1] };
  };
  const dr = -L.noiseDb;
  const t30 = dr >= 45 ? fit(-5, -35) : null, t20 = dr >= 35 ? fit(-5, -25) : null, t10 = dr >= 25 ? fit(-5, -15) : null;
  let use = null, method = '';
  if (t30 && t30.r2 >= 0.95) { use = t30; method = 'T30'; }
  else if (t20 && t20.r2 >= 0.95) { use = t20; method = 'T20'; }
  else if (t10 && t10.r2 >= 0.9) { use = t10; method = 'T10'; }
  const out = { rt: use ? use.rt : null, method, dr, t30: t30 && t30.rt, t20: t20 && t20.rt, t10: t10 && t10.rt, r2: use ? use.r2 : 0, cross: L.cross, fit: use };
  if (withPlot) {
    // what the chart draws: the energy in 5 ms steps, the smooth Schroeder curve and the fitted line
    const bw = Math.max(1, Math.round(0.005 * fs)), show = Math.min(n, Math.round(Math.max(L.cross * 1.15, (use ? use.rt : 0) * 1.05, 0.25) * fs));
    const nb = Math.floor(show / bw), t = new Float32Array(nb), en = new Float32Array(nb), ed = new Float32Array(nb);
    for (let b = 0; b < nb; b++) {
      let s = 0;
      for (let i = 0; i < bw; i++) s += e[b * bw + i];
      t[b] = (b + 0.5) * bw / fs;
      en[b] = 10 * Math.log10(s / bw / L.ref + 1e-30);
      const i = Math.min(m, b * bw);
      ed[b] = i < m ? 10 * Math.log10((S[i] + L.C) / tot) : NaN;
    }
    out.plot = { t, energy: en, edc: ed, noise: L.noiseDb };
  }
  return out;
}

/* ---------- echoes ---------- */
/* An echo is a spike that stands well clear of the sound around it. Measured against the *median* power
   of the surrounding ±4 ms, so a few neighbouring echoes don't hide each other but the dense, noisy
   reverb (whose envelope is Rayleigh-like: a +11 dB fluke is ~1 in 10⁵ samples) doesn't pass. */
function findEchoes(env, d, n, fs) {
  const ref = env[d] || 1e-12, E = new Float64Array(n), P = new Float64Array(n);
  for (let i = 0; i < n; i++) { E[i] = 20 * Math.log10(env[i] / ref + 1e-12); P[i] = env[i] * env[i]; }
  // background level of the envelope, from the last part of the window
  let s = 0; const a0 = Math.floor(n * 0.85);
  for (let i = a0; i < n; i++) s += P[i];
  const floor = 10 * Math.log10(s / Math.max(1, n - a0) / (ref * ref) + 1e-30);
  const a = d + Math.round(0.00175 * fs), b = Math.min(n - 2, d + Math.round(0.07 * fs));
  const nb = Math.max(1, Math.round(0.0004 * fs)), pw = Math.round(0.004 * fs), skirt = d + Math.round(0.001 * fs), cand = [];
  const win = new Float64Array(2 * pw + 1);
  for (let i = a; i <= b; i++) {
    const v = E[i];
    if (v < -45 || v < floor + 10) continue;
    let top = true;
    for (let j = Math.max(0, i - nb); j <= Math.min(n - 1, i + nb); j++) if (E[j] > v) { top = false; break; }
    if (!top) continue;
    let k = 0;
    for (let j = Math.max(skirt, i - pw); j <= Math.min(n - 1, i + pw); j++) if (Math.abs(j - i) > nb) win[k++] = P[j];
    if (k < 8) continue;
    const w = win.subarray(0, k).sort(), med = w[k >> 1];
    const prom = 10 * Math.log10(P[i] / (med || 1e-30));
    if (prom >= 11) cand.push({ i, db: v, prom });
  }
  cand.sort((p, q) => q.db - p.db);
  const keep = [], gap = Math.round(0.0007 * fs);
  for (const c of cand) {
    if (keep.length >= 8) break;
    if (keep.every(k => Math.abs(k.i - c.i) > gap)) keep.push(c);
  }
  keep.sort((p, q) => p.i - q.i);
  return {
    floor,
    list: keep.map(k => ({ ms: (k.i - d) / fs * 1000, m: SPEED * (k.i - d) / fs / 2, db: k.db, prom: k.prom }))
  };
}

/* ---------- the whole pipeline ---------- */
function analyze(rec, fs, opt) {
  opt = opt || {};
  const P = opt.chirp || chirpParams(fs), chirp = makeChirp(fs, P), maxIR = opt.maxIR || 2.5, c = chirp.length;
  let clip = 0, peakIn = 0;
  for (let i = 0; i < rec.length; i++) { const v = Math.abs(rec[i]); if (v > peakIn) peakIn = v; if (v > 0.985) clip++; }
  const quality = { clip: clip / Math.max(1, rec.length), peakIn };
  if (rec.length < c + 0.4 * fs) return { ok: false, reason: 'short', quality };
  if (peakIn < 1e-6) return { ok: false, reason: 'silent', quality };

  // 1. one FFT for both real signals (recording in re, chirp in im), then H = R·X* / (|X|² + ε)
  const N = nextPow2(rec.length + c), half = N >> 1, df = fs / N;
  const re = new Float64Array(N), im = new Float64Array(N);
  re.set(rec); im.set(chirp);
  fft(re, im, false);
  const lo = 0.8 * P.f1, hi = P.f2, base = f => hp(f, 120, 4) * lp(f, 0.92 * P.f2, 8);
  let xmax = 0;
  for (let k = 1; k < half; k++) {
    const f = k * df; if (f < lo || f > hi) continue;
    const nk = N - k, xr = (im[k] + im[nk]) / 2, xi = (re[nk] - re[k]) / 2, p = xr * xr + xi * xi;
    if (p > xmax) xmax = p;
  }
  const eps = xmax * 1e-4, Hr = new Float64Array(N), Hi = new Float64Array(N);
  for (let k = 1; k < half; k++) {
    const f = k * df; if (f < lo || f > hi) continue;
    const nk = N - k;
    const rr = (re[k] + re[nk]) / 2, ri = (im[k] - im[nk]) / 2;   // recording spectrum
    const xr = (im[k] + im[nk]) / 2, xi = (re[nk] - re[k]) / 2;   // chirp spectrum
    const g = base(f) / (xr * xr + xi * xi + eps);
    const hr = (rr * xr + ri * xi) * g, hv = (ri * xr - rr * xi) * g;
    Hr[k] = hr; Hi[k] = hv; Hr[nk] = hr; Hi[nk] = -hv;
  }
  fft(Hr, Hi, true);                                     // Hr is now the room's impulse response

  // 2. the direct sound is the big spike; keep the window where the whole chirp's answer was recorded
  const validEnd = rec.length - c;
  let p = 0, pk = 0;
  for (let i = 0; i < validEnd; i++) { const v = Math.abs(Hr[i]); if (v > pk) { pk = v; p = i; } }
  const s0 = Math.max(0, p - Math.round(0.02 * fs)), end = Math.min(validEnd, p + Math.round(maxIR * fs)), Lc = end - s0;
  if (Lc < 0.15 * fs) return { ok: false, reason: 'short', quality };
  const M = nextPow2(Lc + Math.round(0.1 * fs)), cr = new Float64Array(M), ci = new Float64Array(M);
  for (let i = 0; i < Lc; i++) cr[i] = Hr[s0 + i];
  const irRaw = cr.slice(0, Lc);
  fft(cr, ci, false);

  // 3. echoes, from the sharp high-frequency envelope
  const env = shaped(cr, ci, fs, f => hp(f, 1000, 4) * lp(f, 0.92 * P.f2, 8), true);
  for (let i = 0, k = Math.max(1, Math.round(0.00012 * fs)), acc = 0, q = []; i < Lc; i++) { // light smoothing
    q.push(env[i]); acc += env[i]; if (q.length > k) acc -= q.shift(); env[i] = acc / q.length;
  }
  let g = argmax(env, Math.max(0, p - s0 - Math.round(0.002 * fs)), Math.min(Lc, p - s0 + Math.round(0.002 * fs)));
  let d = g;                                             // earliest spike within 6 dB of the loudest = direct sound
  for (let i = Math.max(1, g - Math.round(0.002 * fs)); i < g; i++) {
    if (env[i] >= 0.5 * env[g] && env[i] >= env[i - 1] && env[i] >= env[i + 1]) { d = i; break; }
  }
  const ech = findEchoes(env, d, Lc, fs);

  // 4. reverb time: broadband, the mid band (500 Hz–1 kHz, the headline number) and each octave.
  //    The direct sound (speaker straight into a mic a few cm away) is gated out first: it is far louder
  //    than the room and would swamp the start of the decay, so what's left is the room's own fade.
  const g0 = d - Math.round(0.0005 * fs), g1 = d + Math.round(0.002 * fs), tp = Math.max(1, Math.round(0.0003 * fs));
  const gr = new Float64Array(M), gi = new Float64Array(M);
  for (let i = 0; i < Lc; i++) {
    let k = 1;
    if (i >= g0 - tp && i < g0) k = 0.5 + 0.5 * Math.cos(Math.PI * (i - (g0 - tp)) / tp);
    else if (i >= g0 && i <= g1) k = 0;
    else if (i > g1 && i <= g1 + tp) k = 0.5 - 0.5 * Math.cos(Math.PI * (i - g1) / tp);
    gr[i] = irRaw[i] * k;
  }
  const energyFrom = h => { const n = Lc - g1, e = new Float64Array(n); for (let i = 0; i < n; i++) e[i] = h[g1 + i] * h[g1 + i]; return e; };
  const be = energyFrom(gr), bb = decay(be, be.length, fs, false);
  if (!bb || bb.dr < 20) return { ok: false, reason: 'quiet', quality: Object.assign(quality, { dr: bb ? bb.dr : 0 }) };
  quality.dr = bb.dr;
  fft(gr, gi, false);

  const me = energyFrom(shaped(gr, gi, fs, f => bp(f, 500 / SQ2, 1000 * SQ2, 3), false)), mid = decay(me, me.length, fs, true);
  const bands = BANDS.filter(fc => fc * SQ2 < 0.92 * P.f2).map(fc => {
    const e = energyFrom(shaped(gr, gi, fs, octave(fc), false)), r = decay(e, e.length, fs, false);
    return { fc, rt: r ? r.rt : null, method: r ? r.method : '', dr: r ? r.dr : 0 };
  });

  // 5. the chart of the first ~85 ms (envelope in dB, max-pooled so spikes survive) and a playable copy of the room
  const from = Math.max(0, d - Math.round(0.003 * fs)), to = Math.min(Lc, d + Math.round(0.085 * fs)), bins = 900;
  const per = (to - from) / bins, irDb = new Float32Array(bins), ref = env[d];
  for (let b = 0; b < bins; b++) {
    let m = 0;
    for (let i = Math.floor(from + b * per); i < Math.floor(from + (b + 1) * per); i++) if (env[i] > m) m = env[i];
    irDb[b] = 20 * Math.log10(m / ref + 1e-9);
  }
  const stopAt = Math.min(Lc, d + Math.round(Math.min(maxIR, (bb.cross || 1) + 0.05) * fs)), a0 = Math.max(0, d - Math.round(0.001 * fs));
  const play = new Float32Array(Math.max(1, stopAt - a0)), fade = Math.min(play.length, Math.round(0.08 * fs));
  let pm = 0;
  for (let i = 0; i < play.length; i++) { play[i] = irRaw[a0 + i]; pm = Math.max(pm, Math.abs(play[i])); }
  for (let i = 0; i < play.length; i++) {
    let v = play[i] / (pm || 1);
    const r = play.length - i;
    if (r < fade) v *= 0.5 - 0.5 * Math.cos(Math.PI * r / fade);
    play[i] = v;
  }

  return {
    ok: true, fs,
    quality,
    rt: { mid: mid ? mid.rt : null, midMethod: mid ? mid.method : '', midDr: mid ? mid.dr : 0, broad: bb.rt, bands },
    echoes: ech.list,
    plots: {
      ir: { db: irDb, t0: (from - d) / fs * 1000, t1: (to - d) / fs * 1000 },
      decay: mid && mid.plot ? Object.assign(mid.plot, { fit: mid.fit, rt: mid.rt, method: mid.method }) : null
    },
    play,
    latency: opt.chirpAt != null ? (s0 + d - opt.chirpAt) / fs : null
  };
}

/* ---------- turning numbers into a room ---------- */
/* Sabine: RT60 = 0.161·V / (S·ᾱ). For ordinary box-shaped rooms S ≈ 6.5·V^(2/3), so V = (RT·6.5·ᾱ / 0.161)³.
   ᾱ (average absorption) is the unknown, so the user says what the room is like. Calibrated on typical rooms:
   furnished bedroom ~40 m³ at 0.35 s, classroom ~200 m³ at 0.7 s, tiled bathroom ~12 m³ at 1 s. */
const MATERIALS = {
  furnished: { a: 0.22, lo: 0.18, hi: 0.27 },
  bare: { a: 0.13, lo: 0.10, hi: 0.17 },
  hard: { a: 0.06, lo: 0.04, hi: 0.09 }
};
function volumeFromRT(rt, a) { const s = rt * 6.5 * a / 0.161; return s * s * s; }
function roomBox(V) {
  const h = Math.min(12, Math.max(2.4, 0.62 * Math.cbrt(V))), area = V / h, w = Math.sqrt(area / 1.25);
  return { w, l: 1.25 * w, h, area };
}
function estimateSize(rt, kind) {
  const m = MATERIALS[kind] || MATERIALS.furnished, v = volumeFromRT(rt, m.a);
  return { v, lo: volumeFromRT(rt, m.lo), hi: volumeFromRT(rt, m.hi), box: roomBox(v) };
}

const API = { SPEED, BANDS, MATERIALS, plan, chirpParams, makeChirp, analyze, volumeFromRT, roomBox, estimateSize, fft, nextPow2, bp, hp, lp, octave, lundeby, decay };

if (typeof module !== 'undefined' && module.exports) module.exports = API;
else root.RoomDSP = API;

/* as a worker: postMessage({rec, fs, opt}) → result, with the big arrays transferred back */
if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
  root.onmessage = ev => {
    let r;
    try { r = analyze(ev.data.rec, ev.data.fs, ev.data.opt); }
    catch (err) { r = { ok: false, reason: 'error', message: String(err && err.message || err) }; }
    const tr = [];
    if (r.ok) {
      tr.push(r.play.buffer, r.plots.ir.db.buffer);
      if (r.plots.decay) tr.push(r.plots.decay.t.buffer, r.plots.decay.energy.buffer, r.plots.decay.edc.buffer);
    }
    root.postMessage(r, tr);
  };
}
})(typeof self !== 'undefined' ? self : this);
