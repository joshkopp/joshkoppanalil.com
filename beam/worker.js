/* Beam receiver: reads one QR code per camera frame, off the main thread.
 * Uses ZXing-C++ compiled to WebAssembly (zxing-wasm, MIT / Apache-2.0), vendored in ./vendor. */
importScripts('vendor/zxing-reader.js');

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
  try {
    var res = await ZXingWASM.readBarcodes(new ImageData(new Uint8ClampedArray(m.buf), m.w, m.h), OPTS);
    if (res.length) { found = true; if (res[0].isValid) text = res[0].text; }
  } catch (_) {}
  self.postMessage({ seq: m.seq, text: text, found: found, buf: m.buf }, [m.buf]);
};
