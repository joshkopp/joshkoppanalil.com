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
function smooth(a, n, h) {   // centred moving average over ±h samples, in place
  const src = a.slice(0, n);
  let acc = 0, lo = 0, hi = -1;
  for (let i = 0; i < n; i++) {
    const L = Math.max(0, i - h), R = Math.min(n - 1, i + h);
    while (hi < R) acc += src[++hi];
    while (lo < L) acc -= src[lo++];
    a[i] = acc / (hi - lo + 1);
  }
}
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
/* 1. one FFT for the recording and the chirp together (two real signals packed into one complex FFT) */
function spectra(rec, fs, P) {
  const chirp = makeChirp(fs, P), c = chirp.length, N = nextPow2(rec.length + c), half = N >> 1, df = fs / N;
  const re = new Float64Array(N), im = new Float64Array(N);
  re.set(rec); im.set(chirp);
  fft(re, im, false);
  const Rr = new Float64Array(half + 1), Ri = new Float64Array(half + 1), Xr = new Float64Array(half + 1), Xi = new Float64Array(half + 1);
  const lo = 0.8 * P.f1, hi = P.f2;
  let xmax = 0;
  for (let k = 0; k <= half; k++) {
    const nk = (N - k) % N;
    Rr[k] = (re[k] + re[nk]) / 2; Ri[k] = (im[k] - im[nk]) / 2;      // recording
    Xr[k] = (im[k] + im[nk]) / 2; Xi[k] = (re[nk] - re[k]) / 2;      // chirp
    const f = k * df;
    if (f >= lo && f <= hi) { const q = Xr[k] * Xr[k] + Xi[k] * Xi[k]; if (q > xmax) xmax = q; }
  }
  return { N, c, fs, P, Rr, Ri, Xr, Xi, eps: xmax * 1e-4, validEnd: rec.length - c };
}

/* 2. H = R·X* / (|X|² + ε), band-limited. The 'down' sweep is the up sweep played backwards, so its spectrum
      is the up sweep's conjugated and delayed by its length: no second FFT needed */
function deconv(S, dir) {
  const { N, c, fs, P } = S, half = N >> 1, df = fs / N, Hr = new Float64Array(N), Hi = new Float64Array(N);
  const lo = 0.8 * P.f1, hi = P.f2, base = f => hp(f, 120, 4) * lp(f, 0.92 * P.f2, 8);
  for (let k = 1; k < half; k++) {
    const f = k * df; if (f < lo || f > hi) continue;
    let xr = S.Xr[k], xi = S.Xi[k];
    if (dir === 'down') {
      const a = -2 * Math.PI * ((k * (c - 1)) % N) / N, ca = Math.cos(a), sa = Math.sin(a), yi = -xi;
      const nr = xr * ca - yi * sa;
      xi = xr * sa + yi * ca; xr = nr;
    }
    const rr = S.Rr[k], ri = S.Ri[k], g = base(f) / (xr * xr + xi * xi + S.eps);
    const h1 = (rr * xr + ri * xi) * g, h2 = (ri * xr - rr * xi) * g;
    Hr[k] = h1; Hi[k] = h2; Hr[N - k] = h1; Hi[N - k] = -h2;
  }
  fft(Hr, Hi, true);
  return Hr;
}

function inputQuality(rec) {
  let clip = 0, peakIn = 0;
  for (let i = 0; i < rec.length; i++) { const v = Math.abs(rec[i]); if (v > peakIn) peakIn = v; if (v > 0.985) clip++; }
  return { clip: clip / Math.max(1, rec.length), peakIn };
}
// sub-sample peak position (parabola through the log of three samples)
function refine(a, i) {
  const l = Math.log(a[i - 1] + 1e-30), c = Math.log(a[i] + 1e-30), r = Math.log(a[i + 1] + 1e-30), den = l - 2 * c + r;
  return den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)) : 0;
}
// how far the direct spike rises above the IR just before it (where only noise lives)
function peakToNoise(h, p, pk, fs) {
  const a = Math.max(0, p - Math.round(0.3 * fs)), b = Math.max(a + 1, p - Math.round(0.05 * fs));
  let s = 0; for (let i = a; i < b; i++) s += h[i] * h[i];
  return 20 * Math.log10(pk / Math.sqrt(s / (b - a) + 1e-30) + 1e-30);
}

/* 3. everything that comes out of one impulse response: echoes, reverb, charts */
function irAnalysis(Hr, S, quality, opt) {
  const { fs, P, validEnd } = S, maxIR = opt.maxIR || 2.5;
  // the direct sound is the big spike (near opt.around if given); keep the window where the whole chirp's answer was recorded
  let p = 0, pk = 0;
  const lo0 = opt.around != null ? Math.max(0, opt.around - Math.round(0.01 * fs)) : 0, hi0 = opt.around != null ? Math.min(validEnd, opt.around + Math.round(0.01 * fs)) : validEnd;
  for (let i = lo0; i < hi0; i++) { const v = Math.abs(Hr[i]); if (v > pk) { pk = v; p = i; } }
  const pnr = peakToNoise(Hr, p, pk, fs);
  quality.pnr = pnr;
  const s0 = Math.max(0, p - Math.round(0.02 * fs)), end = Math.min(validEnd, p + Math.round(maxIR * fs)), Lc = end - s0;
  if (Lc < 0.15 * fs) return { ok: false, reason: 'short', quality };
  const M = nextPow2(Lc + Math.round(0.1 * fs)), cr = new Float64Array(M), ci = new Float64Array(M);
  for (let i = 0; i < Lc; i++) cr[i] = Hr[s0 + i];
  const irRaw = cr.slice(0, Lc);
  fft(cr, ci, false);

  // echoes, from the sharp high-frequency envelope
  const env = shaped(cr, ci, fs, f => hp(f, 1000, 4) * lp(f, 0.92 * P.f2, 8), true);
  smooth(env, Lc, Math.max(1, Math.round(0.00006 * fs)));   // light, centred smoothing (no time shift)
  const g = argmax(env, Math.max(0, p - s0 - Math.round(0.002 * fs)), Math.min(Lc, p - s0 + Math.round(0.002 * fs)));
  let d = g;                                             // earliest spike within 6 dB of the loudest = direct sound
  for (let i = Math.max(1, g - Math.round(0.002 * fs)); i < g; i++) {
    if (env[i] >= 0.5 * env[g] && env[i] >= env[i - 1] && env[i] >= env[i + 1]) { d = i; break; }
  }
  const ech = findEchoes(env, d, Lc, fs);
  const at = s0 + d + (d > 0 && d < Lc - 1 ? refine(env, d) : 0);
  if (opt.echoesOnly) {
    if (pnr < 25) return { ok: false, reason: 'quiet', quality };
    return { ok: true, fs, quality, echoes: ech.list, _env: env, _d: d, _Lc: Lc, _at: at, _pk: env[d] };
  }

  // reverb time: broadband, the mid band (500 Hz–1 kHz, the headline number) and each octave.
  // The direct sound (speaker straight into a mic a few cm away) is gated out first: it is far louder
  // than the room and would swamp the start of the decay, so what's left is the room's own fade.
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

  // the chart of the first ~85 ms (envelope in dB, max-pooled so spikes survive) and a playable copy of the room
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
    latency: opt.chirpAt != null ? (s0 + d - opt.chirpAt) / fs : null,
    _env: env, _d: d, _Lc: Lc, _at: at, _pk: env[d]
  };
}

/* one phone: play the up sweep, analyse the room */
function analyze(rec, fs, opt) {
  opt = opt || {};
  const P = opt.chirp || chirpParams(fs), quality = inputQuality(rec), c = Math.round(P.T * fs);
  if (rec.length < c + 0.4 * fs) return { ok: false, reason: 'short', quality };
  if (quality.peakIn < 1e-6) return { ok: false, reason: 'silent', quality };
  const S = spectra(rec, fs, P), r = irAnalysis(deconv(S, 'up'), S, quality, opt);
  if (r.ok) { delete r._env; delete r._d; delete r._Lc; delete r._at; delete r._pk; }
  return r;
}

/* the other phone's chirp in this recording: exactly when it arrived (sub-sample), plus the echoes it made on the
   way (that path bounces off every wall and lands halfway between the two phones' own distances) */
function otherArrival(H, S, around) {
  const { fs, P, validEnd } = S;
  let p = around, pk = 0;
  for (let i = Math.max(0, around - Math.round(0.01 * fs)); i < Math.min(validEnd, around + Math.round(0.01 * fs)); i++) { const v = Math.abs(H[i]); if (v > pk) { pk = v; p = i; } }
  const pnr = peakToNoise(H, p, pk, fs);
  const s0 = Math.max(0, p - Math.round(0.01 * fs)), n = Math.min(H.length, p + Math.round(0.1 * fs)) - s0;
  const M = nextPow2(n * 2), re = new Float64Array(M), im = new Float64Array(M);
  for (let i = 0; i < n; i++) re[i] = H[s0 + i];
  fft(re, im, false);
  const env = shaped(re, im, fs, f => hp(f, 1000, 4) * lp(f, 0.92 * P.f2, 8), true);
  const g = argmax(env, Math.max(1, p - s0 - Math.round(0.002 * fs)), Math.min(n - 1, p - s0 + Math.round(0.002 * fs)));
  let d = g;
  for (let i = Math.max(1, g - Math.round(0.002 * fs)); i < g; i++) {
    if (env[i] >= 0.5 * env[g] && env[i] >= env[i - 1] && env[i] >= env[i + 1]) { d = i; break; }
  }
  return { at: s0 + d + refine(env, d), pk: env[d], pnr, env: envDb(env, d, n, fs) };
}
// dB envelope from 1 ms before the direct sound to 85 ms after, relative to the direct sound: what the phones share
function envDb(env, d, n, fs) {
  const i0 = Math.round(0.001 * fs), len = i0 + Math.round(0.085 * fs), db = new Float32Array(len), ref = env[d] || 1e-12;
  for (let i = 0; i < len; i++) { const j = d - i0 + i; db[i] = j >= 0 && j < n ? 20 * Math.log10(env[j] / ref + 1e-9) : -120; }
  return { db, i0 };
}

/* two phones: both play the same up sweep, phone A first and phone B about 3.6 s later. Each phone's recording holds
   both: its own chirp (its echoes; phone A also measures the reverb) and the other phone's (exact arrival + echoes). */
function analyzeTwo(rec, fs, role, opt) {
  opt = opt || {};
  const P = opt.chirp || chirpParams(fs), quality = inputQuality(rec), c = Math.round(P.T * fs);
  if (rec.length < c + 0.4 * fs) return { ok: false, reason: 'short', quality };
  if (quality.peakIn < 1e-6) return { ok: false, reason: 'silent', quality };
  const S = spectra(rec, fs, P), H = deconv(S, 'up'), ve = S.validEnd, far = Math.round(1.5 * fs);
  // the two arrivals: the loudest spike, and the loudest one well away from it. A always chirps first.
  let p1 = 0, k1 = 0;
  for (let i = 0; i < ve; i++) { const v = Math.abs(H[i]); if (v > k1) { k1 = v; p1 = i; } }
  let p2 = -1, k2 = 0;
  for (let i = 0; i < ve; i++) { if (Math.abs(i - p1) <= far) continue; const v = Math.abs(H[i]); if (v > k2) { k2 = v; p2 = i; } }
  const heard = p2 >= 0 && peakToNoise(H, p2, k2, fs) >= 20;
  let own, oth;
  if (heard) { const first = Math.min(p1, p2), second = Math.max(p1, p2); own = role === 'A' ? first : second; oth = role === 'A' ? second : first; }
  else { own = p1; oth = -1; }
  // the window after this phone's own chirp has to end before the other chirp (and its distortion, ~0.6 s ahead of it) arrives
  const room = oth > own ? (oth - own) / fs - 0.7 : 2.0, maxIR = Math.max(0.3, Math.min(2.0, room));
  const r = irAnalysis(H, S, quality, Object.assign({}, opt, { around: own, maxIR, echoesOnly: role !== 'A' || maxIR < 0.8 }));
  if (!r.ok) return r;
  const o = heard ? otherArrival(H, S, oth) : null;
  r.two = {
    role, fs, tOwn: r._at / fs, tOth: o ? o.at / fs : null, othDb: o ? 20 * Math.log10(o.pk / r._pk + 1e-12) : null,
    echoes: r.echoes, env: envDb(r._env, r._d, r._Lc, fs), envX: o ? o.env : null
  };
  delete r._env; delete r._d; delete r._Lc; delete r._at; delete r._pk;
  return r;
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


/* ---------- two phones: from echoes to a floor plan ---------- */
const SELF = 0.035;   // a phone's own speaker-to-mic distance, roughly; it can't be measured from inside the phone

/* how far apart the two phones' bottom edges are. Each phone times both chirps on its own clock, so the clocks never
   need to agree (BeepBeep, Peng et al. 2007): gap = c/2 · [(A hears B − A hears A) − (B hears B − B hears A)] */
function phoneGap(a, b) {
  if (!a || !b || a.tOth == null || b.tOth == null) return null;
  return SPEED * ((a.tOth - a.tOwn) - (b.tOwn - b.tOth)) / 2 + SELF;
}

// the shared echo envelope (dB, one value per sample from 1 ms before the direct sound) looked up by distance
const eIdx = (E, m) => E.env.i0 + 2 * m / SPEED * E.fs;

/* The map. A flat surface at distance D from the middle of the stack, at angle θ to it, puts phone A's own echo at
   D − (L/2)·cosθ and phone B's at D + (L/2)·cosθ. After the quarter turn, cosθ becomes sinθ. So every possible wall
   (every direction and distance) predicts where four echoes must be: score each guess by how loud the four
   envelopes are at those spots, and keep the guesses where all four agree. (Like steering a microphone array.) */
const wrapPi = a => ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
function look(E, m, tol) {   // loudest point of an envelope within ±tol of distance m
  const db = E.env.db, a = Math.max(E.env.i0 + 1, Math.floor(eIdx(E, m - tol))), b = Math.min(db.length - 1, Math.ceil(eIdx(E, m + tol)));
  let v = -120;
  for (let i = a; i <= b; i++) if (db[i] > v) v = db[i];
  return v;
}
/* does a two- or three-bounce path off surfaces already found explain this echo? */
function corner(f, found) {
  const W = found.filter(x => x.kind === 'wall'), F = found.filter(x => x.kind === 'flat');
  const near = (D, ang) => Math.abs(D - f.D) < 0.05 + 0.015 * f.D && (ang == null || Math.abs(wrapPi(ang - f.ang)) < 0.22);
  if (f.kind === 'flat') {
    for (let i = 0; i < F.length; i++) for (let j = i; j < F.length; j++) if (near(F[i].D + F[j].D)) return 'floor-ceiling';
    return '';
  }
  for (const w of W) {
    for (const fl of F) if (near(Math.hypot(w.D, fl.D), w.ang)) return 'wall-floor';
    for (const v of W) {
      if (v === w) continue;
      const d = Math.abs(wrapPi(v.ang - w.ang));
      if (Math.abs(d - Math.PI / 2) < 0.35) {               // two walls at a corner
        const x = w.D * Math.cos(w.ang) + v.D * Math.cos(v.ang), y = w.D * Math.sin(w.ang) + v.D * Math.sin(v.ang), a = Math.atan2(y, x);
        if (near(Math.hypot(x, y), a)) return 'corner';
        for (const fl of F) if (near(Math.hypot(x, y, fl.D), a)) return 'corner';
      }
      if (Math.abs(d - Math.PI) < 0.35 && (near(w.D + v.D, w.ang) || near(w.D + v.D, v.ang))) return 'flutter';   // opposite walls
    }
  }
  return '';
}
function mapRoom(o1, o2, opt) {
  opt = opt || {};
  const L = (o1.L + o2.L) / 2, h = SELF / 2, tol = opt.tol || 0.008, need = opt.need != null ? opt.need : -44, thr = opt.thr != null ? opt.thr : -38;
  // working copies: an echo that has been explained by a surface is wiped so it can't prop up a second one
  const E = [o1.A, o1.B, o2.A, o2.B].map(e => ({ fs: e.fs, env: { i0: e.env.i0, db: Float32Array.from(e.env.db) } }));
  const spots = (D, c1, c2) => [D - L / 2 * c1 - h, D + L / 2 * c1 - h, D - L / 2 * c2 - h, D + L / 2 * c2 - h];
  const cons = opt.cons != null ? opt.cons : 0.5;
  const score = (D, c1, c2) => {
    const m = spots(D, c1, c2);
    let s = 0, lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 4; k++) { const v = look(E[k], m[k], tol); s += v; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return { s: s / 4 - cons * Math.max(0, hi - lo - 4), lo };   // a real surface sounds about the same in all four
  };
  const dMin = 0.35, dMax = opt.dMax || 2.6, dStep = 0.005, aStep = 2 * Math.PI / 180, nA = Math.round(2 * Math.PI / aStep), nD = Math.floor((dMax - dMin) / dStep);
  // 1. candidates: local peaks of the score over every direction × distance (walls), and over distance alone (ceiling/floor)
  const grid = new Float32Array(nA * nD);
  for (let ia = 0; ia < nA; ia++) {
    const a = ia * aStep, c1 = Math.cos(a), c2 = Math.sin(a);
    for (let id = 0; id < nD; id++) { const r = score(dMin + id * dStep, c1, c2); grid[ia * nD + id] = r.lo >= need ? r.s : -120; }
  }
  const cands = [];
  for (let ia = 0; ia < nA; ia++) for (let id = 0; id < nD; id++) {
    const v = grid[ia * nD + id];
    if (v < thr) continue;
    let top = true;
    for (let da = -4; da <= 4 && top; da++) for (let dd = -6; dd <= 6; dd++) {
      if (!da && !dd) continue;
      const jd = id + dd; if (jd < 0 || jd >= nD) continue;
      const w = grid[((ia + da + nA) % nA) * nD + jd];
      if (w > v || (w === v && (da < 0 || (da === 0 && dd < 0)))) { top = false; break; }
    }
    if (top) cands.push({ kind: 'wall', ang: ia * aStep, D: dMin + id * dStep });
  }
  const fl = [];
  for (let id = 0; id < nD; id++) { const r = score(dMin + id * dStep, 0, 0); fl.push(r.lo >= need ? r.s : -120); }
  for (let id = 0; id < nD; id++) {
    if (fl[id] < thr) continue;
    let top = true;
    for (let dd = -6; dd <= 6; dd++) { const j = id + dd; if (dd && j >= 0 && j < nD && (fl[j] > fl[id] || (fl[j] === fl[id] && dd < 0))) { top = false; break; } }
    if (top) cands.push({ kind: 'flat', ang: 0, D: dMin + id * dStep });
  }
  // 2. explain the echoes away, best first: accept a surface, wipe its four echoes, re-score the rest. Then any accepted
  //    surface that a corner of nearer ones predicts is a two-bounce echo, not a wall: ban it and redo, so the
  //    echoes it took go back to the real walls.
  const wipe = opt.wipe || 0.016, used = opt.used != null ? opt.used : 8, fresh = E.map(e => Float32Array.from(e.env.db));
  let found = [], bounces = 0;
  for (let round = 0; round < 4; round++) {
    E.forEach((e, k) => e.env.db.set(fresh[k]));
    cands.forEach(c => { c.done = false; });
    found = [];
    for (;;) {
      let best = null;
      for (const c of cands) {
        if (c.done || c.banned) continue;
        const c1 = c.kind === 'flat' ? 0 : Math.cos(c.ang), c2 = c.kind === 'flat' ? 0 : Math.sin(c.ang), r = score(c.D, c1, c2);
        if (r.lo >= need && r.s >= thr && (!best || r.s > best.s)) best = { c, s: r.s, c1, c2 };
      }
      if (!best) break;
      best.c.done = true;
      found.push({ kind: best.c.kind, ang: wrapPi(best.c.ang), D: best.c.D, s: best.s, cand: best.c });
      // turn its echoes down rather than erase them: two walls at the same distance can share one echo
      spots(best.c.D, best.c1, best.c2).forEach((m, k) => {
        const db = E[k].env.db, a = Math.max(0, Math.floor(eIdx(E[k], m - wipe))), b = Math.min(db.length - 1, Math.ceil(eIdx(E[k], m + wipe)));
        for (let i = a; i <= b; i++) db[i] -= used;
      });
    }
    let banned = 0;
    found.slice().sort((p, q) => p.D - q.D).forEach((f, i, arr) => { if (corner(f, arr.slice(0, i).filter(x => !x.cand.banned))) { f.cand.banned = true; banned++; } });
    bounces += banned;
    if (!banned) break;
  }
  found = found.filter(f => !f.cand.banned);
  // a corner bounce can stand in for a wall whose own echo was too faint: wall + floor (or ceiling) shows up √(D² + F²)
  // away in the wall's direction. If the original echoes support a wall at the nearer distance, that's the real one.
  E.forEach((e, k) => e.env.db.set(fresh[k]));
  const flatsF = opt.fix === false ? [] : found.filter(f => f.kind === 'flat'), fixSlack = opt.fixSlack != null ? opt.fixSlack : 1.5, fixNeed = opt.fixNeed != null ? opt.fixNeed : 0;
  found.forEach(w => {
    if (w.kind !== 'wall') return;
    let best = null;
    flatsF.forEach(f => {
      if (f.D >= w.D - 0.2) return;
      const d0 = Math.sqrt(w.D * w.D - f.D * f.D);
      for (let dd = -0.03; dd <= 0.03; dd += 0.005) for (let da = -0.1; da <= 0.1; da += 0.035) {
        const D = d0 + dd, a = w.ang + da;
        if (D < dMin) continue;
        const r = score(D, Math.cos(a), Math.sin(a));
        if (r.lo >= need - fixNeed && r.s >= w.s - fixSlack && (!best || r.s > best.s)) best = { D, ang: a, s: r.s };
      }
    });
    if (best) { w.D = best.D; w.ang = wrapPi(best.ang); w.s = Math.max(w.s, best.s); w.fixed = true; }
  });
  // 3. rooms are (mostly) square: the clearest wall sets the grid (refined by walls that agree with it); walls well off it go
  let all = found.filter(f => f.kind === 'wall');
  let alpha = 0;
  if (all.length) {
    const top = all.reduce((p, q) => q.s > p.s ? q : p), a0 = wrapPi(4 * top.ang) / 4;
    let sx = 0, sy = 0;
    all.forEach(v => { if (Math.abs(wrapPi(4 * (v.ang - a0))) / 4 < 0.21) { const w = Math.pow(10, v.s / 10); sx += w * Math.cos(4 * v.ang); sy += w * Math.sin(4 * v.ang); } });
    alpha = Math.atan2(sy, sx) / 4;
  }
  all = all.filter(w => Math.abs(wrapPi(4 * (w.ang - alpha))) / 4 < 0.27);
  // 4. a wall hides what's behind it in the same direction (corner bounces): keep the nearest per direction
  const walls = [];
  all.sort((p, q) => p.D - q.D).forEach(w => { if (!walls.some(k => Math.abs(wrapPi(k.ang - w.ang)) < 0.55)) walls.push(w); });
  const sides = [null, null, null, null];
  walls.forEach(w => { const k = ((Math.round((w.ang - alpha) / (Math.PI / 2)) % 4) + 4) % 4; if (!sides[k]) sides[k] = w; });
  const span = (i, j) => sides[i] && sides[j] ? sides[i].D + sides[j].D : null;
  return { walls, flats: found.filter(f => f.kind === 'flat').sort((p, q) => p.D - q.D), alpha, sides, depth: span(0, 2), width: span(1, 3), L, bounces };
}

const API = { SPEED, BANDS, MATERIALS, SELF, plan, chirpParams, makeChirp, analyze, analyzeTwo, phoneGap, mapRoom, volumeFromRT, roomBox, estimateSize, fft, nextPow2, bp, hp, lp, octave, lundeby, decay };

if (typeof module !== 'undefined' && module.exports) module.exports = API;
else root.RoomDSP = API;

/* as a worker: postMessage({rec, fs, opt}) → result, with the big arrays transferred back */
if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
  root.onmessage = ev => {
    let r;
    try { r = ev.data.role ? analyzeTwo(ev.data.rec, ev.data.fs, ev.data.role, ev.data.opt) : analyze(ev.data.rec, ev.data.fs, ev.data.opt); }
    catch (err) { r = { ok: false, reason: 'error', message: String(err && err.message || err) }; }
    const tr = [];
    if (r.ok && r.play) {
      tr.push(r.play.buffer, r.plots.ir.db.buffer);
      if (r.plots.decay) tr.push(r.plots.decay.t.buffer, r.plots.decay.energy.buffer, r.plots.decay.edc.buffer);
    }
    if (r.ok && r.two) tr.push(r.two.env.db.buffer);
    root.postMessage(r, tr);
  };
}
})(typeof self !== 'undefined' ? self : this);
