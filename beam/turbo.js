/* Beam Turbo: a custom color barcode built for screen-to-camera speed.
 *
 * Frame layout (in cells, NX×NY, square or widescreen):
 *   white margin (3) · black ring (2) · color reference ring of 2×2 blocks (2) · interior (TX×TY tiles)
 * The margin, rings and the top-left tile (a small QR link to the receiver) never change,
 * so the camera always has a steady edge to lock onto and known colors to calibrate against.
 * The other tiles flash. Each one is a whole fountain-code packet with its own Reed-Solomon
 * and CRC, so when a camera catches the screen mid-refresh (rolling shutter), every tile that
 * came through clean still counts.
 *
 * Each cell's R, G and B are set independently to one of L levels:
 *   L = 2 -> 8 colors, 3 bits a cell (Turbo, Max)
 *   L = 4 -> 64 colors, 6 bits a cell (Hyper, Ludicrous)
 * The decoder works per channel: it learns how the camera mixes the screen's colors (a 3×3 matrix)
 * from the reference ring, un-mixes every cell, then removes blur and uneven lighting.
 *
 * Works in the browser (self.Turbo) and in Node (module.exports).
 */
(function (G) {
  'use strict';

  /* ---------- constants shared by every layout ---------- */
  var M = 3;                 // white margin
  var TILE = 31;             // cells per tile side
  var IN0 = M + 4;           // first interior cell (after the 2-cell black ring and the 2-cell reference ring)
  var RS_N = 180, RS_PAR = 30, RS_K = RS_N - RS_PAR; // RS(180,150) blocks: each fixes 15 bad bytes
  var LINK = 'HTTPS://JOSHKOPPANALIL.COM/B';     // QR alphanumeric mode; /B redirects to the receiver
  // Every mode speaks the same packet unit: 11-byte header + 284 data bytes + CRC32 = 299 bytes.
  // A frame or tile carries a whole number of units, so switching modes never restarts a transfer.
  var UNIT_S = 284, UNIT = UNIT_S + 15;
  var CRC_T = new Uint32Array(256);
  (function () { for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } })();
  function crc32(b, s, e) { var c = 0xFFFFFFFF; for (var i = s; i < e; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  /* ---------- Reed-Solomon over GF(256) ---------- */
  var EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  (function () { var x = 1; for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
  function mul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }
  function pow(x, p) { return EXP[(((LOG[x] * p) % 255) + 255) % 255]; }
  function inv(x) { return EXP[255 - LOG[x]]; }
  function div(a, b) { return a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0; }
  function pScale(p, x) { var r = new Array(p.length); for (var i = 0; i < p.length; i++) r[i] = mul(p[i], x); return r; }
  function pAdd(p, q) {
    var n = Math.max(p.length, q.length), r = new Array(n).fill(0), i;
    for (i = 0; i < p.length; i++) r[i + n - p.length] = p[i];
    for (i = 0; i < q.length; i++) r[i + n - q.length] ^= q[i];
    return r;
  }
  function pMul(p, q) {
    var r = new Array(p.length + q.length - 1).fill(0);
    for (var j = 0; j < q.length; j++) for (var i = 0; i < p.length; i++) r[i + j] ^= mul(p[i], q[j]);
    return r;
  }
  function pEval(p, x) { var y = p[0]; for (var i = 1; i < p.length; i++) y = mul(y, x) ^ p[i]; return y; }
  var GEN = (function () { var g = [1]; for (var i = 0; i < RS_PAR; i++) g = pMul(g, [1, pow(2, i)]); return g; })();

  function rsEncode(msg) { // msg: RS_K bytes -> RS_N bytes
    var out = new Uint8Array(RS_N); out.set(msg);
    for (var i = 0; i < msg.length; i++) {
      var c = out[i];
      if (c) for (var j = 1; j < GEN.length; j++) out[i + j] ^= mul(GEN[j], c);
    }
    out.set(msg);
    return out;
  }
  function syndromes(msg) {
    var s = new Array(RS_PAR + 1).fill(0), any = 0;
    for (var i = 0; i < RS_PAR; i++) { var x = pow(2, i), y = msg[0]; for (var k = 1; k < msg.length; k++) y = mul(y, x) ^ msg[k]; s[i + 1] = y; any |= y; }
    return any ? s : null;
  }
  // Returns the corrected codeword (Uint8Array) or null if there were too many errors.
  // `erase` optionally lists byte positions we already suspect: each costs half an unknown error,
  // so 2·errors + erasures ≤ 30 can be fixed.
  function rsDecode(cw, erase) {
    var msg = Uint8Array.from(cw), synd = syndromes(msg), n = msg.length, i, j;
    if (!synd) return msg;
    erase = erase || [];
    if (erase.length > RS_PAR) return null;
    // Forney syndromes: the syndromes with the erasures' effect removed
    var fs = synd.slice(1);
    for (i = 0; i < erase.length; i++) {
      var xe = pow(2, n - 1 - erase[i]);
      for (j = 0; j < fs.length - 1; j++) fs[j] = mul(fs[j], xe) ^ fs[j + 1];
    }
    // Berlekamp-Massey for the unknown errors
    var loc = [1], old = [1];
    for (i = 0; i < RS_PAR - erase.length; i++) {
      var K = i, delta = fs[K];
      for (j = 1; j < loc.length; j++) delta ^= mul(loc[loc.length - 1 - j], fs[K - j]);
      old = old.concat([0]);
      if (delta) {
        if (old.length > loc.length) { var nl = pScale(old, delta); old = pScale(loc, inv(delta)); loc = nl; }
        loc = pAdd(loc, pScale(old, delta));
      }
    }
    while (loc.length && loc[0] === 0) loc.shift();
    var errs = loc.length - 1;
    if (errs * 2 + erase.length > RS_PAR) return null;
    var pos = erase.slice();
    if (errs > 0) { // Chien search
      var rev = loc.slice().reverse(), found = 0;
      for (i = 0; i < n; i++) if (pEval(rev, pow(2, i)) === 0) { found++; if (pos.indexOf(n - 1 - i) < 0) pos.push(n - 1 - i); }
      if (found !== errs) return null;
    }
    if (!pos.length) return null;
    // Forney: error values at every errata position
    var coef = pos.map(function (p) { return n - 1 - p; });
    var eloc = [1];
    for (i = 0; i < coef.length; i++) eloc = pMul(eloc, pAdd([1], [pow(2, coef[i]), 0]));
    var sr = synd.slice().reverse(), prod = pMul(sr, eloc), evalP = prod.slice(prod.length - eloc.length);
    var X = coef.map(function (c) { return pow(2, c); });
    for (i = 0; i < X.length; i++) {
      var Xi = X[i], Xinv = inv(Xi), lp = 1;
      for (j = 0; j < X.length; j++) if (j !== i) lp = mul(lp, 1 ^ mul(Xinv, X[j]));
      if (!lp) return null;
      msg[pos[i]] ^= div(mul(Xi, pEval(evalP, Xinv)), lp);
    }
    return syndromes(msg) ? null : msg;
  }

  /* ---------- receiver: find the frame in a camera image ---------- */
  function luma(d, w, h) {
    var L = new Uint8Array(w * h);
    for (var i = 0, j = 0; i < L.length; i++, j += 4) L[i] = (d[j] + 2 * d[j + 1] + d[j + 2]) >> 2;
    return L;
  }
  // Walk inward from the image edge along one line; return [outer edge, inner edge] of the white margin.
  function scan(L, w, h, x0, y0, dx, dy, len) {
    var prof = new Float32Array(len), i, x = x0, y = y0;
    for (i = 0; i < len; i++, x += dx, y += dy) {
      var xi = x | 0, yi = y | 0;
      if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) { prof[i] = -1; continue; }
      var k = (yi * w + xi) * 4, o2 = dx ? w * 4 : 4;
      // brightness of this pixel and its two neighbours across the line, read straight from RGBA
      prof[i] = (L[k - o2] + 2 * L[k - o2 + 1] + L[k - o2 + 2] + 2 * (L[k] + 2 * L[k + 1] + L[k + 2]) + L[k + o2] + 2 * L[k + o2 + 1] + L[k + o2 + 2]) / 16;
    }
    var lo = 255, hi = 0;
    for (i = 0; i < len; i++) { if (prof[i] < 0) continue; if (prof[i] > hi) hi = prof[i]; }
    if (hi < 90) return null;
    // the dark level outside: the minimum before the first bright point
    var first = -1;
    for (i = 0; i < len; i++) { if (prof[i] >= 0 && prof[i] < lo) lo = prof[i]; if (prof[i] > lo + 0.6 * (hi - lo) && hi - lo > 60) { first = i; break; } }
    if (first < 0) return null;
    var thr = (lo + hi) / 2;
    // outer edge: dark -> bright crossing at/just before `first`
    var a = first; while (a > 0 && prof[a - 1] >= thr) a--;
    if (a === 0) return null;
    var e1 = a - 1 + (thr - prof[a - 1]) / (prof[a] - prof[a - 1] || 1);
    // inner edge: bright -> dark (the black ring)
    var b = a; while (b < len - 1 && prof[b + 1] >= thr) b++;
    if (b >= len - 1) return null;
    var e2 = b + (prof[b] - thr) / (prof[b] - prof[b + 1] || 1);
    return [e1, e2];
  }
  function fitLine(pts) { // pts: [t, s] where s = a*t + b. RANSAC then least squares.
    if (pts.length < 5) return null;
    var best = null, bestN = 0, it, i;
    for (it = 0; it < 40; it++) {
      var p = pts[(Math.random() * pts.length) | 0], q = pts[(Math.random() * pts.length) | 0];
      if (Math.abs(p[0] - q[0]) < 1e-6) continue;
      var a = (q[1] - p[1]) / (q[0] - p[0]), b = p[1] - a * p[0], n = 0;
      for (i = 0; i < pts.length; i++) if (Math.abs(a * pts[i][0] + b - pts[i][1]) < 1.6) n++;
      if (n > bestN) { bestN = n; best = [a, b]; }
    }
    if (!best || bestN < Math.max(5, pts.length * 0.45)) return null;
    var st = 0, ss = 0, stt = 0, sts = 0, c = 0;
    for (i = 0; i < pts.length; i++) {
      if (Math.abs(best[0] * pts[i][0] + best[1] - pts[i][1]) >= 1.6) continue;
      var t = pts[i][0], s = pts[i][1]; st += t; ss += s; stt += t * t; sts += t * s; c++;
    }
    var den = c * stt - st * st;
    if (!den) return null;
    var A = (c * sts - st * ss) / den;
    return [A, (ss - A * st) / c];
  }
  // left/right lines are x = a*y + b; top/bottom lines are y = a*x + b
  function meet(v, hz) { // v: x = a1*y + b1, hz: y = a2*x + b2
    var x = (v[0] * hz[1] + v[1]) / (1 - v[0] * hz[0]);
    return [x, hz[0] * x + hz[1]];
  }
  function homography(src, dst) { // 4+ point pairs, least squares with h33 = 1
    var A = [], B = [], i;
    for (i = 0; i < src.length; i++) {
      var u = src[i][0], v = src[i][1], x = dst[i][0], y = dst[i][1];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); B.push(x);
      A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); B.push(y);
    }
    var NM = [], NB = [], r, c, k;
    for (r = 0; r < 8; r++) { NM.push(new Array(8).fill(0)); NB.push(0); }
    for (k = 0; k < A.length; k++) for (r = 0; r < 8; r++) { NB[r] += A[k][r] * B[k]; for (c = 0; c < 8; c++) NM[r][c] += A[k][r] * A[k][c]; }
    for (c = 0; c < 8; c++) {
      var piv = c; for (r = c + 1; r < 8; r++) if (Math.abs(NM[r][c]) > Math.abs(NM[piv][c])) piv = r;
      if (Math.abs(NM[piv][c]) < 1e-12) return null;
      var tm = NM[c]; NM[c] = NM[piv]; NM[piv] = tm; var tb = NB[c]; NB[c] = NB[piv]; NB[piv] = tb;
      for (r = 0; r < 8; r++) if (r !== c) { var f = NM[r][c] / NM[c][c]; if (!f) continue; for (k = c; k < 8; k++) NM[r][k] -= f * NM[c][k]; NB[r] -= f * NB[c]; }
    }
    var h = []; for (r = 0; r < 8; r++) h.push(NB[r] / NM[r][r]);
    h.push(1);
    return h;
  }
  // Find the white margin's outer and inner edges on all four sides -> 8 corners in camera pixels.
  function findCorners(L, w, h) {
    var lines = 28, sides = [[], [], [], []], inner = [[], [], [], []], i;
    var reach = 0.55;
    for (i = 0; i < lines; i++) {
      var f = 0.1 + 0.8 * i / (lines - 1), e;
      var yy = f * h, xx = f * w;
      if ((e = scan(L, w, h, 0, yy, 1, 0, (w * reach) | 0))) { sides[3].push([yy, e[0]]); inner[3].push([yy, e[1]]); }
      if ((e = scan(L, w, h, w - 1, yy, -1, 0, (w * reach) | 0))) { sides[1].push([yy, w - 1 - e[0]]); inner[1].push([yy, w - 1 - e[1]]); }
      if ((e = scan(L, w, h, xx, 0, 0, 1, (h * reach) | 0))) { sides[0].push([xx, e[0]]); inner[0].push([xx, e[1]]); }
      if ((e = scan(L, w, h, xx, h - 1, 0, -1, (h * reach) | 0))) { sides[2].push([xx, h - 1 - e[0]]); inner[2].push([xx, h - 1 - e[1]]); }
    }
    var O = sides.map(fitLine), I = inner.map(fitLine);
    if (O.some(function (l) { return !l; }) || I.some(function (l) { return !l; })) return null;
    // corners: top-left, top-right, bottom-right, bottom-left
    var oc = [meet(O[3], O[0]), meet(O[1], O[0]), meet(O[1], O[2]), meet(O[3], O[2])];
    var ic = [meet(I[3], I[0]), meet(I[1], I[0]), meet(I[1], I[2]), meet(I[3], I[2])];
    var width = (Math.hypot(oc[1][0] - oc[0][0], oc[1][1] - oc[0][1]) + Math.hypot(oc[2][0] - oc[3][0], oc[2][1] - oc[3][1])) / 2;
    var height = (Math.hypot(oc[3][0] - oc[0][0], oc[3][1] - oc[0][1]) + Math.hypot(oc[2][0] - oc[1][0], oc[2][1] - oc[1][1])) / 2, side = Math.max(width, height);
    var margin = (Math.hypot(ic[0][0] - oc[0][0], ic[0][1] - oc[0][1]) + Math.hypot(ic[2][0] - oc[2][0], ic[2][1] - oc[2][1])) / (2 * Math.SQRT2);
    return { oc: oc, ic: ic, side: side, width: width, height: height, margin: margin };
  }
  function project(H, u, v) {
    var z = H[6] * u + H[7] * v + 1;
    return [(H[0] * u + H[1] * v + H[2]) / z, (H[3] * u + H[4] * v + H[5]) / z];
  }

  /* ---------- whitening, so no tile ever shows big flat areas ---------- */
  var WHITE = [], WHITE_LEN = 1024;
  function white(t) {
    while (WHITE.length <= t) {
      var a = new Uint8Array(WHITE_LEN), s = (0x2545F491 ^ Math.imul(WHITE.length + 1, 0x9E3779B1)) | 0;
      if (!s) s = 1;
      for (var i = 0; i < WHITE_LEN; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; a[i] = s & 255; }
      WHITE.push(a);
    }
    return WHITE[t];
  }

  /* ---------- one layout = TX×TY tiles at L levels per channel ---------- */
  var DBG = { v: null };
  function make(TX, TY, L) {
  var BITS = L === 4 ? 6 : 3, CMASK = (1 << BITS) - 1, NC = 1 << BITS;
  var RAW = Math.floor(TILE * TILE * BITS / 8);  // 360 or 720 bytes a tile
  var NB = RAW / RS_N;                           // RS blocks a tile: 2 or 4
  var PAYLOAD = NB * RS_K, PACKET = PAYLOAD - 1; // one Beam packet + 1 pad byte
  var DX = TILE * TX, DY = TILE * TY, NX = DX + IN0 * 2, NY = DY + IN0 * 2, NN = DX * DY;
  var QR_TILE = 0, DATA_TILES = [];
  for (var t = 0; t < TX * TY; t++) if (t !== QR_TILE) DATA_TILES.push(t);
  var UNITS = Math.floor(PAYLOAD / UNIT);       // shared 299-byte packet units per tile: 1 or 2
  // screen value of each level, and of each color index c = (r*L + g)*L + b
  var LEVELS = L === 4 ? [0, 85, 170, 255] : [0, 255];
  var PAL = new Uint8Array(NC * 3), LVL = new Uint8Array(NC * 3);
  for (var c0 = 0; c0 < NC; c0++) {
    var lr = (c0 / (L * L)) | 0, lg = ((c0 / L) | 0) % L, lb = c0 % L;
    LVL[c0 * 3] = lr; LVL[c0 * 3 + 1] = lg; LVL[c0 * 3 + 2] = lb;
    PAL[c0 * 3] = LEVELS[lr]; PAL[c0 * 3 + 1] = LEVELS[lg]; PAL[c0 * 3 + 2] = LEVELS[lb];
  }
  var WHITE_IDX = NC - 1;

  /* ---------- tile <-> cells ---------- */
  function tileBytes(packet, t) { // packet -> RAW bytes: NB interleaved RS codewords, whitened
    var pay = new Uint8Array(PAYLOAD); pay.set(packet.subarray(0, PAYLOAD));
    var raw = new Uint8Array(RAW), msg = new Uint8Array(RS_K), b, i;
    for (b = 0; b < NB; b++) {
      for (i = 0; i < RS_K; i++) msg[i] = pay[i * NB + b];
      var cw = rsEncode(msg);
      for (i = 0; i < RS_N; i++) raw[i * NB + b] = cw[i];
    }
    var w = white(t);
    for (i = 0; i < RAW; i++) raw[i] ^= w[i];
    return raw;
  }
  function bytesToCells(raw, out) {
    var acc = 0, n = 0, bi = 0;
    for (var c = 0; c < TILE * TILE; c++) {
      if (n < BITS) { acc = (acc << 8) | (bi < raw.length ? raw[bi++] : 0); n += 8; }
      out[c] = (acc >> (n - BITS)) & CMASK; n -= BITS; acc &= (1 << n) - 1;
    }
    return out;
  }
  function cellsToBytes(cells) {
    var raw = new Uint8Array(RAW), acc = 0, n = 0, o = 0;
    for (var c = 0; c < cells.length && o < RAW; c++) {
      acc = (acc << BITS) | cells[c]; n += BITS;
      if (n >= 8) { raw[o++] = (acc >> (n - 8)) & 255; n -= 8; acc &= (1 << n) - 1; }
    }
    return raw;
  }
  // conf (optional): how sure the decoder was of each cell. If a block has too many errors,
  // retry treating the least certain bytes as erasures.
  function tileDecode(cells, t, conf) {
    var raw = cellsToBytes(cells), w = white(t), i, b;
    for (i = 0; i < RAW; i++) raw[i] ^= w[i];
    var p = new Uint8Array(PACKET), cw = new Uint8Array(RS_N), bconf = null;
    for (b = 0; b < NB; b++) {
      for (i = 0; i < RS_N; i++) cw[i] = raw[i * NB + b];
      var dm = rsDecode(cw);
      if (!dm && conf) {
        if (!bconf) { // a byte is as sure as its least sure cell
          bconf = new Float32Array(RAW).fill(1e9);
          for (var c = 0; c < TILE * TILE; c++) {
            var b0 = (c * BITS) >> 3, b1 = ((c + 1) * BITS - 1) >> 3;
            for (var bb = b0; bb <= b1 && bb < RAW; bb++) if (conf[c] < bconf[bb]) bconf[bb] = conf[c];
          }
        }
        var order = [];
        for (i = 0; i < RS_N; i++) order.push(i);
        order.sort(function (x, y) { return bconf[x * NB + b] - bconf[y * NB + b]; });
        for (var ne = 6; ne <= 24 && !dm; ne += 6) dm = rsDecode(cw, order.slice(0, ne));
      }
      if (!dm) return null;
      for (i = 0; i < RS_K; i++) { var at = i * NB + b; if (at < PACKET) p[at] = dm[i]; }
    }
    return p;
  }

  /* ---------- the static part of the frame ---------- */
  var REF = [], STATIC = null, QRMAP = null;
  function buildStatic(qrcode) {
    if (STATIC) return STATIC;
    var s = new Uint8Array(NX * NY).fill(255), x, y;
    for (y = 0; y < NY; y++) for (x = 0; x < NX; x++) {
      var d = Math.min(x, y, NX - 1 - x, NY - 1 - y);
      if (d < M) s[y * NX + x] = WHITE_IDX;
      else if (d <= M + 1) s[y * NX + x] = 0;
    }
    // reference ring: 2×2 blocks walked clockwise, stepping through every color.
    // Sampled at a block's center, a reference color stays pure even when the camera blurs.
    var lo = M + 2, hiX = NX - M - 4, hiY = NY - M - 4, k = 0, pts = [], step = NC === 8 ? 3 : 23;
    for (x = lo; x < hiX; x += 2) pts.push([x, lo, 0]);
    for (y = lo; y < hiY; y += 2) pts.push([hiX, y, 1]);
    for (x = hiX; x > lo; x -= 2) pts.push([x, hiY, 2]);
    for (y = hiY; y > lo; y -= 2) pts.push([lo, y, 3]);
    REF.length = 0;
    pts.forEach(function (p) {
      var c = (k++ * step) % NC;
      for (var j = 0; j < 4; j++) s[(p[1] + (j >> 1)) * NX + p[0] + (j & 1)] = c;
      REF.push({ x: p[0] + 0.5, y: p[1] + 0.5, c: c, side: p[2] });
    });
    // QR link in the top-left tile, 1 module per cell, centered with a light quiet zone
    var q = qrcode(2, 'M'); q.addData(LINK, 'Alphanumeric'); q.make();
    var n = q.getModuleCount(), off = (TILE - n) >> 1;
    QRMAP = new Uint8Array(TILE * TILE);
    for (y = 0; y < TILE; y++) for (x = 0; x < TILE; x++) {
      var qy = y - off, qx = x - off;
      var dark = qy >= 0 && qx >= 0 && qy < n && qx < n && q.isDark(qy, qx);
      QRMAP[y * TILE + x] = dark ? 0 : 1;
      s[(IN0 + y) * NX + IN0 + x] = dark ? 0 : WHITE_IDX;
    }
    return (STATIC = s);
  }
  function tileOrigin(t) { return [IN0 + (t % TX) * TILE, IN0 + ((t / TX) | 0) * TILE]; }

  /* ---------- sender: draw a frame (1 px per cell) ---------- */
  var tmpCells = new Uint8Array(TILE * TILE), base = null;
  // img: ImageData NX×NY; units: PER_FRAME·UNITS shared packet units, filled tile by tile
  function render(img, units, qrcode) {
    var s = buildStatic(qrcode || qrLib), d = img.data, i, x, y;
    if (!base) {
      base = new Uint8ClampedArray(NX * NY * 4);
      for (i = 0; i < NX * NY; i++) {
        var c = s[i]; base[i * 4 + 3] = 255; if (c === 255) continue;
        base[i * 4] = PAL[c * 3]; base[i * 4 + 1] = PAL[c * 3 + 1]; base[i * 4 + 2] = PAL[c * 3 + 2];
      }
    }
    d.set(base);
    for (var k = 0; k < DATA_TILES.length; k++) {
      var t = DATA_TILES[k], o = tileOrigin(t);
      var pk = new Uint8Array(PACKET);
      for (var u = 0; u < UNITS; u++) pk.set(units[k * UNITS + u], u * UNIT);
      bytesToCells(tileBytes(pk, t), tmpCells);
      for (y = 0; y < TILE; y++) {
        var j = ((o[1] + y) * NX + o[0]) * 4, r0 = y * TILE;
        for (x = 0; x < TILE; x++, j += 4) { var cc = tmpCells[r0 + x] * 3; d[j] = PAL[cc]; d[j + 1] = PAL[cc + 1]; d[j + 2] = PAL[cc + 2]; }
      }
    }
    return img;
  }

  /* ---------- receiver ---------- */
  // Sample one camera frame through homography H at rotation r. Returns what later steps need.
  // Sample one camera frame through a homography. `swap`: the frame appears turned 90° in the image.
  function sampler(d, w, h, geo, swap) {
    var OW = swap ? NY : NX, OH = swap ? NX : NY;
    var src = [[0, 0], [OW, 0], [OW, OH], [0, OH], [M, M], [OW - M, M], [OW - M, OH - M], [M, OH - M]];
    var H = homography(src, geo.oc.concat(geo.ic));
    if (!H) return null;
    var cellPx = (geo.width / OW + geo.height / OH) / 2, rad = Math.max(0, Math.min(2, Math.floor(cellPx * 0.2)));
    var H0 = H[0], H1 = H[1], H2 = H[2], H3 = H[3], H4 = H[4], H5 = H[5], H6 = H[6], H7 = H[7];
    function into(x, y, r, out, o) { // average RGB around the center of frame cell (x, y)
      var cx0 = x + 0.5, cy0 = y + 0.5, u, v;
      if (r === 0) { u = cx0; v = cy0; } else if (r === 1) { u = NY - cy0; v = cx0; } else if (r === 2) { u = NX - cx0; v = NY - cy0; } else { u = cy0; v = NX - cx0; }
      var z = H6 * u + H7 * v + 1, cx = Math.round((H0 * u + H1 * v + H2) / z), cy = Math.round((H3 * u + H4 * v + H5) / z);
      var R = 0, Gr = 0, B = 0, n = 0;
      for (var yy = cy - rad; yy <= cy + rad; yy++) {
        if (yy < 0 || yy >= h) continue;
        for (var xx = cx - rad; xx <= cx + rad; xx++) {
          if (xx < 0 || xx >= w) continue;
          var k = (yy * w + xx) * 4; R += d[k]; Gr += d[k + 1]; B += d[k + 2]; n++;
        }
      }
      if (n) { out[o] = R / n; out[o + 1] = Gr / n; out[o + 2] = B / n; } else out[o] = out[o + 1] = out[o + 2] = 0;
    }
    return { into: into, cellPx: cellPx, swap: !!swap };
  }
  // Which way up is it? Correlate the QR tile's brightness with the known QR pattern at each rotation.
  function orient(S) {
    if (!STATIC) buildStatic(qrLib);
    var rots = NX === NY ? [0, 1, 2, 3] : S.swap ? [1, 3] : [0, 2];
    var best = -1, score = -1, second = -1, tmp = new Float32Array(3);
    rots.forEach(function (r) {
      var sl = 0, sp = 0, sll = 0, slp = 0, nq = 0;
      for (var y = 0; y < TILE; y += 1) for (var x = 0; x < TILE; x += 1) {
        S.into(IN0 + x, IN0 + y, r, tmp, 0);
        var l = (tmp[0] + 2 * tmp[1] + tmp[2]) / 4, pv = QRMAP[y * TILE + x];
        sl += l; sp += pv; sll += l * l; slp += l * pv; nq++;
      }
      var cov = slp / nq - (sl / nq) * (sp / nq), vl = sll / nq - (sl / nq) * (sl / nq), vp = sp / nq - (sp / nq) * (sp / nq);
      var corr = vl > 0 && vp > 0 ? cov / Math.sqrt(vl * vp) : 0;
      if (corr > score) { second = score; score = corr; best = r; } else if (corr > second) second = corr;
    });
    // for 2 candidate rotations, how clearly the winner beats the loser; for 4, beats the runner-up
    return { r: best, score: score - Math.max(0, second) };
  }
  // Sample the reference blocks; fit how the camera maps screen colors: obs = A·v + b.
  // Returns the fit and its error (used to tell 8-color from 64-color frames apart).
  function calibrate(S, r) {
    if (!STATIC) buildStatic(qrLib);
    var n = REF.length, obs = new Float32Array(n * 3), i, a, b2, ch;
    for (i = 0; i < n; i++) S.into(REF[i].x, REF[i].y, r, obs, i * 3);
    // least squares per output channel: obs_ch = A[ch]·[v_r, v_g, v_b] + b_ch
    var XtX = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], XtY = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    for (i = 0; i < n; i++) {
      var c = REF[i].c, xv = [PAL[c * 3] / 255, PAL[c * 3 + 1] / 255, PAL[c * 3 + 2] / 255, 1];
      for (a = 0; a < 4; a++) { for (b2 = 0; b2 < 4; b2++) XtX[a][b2] += xv[a] * xv[b2]; for (ch = 0; ch < 3; ch++) XtY[ch][a] += xv[a] * obs[i * 3 + ch]; }
    }
    var coef = [];
    for (ch = 0; ch < 3; ch++) { var sol = solve4(XtX, XtY[ch]); if (!sol) return null; coef.push(sol); }
    var err = 0;
    for (i = 0; i < n; i++) {
      var c2 = REF[i].c, x0 = PAL[c2 * 3] / 255, x1 = PAL[c2 * 3 + 1] / 255, x2 = PAL[c2 * 3 + 2] / 255;
      for (ch = 0; ch < 3; ch++) { var e = obs[i * 3 + ch] - (coef[ch][0] * x0 + coef[ch][1] * x1 + coef[ch][2] * x2 + coef[ch][3]); err += e * e; }
    }
    return { coef: coef, obs: obs, err: Math.sqrt(err / (n * 3)) };
  }

  // Decode one camera frame, given where the margin's corners are (and optionally the orientation).
  function decodeAt(d, w, h, geo, pre) {
    var S = pre && pre.S || sampler(d, w, h, geo, false);
    if (!S) return { found: false };
    if (S.cellPx < 2.4) return { found: true, far: true, packets: [] };
    var o0 = pre && pre.o || orient(S);
    if (o0.score < 0.25) return { found: true, packets: [], lost: true };
    var r = o0.r, cal = pre && pre.cal || calibrate(S, r);
    if (!cal) return { found: true, packets: [], lost: true };
    var A = cal.coef, i, x, y, q, ch, k;
    // contrast check: white minus black, in green
    if (A[1][0] + A[1][1] + A[1][2] < 40) return { found: true, packets: [], lost: true };
    // invert the 3×3 color mixing: v = Minv · (obs - b)
    var Mx = [[A[0][0], A[0][1], A[0][2]], [A[1][0], A[1][1], A[1][2]], [A[2][0], A[2][1], A[2][2]]], Bv = [A[0][3], A[1][3], A[2][3]];
    var Mi = inv3(Mx);
    if (!Mi) return { found: true, packets: [], lost: true };
    // per-channel level values as the camera actually sees them (handles its tone curve)
    var LV = new Float32Array(3 * L), LN = new Float32Array(3 * L), u = new Float32Array(3);
    for (i = 0; i < REF.length; i++) {
      unmix(cal.obs, i * 3, u, 0);
      var c = REF[i].c;
      for (ch = 0; ch < 3; ch++) { var lv = LVL[c * 3 + ch]; LV[ch * L + lv] += u[ch]; LN[ch * L + lv]++; }
    }
    for (i = 0; i < 3 * L; i++) LV[i] = LN[i] ? LV[i] / LN[i] : LEVELS[i % L] / 255;
    function unmix(src, so, dst, dof) {
      var a0 = src[so] - Bv[0], a1 = src[so + 1] - Bv[1], a2 = src[so + 2] - Bv[2];
      dst[dof] = Mi[0][0] * a0 + Mi[0][1] * a1 + Mi[0][2] * a2;
      dst[dof + 1] = Mi[1][0] * a0 + Mi[1][1] * a1 + Mi[1][2] * a2;
      dst[dof + 2] = Mi[2][0] * a0 + Mi[2][1] * a1 + Mi[2][2] * a2;
    }

    // Sample and un-mix every interior cell once.
    var W2 = DX + 2, U = new Float32Array(NN * 3), tmp = new Float32Array(3);
    // isData: a cell carrying data (used in fits); isFixed: its value is known (static, or in a verified tile)
    var E = new Uint8Array(W2 * (DY + 2)), isData = new Uint8Array(NN), isFixed = new Uint8Array(NN);
    for (y = -1; y <= DY; y++) for (x = -1; x <= DX; x++) {
      var st = STATIC[(IN0 + y) * NX + IN0 + x];
      E[(y + 1) * W2 + x + 1] = st === 255 ? 0 : st;
    }
    for (y = 0; y < DY; y++) for (x = 0; x < DX; x++) {
      q = y * DX + x;
      S.into(IN0 + x, IN0 + y, r, tmp, 0); unmix(tmp, 0, U, q * 3);
      if (STATIC[(IN0 + y) * NX + IN0 + x] === 255) isData[q] = 1; else isFixed[q] = 1;
    }
    // Where each color actually lands (un-mixed), measured on the reference ring. Falls back to the
    // per-channel levels for any color the ring didn't show. Measured centers absorb whatever
    // non-linear color mixing the camera does that the 3×3 matrix can't.
    var CV = new Float32Array(NC * 3), CN = new Float32Array(NC);
    for (i = 0; i < REF.length; i++) {
      unmix(cal.obs, i * 3, u, 0);
      var cr = REF[i].c; CN[cr]++;
      CV[cr * 3] += u[0]; CV[cr * 3 + 1] += u[1]; CV[cr * 3 + 2] += u[2];
    }
    for (c = 0; c < NC; c++) for (ch = 0; ch < 3; ch++) {
      var sep = LV[ch * L + LVL[c * 3 + ch]];
      // blend toward the separable value when there are few samples
      CV[c * 3 + ch] = CN[c] ? (CV[c * 3 + ch] + sep) / (CN[c] + 1) : sep;
    }

    // Regional gain per channel (glare, vignetting, tint across the frame). Start by matching each
    // region's spread of values to the spread the levels should have.
    var RGX = Math.max(4, TX + 2), RGY = Math.max(4, TY + 2), NR = RGX * RGY, RSX = DX / RGX, RSY = DY / RGY;
    var gainA = new Float32Array(NR * 3).fill(1), gainB = new Float32Array(NR * 3);
    var regionIdx = new Uint16Array(NN);
    for (y = 0; y < DY; y++) for (x = 0; x < DX; x++) regionIdx[y * DX + x] = Math.min(RGY - 1, (y / RSY) | 0) * RGX + Math.min(RGX - 1, (x / RSX) | 0);
    (function () {
      var s1 = new Float64Array(NR * 3), s2 = new Float64Array(NR * 3), cnt = new Float64Array(NR);
      for (q = 0; q < NN; q++) {
        if (!isData[q]) continue;
        var rg = regionIdx[q]; cnt[rg]++;
        for (var c2 = 0; c2 < 3; c2++) { var v = U[q * 3 + c2]; s1[rg * 3 + c2] += v; s2[rg * 3 + c2] += v * v; }
      }
      for (var c3 = 0; c3 < 3; c3++) {
        var em = 0, ev = 0;
        for (var l = 0; l < L; l++) em += LV[c3 * L + l] / L;
        for (l = 0; l < L; l++) ev += Math.pow(LV[c3 * L + l] - em, 2) / L;
        for (var rg2 = 0; rg2 < NR; rg2++) {
          var n2 = cnt[rg2]; if (n2 < 30) continue;
          var m = s1[rg2 * 3 + c3] / n2, vv = s2[rg2 * 3 + c3] / n2 - m * m;
          if (vv <= 0 || ev <= 0) continue;
          var a = Math.sqrt(vv / ev) * 1.12; // blur shrinks the spread a little; refined below
          if (a < 0.3 || a > 3) continue;
          gainA[rg2 * 3 + c3] = a; gainB[rg2 * 3 + c3] = m - a * em;
        }
      }
    })();
    var Z = new Float32Array(NN * 3);
    function normalize() { // bilinear gains between region centers, then Z = (U - b) / a
      for (y = 0; y < DY; y++) {
        var vv = Math.max(0, Math.min(RGY - 1.001, (y + 0.5) / RSY - 0.5)), j0 = vv | 0, fv = vv - j0, j1 = j0 + 1;
        for (x = 0; x < DX; x++) {
          var uu = Math.max(0, Math.min(RGX - 1.001, (x + 0.5) / RSX - 0.5)), i0 = uu | 0, fu = uu - i0, i1 = i0 + 1;
          q = y * DX + x;
          var w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
          var r00 = (j0 * RGX + i0) * 3, r10 = (j0 * RGX + i1) * 3, r01 = (j1 * RGX + i0) * 3, r11 = (j1 * RGX + i1) * 3;
          for (var c4 = 0; c4 < 3; c4++) {
            var ga = gainA[r00 + c4] * w00 + gainA[r10 + c4] * w10 + gainA[r01 + c4] * w01 + gainA[r11 + c4] * w11;
            var gb = gainB[r00 + c4] * w00 + gainB[r10 + c4] * w10 + gainB[r01 + c4] * w01 + gainB[r11 + c4] * w11;
            Z[q * 3 + c4] = (U[q * 3 + c4] - gb) / ga;
          }
        }
      }
    }
    // Decide a cell: nearest level per channel gives a first guess; in any channel where the value
    // sits close to the midpoint between two levels, also try the other level, and keep whichever
    // measured color is closest overall (at most 8 candidates, usually 1).
    var LVc = LV, lo3 = [0, 0, 0], hi3 = [0, 0, 0];
    function pick(zv, cb) { // fills lo3/hi3[cb] with the candidate levels for one channel
      var o = cb * L, bl = 0, bd = 1e9, sl = 0, sd = 1e9;
      for (var l2 = 0; l2 < L; l2++) {
        var dd = zv - LVc[o + l2]; if (dd < 0) dd = -dd;
        if (dd < bd) { sd = bd; sl = bl; bd = dd; bl = l2; } else if (dd < sd) { sd = dd; sl = l2; }
      }
      // ambiguous if the second-best level is within 1.6× the distance of the best
      if (sd < bd * 1.6 + 0.02) { lo3[cb] = Math.min(bl, sl); hi3[cb] = Math.max(bl, sl); } else { lo3[cb] = hi3[cb] = bl; }
    }
    function decide(z0, z1, z2) {
      pick(z0, 0); pick(z1, 1); pick(z2, 2);
      if (lo3[0] === hi3[0] && lo3[1] === hi3[1] && lo3[2] === hi3[2]) return (lo3[0] * L + lo3[1]) * L + lo3[2];
      var best = 0, bdist = 1e12;
      for (var a0 = lo3[0]; a0 <= hi3[0]; a0 += (hi3[0] - lo3[0]) || 1)
        for (var a1 = lo3[1]; a1 <= hi3[1]; a1 += (hi3[1] - lo3[1]) || 1)
          for (var a2 = lo3[2]; a2 <= hi3[2]; a2 += (hi3[2] - lo3[2]) || 1) {
            var cc = (a0 * L + a1) * L + a2, e0 = z0 - CV[cc * 3], e1 = z1 - CV[cc * 3 + 1], e2 = z2 - CV[cc * 3 + 2], dd2 = e0 * e0 + e1 * e1 + e2 * e2;
            if (dd2 < bdist) { bdist = dd2; best = cc; }
          }
      return best;
    }
    normalize();
    for (q = 0; q < NN; q++) if (isData[q]) E[(((q / DX) | 0) + 1) * W2 + (q % DX) + 1] = decide(Z[q * 3], Z[q * 3 + 1], Z[q * 3 + 2]);

    // Equalize, decision-directed. Blur is fitted in a brightness/color basis (an orthonormal
    // YCbCr-like rotation of RGB), with its own strength per component: cameras keep color at
    // half the resolution of brightness (4:2:0), so color smears across cells about twice as far.
    // Each pass:
    //  1. how much neighbours bleed in, per component (beta: edge neighbours, gamma: corners)
    //  2. regional gains refit against what each cell should look like given its neighbours
    //  3. subtract the bleed, decide every cell again
    var DONE = new Array(DATA_TILES.length), cells = new Uint8Array(TILE * TILE), tconf = new Float32Array(TILE * TILE), locked = 0;
    // Try every unverified tile; any that passes RS + CRC is locked: its exact cells are written back,
    // so the next pass sees perfectly known neighbours, and it is never decided again.
    function lockTiles() {
      for (var ti2 = 0; ti2 < DATA_TILES.length; ti2++) {
        if (DONE[ti2]) continue;
        var t2 = DATA_TILES[ti2], o3 = tileOrigin(t2), ox2 = o3[0] - IN0, oy2 = o3[1] - IN0, yy, xx;
        for (yy = 0; yy < TILE; yy++) for (xx = 0; xx < TILE; xx++) cells[yy * TILE + xx] = E[(oy2 + yy + 1) * W2 + ox2 + xx + 1];
        var pk = tileDecode(cells, t2, null);
        if (!pk || !unitsOk(pk)) continue;
        DONE[ti2] = pk; locked++;
        bytesToCells(tileBytes(pk, t2), cells);
        for (yy = 0; yy < TILE; yy++) for (xx = 0; xx < TILE; xx++) {
          E[(oy2 + yy + 1) * W2 + ox2 + xx + 1] = cells[yy * TILE + xx];
          isFixed[(oy2 + yy) * DX + ox2 + xx] = 1;
        }
      }
      return locked;
    }
    var S3 = Math.sqrt(3), S2 = Math.sqrt(2), S6 = Math.sqrt(6);
    var TW = [1 / S3, 1 / S3, 1 / S3, 1 / S2, -1 / S2, 0, 1 / S6, 1 / S6, -2 / S6]; // rows: Y, C1, C2
    var CW = new Float32Array(NC * 3);
    for (c = 0; c < NC; c++) for (ch = 0; ch < 3; ch++) CW[c * 3 + ch] = TW[ch * 3] * CV[c * 3] + TW[ch * 3 + 1] * CV[c * 3 + 1] + TW[ch * 3 + 2] * CV[c * 3 + 2];
    var ZW = new Float32Array(NN * 3), NB4 = new Float32Array(NN * 3), NBD = new Float32Array(NN * 3);
    var beta = [0, 0, 0], gamma = [0, 0, 0], keep = [1, 1, 1];
    function toW() {
      for (q = 0; q < NN; q++) {
        var z0 = Z[q * 3], z1 = Z[q * 3 + 1], z2 = Z[q * 3 + 2];
        ZW[q * 3] = TW[0] * z0 + TW[1] * z1 + TW[2] * z2; ZW[q * 3 + 1] = TW[3] * z0 + TW[4] * z1 + TW[5] * z2; ZW[q * 3 + 2] = TW[6] * z0 + TW[7] * z1 + TW[8] * z2;
      }
    }
    // decide in the W basis: rotate back to RGB for the per-channel guess, compare in W (same distances)
    function decideW(w0, w1, w2) {
      return decide(TW[0] * w0 + TW[3] * w1 + TW[6] * w2, TW[1] * w0 + TW[4] * w1 + TW[7] * w2, TW[2] * w0 + TW[5] * w1 + TW[8] * w2);
    }
    var PASSES = L === 4 ? 4 : 3;
    for (var pass = 0; pass < PASSES; pass++) {
      toW();
      for (y = 0; y < DY; y++) for (x = 0; x < DX; x++) {
        q = y * DX + x; var e0 = (y + 1) * W2 + x + 1;
        var c1 = E[e0 - 1] * 3, c2 = E[e0 + 1] * 3, c4 = E[e0 - W2] * 3, c5 = E[e0 + W2] * 3;
        var d1 = E[e0 - W2 - 1] * 3, d2 = E[e0 - W2 + 1] * 3, d4 = E[e0 + W2 - 1] * 3, d5 = E[e0 + W2 + 1] * 3;
        for (ch = 0; ch < 3; ch++) {
          NB4[q * 3 + ch] = CW[c1 + ch] + CW[c2 + ch] + CW[c4 + ch] + CW[c5 + ch];
          NBD[q * 3 + ch] = CW[d1 + ch] + CW[d2 + ch] + CW[d4 + ch] + CW[d5 + ch];
        }
      }
      // 1. blur, per component
      for (ch = 0; ch < 3; ch++) {
        var A11 = 0, A12 = 0, A22 = 0, b1 = 0, b2 = 0;
        for (q = 0; q < NN; q++) {
          if (!isData[q]) continue;
          var self = CW[E[(((q / DX) | 0) + 1) * W2 + (q % DX) + 1] * 3 + ch], yv = ZW[q * 3 + ch] - self, x1 = NB4[q * 3 + ch] - 4 * self, x2 = NBD[q * 3 + ch] - 4 * self;
          A11 += x1 * x1; A12 += x1 * x2; A22 += x2 * x2; b1 += x1 * yv; b2 += x2 * yv;
        }
        var det = A11 * A22 - A12 * A12, bt = 0, gm = 0;
        if (det) { bt = (b1 * A22 - b2 * A12) / det; gm = (A11 * b2 - A12 * b1) / det; }
        bt = Math.max(0, Math.min(0.22, bt)); gm = Math.max(0, Math.min(0.12, gm));
        beta[ch] = bt; gamma[ch] = gm; keep[ch] = 1 - 4 * bt - 4 * gm;
      }
      // 2. regional gains: U = a * (blurred color, back in RGB) + b
      var acc = new Float64Array(NR * 15), pw = [0, 0, 0];
      for (q = 0; q < NN; q++) {
        var rg3 = regionIdx[q] * 15, ob = E[(((q / DX) | 0) + 1) * W2 + (q % DX) + 1] * 3;
        for (ch = 0; ch < 3; ch++) pw[ch] = keep[ch] * CW[ob + ch] + beta[ch] * NB4[q * 3 + ch] + gamma[ch] * NBD[q * 3 + ch];
        for (ch = 0; ch < 3; ch++) {
          var pr = TW[ch] * pw[0] + TW[3 + ch] * pw[1] + TW[6 + ch] * pw[2], ov = U[q * 3 + ch], A5 = rg3 + ch * 5;
          acc[A5] += pr; acc[A5 + 1] += ov; acc[A5 + 2] += pr * pr; acc[A5 + 3] += pr * ov; acc[A5 + 4]++;
        }
      }
      for (i = 0; i < NR * 3; i++) {
        var n5 = acc[i * 5 + 4], sx = acc[i * 5], sy = acc[i * 5 + 1], sxx = acc[i * 5 + 2], sxy = acc[i * 5 + 3], den5 = n5 * sxx - sx * sx;
        if (n5 < 20 || den5 <= 0) continue;
        var aa = (n5 * sxy - sx * sy) / den5;
        if (aa < 0.3 || aa > 3) continue;
        gainA[i] = aa; gainB[i] = (sy - aa * sx) / n5;
      }
      normalize(); toW();
      // 3. decide again
      var next = new Uint8Array(E), changed = 0;
      for (q = 0; q < NN; q++) {
        if (!isData[q] || isFixed[q]) continue;
        var eq = (((q / DX) | 0) + 1) * W2 + (q % DX) + 1;
        next[eq] = decideW(
          (ZW[q * 3] - beta[0] * NB4[q * 3] - gamma[0] * NBD[q * 3]) / keep[0],
          (ZW[q * 3 + 1] - beta[1] * NB4[q * 3 + 1] - gamma[1] * NBD[q * 3 + 1]) / keep[1],
          (ZW[q * 3 + 2] - beta[2] * NB4[q * 3 + 2] - gamma[2] * NBD[q * 3 + 2]) / keep[2]);
        if (next[eq] !== E[eq]) changed++;
      }
      E = next;
      // lock every tile that now passes its checks: its cells become exact for the next pass
      if (lockTiles() === DATA_TILES.length) break;
      if (pass >= 1 && changed < NN * 0.0005) break; // settled
    }
    if (DBG.v) { DBG.v.beta = beta; DBG.v.gamma = gamma; DBG.v.LV = Array.from(LV); }

    // How sure is each cell? Per channel: how much closer the value is to its chosen level than to
    // the next nearest level; the cell gets its least sure channel. Used for erasures.
    var CONF = new Float32Array(NN), zz = [0, 0, 0];
    for (q = 0; q < NN; q++) {
      if (!isData[q] || isFixed[q]) continue;
      var eqc = (((q / DX) | 0) + 1) * W2 + (q % DX) + 1, cd = E[eqc];
      for (ch = 0; ch < 3; ch++) zz[ch] = (ZW[q * 3 + ch] - beta[ch] * NB4[q * 3 + ch] - gamma[ch] * NBD[q * 3 + ch]) / keep[ch];
      var r0 = TW[0] * zz[0] + TW[3] * zz[1] + TW[6] * zz[2], r1 = TW[1] * zz[0] + TW[4] * zz[1] + TW[7] * zz[2], r2 = TW[2] * zz[0] + TW[5] * zz[1] + TW[8] * zz[2];
      var rr = [r0, r1, r2], mc = 1e9;
      for (ch = 0; ch < 3; ch++) {
        var lvl = LVL[cd * 3 + ch], dsel = Math.abs(rr[ch] - LV[ch * L + lvl]), dalt = 1e9;
        for (var l3 = 0; l3 < L; l3++) if (l3 !== lvl) dalt = Math.min(dalt, Math.abs(rr[ch] - LV[ch * L + l3]));
        var mg = dalt - dsel; if (mg < mc) mc = mg;
      }
      CONF[q] = mc;
    }
    for (var ti = 0; ti < DATA_TILES.length; ti++) {
      if (DONE[ti]) continue;
      var tt = DATA_TILES[ti], o2 = tileOrigin(tt), ox = o2[0] - IN0, oy = o2[1] - IN0;
      for (y = 0; y < TILE; y++) for (x = 0; x < TILE; x++) { cells[y * TILE + x] = E[(oy + y + 1) * W2 + ox + x + 1]; tconf[y * TILE + x] = CONF[(oy + y) * DX + ox + x]; }
      if (DBG.v) DBG.v[tt] = Uint8Array.from(cells);
      var p = tileDecode(cells, tt, tconf);
      if (p && unitsOk(p)) { DONE[ti] = p; }
    }
    var packets = [], good = 0;
    for (ti = 0; ti < DATA_TILES.length; ti++) {
      if (!DONE[ti]) continue;
      good++;
      for (var u = 0; u < UNITS; u++) packets.push(DONE[ti].slice(u * UNIT, (u + 1) * UNIT));
    }
    return { found: true, packets: packets, tiles: DATA_TILES.length, good: good };
  }
  // every unit in a tile must carry a good CRC32 (catches the rare RS miscorrection)
  function unitsOk(p) {
    for (var u = 0; u < UNITS; u++) {
      var o = u * UNIT, c = crc32(p, o, o + UNIT - 4);
      if (((p[o + UNIT - 4] << 24) | (p[o + UNIT - 3] << 16) | (p[o + UNIT - 2] << 8) | p[o + UNIT - 1]) >>> 0 !== c) return false;
    }
    return true;
  }
  return {
    TX: TX, TY: TY, L: L, BITS: BITS, NX: NX, NY: NY, N: Math.max(NX, NY), PER_FRAME: DATA_TILES.length, UNITS: UNITS, S: UNIT_S,
    build: buildStatic, render: render, decodeAt: decodeAt, sampler: sampler, orient: orient, calibrate: calibrate,
    tileBytes: tileBytes, tileDecode: tileDecode, bytesToCells: bytesToCells, cellsToBytes: cellsToBytes
  };
  }

  function solveN(A, b) { // small dense solve, Gaussian elimination with pivoting
    var n = b.length, M4 = A.map(function (r, i) { return r.slice().concat([b[i]]); }), i, j, k;
    for (i = 0; i < n; i++) {
      var p = i; for (j = i + 1; j < n; j++) if (Math.abs(M4[j][i]) > Math.abs(M4[p][i])) p = j;
      if (Math.abs(M4[p][i]) < 1e-12) return null;
      var tmp = M4[i]; M4[i] = M4[p]; M4[p] = tmp;
      for (j = i + 1; j < n; j++) { var f = M4[j][i] / M4[i][i]; if (f) for (k = i; k <= n; k++) M4[j][k] -= f * M4[i][k]; }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) { var sum = M4[i][n]; for (j = i + 1; j < n; j++) sum -= M4[i][j] * x[j]; x[i] = sum / M4[i][i]; }
    return x;
  }
  function solve4(A, b) { // 4×4 linear solve (Gaussian elimination with pivoting)
    var M4 = A.map(function (r, i) { return r.slice().concat([b[i]]); }), n = 4, i, j, k;
    for (i = 0; i < n; i++) {
      var p = i; for (j = i + 1; j < n; j++) if (Math.abs(M4[j][i]) > Math.abs(M4[p][i])) p = j;
      if (Math.abs(M4[p][i]) < 1e-9) return null;
      var tmp = M4[i]; M4[i] = M4[p]; M4[p] = tmp;
      for (j = 0; j < n; j++) if (j !== i) { var f = M4[j][i] / M4[i][i]; for (k = i; k <= n; k++) M4[j][k] -= f * M4[i][k]; }
    }
    var x = []; for (i = 0; i < n; i++) x.push(M4[i][n] / M4[i][i]);
    return x;
  }
  function inv3(m) {
    var a = m[0][0], b = m[0][1], c = m[0][2], d = m[1][0], e = m[1][1], f = m[1][2], g = m[2][0], h = m[2][1], k = m[2][2];
    var A = e * k - f * h, B = -(d * k - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-6) return null;
    return [[A / det, -(b * k - c * h) / det, (b * f - c * e) / det], [B / det, (a * k - c * g) / det, -(a * f - c * d) / det], [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]];
  }

  var qrLib = (typeof qrcode !== 'undefined') ? qrcode : null;
  var LAYOUTS = {};
  function layout(TX, TY, L) {
    if (L === undefined) { L = TY; TY = TX; } // layout(T, L): square
    var key = TX + 'x' + TY + 'x' + (L || 2);
    return LAYOUTS[key] || (LAYOUTS[key] = make(TX, TY, L || 2));
  }
  // Every layout a sender may show: [tiles across, tiles down, levels per channel]
  var KNOWN = [[10, 6, 2], [10, 6, 4], [14, 8, 4], [6, 6, 2], [6, 6, 4], [8, 8, 4]];
  // Decode one camera frame: find the margin, work out which layout it is, read every tile.
  function decode(d, w, h) {
    var geo = findCorners(d, w, h);
    if (!geo) return { found: false };
    // The margin is M cells wide, so it gives the cell size; width and height then give the grid.
    var cell = geo.margin / M, gx = geo.width / cell, gy = geo.height / cell;
    var shapes = [];
    KNOWN.forEach(function (k) {
      var key = k[0] + 'x' + k[1];
      if (shapes.some(function (s2) { return s2.key === key; })) return;
      var NXk = TILE * k[0] + IN0 * 2, NYk = TILE * k[1] + IN0 * 2;
      shapes.push({ key: key, tx: k[0], ty: k[1], swap: false, err: Math.abs(NXk - gx) + Math.abs(NYk - gy) });
      if (NXk !== NYk) shapes.push({ key: key + 's', tx: k[0], ty: k[1], swap: true, err: Math.abs(NYk - gx) + Math.abs(NXk - gy) });
    });
    shapes.sort(function (a2, b2) { return a2.err - b2.err; });
    var cand = shapes.filter(function (s2) { return s2.err < shapes[0].err + 16; }).slice(0, 3);
    // geometry + orientation per candidate shape; best QR correlation wins
    var best = null;
    cand.forEach(function (c) {
      var Ly = layout(c.tx, c.ty, 2), S = Ly.sampler(d, w, h, geo, c.swap);
      if (!S) return;
      if (S.cellPx < 2.4) { if (!best) best = { far: true }; return; }
      var o = Ly.orient(S);
      if (!best || best.far || o.score > best.o.score) best = { tx: c.tx, ty: c.ty, S: S, o: o };
    });
    if (!best) return { found: false };
    if (best.far) return { found: true, far: true, packets: [] };
    if (best.o.score < 0.25) return { found: true, packets: [], lost: true };
    // 8 or 64 colors? The reference ring fits one color model far better than the other.
    var pick = null;
    KNOWN.forEach(function (k) {
      if (k[0] !== best.tx || k[1] !== best.ty) return;
      var Ly = layout(k[0], k[1], k[2]), cal = Ly.calibrate(best.S, best.o.r);
      if (cal && (!pick || cal.err < pick.cal.err)) pick = { Ly: Ly, cal: cal };
    });
    if (!pick) return { found: true, packets: [], lost: true };
    var r = pick.Ly.decodeAt(d, w, h, geo, { S: best.S, o: best.o, cal: pick.cal });
    r.tx = pick.Ly.TX; r.ty = pick.Ly.TY; r.levels = pick.Ly.L; r.layout = pick.Ly.TX + 'x' + pick.Ly.TY;
    return r;
  }
  var Turbo = {
    M: M, TILE: TILE, IN0: IN0, LINK: LINK, UNIT: UNIT, UNIT_S: UNIT_S, KNOWN: KNOWN,
    layout: layout,
    useQR: function (q) { qrLib = q; },
    decode: decode,
    debug: DBG,
    rsEncode: rsEncode, rsDecode: rsDecode, findCorners: findCorners
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Turbo;
  else G.Turbo = Turbo;
})(typeof self !== 'undefined' ? self : this);
