/* Beam receiver: reads one camera frame at a time, off the main thread.
 * Turbo/Max frames go through Beam's own color-code decoder (turbo.js).
 * QR frames use ZXing-C++ compiled to WebAssembly (zxing-wasm, MIT / Apache-2.0), vendored in ./vendor. */
importScripts('vendor/zxing-reader.js', 'vendor/qrcode.js', 'turbo.js', 'gpu.js');
Turbo.useQR(qrcode);

ZXingWASM.prepareZXingModule({
  overrides: {
    locateFile: function (path, prefix) {
      return path.endsWith('.wasm') ? new URL('vendor/' + path, self.location.href).href : prefix + path;
    }
  },
  fireImmediately: true
});

// Pixels per QR module in this frame, so the page can scale frames down to what's needed:
// the QR reader's time grows with pixel count (measured ~4x faster at 1280 px than at 2880 px wide).
function modulePx(r) {
  var p = r.position, v = parseInt(r.version, 10);
  if (!p || !p.topLeft || !p.topRight || !p.bottomLeft) return 0;
  var n = v > 0 && v <= 40 ? v * 4 + 17 : 117; // Beam's QR modes are version 20 or 25
  var a = Math.hypot(p.topRight.x - p.topLeft.x, p.topRight.y - p.topLeft.y);
  var b = Math.hypot(p.bottomLeft.x - p.topLeft.x, p.bottomLeft.y - p.topLeft.y);
  return (a + b) / 2 / (n - 7); // corner points sit at the finder centers, 3.5 modules in from each edge
}

var OPTS = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 8, // Mega and Giga frames hold six codes, Tera eight
  textMode: 'Plain'
};

// The color modes' error correction can run on the GPU (WebGPU). Whether that's faster depends on
// the phone, so the first color frames take turns between GPU and CPU and the quicker one stays.
// Only one worker per phone gets the GPU (the page decides): one device, one queue, no workers
// fighting over it. The others decode on the CPU alongside it.
var GPU = { dev: null, ready: null, times: { gpu: [], cpu: [] }, use: null, retried: false };
function gpuWarm() {
  if (!GPU.ready) GPU.ready = BeamGPU.create().then(function (g) {
    GPU.dev = g;
    if (!g) { GPU.use = 'cpu'; return; }
    g.onlost = gpuLost;
  }).catch(function () { GPU.use = 'cpu'; });
  return GPU.ready;
}
// The GPU device went away: the CPU takes over at once. One new device is tried (if this worker had
// settled on the GPU, it goes back to it); if that one is lost too, the CPU keeps it for good.
function gpuLost() {
  var had = GPU.use;
  GPU.use = 'cpu'; GPU.dev = null; GPU.lostCount = (GPU.lostCount || 0) + 1;
  if (GPU.retried) return;
  GPU.retried = true; GPU.ready = null;
  gpuWarm().then(function () { if (GPU.dev && !GPU.dev.lost) GPU.use = had === 'cpu' ? 'cpu' : had; });
}
// Sampling width (see sampler() in turbo.js). Some phone cameras alias the screen's subpixels into
// false colors: then a frame is found but no tile reads with single-pixel samples, and averaging
// fixes it. Blurry cameras are the other way round. So when a color frame is found but reads nothing,
// it's tried again the other way; whichever reads tiles becomes this decoder's default.
var WIDE = false;
async function colorDecode(px, w, h, force) {
  var t = await colorDecodeOnce(px, w, h, force, WIDE);
  if (t && t.found && !t.far && !t.lost && t.tiles && !t.good) {
    var t2 = await colorDecodeOnce(px, w, h, force, !WIDE);
    if (t2 && t2.good > 0) { WIDE = !WIDE; t2.retried = true; return t2; }
  }
  return t;
}
async function colorDecodeOnce(px, w, h, force, wide) {
  var opt = { wide: wide };
  if (force === 'cpu') return Turbo.decode(px, w, h, opt); // the benchmark page picks for itself
  if (force === 'gpu') { await gpuWarm(); return GPU.dev ? Turbo.decodeWith(px, w, h, GPU.dev.ldpc, opt) : null; }
  var which = GPU.use;
  if (!which) { // still comparing: alternate, 4 frames each
    var tg = GPU.times.gpu, tc = GPU.times.cpu;
    if (tg.length >= 4 && tc.length >= 4) {
      var mean = function (a) { return a.reduce(function (x, y) { return x + y; }, 0) / a.length; };
      which = GPU.use = mean(tg) < mean(tc) * 0.9 ? 'gpu' : 'cpu';
    } else which = tg.length <= tc.length ? 'gpu' : 'cpu';
  }
  if (which === 'gpu' && GPU.dev && GPU.dev.lost) which = GPU.use = 'cpu';
  if (which === 'gpu' && !GPU.dev) return Turbo.decode(px, w, h, opt); // GPU not ready yet
  var t0 = performance.now(), t;
  t = which === 'gpu' ? await Turbo.decodeWith(px, w, h, GPU.dev.ldpc, opt) : Turbo.decode(px, w, h, opt);
  // only frames that went as far as error correction say anything about which is faster
  if (!GPU.use && t && t.tiles) GPU.times[which].push(performance.now() - t0);
  return t;
}

// Every Beam QR code in the frame (Mega/Giga/Tera frames hold several).
async function readQR(px, w, h, ds) {
  var t0 = performance.now(), out = { found: false, texts: [], modPx: 0, ms: 0, box: null };
  OPTS.tryDownscale = ds !== false; // the page says when smaller sizes can't help (small modules)
  try {
    var res = await ZXingWASM.readBarcodes(new ImageData(px, w, h), OPTS);
    if (res.length) out.found = true;
    res.forEach(function (r) {
      if (!(r.isValid && r.text)) return;
      out.texts.push(r.text); if (!out.modPx) out.modPx = modulePx(r);
      // where the codes are (frame pixels), so the page can crop the next frames to them
      var P = r.position, b = out.box || (out.box = [w, h, 0, 0]);
      [P.topLeft, P.topRight, P.bottomLeft, P.bottomRight].forEach(function (c) {
        if (c.x < b[0]) b[0] = c.x; if (c.y < b[1]) b[1] = c.y; if (c.x > b[2]) b[2] = c.x; if (c.y > b[3]) b[3] = c.y;
      });
    });
  } catch (_) {}
  out.ms = performance.now() - t0;
  return out;
}

// The camera frame as a VideoFrame: copy its planes straight out (no GPU readback) and turn them
// into RGBA here. Tables for the YUV -> RGB step, per color matrix and range.
var YUV = {};
function yuvTables(matrix, full) {
  var key = matrix + (full ? 'F' : 'L');
  if (YUV[key]) return YUV[key];
  var kr = 0.2126, kb = 0.0722; // BT.709
  if (matrix === 'smpte170m' || matrix === 'bt470bg') { kr = 0.299; kb = 0.114; }
  else if (matrix === 'bt2020-ncl') { kr = 0.2627; kb = 0.0593; }
  var kg = 1 - kr - kb, ys = full ? 1 : 255 / 219, cs = full ? 1 : 255 / 224, y0 = full ? 0 : 16;
  var T = { Y: new Float32Array(256), RV: new Float32Array(256), GU: new Float32Array(256), GV: new Float32Array(256), BU: new Float32Array(256) };
  for (var i = 0; i < 256; i++) {
    var c = (i - 128) * cs;
    T.Y[i] = (i - y0) * ys; // (writes to the clamped array round and clamp)
    T.RV[i] = 2 * (1 - kr) * c;
    T.GU[i] = -2 * kb * (1 - kb) / kg * c;
    T.GV[i] = -2 * kr * (1 - kr) / kg * c;
    T.BU[i] = 2 * (1 - kb) * c;
  }
  return (YUV[key] = T);
}
async function framePixels(frame, w, h) {
  var fmt = frame.format;
  if (!fmt) throw new Error('no CPU copy of this frame');
  var size = frame.allocationSize();
  if (!self.vfBuf || self.vfBuf.length < size) self.vfBuf = new Uint8Array(size);
  var L = await frame.copyTo(self.vfBuf), cs = frame.colorSpace || {};
  var W = frame.visibleRect.width, H = frame.visibleRect.height;
  frame.close();
  if (W !== w || H !== h) throw new Error('frame size');
  var n = w * h * 4, out = self.vfPx && self.vfPx.length === n ? self.vfPx : (self.vfPx = new Uint8ClampedArray(n)), src = self.vfBuf;
  var x, y, o, i;
  if (fmt === 'RGBA' || fmt === 'RGBX' || fmt === 'BGRA' || fmt === 'BGRX') {
    var bgr = fmt[0] === 'B', st = L[0].stride;
    for (y = 0; y < h; y++) {
      i = L[0].offset + y * st; o = y * w * 4;
      for (x = 0; x < w; x++, i += 4, o += 4) {
        out[o] = src[bgr ? i + 2 : i]; out[o + 1] = src[i + 1]; out[o + 2] = src[bgr ? i : i + 2]; out[o + 3] = 255;
      }
    }
    return out;
  }
  if (fmt !== 'NV12' && fmt !== 'I420') throw new Error('format ' + fmt);
  var T = yuvTables(cs.matrix || 'bt709', !!cs.fullRange), TY = T.Y, RV = T.RV, GU = T.GU, GV = T.GV, BU = T.BU;
  var yo = L[0].offset, ys = L[0].stride, nv = fmt === 'NV12';
  var uo = L[1].offset, us = L[1].stride, vo = nv ? 0 : L[2].offset, vs = nv ? 0 : L[2].stride;
  for (y = 0; y < h; y++) {
    var yr = yo + y * ys, cr = (y >> 1), ur = uo + cr * us, vr = nv ? 0 : vo + cr * vs;
    o = y * w * 4;
    for (x = 0; x < w; x++, o += 4) {
      var u, v, cx = x >> 1;
      if (nv) { u = src[ur + 2 * cx]; v = src[ur + 2 * cx + 1]; } else { u = src[ur + cx]; v = src[vr + cx]; }
      var Y = TY[src[yr + x]];
      out[o] = Y + RV[v]; out[o + 1] = Y + GU[u] + GV[v]; out[o + 2] = Y + BU[u]; out[o + 3] = 255;
    }
  }
  return out;
}

self.onmessage = async function (e) {
  var m = e.data, text = null, texts = null, found = false;
  if (m.loseGpu) { if (GPU.dev) GPU.dev.destroy(); return; } // tests: act as if the GPU went away
  if (m.warm) {
    try { await ZXingWASM.readBarcodes(new ImageData(8, 8), OPTS); } catch (_) {}
    if (m.gpu) { try { gpuWarm(); } catch (_) { GPU.use = 'cpu'; } } // in the background; CPU until it's ready
    else GPU.use = 'cpu';
    self.postMessage({ warm: true, offscreen: typeof OffscreenCanvas !== 'undefined' });
    return;
  }
  // timings for the debug readout. Absolute times (timeOrigin + now) so the page can line them up
  // with its own clock; durations in ms.
  var t0 = performance.now(), T = { recv: performance.timeOrigin + t0 };
  var px, t = null, modPx = 0, box = null;
  if (m.bitmap) {
    // the camera frame arrives as a GPU bitmap; read its pixels here, off the page's main thread
    try {
      if (!self.oc || self.oc.width !== m.w || self.oc.height !== m.h) { self.oc = new OffscreenCanvas(m.w, m.h); self.octx = self.oc.getContext('2d', { willReadFrequently: true }); }
      self.octx.drawImage(m.bitmap, 0, 0, m.w, m.h);
      m.bitmap.close();
      px = self.octx.getImageData(0, 0, m.w, m.h).data;
    } catch (_) { try { m.bitmap.close(); } catch (_2) {} self.postMessage({ seq: m.seq, text: null, found: false, bitmapFailed: true }); return; }
  } else if (m.frame) {
    try { px = await framePixels(m.frame, m.w, m.h); }
    catch (err) { try { m.frame.close(); } catch (_2) {} self.postMessage({ seq: m.seq, text: null, found: false, frameFailed: String(err && err.message || err) }); return; }
  } else px = new Uint8ClampedArray(m.buf);
  var t1 = performance.now(); T.pixels = t1 - t0;
  var gs = GPU.dev && GPU.dev.stats, g0 = gs ? { b: gs.batches, u: gs.upload, c: gs.compute, w: gs.wait, k: gs.copy } : null;
  // Turbo first: finding its frame takes ~2 ms, so trying it on every frame is cheap.
  try { t = await colorDecode(px, m.w, m.h, m.force); }
  catch (_) { // the GPU failed (lost, or an error): this frame and all later ones go to the CPU
    if (!m.force) GPU.use = 'cpu';
    try { t = Turbo.decode(px, m.w, m.h, { wide: WIDE }); } catch (_2) { t = null; }
  }
  var t2 = performance.now(); T.color = t2 - t1;
  if (t && t.ldpcMs) T.ldpcCpu = t.ldpcMs;
  if (g0 && gs.batches > g0.b) T.gpu = { upload: gs.upload - g0.u, compute: gs.compute - g0.c, wait: gs.wait - g0.w, copy: gs.copy - g0.k, stamps: GPU.dev.timestamps };
  // (the pixels stay here: the page has no use for them, so nothing big crosses back)
  var colorFrame = t && t.found && !t.far && !t.lost;
  // A color frame that read nothing may not be a color frame at all: a frame of several QR codes
  // can look like one to the color detector (white margin, a QR in the corner). Give the QR reader
  // a look before giving up on it; real QR codes (not the color code's own corner link) win.
  if (colorFrame && !t.good) {
    var alt = await readQR(px, m.w, m.h, m.ds);
    if (alt.texts.some(function (x) { return x.toUpperCase() !== Turbo.LINK; })) {
      colorFrame = false; found = true; texts = alt.texts; text = texts[0]; modPx = alt.modPx; box = alt.box; T.qr = alt.ms; T.qrRetry = true;
    }
  }
  if (colorFrame) { // a color frame: never needs the QR reader
    var bufs = t.packets.map(function (p) { return p.buffer; });
    T.done = performance.timeOrigin + performance.now();
    self.postMessage({ seq: m.seq, turbo: true, packets: bufs, good: t.good, tiles: t.tiles, layout: t.layout, levels: t.levels, tx: t.tx, ty: t.ty, found: true, ldpc: m.force || GPU.use || (GPU.dev ? 'testing' : 'cpu'), gpuLost: GPU.lostCount || 0, wide: WIDE, ms: performance.now() - t0, T: T }, bufs);
    return;
  }
  if (!T.qrRetry) {
    var q = await readQR(px, m.w, m.h, m.ds);
    found = q.found; texts = q.texts; text = texts[0] || null; modPx = q.modPx; T.qr = q.ms; box = q.box;
  }
  T.done = performance.timeOrigin + performance.now();
  self.postMessage({
    seq: m.seq, text: text, texts: texts && texts.length > 1 ? texts : null, found: found || !!(t && t.found), modPx: modPx, box: box,
    far: !!(t && t.far), turboSeen: !!(t && t.found && !t.lost), ms: performance.now() - t0, T: T
  });
};
