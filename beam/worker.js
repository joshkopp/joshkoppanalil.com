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
  maxNumberOfSymbols: 1,
  textMode: 'Plain'
};

// The color modes' error correction can run on the GPU (WebGPU). Whether that's faster depends on
// the phone, so the first color frames take turns between GPU and CPU and the quicker one stays.
// Only one worker per phone gets the GPU (the page decides): one device, one queue, no workers
// fighting over it. The others decode on the CPU alongside it.
var GPU = { dev: null, ready: null, times: { gpu: [], cpu: [] }, use: null };
function gpuWarm() {
  if (!GPU.ready) GPU.ready = BeamGPU.create().then(function (g) { GPU.dev = g; if (!g) GPU.use = 'cpu'; }).catch(function () { GPU.use = 'cpu'; });
  return GPU.ready;
}
async function colorDecode(px, w, h, force) {
  if (force === 'cpu') return Turbo.decode(px, w, h); // the benchmark page picks for itself
  if (force === 'gpu') { await gpuWarm(); return GPU.dev ? Turbo.decodeWith(px, w, h, GPU.dev.ldpc) : null; }
  var which = GPU.use;
  if (!which) { // still comparing: alternate, 4 frames each
    var tg = GPU.times.gpu, tc = GPU.times.cpu;
    if (tg.length >= 4 && tc.length >= 4) {
      var mean = function (a) { return a.reduce(function (x, y) { return x + y; }, 0) / a.length; };
      which = GPU.use = mean(tg) < mean(tc) * 0.9 ? 'gpu' : 'cpu';
    } else which = tg.length <= tc.length ? 'gpu' : 'cpu';
  }
  if (which === 'gpu' && GPU.dev && GPU.dev.lost) which = GPU.use = 'cpu';
  if (which === 'gpu' && !GPU.dev) return Turbo.decode(px, w, h); // GPU not ready yet
  var t0 = performance.now(), t;
  t = which === 'gpu' ? await Turbo.decodeWith(px, w, h, GPU.dev.ldpc) : Turbo.decode(px, w, h);
  // only frames that went as far as error correction say anything about which is faster
  if (!GPU.use && t && t.tiles) GPU.times[which].push(performance.now() - t0);
  return t;
}

self.onmessage = async function (e) {
  var m = e.data, text = null, found = false;
  if (m.warm) {
    try { await ZXingWASM.readBarcodes(new ImageData(8, 8), OPTS); } catch (_) {}
    if (m.gpu) { try { gpuWarm(); } catch (_) { GPU.use = 'cpu'; } } // in the background; CPU until it's ready
    else GPU.use = 'cpu';
    self.postMessage({ warm: true, offscreen: typeof OffscreenCanvas !== 'undefined' });
    return;
  }
  var px, t = null, t0 = performance.now(), modPx = 0;
  if (m.bitmap) {
    // the camera frame arrives as a GPU bitmap; read its pixels here, off the page's main thread
    try {
      if (!self.oc || self.oc.width !== m.w || self.oc.height !== m.h) { self.oc = new OffscreenCanvas(m.w, m.h); self.octx = self.oc.getContext('2d', { willReadFrequently: true }); }
      self.octx.drawImage(m.bitmap, 0, 0, m.w, m.h);
      m.bitmap.close();
      px = self.octx.getImageData(0, 0, m.w, m.h).data;
      m.buf = px.buffer;
    } catch (_) { self.postMessage({ seq: m.seq, text: null, found: false, bitmapFailed: true }); return; }
  } else px = new Uint8ClampedArray(m.buf);
  // Turbo first: finding its frame takes ~2 ms, so trying it on every frame is cheap.
  try { t = await colorDecode(px, m.w, m.h, m.force); }
  catch (_) { // the GPU failed (lost, or an error): this frame and all later ones go to the CPU
    if (!m.force) GPU.use = 'cpu';
    try { t = Turbo.decode(px, m.w, m.h); } catch (_2) { t = null; }
  }
  if (t && t.found && !t.far && !t.lost) { // a color frame: never needs the QR reader
    var bufs = t.packets.map(function (p) { return p.buffer; });
    self.postMessage({ seq: m.seq, turbo: true, packets: bufs, good: t.good, tiles: t.tiles, layout: t.layout, levels: t.levels, tx: t.tx, ty: t.ty, found: true, ldpc: m.force || GPU.use || (GPU.dev ? 'testing' : 'cpu'), ms: performance.now() - t0, buf: m.buf }, bufs.concat([m.buf]));
    return;
  }
  try {
    var res = await ZXingWASM.readBarcodes(new ImageData(px, m.w, m.h), OPTS);
    if (res.length) {
      found = true;
      if (res[0].isValid) { text = res[0].text; modPx = modulePx(res[0]); }
    }
  } catch (_) {}
  self.postMessage({
    seq: m.seq, text: text, found: found || !!(t && t.found), modPx: modPx,
    far: !!(t && t.far), turboSeen: !!(t && t.found && !t.lost), ms: performance.now() - t0, buf: m.buf
  }, [m.buf]);
};
