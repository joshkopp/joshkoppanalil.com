/* Beam Turbo: a custom color barcode built for screen-to-camera speed.
 *
 * Frame layout (in cells, N×N):
 *   white margin (M) · black ring (2) · color reference ring of 2×2 blocks (2) · interior (T×T tiles)
 * The margin, rings and the top-left tile (a small QR link to the receiver) never change,
 * so the camera always has a steady edge to lock onto and known colors to calibrate against.
 * The other tiles flash. Each one is a whole fountain-code packet with its own Reed-Solomon
 * and CRC, so when a camera catches the screen mid-refresh (rolling shutter), every tile that
 * came through clean still counts.
 *
 * Every cell is one of 8 colors (the corners of the RGB cube) = 3 bits.
 * Works in the browser (self.Turbo) and in Node (module.exports).
 */
(function (G) {
  'use strict';

  /* ---------- constants shared by every layout ---------- */
  var M = 3;                 // white margin
  var TILE = 31;             // cells per tile side
  var IN0 = M + 4;           // first interior cell (after the 2-cell black ring and the 2-cell reference ring)
  var BITS = 3;
  var MAXT = 6;              // biggest layout: 6×6 tiles
  var RAW = Math.floor(TILE * TILE * BITS / 8);   // 360 bytes a tile
  var RS_N = RAW / 2, RS_PAR = 30, RS_K = RS_N - RS_PAR; // two RS(180,150) blocks: fixes 15 bad bytes each
  var PAYLOAD = RS_K * 2;    // 300 bytes: one Beam packet (299) + 1 pad
  var PACKET = PAYLOAD - 1;
  var LINK = 'HTTPS://JOSHKOPPANALIL.COM/B';     // QR alphanumeric mode; /B redirects to the receiver
  var PALETTE = [[0, 0, 0], [0, 0, 255], [0, 255, 0], [0, 255, 255], [255, 0, 0], [255, 0, 255], [255, 255, 0], [255, 255, 255]];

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
  function rsDecode(cw) {
    var msg = Uint8Array.from(cw), synd = syndromes(msg);
    if (!synd) return msg;
    // Berlekamp-Massey
    var loc = [1], old = [1], i, j;
    for (i = 0; i < RS_PAR; i++) {
      var K = i + 1, delta = synd[K];
      for (j = 1; j < loc.length; j++) delta ^= mul(loc[loc.length - 1 - j], synd[K - j]);
      old = old.concat([0]);
      if (delta) {
        if (old.length > loc.length) { var nl = pScale(old, delta); old = pScale(loc, inv(delta)); loc = nl; }
        loc = pAdd(loc, pScale(old, delta));
      }
    }
    while (loc.length && loc[0] === 0) loc.shift();
    var errs = loc.length - 1;
    if (errs * 2 > RS_PAR || errs < 1) return null;
    // Chien search
    var rev = loc.slice().reverse(), pos = [], n = msg.length;
    for (i = 0; i < n; i++) if (pEval(rev, pow(2, i)) === 0) pos.push(n - 1 - i);
    if (pos.length !== errs) return null;
    // Forney
    var coef = pos.map(function (p) { return n - 1 - p; });
    var eloc = [1];
    for (i = 0; i < coef.length; i++) eloc = pMul(eloc, pAdd([1], [pow(2, coef[i]), 0]));
    var sr = synd.slice().reverse(), prod = pMul(sr, eloc), dl = eloc.length; // divide by x^(dl)
    var rem = prod.slice(prod.length - dl), evalP = rem.reverse(); // remainder, reversed back
    evalP = evalP.reverse();
    var X = coef.map(function (c) { return pow(2, c); });
    for (i = 0; i < X.length; i++) {
      var Xi = X[i], Xinv = inv(Xi), lp = 1;
      for (j = 0; j < X.length; j++) if (j !== i) lp = mul(lp, 1 ^ mul(Xinv, X[j]));
      var y = mul(Xi, pEval(evalP, Xinv));
      if (!lp) return null;
      msg[pos[i]] ^= div(y, lp);
    }
    return syndromes(msg) ? null : msg;
  }

  /* ---------- whitening, so no tile ever shows big flat areas ---------- */
  var WHITE = (function () {
    var w = [], s = 0x2545F491;
    for (var t = 0; t < MAXT * MAXT; t++) {
      var a = new Uint8Array(RAW);
      for (var i = 0; i < RAW; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; a[i] = s & 255; }
      w.push(a);
    }
    return w;
  })();

  /* ---------- tile <-> cells ---------- */
  function tileBytes(packet, t) { // 299-byte packet -> 360 raw bytes
    var pay = new Uint8Array(PAYLOAD); pay.set(packet.subarray(0, PAYLOAD));
    var a = new Uint8Array(RS_K), b = new Uint8Array(RS_K), i;
    for (i = 0; i < RS_K; i++) { a[i] = pay[2 * i]; b[i] = pay[2 * i + 1]; }
    var ca = rsEncode(a), cb = rsEncode(b), raw = new Uint8Array(RAW);
    for (i = 0; i < RS_N; i++) { raw[2 * i] = ca[i]; raw[2 * i + 1] = cb[i]; }
    var w = WHITE[t];
    for (i = 0; i < RAW; i++) raw[i] ^= w[i];
    return raw;
  }
  function bytesToCells(raw, out) { // out: Uint8Array(TILE*TILE) of color indexes
    var acc = 0, n = 0, bi = 0;
    for (var c = 0; c < TILE * TILE; c++) {
      if (n < BITS) { acc = (acc << 8) | (bi < raw.length ? raw[bi++] : 0); n += 8; }
      out[c] = (acc >> (n - BITS)) & 7; n -= BITS; acc &= (1 << n) - 1;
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
  function tileDecode(cells, t) { // -> 299-byte packet, or null
    var raw = cellsToBytes(cells), w = WHITE[t], i;
    for (i = 0; i < RAW; i++) raw[i] ^= w[i];
    var ca = new Uint8Array(RS_N), cb = new Uint8Array(RS_N);
    for (i = 0; i < RS_N; i++) { ca[i] = raw[2 * i]; cb[i] = raw[2 * i + 1]; }
    var da = rsDecode(ca); if (!da) return null;
    var db = rsDecode(cb); if (!db) return null;
    var p = new Uint8Array(PACKET);
    for (i = 0; i < RS_K; i++) { if (2 * i < PACKET) p[2 * i] = da[i]; if (2 * i + 1 < PACKET) p[2 * i + 1] = db[i]; }
    return p;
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
    var side = (Math.hypot(oc[1][0] - oc[0][0], oc[1][1] - oc[0][1]) + Math.hypot(oc[2][0] - oc[3][0], oc[2][1] - oc[3][1])) / 2;
    var margin = (Math.hypot(ic[0][0] - oc[0][0], ic[0][1] - oc[0][1]) + Math.hypot(ic[2][0] - oc[2][0], ic[2][1] - oc[2][1])) / (2 * Math.SQRT2);
    return { oc: oc, ic: ic, side: side, margin: margin };
  }
  function project(H, u, v) {
    var z = H[6] * u + H[7] * v + 1;
    return [(H[0] * u + H[1] * v + H[2]) / z, (H[3] * u + H[4] * v + H[5]) / z];
  }

  /* ---------- one layout = T×T tiles ---------- */
  var DBG = { v: null };
  function make(T) {
  var D = TILE * T;          // interior side
  var N = D + IN0 * 2;       // whole frame side
  var QR_TILE = 0;           // top-left tile holds the link
  var DATA_TILES = [];
  for (var t = 0; t < T * T; t++) if (t !== QR_TILE) DATA_TILES.push(t);
  /* ---------- the static part of the frame ---------- */
  var REF = []; // reference ring cells: {x, y, c, side}
  var STATIC = null, QRMAP = null;
  function buildStatic(qrcode) {
    if (STATIC) return STATIC;
    var s = new Uint8Array(N * N).fill(255), x, y;
    for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
      var d = Math.min(x, y, N - 1 - x, N - 1 - y);
      if (d < M) s[y * N + x] = 7;
      else if (d <= M + 1) s[y * N + x] = 0;
    }
    // reference ring: 2×2 blocks walked clockwise, cycling through the 8 colors.
    // Sampled at a block's center, a reference color stays pure even when the camera blurs.
    var lo = M + 2, hi = N - M - 4, k = 0, pts = [];
    for (x = lo; x < hi; x += 2) pts.push([x, lo, 0]);
    for (y = lo; y < hi; y += 2) pts.push([hi, y, 1]);
    for (x = hi; x > lo; x -= 2) pts.push([x, hi, 2]);
    for (y = hi; y > lo; y -= 2) pts.push([lo, y, 3]);
    REF.length = 0;
    pts.forEach(function (p) {
      var c = (k++ * 3) % 8;
      for (var j = 0; j < 4; j++) s[(p[1] + (j >> 1)) * N + p[0] + (j & 1)] = c;
      REF.push({ x: p[0] + 0.5, y: p[1] + 0.5, c: c, side: p[2] });
    });
    // QR link in the top-left tile, 1 module per cell, centered with a light quiet zone
    var q = qrcode(2, 'M'); q.addData(LINK, 'Alphanumeric'); q.make();
    var n = q.getModuleCount(), off = (TILE - n) >> 1;
    QRMAP = new Uint8Array(TILE * TILE);
    for (y = 0; y < TILE; y++) for (x = 0; x < TILE; x++) {
      var qy = y - off, qx = x - off;
      var dark = qy >= 0 && qx >= 0 && qy < n && qx < n && q.isDark(qy, qx);
      QRMAP[y * TILE + x] = dark ? 0 : 7;
      s[(IN0 + y) * N + IN0 + x] = dark ? 0 : 7;
    }
    return (STATIC = s);
  }
  function tileOrigin(t) { return [IN0 + (t % T) * TILE, IN0 + ((t / T) | 0) * TILE]; }

  /* ---------- sender: draw a frame (1 px per cell) ---------- */
  var tmpCells = new Uint8Array(TILE * TILE);
  function render(img, packets, qrcode) { // img: ImageData N×N; packets: one per data tile
    var s = buildStatic(qrcode), d = img.data, i, x, y;
    for (i = 0; i < N * N; i++) {
      var c = s[i]; if (c === 255) continue;
      var P = PALETTE[c]; d[i * 4] = P[0]; d[i * 4 + 1] = P[1]; d[i * 4 + 2] = P[2]; d[i * 4 + 3] = 255;
    }
    for (var k = 0; k < DATA_TILES.length; k++) {
      var t = DATA_TILES[k], o = tileOrigin(t);
      bytesToCells(tileBytes(packets[k], t), tmpCells);
      for (y = 0; y < TILE; y++) for (x = 0; x < TILE; x++) {
        var j = ((o[1] + y) * N + o[0] + x) * 4, C = PALETTE[tmpCells[y * TILE + x]];
        d[j] = C[0]; d[j + 1] = C[1]; d[j + 2] = C[2]; d[j + 3] = 255;
      }
    }
    return img;
  }

  // frame cell (x, y) in the sender's layout -> its position in the camera's square, for rotation r (0..3)
  function rot(x, y, r) {
    var c = N / 2, dx = x - c, dy = y - c;
    for (var k = 0; k < r; k++) { var t = dx; dx = -dy; dy = t; }
    return [c + dx, c + dy];
  }

  // Decode one camera frame, given where the margin's corners are.
  function decodeAt(d, w, h, geo, onlyScore) {
    var src = [[0, 0], [N, 0], [N, N], [0, N], [M, M], [N - M, M], [N - M, N - M], [M, N - M]];
    var H = homography(src, geo.oc.concat(geo.ic));
    if (!H) return { found: false };
    var cellPx = geo.side / N;
    if (cellPx < 2.6) return { found: true, far: true, packets: [] };
    var rad = Math.max(0, Math.min(2, Math.floor(cellPx * 0.2)));
    var H0 = H[0], H1 = H[1], H2 = H[2], H3 = H[3], H4 = H[4], H5 = H[5], H6 = H[6], H7 = H[7], HC = N / 2, S3 = [0, 0, 0];
    // average RGB around the center of frame cell (x, y) at rotation r, written into out[o..o+2]
    function sampleInto(x, y, r, out, o) {
      var dx = x + 0.5 - HC, dy = y + 0.5 - HC, u, v;
      if (r === 0) { u = HC + dx; v = HC + dy; } else if (r === 1) { u = HC - dy; v = HC + dx; } else if (r === 2) { u = HC - dx; v = HC - dy; } else { u = HC + dy; v = HC - dx; }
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
    function sample(x, y, r) { sampleInto(x, y, r, S3, 0); return S3; }
    if (!STATIC) buildStatic(qrLib);
    // which way up is it? The QR tile tells us.
    // Correlate the QR tile's brightness with the known QR pattern at each rotation; blur lowers
    // contrast but not correlation.
    var bestR = -1, bestScore = -1, second = -1, r, x, y;
    for (r = 0; r < 4; r++) {
      var sl = 0, sp = 0, sll = 0, spp = 0, slp = 0, nq = 0;
      for (y = 0; y < TILE; y++) for (x = 0; x < TILE; x++) {
        var c = sample(IN0 + x, IN0 + y, r), l = (c[0] + 2 * c[1] + c[2]) / 4, pv = QRMAP[y * TILE + x] ? 1 : 0;
        sl += l; sp += pv; sll += l * l; spp += pv * pv; slp += l * pv; nq++;
      }
      var cov = slp / nq - (sl / nq) * (sp / nq), vl = sll / nq - (sl / nq) * (sl / nq), vp = spp / nq - (sp / nq) * (sp / nq);
      var corr = vl > 0 && vp > 0 ? cov / Math.sqrt(vl * vp) : 0;
      if (corr > bestScore) { second = bestScore; bestScore = corr; bestR = r; } else if (corr > second) second = corr;
    }
    bestScore = bestScore - Math.max(0, second); // how clearly one rotation wins
    if (onlyScore) return { score: bestScore };
    if (bestScore < 0.25) return { found: true, packets: [], lost: true };
    r = bestR;
    // color calibration from the reference blocks, per side
    var cent = [], cnt = [], s, k, i;
    for (s = 0; s < 4; s++) { cent.push([]); cnt.push(new Array(8).fill(0)); for (k = 0; k < 8; k++) cent[s].push([0, 0, 0]); }
    for (i = 0; i < REF.length; i++) {
      var e = REF[i], v = sample(e.x, e.y, r), C = cent[e.side][e.c];
      C[0] += v[0]; C[1] += v[1]; C[2] += v[2]; cnt[e.side][e.c]++;
    }
    for (s = 0; s < 4; s++) for (k = 0; k < 8; k++) { var nn = cnt[s][k] || 1; cent[s][k][0] /= nn; cent[s][k][1] /= nn; cent[s][k][2] /= nn; }
    // black should be dark and white bright, or this isn't our frame
    var avgW = (cent[0][7][1] + cent[2][7][1]) / 2, avgK = (cent[0][0][1] + cent[2][0][1]) / 2;
    if (avgW - avgK < 40) return { found: true, packets: [], lost: true };

    // One global palette (the four sides averaged). Brightness and tint changes across the frame
    // are handled below by per-region gains, which is much cheaper than a palette per cell.
    var P = new Float32Array(24);
    for (k = 0; k < 8; k++) for (var ch = 0; ch < 3; ch++) P[k * 3 + ch] = (cent[0][k][ch] + cent[1][k][ch] + cent[2][k][ch] + cent[3][k][ch]) / 4;
    // channel "off" and "on" levels: every cell's R, G and B are independent bits
    var OFF = [0, 0, 0], ON = [0, 0, 0];
    for (k = 0; k < 8; k++) for (ch = 0; ch < 3; ch++) { if ((k >> (2 - ch)) & 1) ON[ch] += P[k * 3 + ch] / 4; else OFF[ch] += P[k * 3 + ch] / 4; }

    // Sample every interior cell once.
    var NI = D, W2 = NI + 2, obs = new Float32Array(NI * NI * 3), q;
    // decisions on a grid padded by one cell, so neighbours never need bounds checks; the pad holds the known ring colors
    var E = new Uint8Array(W2 * W2), isData = new Uint8Array(NI * NI);
    for (y = -1; y <= NI; y++) for (x = -1; x <= NI; x++) {
      var st = STATIC[(IN0 + y) * N + IN0 + x];
      E[(y + 1) * W2 + x + 1] = st === 255 ? 0 : st;
    }
    for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
      q = y * NI + x;
      sampleInto(IN0 + x, IN0 + y, r, obs, q * 3);
      if (STATIC[(IN0 + y) * N + IN0 + x] === 255) isData[q] = 1;
    }
    // Regions for gain: start from each region's own off/on levels per channel (bimodal split).
    var RG = T + 2, RS = NI / RG, gainA = new Float32Array(RG * RG * 3).fill(1), gainB = new Float32Array(RG * RG * 3);
    function regionOf(x0, y0) { return Math.min(RG - 1, (y0 / RS) | 0) * RG + Math.min(RG - 1, (x0 / RS) | 0); }
    (function () {
      var sum = new Float64Array(RG * RG * 3), n = new Float64Array(RG * RG), i2, ch2;
      for (q = 0; q < NI * NI; q++) { var rg = regionOf(q % NI, (q / NI) | 0); n[rg]++; for (ch2 = 0; ch2 < 3; ch2++) sum[rg * 3 + ch2] += obs[q * 3 + ch2]; }
      var HOFF = RG * RG * 6, lo2 = new Float64Array(HOFF * 2);
      for (q = 0; q < NI * NI; q++) {
        var rg2 = regionOf(q % NI, (q / NI) | 0);
        for (ch2 = 0; ch2 < 3; ch2++) {
          var v = obs[q * 3 + ch2], m = sum[rg2 * 3 + ch2] / n[rg2], at = (rg2 * 3 + ch2) * 2;
          if (v < m) { lo2[at] += v; lo2[at + 1]++; } else { lo2[HOFF + at] += v; lo2[HOFF + at + 1]++; }
        }
      }
      for (i2 = 0; i2 < RG * RG * 3; i2++) {
        var ch3 = i2 % 3, at2 = i2 * 2, H2 = HOFF;
        if (!lo2[at2 + 1] || !lo2[H2 + at2 + 1]) continue;
        var obsOff = lo2[at2] / lo2[at2 + 1], obsOn = lo2[H2 + at2] / lo2[H2 + at2 + 1];
        var a2 = (obsOn - obsOff) / ((ON[ch3] - OFF[ch3]) || 1);
        if (a2 < 0.3 || a2 > 3) continue;
        gainA[i2] = a2; gainB[i2] = obsOff - a2 * OFF[ch3];
      }
    })();
    var ga = new Float32Array(3), gb = new Float32Array(3);
    function gainAt(x0, y0) { // bilinear between region centers
      var u = Math.max(0, Math.min(RG - 1.001, (x0 + 0.5) / RS - 0.5)), v = Math.max(0, Math.min(RG - 1.001, (y0 + 0.5) / RS - 0.5));
      var i0 = u | 0, j0 = v | 0, fu = u - i0, fv = v - j0, i1 = i0 + 1, j1 = j0 + 1;
      for (var c = 0; c < 3; c++) {
        var a00 = gainA[(j0 * RG + i0) * 3 + c], a10 = gainA[(j0 * RG + i1) * 3 + c], a01 = gainA[(j1 * RG + i0) * 3 + c], a11 = gainA[(j1 * RG + i1) * 3 + c];
        var b00 = gainB[(j0 * RG + i0) * 3 + c], b10 = gainB[(j0 * RG + i1) * 3 + c], b01 = gainB[(j1 * RG + i0) * 3 + c], b11 = gainB[(j1 * RG + i1) * 3 + c];
        ga[c] = (a00 * (1 - fu) + a10 * fu) * (1 - fv) + (a01 * (1 - fu) + a11 * fu) * fv;
        gb[c] = (b00 * (1 - fu) + b10 * fu) * (1 - fv) + (b01 * (1 - fu) + b11 * fu) * fv;
      }
    }
    var Z = new Float32Array(NI * NI * 3);
    function normalize() {
      for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
        q = y * NI + x; gainAt(x, y);
        Z[q * 3] = (obs[q * 3] - gb[0]) / ga[0]; Z[q * 3 + 1] = (obs[q * 3 + 1] - gb[1]) / ga[1]; Z[q * 3 + 2] = (obs[q * 3 + 2] - gb[2]) / ga[2];
      }
    }
    function nearest(z0, z1, z2) {
      var bk = 0, bd = 1e12;
      for (var kk = 0; kk < 8; kk++) {
        var a0 = z0 - P[kk * 3], a1 = z1 - P[kk * 3 + 1], a2 = z2 - P[kk * 3 + 2], dd = a0 * a0 + a1 * a1 + a2 * a2;
        if (dd < bd) { bd = dd; bk = kk; }
      }
      return bk;
    }
    normalize();
    for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
      q = y * NI + x; if (isData[q]) E[(y + 1) * W2 + x + 1] = nearest(Z[q * 3], Z[q * 3 + 1], Z[q * 3 + 2]);
    }
    // Equalize, decision-directed. Each pass:
    //  1. how much neighbours bleed into a cell (beta for edges, gamma for corners): the camera's blur
    //  2. a local gain + offset per color channel, per region: glare, vignetting, tint across the frame
    //  3. subtract both, decide every cell again
    var NB4 = new Float32Array(NI * NI * 3), NBD = new Float32Array(NI * NI * 3), beta = 0, gamma = 0, keep = 1;
    for (var pass = 0; pass < 3; pass++) {
      for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
        q = y * NI + x; var e0 = (y + 1) * W2 + x + 1;
        var c1 = E[e0 - 1] * 3, c2 = E[e0 + 1] * 3, c4 = E[e0 - W2] * 3, c5 = E[e0 + W2] * 3;
        var d1 = E[e0 - W2 - 1] * 3, d2 = E[e0 - W2 + 1] * 3, d4 = E[e0 + W2 - 1] * 3, d5 = E[e0 + W2 + 1] * 3;
        for (ch = 0; ch < 3; ch++) {
          NB4[q * 3 + ch] = P[c1 + ch] + P[c2 + ch] + P[c4 + ch] + P[c5 + ch];
          NBD[q * 3 + ch] = P[d1 + ch] + P[d2 + ch] + P[d4 + ch] + P[d5 + ch];
        }
      }
      // 1. blur
      var A11 = 0, A12 = 0, A22 = 0, b1 = 0, b2 = 0;
      for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
        q = y * NI + x; if (!isData[q]) continue;
        var o = E[(y + 1) * W2 + x + 1] * 3;
        for (ch = 0; ch < 3; ch++) {
          var self = P[o + ch], yv = Z[q * 3 + ch] - self, x1 = NB4[q * 3 + ch] - 4 * self, x2 = NBD[q * 3 + ch] - 4 * self;
          A11 += x1 * x1; A12 += x1 * x2; A22 += x2 * x2; b1 += x1 * yv; b2 += x2 * yv;
        }
      }
      var det = A11 * A22 - A12 * A12;
      if (det) { beta = (b1 * A22 - b2 * A12) / det; gamma = (A11 * b2 - A12 * b1) / det; }
      beta = Math.max(0, Math.min(0.2, beta)); gamma = Math.max(0, Math.min(0.1, gamma));
      keep = 1 - 4 * beta - 4 * gamma;
      // 2. regional gains: obs = a * (blurred palette color) + b
      var acc = new Float64Array(RG * RG * 15);
      for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
        q = y * NI + x;
        var rg3 = regionOf(x, y) * 15, ob = E[(y + 1) * W2 + x + 1] * 3;
        for (ch = 0; ch < 3; ch++) {
          var pr = keep * P[ob + ch] + beta * NB4[q * 3 + ch] + gamma * NBD[q * 3 + ch], ov = obs[q * 3 + ch], A5 = rg3 + ch * 5;
          acc[A5] += pr; acc[A5 + 1] += ov; acc[A5 + 2] += pr * pr; acc[A5 + 3] += pr * ov; acc[A5 + 4]++;
        }
      }
      for (i = 0; i < RG * RG * 3; i++) {
        var n5 = acc[i * 5 + 4], sx = acc[i * 5], sy = acc[i * 5 + 1], sxx = acc[i * 5 + 2], sxy = acc[i * 5 + 3], den5 = n5 * sxx - sx * sx;
        if (n5 < 20 || den5 <= 0) continue;
        var aa = (n5 * sxy - sx * sy) / den5;
        if (aa < 0.3 || aa > 3) continue;
        gainA[i] = aa; gainB[i] = (sy - aa * sx) / n5;
      }
      normalize();
      // 3. decide again (all cells at once, from the previous pass's neighbours)
      var next = new Uint8Array(E);
      for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) {
        q = y * NI + x; if (!isData[q]) continue;
        next[(y + 1) * W2 + x + 1] = nearest((Z[q * 3] - beta * NB4[q * 3] - gamma * NBD[q * 3]) / keep, (Z[q * 3 + 1] - beta * NB4[q * 3 + 1] - gamma * NBD[q * 3 + 1]) / keep, (Z[q * 3 + 2] - beta * NB4[q * 3 + 2] - gamma * NBD[q * 3 + 2]) / keep);
      }
      E = next;
    }
    if (DBG.v) { DBG.v.beta = beta; DBG.v.gamma = gamma; }
    var dec = new Uint8Array(NI * NI);
    for (y = 0; y < NI; y++) for (x = 0; x < NI; x++) dec[y * NI + x] = E[(y + 1) * W2 + x + 1];

    var packets = [], good = 0, cells = new Uint8Array(TILE * TILE);
    for (var ti = 0; ti < DATA_TILES.length; ti++) {
      var t = DATA_TILES[ti], o2 = tileOrigin(t), ox = o2[0] - IN0, oy = o2[1] - IN0;
      for (y = 0; y < TILE; y++) for (x = 0; x < TILE; x++) cells[y * TILE + x] = dec[(oy + y) * NI + ox + x];
      if (DBG.v) DBG.v[t] = Uint8Array.from(cells);
      var p = tileDecode(cells, t);
      if (p) { packets.push(p); good++; }
    }
    return { found: true, packets: packets, tiles: DATA_TILES.length, good: good };
  }
  return {
    T: T, N: N, D: D, PER_FRAME: DATA_TILES.length,
    build: buildStatic, render: render, decodeAt: decodeAt
  };
  }
  var qrLib = (typeof qrcode !== 'undefined') ? qrcode : null;
  var LAYOUTS = {};
  function layout(T) { return LAYOUTS[T] || (LAYOUTS[T] = make(T)); }
  var SIZES = [4, 5, 6];
  // Decode one camera frame: find the margin, work out which layout it is, read every tile.
  function decode(d, w, h) {
    var geo = findCorners(d, w, h);
    if (!geo) return { found: false };
    // The margin is M cells wide, so it tells us the cell size, and the side tells us how many cells.
    var guess = geo.side / (geo.margin / M), best = null, bestErr = 1e9;
    for (var i = 0; i < SIZES.length; i++) {
      var Ly = layout(SIZES[i]), err = Math.abs(Ly.N - guess);
      if (err < bestErr) { bestErr = err; best = Ly; }
    }
    // close call? let the QR tile decide
    var cands = SIZES.map(layout).filter(function (Ly) { return Math.abs(Ly.N - guess) < bestErr + 14; });
    if (cands.length > 1) {
      var top = -1;
      cands.forEach(function (Ly) { var sc = Ly.decodeAt(d, w, h, geo, true).score || 0; if (sc > top) { top = sc; best = Ly; } });
    }
    var r = best.decodeAt(d, w, h, geo);
    r.layout = best.T;
    return r;
  }
  var Turbo = {
    M: M, TILE: TILE, IN0: IN0, PACKET: PACKET, S: PACKET - 15, PALETTE: PALETTE, LINK: LINK,
    layout: layout,
    useQR: function (q) { qrLib = q; },
    decode: decode,
    debug: DBG,
    rsEncode: rsEncode, rsDecode: rsDecode, tileBytes: tileBytes, tileDecode: tileDecode,
    bytesToCells: bytesToCells, cellsToBytes: cellsToBytes, findCorners: findCorners, luma: luma
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Turbo;
  else G.Turbo = Turbo;
})(typeof self !== 'undefined' ? self : this);
