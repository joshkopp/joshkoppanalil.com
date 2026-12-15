/* Beam receiver: reads one camera frame at a time, off the main thread.
 * Turbo/Max frames go through Beam's own color-code decoder (turbo.js).
 * QR frames use ZXing-C++ compiled to WebAssembly (zxing-wasm, MIT / Apache-2.0), vendored in ./vendor. */
importScripts('vendor/zxing-reader.js', 'vendor/qrcode.js', 'turbo.js');
Turbo.useQR(qrcode);

ZXingWASM.prepareZXingModule({
  overrides: {
    locateFile: function (path, prefix) {
      return path.endsWith('.wasm') ? new URL('vendor/' + path, self.location.href).href : prefix + path;
    }
  },
  fireImmediately: true
});

var OPTS = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 1,
  textMode: 'Plain'
};

self.onmessage = async function (e) {
  var m = e.data, text = null, found = false;
  if (m.warm) { try { await ZXingWASM.readBarcodes(new ImageData(8, 8), OPTS); } catch (_) {} self.postMessage({ warm: true }); return; }
  var px = new Uint8ClampedArray(m.buf), t = null;
  // Turbo first: finding its frame takes ~2 ms, so trying it on every frame is cheap.
  try { t = Turbo.decode(px, m.w, m.h); } catch (_) { t = null; }
  if (t && t.found && !t.far && !t.lost && t.packets.length) {
    var bufs = t.packets.map(function (p) { return p.buffer; });
    self.postMessage({ seq: m.seq, turbo: true, packets: bufs, good: t.good, tiles: t.tiles, found: true, buf: m.buf }, bufs.concat([m.buf]));
    return;
  }
  try {
    var res = await ZXingWASM.readBarcodes(new ImageData(px, m.w, m.h), OPTS);
    if (res.length) { found = true; if (res[0].isValid) text = res[0].text; }
  } catch (_) {}
  self.postMessage({
    seq: m.seq, text: text, found: found || !!(t && t.found),
    far: !!(t && t.far), turboSeen: !!(t && t.found && !t.lost), buf: m.buf
  }, [m.buf]);
};
