/* Beam: LDPC decoding on the GPU (WebGPU), for the color modes.
 * Every tile in a frame is decoded at once: one GPU thread per check, then one per bit, repeated
 * (flooding min-sum, the parallel form of what turbo.js does on the CPU). The CPU still does the
 * cheap parts: skipping tiles that are already right or hopeless, and checking the answers.
 * Works in a page or a worker. BeamGPU.create() resolves to null where WebGPU isn't available. */
(function (G) {
  'use strict';
  var WG = 64;
  var SHADER = [
    'struct P { n: u32, m: u32, e: u32, b: u32, words: u32 };',
    '@group(0) @binding(0) var<uniform> p: P;',
    '@group(0) @binding(1) var<storage, read> cstart: array<u32>;',
    '@group(0) @binding(2) var<storage, read> ev: array<u32>;',
    '@group(0) @binding(3) var<storage, read> vstart: array<u32>;',
    '@group(0) @binding(4) var<storage, read> vedge: array<u32>;',
    '@group(0) @binding(5) var<storage, read> llr: array<f32>;',
    '@group(0) @binding(6) var<storage, read_write> r: array<f32>;',
    '@group(0) @binding(7) var<storage, read_write> lt: array<f32>;',
    '@group(0) @binding(8) var<storage, read_write> hard: array<u32>;',
    // check update: new message on every edge from the other edges of the same check (normalized min-sum)
    '@compute @workgroup_size(' + WG + ') fn checks(@builtin(global_invocation_id) id: vec3<u32>) {',
    '  let g = id.x + id.y * 65535u * ' + WG + 'u; if (g >= p.m * p.b) { return; }',
    '  let b = g / p.m; let j = g % p.m; let vo = b * p.n; let eo = b * p.e;',
    '  var min1 = 1e9; var min2 = 1e9; var idx = 0u; var sgn = 0u;',
    '  for (var e = cstart[j]; e < cstart[j + 1u]; e++) {',
    '    var q = lt[vo + ev[e]] - r[eo + e];',
    '    if (q < 0.0) { sgn ^= 1u; q = -q; }',
    '    if (q < min1) { min2 = min1; min1 = q; idx = e; } else if (q < min2) { min2 = q; }',
    '  }',
    '  for (var e = cstart[j]; e < cstart[j + 1u]; e++) {',
    '    let q = lt[vo + ev[e]] - r[eo + e];',
    '    var mag = select(min1, min2, e == idx) * 0.8;',
    '    if ((sgn ^ select(0u, 1u, q < 0.0)) == 1u) { mag = -mag; }',
    '    r[eo + e] = mag;',
    '  }',
    '}',
    // bit update: channel value plus everything its checks say
    '@compute @workgroup_size(' + WG + ') fn bits(@builtin(global_invocation_id) id: vec3<u32>) {',
    '  let g = id.x + id.y * 65535u * ' + WG + 'u; if (g >= p.n * p.b) { return; }',
    '  let b = g / p.n; let v = g % p.n; let eo = b * p.e;',
    '  var s = llr[g];',
    '  for (var i = vstart[v]; i < vstart[v + 1u]; i++) { s += r[eo + vedge[i]]; }',
    '  lt[g] = s;',
    '}',
    // pack hard decisions, 32 bits per word
    '@compute @workgroup_size(' + WG + ') fn pack(@builtin(global_invocation_id) id: vec3<u32>) {',
    '  let g = id.x + id.y * 65535u * ' + WG + 'u; if (g >= p.words * p.b) { return; }',
    '  let b = g / p.words; let w = g % p.words; var x = 0u;',
    '  for (var i = 0u; i < 32u; i++) { let v = w * 32u + i; if (v < p.n && lt[b * p.n + v] < 0.0) { x |= 1u << i; } }',
    '  hard[g] = x;',
    '}'
  ].join('\n');

  async function create() {
    var nav = typeof navigator !== 'undefined' ? navigator : null;
    if (!nav || !nav.gpu) return null;
    var adapter, device;
    try {
      adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      // timestamps, where offered, let the debug readout split GPU compute from waiting on readback
      var ts = adapter.features && adapter.features.has('timestamp-query');
      device = await adapter.requestDevice(ts ? { requiredFeatures: ['timestamp-query'] } : undefined);
    } catch (_) { return null; }
    var lost = false, api = null;
    // Lost device (driver reset, memory pressure, tab in the background): stop at once, free what we
    // hold, and tell the worker, which moves to the CPU (and may try one new device).
    device.lost.then(function () {
      lost = true;
      try { cleanup(); } catch (_) {}
      if (api && api.onlost) api.onlost();
    });
    var stamps = ts ? { set: device.createQuerySet({ type: 'timestamp', count: 2 }), buf: device.createBuffer({ size: 256, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) } : null;
    // per-batch timings (ms), summed until the worker reads and clears them
    var stats = { batches: 0, upload: 0, compute: 0, wait: 0, copy: 0 };
    var module = device.createShaderModule({ code: SHADER });
    var layout = device.createBindGroupLayout({
      entries: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(function (i) {
        return { binding: i, visibility: GPUShaderStage.COMPUTE, buffer: { type: i === 0 ? 'uniform' : i <= 5 ? 'read-only-storage' : 'storage' } };
      })
    });
    var pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    function pipe(name) { return device.createComputePipeline({ layout: pl, compute: { module: module, entryPoint: name } }); }
    var P = { checks: pipe('checks'), bits: pipe('bits'), pack: pipe('pack') };
    var graphs = new Map(), scratch = null, staging = null, hdBuf = null, words = null;

    function buf(data, usage) {
      var b = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    }
    // the code's graph, uploaded once per code
    function graph(ld) {
      var g = graphs.get(ld);
      if (g) return g;
      var n = ld.n, m = ld.m, E = ld.edges, st = ld.start, ev = ld.ev;
      var deg = new Uint32Array(n + 1), i, e;
      for (e = 0; e < E; e++) deg[ev[e] + 1]++;
      for (i = 0; i < n; i++) deg[i + 1] += deg[i];
      var vstart = Uint32Array.from(deg), fill = Uint32Array.from(deg), vedge = new Uint32Array(E);
      for (e = 0; e < E; e++) vedge[fill[ev[e]]++] = e;
      var S = GPUBufferUsage.STORAGE;
      g = { n: n, m: m, E: E, words: Math.ceil(n / 32), cstart: buf(Uint32Array.from(st), S), ev: buf(Uint32Array.from(ev), S), vstart: buf(vstart, S), vedge: buf(vedge, S) };
      graphs.set(ld, g);
      return g;
    }
    // per-batch buffers, kept and regrown as needed
    function room(g, b) {
      var need = { llr: g.n * b * 4, r: g.E * b * 4, hard: g.words * b * 4 };
      if (scratch && scratch.llr.size >= need.llr && scratch.r.size >= need.r && scratch.hard.size >= need.hard) return scratch;
      if (scratch) ['llr', 'r', 'lt', 'hard', 'read'].forEach(function (k) { scratch[k].destroy(); });
      var S = GPUBufferUsage.STORAGE, C = GPUBufferUsage.COPY_DST, R = GPUBufferUsage.COPY_SRC;
      need.read = ((need.hard + 7) & ~7) + 16; // results, then two 8-byte timestamps
      scratch = {
        llr: device.createBuffer({ size: need.llr, usage: S | C }),
        r: device.createBuffer({ size: need.r, usage: S | C }),
        lt: device.createBuffer({ size: need.llr, usage: S | C }),
        hard: device.createBuffer({ size: need.hard, usage: S | R }),
        read: device.createBuffer({ size: need.read, usage: GPUBufferUsage.MAP_READ | C }),
        params: scratch ? scratch.params : device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | C })
      };
      return scratch;
    }
    function groups(pass, count) {
      var w = Math.ceil(count / WG);
      pass.dispatchWorkgroups(Math.min(w, 65535), Math.ceil(w / 65535));
    }
    function cleanup() { // free every GPU buffer we made
      if (scratch) ['llr', 'r', 'lt', 'hard', 'read', 'params'].forEach(function (k) { try { scratch[k].destroy(); } catch (_) {} });
      scratch = null;
      graphs.forEach(function (g) { ['cstart', 'ev', 'vstart', 'vedge'].forEach(function (k) { try { g[k].destroy(); } catch (_) {} }); });
      graphs.clear();
      if (stamps) { try { stamps.buf.destroy(); stamps.set.destroy(); } catch (_) {} stamps = null; }
      staging = null; words = null;
    }
    var queue = Promise.resolve();
    // req: { ld, iters, maxUnsat, llrs: [Float32Array(n)] } -> Promise<[Uint8Array(k) | null]>
    function ldpc(req) {
      var run = queue.then(function () { return decodeBatch(req); });
      queue = run.catch(function () {});
      return run;
    }
    async function decodeBatch(req) {
      var ld = req.ld, n = ld.n, k = ld.k, out = new Array(req.llrs.length).fill(null), send = [];
      if (!hdBuf || hdBuf.length !== n) hdBuf = new Uint8Array(n); // one scratch array, reused per tile
      var hd = hdBuf;
      // the cheap cases stay on the CPU: already correct, or too damaged to bother with
      req.llrs.forEach(function (l, i) {
        for (var v = 0; v < n; v++) hd[v] = l[v] < 0 ? 1 : 0;
        var bad = ld.unsatisfied(hd);
        if (!bad) out[i] = hd.slice(0, k);
        else if (!req.maxUnsat || bad <= ld.m * req.maxUnsat) send.push(i);
      });
      if (!send.length) return out;
      if (lost) throw new Error('GPU lost'); // the worker then decodes this frame on the CPU
      var t0 = performance.now();
      var g = graph(ld), b = send.length, sc = room(g, b);
      // one staging array, kept and regrown as needed (not a new one per batch)
      if (!staging || staging.length < n * b) staging = new Float32Array(n * b);
      send.forEach(function (i, j) { staging.set(req.llrs[i], j * n); });
      device.queue.writeBuffer(sc.llr, 0, staging, 0, n * b);
      device.queue.writeBuffer(sc.lt, 0, staging, 0, n * b);
      device.queue.writeBuffer(sc.params, 0, new Uint32Array([n, g.m, g.E, b, g.words, 0, 0, 0]));
      var bind = device.createBindGroup({
        layout: layout,
        entries: [sc.params, g.cstart, g.ev, g.vstart, g.vedge, sc.llr, sc.r, sc.lt, sc.hard].map(function (x, i) { return { binding: i, resource: { buffer: x } }; })
      });
      var enc = device.createCommandEncoder();
      enc.clearBuffer(sc.r, 0, g.E * b * 4); // check messages start at zero, cleared on the GPU
      var pass = enc.beginComputePass(stamps ? { timestampWrites: { querySet: stamps.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
      pass.setBindGroup(0, bind);
      // flooding needs about twice the rounds of the CPU's layered schedule
      for (var it = 0; it < req.iters * 2; it++) {
        pass.setPipeline(P.checks); groups(pass, g.m * b);
        pass.setPipeline(P.bits); groups(pass, n * b);
      }
      pass.setPipeline(P.pack); groups(pass, g.words * b);
      pass.end();
      var bytes = g.words * b * 4, tsAt = (bytes + 7) & ~7;
      enc.copyBufferToBuffer(sc.hard, 0, sc.read, 0, bytes);
      if (stamps) { enc.resolveQuerySet(stamps.set, 0, 2, stamps.buf, 0); enc.copyBufferToBuffer(stamps.buf, 0, sc.read, tsAt, 16); }
      if (lost) throw new Error('GPU lost'); // don't submit to a device that's gone
      device.queue.submit([enc.finish()]);
      var t1 = performance.now();
      await sc.read.mapAsync(GPUMapMode.READ, 0, stamps ? tsAt + 16 : bytes);
      var t2 = performance.now();
      if (!words || words.length < bytes / 4) words = new Uint32Array(bytes / 4); // kept between batches
      words.set(new Uint32Array(sc.read.getMappedRange(0, bytes)));
      if (stamps) {
        var tsv = new BigUint64Array(sc.read.getMappedRange(tsAt, 16));
        var ns = Number(tsv[1] - tsv[0]);
        if (ns > 0 && ns < 1e10) stats.compute += ns / 1e6;
      }
      sc.read.unmap();
      stats.batches++; stats.upload += t1 - t0; stats.wait += t2 - t1; stats.copy += performance.now() - t2;
      send.forEach(function (i, j) {
        var o = j * g.words;
        for (var v = 0; v < n; v++) hd[v] = (words[o + (v >> 5)] >>> (v & 31)) & 1;
        if (!ld.unsatisfied(hd)) out[i] = hd.slice(0, k); // only answers that satisfy every check
      });
      return out;
    }
    // destroy(): free everything and drop the device (its lost handler then runs, as for a real loss)
    api = { ldpc: ldpc, stats: stats, timestamps: !!stamps, onlost: null, destroy: function () { try { cleanup(); device.destroy(); } catch (_) {} }, get lost() { return lost; } };
    return api;
  }

  var BeamGPU = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = BeamGPU;
  else G.BeamGPU = BeamGPU;
})(typeof self !== 'undefined' ? self : this);
