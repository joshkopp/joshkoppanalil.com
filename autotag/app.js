// Auto Tag: page code. The game lives in engine.js; this file draws it and shows its maths.
import * as T from './three.min.js';
import * as E from './engine.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const newSeed = () => 1000 + Math.floor(Math.random() * 899000);
const DEG = 180 / Math.PI;
const FW = E.FIELD.w, FH = E.FIELD.h;

// ---------------- state ----------------
const qs = new URLSearchParams(location.search);
const qSeed = parseInt(qs.get('seed'), 10);
const S = {
  seed: qSeed > 0 ? qSeed : newSeed(),
  reds: 8, mode: 'solo', runners: 'cruise', arena: E.ARENAS[qs.get('field')] ? qs.get('field') : 'hills',
  camPreset: 'normal', cam: { ...E.CAMS.normal },
  tracker: 'imm', predict: true, pick: 'smart', radio: true, speed: 3,
  view: qs.get('view') === '2d' ? '2d' : '3d', mind: true, bot: true, maths: true, truth: 'both', tscale: 1, paused: false, sel: 0,
};
const app = $('#app'), stage = $('#stage');
let sim = null, builtArena = '', shown = false, acc = 0, lastSimT = 0, mathDirty = true;
function makeSim() {
  sim = new E.Sim({
    seed: S.seed, reds: S.reds, mode: S.mode, arena: S.arena, runners: S.runners, cam: { ...S.cam },
    predict: S.predict, pick: S.pick, radio: S.radio, speed: S.speed, tracker: S.tracker,
  });
  S.sel = 0; sim.watch = 0;
  shown = false; acc = 0; lastSimT = 0; mathDirty = true;
  if (builtArena !== sim.arena) { buildArena(); builtArena = sim.arena; mapKey = ''; }
  resetBalls();
  closeRes();
}
function selBall() {
  let b = sim.balls.find((x) => x.id === S.sel && x.kind === 'chaser');
  if (!b) { b = sim.balls.find((x) => x.kind === 'chaser'); S.sel = b.id; mathDirty = true; }
  sim.watch = b.id;
  return b;
}
const label = (b) => `Blue ${b.joined || 1}`;

// ---------------- 3D ----------------
const glc = $('#gl');
let renderer = null;
try { renderer = new T.WebGLRenderer({ canvas: glc, antialias: true, alpha: true, powerPreference: 'high-performance' }); } catch (e) { renderer = null; }
const MIND = 1; // layer for what it's thinking: the main view shows it, its own camera doesn't
const X = (x) => x - FW / 2, Z = (y) => FH / 2 - y; // field (x, y, height) -> three (X, height, Z)
const hAt = (x, y) => sim.ter.h(x, y);
let scene, cam3, botCam, terrain = null, obsG, axesG, rayLine, detPool = [], balls3 = [];
const M3 = {};
const q4 = renderer ? new T.Quaternion() : null, ax3 = renderer ? new T.Vector3() : null, tmpV = renderer ? new T.Vector3() : null;
const sphere = renderer ? new T.SphereGeometry(E.R, 36, 22) : null;
let mats = null;

function dynMesh(maxV, maxI, mat) {
  const g = new T.BufferGeometry();
  const pos = new T.BufferAttribute(new Float32Array(maxV * 3), 3);
  pos.setUsage(T.DynamicDrawUsage);
  g.setAttribute('position', pos);
  const ix = new T.BufferAttribute(new Uint16Array(maxI), 1);
  ix.setUsage(T.DynamicDrawUsage);
  g.setIndex(ix);
  const m = new T.Mesh(g, mat);
  m.frustumCulled = false; m.layers.set(MIND); m.renderOrder = 3;
  m.userData = { nv: 0, ni: 0, maxV, maxI };
  scene.add(m);
  return m;
}
const dmBegin = (m) => { m.userData.nv = 0; m.userData.ni = 0; };
function dmV(m, fx, fy, lift) {
  const u = m.userData;
  if (u.nv >= u.maxV) return -1;
  const a = m.geometry.attributes.position.array, i = u.nv++;
  a[i * 3] = X(fx); a[i * 3 + 1] = hAt(fx, fy) + lift; a[i * 3 + 2] = Z(fy);
  return i;
}
function dmT(m, a, b, c) {
  const u = m.userData;
  if (a < 0 || b < 0 || c < 0 || u.ni + 3 > u.maxI) return;
  const ix = m.geometry.index.array;
  ix[u.ni] = a; ix[u.ni + 1] = b; ix[u.ni + 2] = c; u.ni += 3;
}
function dmEnd(m, show = true) {
  const g = m.geometry;
  g.attributes.position.needsUpdate = true; g.index.needsUpdate = true;
  g.setDrawRange(0, m.userData.ni);
  m.visible = show && m.userData.ni > 0;
}
// a flat ring (ellipse) laid on the ground
function dmRing(m, cx, cy, a, b, ang, w, lift, seg = 40) {
  const c = Math.cos(ang), s = Math.sin(ang);
  let p0 = -1, p1 = -1;
  for (let k = 0; k <= seg; k++) {
    const t = (k / seg) * Math.PI * 2, ct = Math.cos(t), st = Math.sin(t);
    const ix = (a - w / 2) * ct, iy = (b - w / 2) * st, ox = (a + w / 2) * ct, oy = (b + w / 2) * st;
    const i0 = dmV(m, cx + ix * c - iy * s, cy + ix * s + iy * c, lift);
    const i1 = dmV(m, cx + ox * c - oy * s, cy + ox * s + oy * c, lift);
    if (k) { dmT(m, p0, p1, i1); dmT(m, p0, i1, i0); }
    p0 = i0; p1 = i1;
  }
}
// a ribbon along a path of field points, laid on the ground
function densify(pts, step = 0.2) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (i) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i], d = Math.hypot(bx - ax, by - ay), n = Math.floor(d / step);
      for (let k = 1; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    out.push(pts[i]);
  }
  return out;
}
function dmRibbon(m, pts, w, lift) {
  const n = pts.length;
  if (n < 2) return;
  let p0 = -1, p1 = -1;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    dx /= L; dy /= L;
    const i0 = dmV(m, pts[i][0] - dy * w / 2, pts[i][1] + dx * w / 2, lift);
    const i1 = dmV(m, pts[i][0] + dy * w / 2, pts[i][1] - dx * w / 2, lift);
    if (i) { dmT(m, p0, p1, i1); dmT(m, p0, i1, i0); }
    p0 = i0; p1 = i1;
  }
}
// how far a ray from (x, y) can go before leaving the field
function inField(x, y, c, s) {
  let t = 99;
  if (c > 1e-6) t = Math.min(t, (FW - x) / c); else if (c < -1e-6) t = Math.min(t, -x / c);
  if (s > 1e-6) t = Math.min(t, (FH - y) / s); else if (s < -1e-6) t = Math.min(t, -y / s);
  return Math.max(0, t);
}
// the view cone, draped over the ground and cut at the field's edge
function dmFan(m, b, fov, range, lift) {
  const na = 28, nr = 7, half = (fov / 2) / DEG;
  const c0 = dmV(m, b.x, b.y, lift), rows = [];
  for (let i = 0; i <= na; i++) {
    const a = b.cam - half + (2 * half * i) / na, c = Math.cos(a), s = Math.sin(a);
    const L = Math.min(range, inField(b.x, b.y, c, s)), col = [];
    for (let j = 1; j <= nr; j++) { const r = (L * j) / nr; col.push(dmV(m, b.x + c * r, b.y + s * r, lift)); }
    rows.push(col);
  }
  for (let i = 0; i < na; i++) {
    dmT(m, c0, rows[i][0], rows[i + 1][0]);
    for (let j = 0; j < nr - 1; j++) { dmT(m, rows[i][j], rows[i][j + 1], rows[i + 1][j + 1]); dmT(m, rows[i][j], rows[i + 1][j + 1], rows[i + 1][j]); }
  }
}
// 2x2 covariance -> ellipse semi-axes and angle
function ellipse(pxx, pxy, pyy) {
  const tr = pxx + pyy, det = pxx * pyy - pxy * pxy, d = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  return { a: Math.sqrt(Math.max(0, tr / 2 + d)), b: Math.sqrt(Math.max(0, tr / 2 - d)), ang: 0.5 * Math.atan2(2 * pxy, pxx - pyy) };
}

function ballTexture(base, kind) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, 512, 256);
  if (kind === 'dots') {
    g.fillStyle = '#fff';
    for (const [u, v, r] of [[0, 0.5, 20], [0.25, 0.5, 20], [0.5, 0.5, 20], [0.75, 0.5, 20], [1, 0.5, 20], [0.125, 0.22, 15], [0.625, 0.22, 15], [0.375, 0.78, 15], [0.875, 0.78, 15]]) {
      const sq = Math.sin(Math.PI * v);
      g.beginPath(); g.ellipse(u * 512, v * 256, r / sq, r, 0, 0, Math.PI * 2); g.fill();
    }
  } else {
    g.fillStyle = 'rgba(255,255,255,.32)';
    g.fillRect(0, 118, 512, 20);
    g.fillRect(122, 0, 12, 256); g.fillRect(378, 0, 12, 256);
  }
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  return t;
}

if (renderer) {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.autoClear = false;
  scene = new T.Scene();
  scene.add(new T.HemisphereLight(0xffffff, 0xcfc9bd, 1.05));
  const sun = new T.DirectionalLight(0xfffaf2, 2.6);
  sun.position.set(-9, 7.5, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 1024);
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 7, bottom: -7, near: 1, far: 34 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  scene.add(sun);
  mats = {
    red: new T.MeshStandardMaterial({ map: ballTexture('#ff3b2f', 'dots'), roughness: 0.42 }),
    chaser: new T.MeshStandardMaterial({ map: ballTexture('#2563ff', 'seams'), roughness: 0.38 }),
    out: new T.MeshStandardMaterial({ map: ballTexture('#9fb7ff', 'seams'), roughness: 0.5 }),
    pod: new T.MeshStandardMaterial({ color: 0x1b1c22, roughness: 0.35, metalness: 0.3 }),
    lens: new T.MeshStandardMaterial({ color: 0x0b1440, roughness: 0.08, metalness: 0.6 }),
    obs: new T.MeshStandardMaterial({ color: 0xd8d5ce, roughness: 0.7 }),
    rail: new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }),
  };
  const floor = new T.Mesh(new T.PlaneGeometry(90, 90), new T.MeshStandardMaterial({ color: 0xdcd9d1, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.004; floor.receiveShadow = true; scene.add(floor);
  const rail = (w, d, x, z) => { const m = new T.Mesh(new T.BoxGeometry(w, 0.3, d), mats.rail); m.position.set(x, 0.15, z); m.castShadow = true; m.receiveShadow = true; scene.add(m); };
  rail(FW + 0.16, 0.08, 0, -FH / 2 - 0.04); rail(FW + 0.16, 0.08, 0, FH / 2 + 0.04);
  rail(0.08, FH, -FW / 2 - 0.04, 0); rail(0.08, FH, FW / 2 + 0.04, 0);
  obsG = new T.Group(); scene.add(obsG);
  // the axes: where (0, 0, 0) is and which way x, y and z go
  axesG = new T.Group();
  const axM = new T.MeshBasicMaterial({ color: 0x141416 });
  const shaft = (len, axis) => {
    const m = new T.Mesh(new T.BoxGeometry(axis === 'x' ? len : 0.022, axis === 'z' ? len : 0.022, axis === 'y' ? len : 0.022), axM);
    m.position.set(axis === 'x' ? len / 2 : 0, axis === 'z' ? len / 2 : 0, axis === 'y' ? -len / 2 : 0);
    const head = new T.Mesh(new T.CylinderGeometry(0, 0.05, 0.13, 16), axM);
    if (axis === 'x') { head.rotation.z = -Math.PI / 2; head.position.set(len + 0.06, 0, 0); }
    if (axis === 'y') { head.rotation.x = -Math.PI / 2; head.position.set(0, 0, -len - 0.06); }
    if (axis === 'z') head.position.set(0, len + 0.06, 0);
    axesG.add(m, head);
  };
  shaft(1, 'x'); shaft(1, 'y'); shaft(0.6, 'z');
  axesG.position.set(X(0), 0.03, Z(0));
  axesG.traverse((o) => o.layers.set(MIND));
  scene.add(axesG);
  // what it's thinking
  const basic = (color, opacity) => new T.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  M3.cone = dynMesh(420, 2400, basic(0x2563ff, 0.12));
  M3.ringsInk = dynMesh(3200, 9800, basic(0x141416, 0.42));
  M3.ringsBlue = dynMesh(700, 2000, basic(0x2563ff, 0.95));
  M3.path = dynMesh(700, 2100, basic(0x2563ff, 0.85));
  M3.route = dynMesh(1600, 4800, basic(0x141416, 0.4));
  rayLine = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0xd92a1f, transparent: true, opacity: 0.95 }));
  rayLine.geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(6), 3));
  rayLine.frustumCulled = false; rayLine.layers.set(MIND); scene.add(rayLine);
  cam3 = new T.PerspectiveCamera(38, 1, 0.1, 120);
  cam3.layers.enable(MIND);
  botCam = new T.PerspectiveCamera(60, 4 / 3, 0.05, 60);
  botCam.rotation.order = 'YXZ';
} else {
  app.classList.add('nogl');
  S.view = '2d';
}

// field texture (3D) and map (2D): drawn with y pointing up, contour lines every 5 cm
function fieldCanvas(w, h, forMap) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d'), k = w / FW, ter = sim.ter;
  const P = (x, y) => [x * k, (FH - y) * k];
  g.fillStyle = '#f6f5f1'; g.fillRect(0, 0, w, h);
  if (forMap && !ter.flat) {
    // shading so the hills read in 2D (light from the top left)
    const sw = Math.max(32, Math.round(w / 6)), sh = Math.max(16, Math.round(h / 6));
    const sc = document.createElement('canvas');
    sc.width = sw; sc.height = sh;
    const sg = sc.getContext('2d'), img = sg.createImageData(sw, sh), gr = [0, 0];
    const Lx = -0.55, Ly = 0.55, Lz = 0.63;
    for (let j = 0; j < sh; j++) for (let i = 0; i < sw; i++) {
      ter.grad(((i + 0.5) / sw) * FW, FH - ((j + 0.5) / sh) * FH, gr);
      const nx = -gr[0] * 1.6, ny = -gr[1] * 1.6, nl = Math.hypot(nx, ny, 1);
      const d = (nx * Lx + ny * Ly + Lz) / nl - Lz, o = (j * sw + i) * 4;
      if (d > 0) { img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255; img.data[o + 3] = Math.min(150, d * 420); } else { img.data[o] = 96; img.data[o + 1] = 74; img.data[o + 2] = 44; img.data[o + 3] = Math.min(90, -d * 210); }
    }
    sg.putImageData(img, 0, 0);
    g.imageSmoothingEnabled = true;
    g.drawImage(sc, 0, 0, w, h);
  }
  g.strokeStyle = 'rgba(20,20,22,.07)'; g.lineWidth = Math.max(1, k / 64);
  g.beginPath();
  for (let i = 1; i < FW; i++) { g.moveTo(i * k, 0); g.lineTo(i * k, h); }
  for (let j = 1; j < FH; j++) { g.moveTo(0, j * k); g.lineTo(w, j * k); }
  g.stroke();
  g.strokeStyle = 'rgba(20,20,22,.17)'; g.lineWidth = Math.max(1.2, k / 34);
  g.beginPath(); g.moveTo(8 * k, 0); g.lineTo(8 * k, h); g.stroke();
  if (!ter.flat) {
    for (const s of ter.shapes) {
      const lv = [];
      for (let v = 0.05; v < s.h - 0.001; v += 0.05) lv.push(v);
      lv.push(s.h);
      for (const v of lv) {
        const f = v >= s.h ? 0 : Math.acos((2 * v) / s.h - 1) / Math.PI;
        g.strokeStyle = v >= s.h ? 'rgba(120,92,52,.55)' : 'rgba(120,92,52,.3)';
        g.lineWidth = Math.max(1, k / (v >= s.h ? 40 : 64));
        g.beginPath();
        if (s.k === 'hill') { if (f <= 0) continue; const [cx, cy] = P(s.x, s.y); g.arc(cx, cy, f * s.r * k, 0, Math.PI * 2); } else {
          const e = f * s.l, [x0, y0] = P(s.x - s.hw - e, s.y + s.hh + e);
          g.roundRect(x0, y0, 2 * (s.hw + e) * k, 2 * (s.hh + e) * k, e * k);
        }
        g.stroke();
      }
      g.setLineDash([k * 0.08, k * 0.08]); g.strokeStyle = 'rgba(120,92,52,.25)'; g.lineWidth = Math.max(1, k / 80);
      g.beginPath();
      if (s.k === 'hill') { const [cx, cy] = P(s.x, s.y); g.arc(cx, cy, s.r * k, 0, Math.PI * 2); } else { const [x0, y0] = P(s.x - s.hw - s.l, s.y + s.hh + s.l); g.roundRect(x0, y0, 2 * (s.hw + s.l) * k, 2 * (s.hh + s.l) * k, s.l * k); }
      g.stroke(); g.setLineDash([]);
      if (forMap) {
        g.font = `600 ${Math.max(9, Math.round(k * 0.2))}px "Victor Mono", ui-monospace, monospace`;
        g.fillStyle = 'rgba(120,92,52,.85)'; g.textAlign = 'center'; g.textBaseline = 'middle';
        const [cx, cy] = P(s.x, s.y);
        g.fillText(`${Math.round(s.h * 100)} cm`, cx, cy);
      }
    }
  }
  g.strokeStyle = '#2563ff'; g.lineWidth = Math.max(2, k / 14);
  const [sx, sy0] = P(0.6, 4.8), [, sy1] = P(0.6, 3.2);
  g.beginPath(); g.moveTo(sx, sy0); g.lineTo(sx, sy1); g.stroke();
  return c;
}

function buildArena() {
  if (!renderer) return;
  if (terrain) { scene.remove(terrain); terrain.geometry.dispose(); terrain.material.map.dispose(); terrain.material.dispose(); }
  const nx = 160, ny = 80, ter = sim.ter, nv = (nx + 1) * (ny + 1);
  const pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint16Array(nx * ny * 6);
  for (let j = 0, v = 0; j <= ny; j++) for (let i = 0; i <= nx; i++, v++) {
    const fx = (i / nx) * FW, fy = (j / ny) * FH;
    pos[v * 3] = X(fx); pos[v * 3 + 1] = ter.h(fx, fy); pos[v * 3 + 2] = Z(fy);
    uv[v * 2] = fx / FW; uv[v * 2 + 1] = fy / FH;
  }
  let k = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    idx[k++] = a; idx[k++] = b; idx[k++] = c; idx[k++] = b; idx[k++] = d; idx[k++] = c;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
  geo.setIndex(new T.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const tex = new T.CanvasTexture(fieldCanvas(2048, 1024, false));
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  terrain = new T.Mesh(geo, new T.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  terrain.receiveShadow = true; terrain.castShadow = !ter.flat;
  scene.add(terrain);
  while (obsG.children.length) { const m = obsG.children[0]; obsG.remove(m); m.geometry.dispose(); }
  for (const o of sim.obs) {
    const m = o.k === 'c' ? new T.Mesh(new T.CylinderGeometry(o.r, o.r, 0.9, 48), mats.obs) : new T.Mesh(new T.BoxGeometry(o.w, 0.9, o.h), mats.obs);
    m.position.set(X(o.x), 0.45, Z(o.y)); m.castShadow = true; m.receiveShadow = true;
    obsG.add(m);
  }
}

function ballObj(i) {
  if (balls3[i]) return balls3[i];
  const g = new T.Group();
  const body = new T.Mesh(sphere, mats.red);
  body.castShadow = true;
  body.quaternion.setFromAxisAngle(ax3.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(), Math.random() * 6);
  const pod = new T.Group();
  const base = new T.Mesh(new T.CylinderGeometry(0.05, 0.07, 0.1, 20), mats.pod);
  base.position.y = E.R + 0.01;
  const head = new T.Mesh(new T.BoxGeometry(0.12, 0.075, 0.095), mats.pod);
  head.position.y = E.CAM_UP;
  const lens = new T.Mesh(new T.CylinderGeometry(0.032, 0.032, 0.04, 20), mats.lens);
  lens.rotation.z = Math.PI / 2; lens.position.set(0.075, E.CAM_UP, 0);
  for (const m of [base, head, lens]) { m.castShadow = true; pod.add(m); }
  g.add(body, pod);
  scene.add(g);
  return (balls3[i] = { g, body, pod });
}
function resetBalls() {
  if (!renderer) return;
  for (const o of balls3) if (o) o.g.visible = false;
}
function syncBalls(dtSim) {
  sim.balls.forEach((b, i) => {
    const o = ballObj(i);
    o.g.visible = true;
    o.g.position.set(X(b.x), hAt(b.x, b.y) + E.R, Z(b.y));
    o.body.material = mats[b.kind];
    const sp = Math.hypot(b.vx, b.vy);
    if (dtSim > 0 && sp > 1e-4) {
      // rolling without slipping: spin about (up x velocity) by distance / radius
      ax3.set(-b.vy / sp, 0, -b.vx / sp);
      q4.setFromAxisAngle(ax3, (sp * dtSim) / E.R);
      o.body.quaternion.premultiply(q4);
    }
    o.pod.visible = b.kind === 'chaser';
    o.pod.rotation.y = b.cam;
  });
  for (let i = sim.balls.length; i < balls3.length; i++) if (balls3[i]) balls3[i].g.visible = false;
}
function detMarker(i) {
  if (detPool[i]) return detPool[i];
  const m = new T.Mesh(new T.SphereGeometry(0.045, 12, 8), new T.MeshBasicMaterial({ color: 0xd92a1f, transparent: true, opacity: 0.95, depthWrite: false }));
  m.layers.set(MIND); m.renderOrder = 4;
  scene.add(m);
  return (detPool[i] = m);
}
function syncMind(sel) {
  const br = sel.brain, now = sim.t, on = S.mind;
  for (const m of [M3.cone, M3.ringsInk, M3.ringsBlue, M3.path, M3.route]) dmBegin(m);
  axesG.visible = on;
  dmFan(M3.cone, sel, sim.cam.fov, sim.cam.range, 0.02);
  dmRing(M3.ringsBlue, sel.x, sel.y, E.R * 1.55, E.R * 1.55, 0, 0.05, 0.025, 36);
  let used = 0;
  if (on) {
    for (const tr of br.tracks) {
      if (!tr.conf) continue;
      const p = br.peek(tr, now), el = ellipse(p.P[0], p.P[1], p.P[7]);
      const a = clamp(2 * el.a, E.R * 1.25, 1.6), bb = clamp(2 * el.b, E.R * 1.25, 1.6);
      if (tr === br.target) dmRing(M3.ringsBlue, p.x, p.y, a, bb, el.ang, 0.05, 0.03);
      else dmRing(M3.ringsInk, p.x, p.y, a, bb, el.ang, 0.035, 0.03);
    }
    if (br.roll && br.mode === 'chase') {
      const pts = [];
      for (let k = 0; k < br.roll.length / 2; k++) pts.push([br.roll[k * 2], br.roll[k * 2 + 1]]);
      dmRibbon(M3.path, pts, 0.06, 0.035);
      for (let k = 10; k < pts.length; k += 10) dmRing(M3.path, pts[k][0], pts[k][1], 0.05, 0.05, 0, 0.05, 0.036, 14);
    }
    if (br.aim) {
      const pts = [[sel.x, sel.y]];
      if (br.path) for (const p of br.path) pts.push(p); else pts.push(br.aim);
      dmRibbon(M3.route, densify(pts), 0.035, 0.03);
      dmRing(br.mode === 'chase' ? M3.ringsBlue : M3.ringsInk, br.aim[0], br.aim[1], 0.12, 0.12, Math.PI / 4, 0.06, 0.04, 4);
    }
    // the last frame it processed: each report where it put it in 3D (floating ones are grey)
    const fr = br.last;
    if (fr) {
      for (const d of fr.dets) {
        if (d.x === undefined) continue;
        const m = detMarker(used++);
        m.visible = true;
        m.position.set(X(d.x), d.z, Z(d.y));
        m.material.color.setHex(!d.c ? 0x2563ff : d.ground ? 0xd92a1f : 0x8a8890);
      }
      const F = br.math.frame, foc = F && F.t === fr.t && F.focus >= 0 ? fr.dets[F.focus] : null;
      if (foc && foc.x !== undefined) {
        const a = rayLine.geometry.attributes.position.array;
        a[0] = X(fr.x); a[1] = fr.z; a[2] = Z(fr.y); a[3] = X(foc.x); a[4] = foc.z; a[5] = Z(foc.y);
        rayLine.geometry.attributes.position.needsUpdate = true;
        rayLine.visible = true;
      } else rayLine.visible = false;
    } else rayLine.visible = false;
  } else rayLine.visible = false;
  for (let i = used; i < detPool.length; i++) detPool[i].visible = false;
  dmEnd(M3.cone); dmEnd(M3.ringsInk, on); dmEnd(M3.ringsBlue); dmEnd(M3.path, on); dmEnd(M3.route, on);
}

// orbit view
const ORB = { az: -0.3, el: 0.95, zoom: 1 };
const orbit = { ...ORB, tAz: ORB.az, tEl: ORB.el, tZoom: 1 };
let portrait = false;
const camUp = renderer ? new T.Vector3() : null;
function aimCam(d, pan = 0) {
  // pan slides the view up or down the screen (in units of half the screen height)
  const ce = Math.cos(orbit.el), se = Math.sin(orbit.el), sa = Math.sin(orbit.az), ca = Math.cos(orbit.az);
  camUp.set(-sa * se, ce, -ca * se).multiplyScalar(-pan * d * Math.tan((cam3.fov / 2) * Math.PI / 180));
  cam3.position.set(d * sa * ce + camUp.x, d * se + camUp.y, d * ca * ce + camUp.z);
  cam3.lookAt(camUp.x, camUp.y, camUp.z);
  cam3.updateMatrixWorld();
}
// the distance at which the whole field fits, leaving room for the score (top) and caption (bottom)
function fitDist() {
  let lo = 3, hi = 90;
  for (let it = 0; it < 20; it++) {
    const d = (lo + hi) / 2;
    aimCam(d);
    let ok = true;
    for (const [x, y] of [[0, 0], [FW, 0], [0, FH], [FW, FH]]) {
      tmpV.set(X(x), 0, Z(y)).project(cam3);
      if (tmpV.z > 1 || Math.abs(tmpV.x) > 0.95 || tmpV.y > 0.74 || tmpV.y < -0.8) { ok = false; break; }
    }
    if (ok) hi = d; else lo = d;
  }
  return hi;
}
function placeCam(aspect) {
  const wantPortrait = aspect < 1.15;
  if (wantPortrait !== portrait) { portrait = wantPortrait; orbit.tAz = portrait ? -Math.PI / 2 : 0; orbit.tEl = portrait ? 0.9 : ORB.el; }
  orbit.az += (orbit.tAz - orbit.az) * 0.15; orbit.el += (orbit.tEl - orbit.el) * 0.15; orbit.zoom += (orbit.tZoom - orbit.zoom) * 0.15;
  cam3.aspect = aspect; cam3.updateProjectionMatrix();
  const d = fitDist();
  // then slide the field up to just under the score, leaving the bottom for its camera and caption
  aimCam(d);
  let top = -1;
  for (const [x, y] of [[0, 0], [FW, 0], [0, FH], [FW, FH]]) { tmpV.set(X(x), 0, Z(y)).project(cam3); top = Math.max(top, tmpV.y); }
  aimCam(d * orbit.zoom, (0.74 - top) * Math.min(1, orbit.zoom));
}

// ---------------- layout ----------------
const c2 = $('#c2'), g2 = c2.getContext('2d');
const ov = $('#ov'), gov = ov.getContext('2d');
const L = { W: 1, H: 1, dpr: 1, s: 1, ox: 0, oy: 0, bot: null };
function layout() {
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H) return;
  L.W = W; L.H = H; L.dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (const c of [c2, ov]) { c.width = Math.round(W * L.dpr); c.height = Math.round(H * L.dpr); }
  if (renderer) renderer.setSize(W, H, false);
  const small = W < 700;
  const bw = small ? Math.round(clamp(W * 0.38, 124, 180)) : Math.round(clamp(W * 0.25, 190, 300));
  L.bot = { w: bw, h: Math.round((bw * 3) / 4) };
  const top = small ? 52 : 62, left = small ? 26 : 34, below = (S.bot && renderer ? L.bot.h + (small ? 18 : 24) : 54) + 16;
  L.s = Math.max(10, Math.min((W - left - 14) / FW, (H - top - below) / FH));
  L.ox = left + Math.max(0, (W - left - 14 - FW * L.s) / 2);
  L.oy = top + Math.max(0, (H - top - below - FH * L.s) / 2);
  L.bot.x = W - bw - (small ? 10 : 14); L.bot.y = H - L.bot.h - (small ? 10 : 14);
  Object.assign($('#bot').style, { width: bw + 'px', height: L.bot.h + 'px' });
  stage.style.setProperty('--botw', bw + 'px');
}
new ResizeObserver(layout).observe(stage);
const px = (x) => L.ox + x * L.s, py = (y) => L.oy + (FH - y) * L.s;

// ---------------- 2D ----------------
let mapCanvas = null, mapKey = '';
function draw2D() {
  const g = g2, s = L.s, now = sim.t, sel = selBall(), br = sel.brain, ER = E.R * s;
  const key = `${sim.arena}|${s.toFixed(2)}|${L.dpr}`;
  if (key !== mapKey) { mapKey = key; mapCanvas = fieldCanvas(Math.round(FW * s * L.dpr), Math.round(FH * s * L.dpr), true); }
  g.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
  g.fillStyle = '#e7e5df'; g.fillRect(0, 0, L.W, L.H);
  g.save();
  g.beginPath(); g.roundRect(px(0), py(FH), FW * s, FH * s, 6); g.clip();
  g.drawImage(mapCanvas, px(0), py(FH), FW * s, FH * s);
  g.restore();
  g.strokeStyle = '#cfccc4'; g.lineWidth = 1.5;
  g.beginPath(); g.roundRect(px(0), py(FH), FW * s, FH * s, 6); g.stroke();
  // axes: metres along the bottom (x) and left side (y)
  g.font = '500 10.5px "Victor Mono", ui-monospace, monospace'; g.fillStyle = 'rgba(20,20,22,.55)';
  g.textAlign = 'center'; g.textBaseline = 'top';
  const stepX = s < 30 ? 4 : 2;
  for (let x = 0; x <= FW; x += stepX) g.fillText(String(x), px(x), py(0) + 5);
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (let y = 0; y <= FH; y += 2) g.fillText(String(y), px(0) - 6, py(y));
  g.fillStyle = 'rgba(20,20,22,.8)'; g.font = '700 10.5px "Victor Mono", ui-monospace, monospace';
  g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('x →', px(stepX / 2), py(0) + 5);
  g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText('y↑', px(0) - 6, py(1));
  const showTruth = S.truth !== 'mind', showMind = S.mind && S.truth !== 'truth';
  if (showMind) {
    const pw = FW / E.SX, ph = FH / E.SY;
    for (let j = 0; j < E.SY; j++) for (let i = 0; i < E.SX; i++) {
      const st = Math.min(1, (now - br.seen[j * E.SX + i]) / 14);
      if (st < 0.05) continue;
      g.fillStyle = `rgba(20,20,22,${(st * 0.06).toFixed(3)})`;
      g.fillRect(px(i * pw) + 1, py((j + 1) * ph) + 1, pw * s - 2, ph * s - 2);
    }
  }
  g.fillStyle = '#d6d3cc'; g.strokeStyle = '#bdb9b0'; g.lineWidth = 1.2;
  for (const o of sim.obs) {
    g.beginPath();
    if (o.k === 'c') g.arc(px(o.x), py(o.y), o.r * s, 0, Math.PI * 2); else g.roundRect(px(o.x0), py(o.y1), o.w * s, o.h * s, 3);
    g.fill(); g.stroke();
  }
  g.save();
  g.beginPath(); g.rect(px(0), py(FH), FW * s, FH * s); g.clip();
  for (const b of sim.balls) {
    if (b.kind !== 'chaser') continue;
    const half = (sim.cam.fov / 2) / DEG, me = b === sel;
    if (!me && !showMind) continue;
    g.fillStyle = me ? 'rgba(37,99,255,.1)' : 'rgba(37,99,255,.035)';
    g.beginPath(); g.moveTo(px(b.x), py(b.y));
    g.arc(px(b.x), py(b.y), sim.cam.range * s, -(b.cam + half), -(b.cam - half));
    g.closePath(); g.fill();
    if (me) { g.strokeStyle = 'rgba(37,99,255,.35)'; g.lineWidth = 1; g.stroke(); }
  }
  g.restore();
  if (showMind) {
    const fr = br.last;
    if (fr) {
      const F = br.math.frame, foc = F && F.t === fr.t && F.focus >= 0 ? fr.dets[F.focus] : null;
      if (foc && foc.x !== undefined) {
        g.strokeStyle = 'rgba(217,42,31,.75)'; g.lineWidth = 1.2; g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(px(fr.x), py(fr.y)); g.lineTo(px(foc.x), py(foc.y)); g.stroke(); g.setLineDash([]);
        const mx = (px(fr.x) + px(foc.x)) / 2, my = (py(fr.y) + py(foc.y)) / 2;
        g.font = '600 10.5px "Victor Mono", ui-monospace, monospace'; g.fillStyle = 'rgba(217,42,31,.95)'; g.textAlign = 'center'; g.textBaseline = 'bottom';
        g.fillText(`r ${foc.r.toFixed(2)} m`, mx, my - 3);
      }
      for (const d of fr.dets) {
        if (d.x === undefined) continue;
        g.strokeStyle = !d.c ? 'rgba(37,99,255,.7)' : d.ground ? 'rgba(217,42,31,.9)' : 'rgba(120,118,126,.8)';
        g.lineWidth = 1.5;
        const x = px(d.x), y = py(d.y), k = Math.max(3, ER * 0.55);
        g.beginPath(); g.moveTo(x - k, y - k); g.lineTo(x + k, y + k); g.moveTo(x + k, y - k); g.lineTo(x - k, y + k); g.stroke();
      }
    }
    g.font = `600 ${Math.max(10, Math.round(s * 0.28))}px "Funnel Sans", system-ui, sans-serif`;
    g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const tr of br.tracks) {
      if (!tr.conf) continue;
      const p = br.peek(tr, now), el = ellipse(p.P[0], p.P[1], p.P[7]), me = tr === br.target;
      const a = clamp(2 * el.a, E.R * 1.25, 1.6) * s, bb = clamp(2 * el.b, E.R * 1.25, 1.6) * s, sig = p.sig;
      g.setLineDash(tr.lost || tr.src === 'radio' ? [4, 4] : []);
      const al = me ? 1 : clamp(0.6 - sig * 0.35, 0.15, 0.6);
      g.strokeStyle = me ? '#2563ff' : `rgba(20,20,22,${al.toFixed(2)})`; g.lineWidth = me ? 2 : 1.3;
      g.beginPath(); g.ellipse(px(p.x), py(p.y), a, bb, -el.ang, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
      g.fillStyle = me ? '#2563ff' : `rgba(20,20,22,${Math.min(0.75, al + 0.1).toFixed(2)})`;
      g.fillText(`#${tr.id}`, px(p.x) + Math.max(a, bb) + 3, py(p.y) - ER);
    }
    if (br.roll && br.mode === 'chase') {
      g.strokeStyle = '#2563ff'; g.lineWidth = 1.6; g.setLineDash([5, 4]);
      g.beginPath();
      for (let k = 0; k < br.roll.length / 2; k++) { const x = px(br.roll[k * 2]), y = py(br.roll[k * 2 + 1]); if (k) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke(); g.setLineDash([]);
      g.fillStyle = '#2563ff';
      for (let k = 10; k < br.roll.length / 2; k += 10) { g.beginPath(); g.arc(px(br.roll[k * 2]), py(br.roll[k * 2 + 1]), 2.4, 0, Math.PI * 2); g.fill(); }
    }
    if (br.aim) {
      g.strokeStyle = 'rgba(20,20,22,.5)'; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(px(sel.x), py(sel.y));
      if (br.path) for (const [x, y] of br.path) g.lineTo(px(x), py(y)); else g.lineTo(px(br.aim[0]), py(br.aim[1]));
      g.stroke();
      const ax = px(br.aim[0]), ay = py(br.aim[1]), k = 6;
      g.fillStyle = br.mode === 'chase' ? '#2563ff' : '#141416';
      g.beginPath(); g.moveTo(ax, ay - k); g.lineTo(ax + k, ay); g.lineTo(ax, ay + k); g.lineTo(ax - k, ay); g.closePath(); g.fill();
    }
  }
  for (const b of sim.balls) {
    if (b.kind === 'red' && !showTruth) continue;
    g.fillStyle = b.kind === 'red' ? '#ff3b2f' : b.kind === 'chaser' ? '#2563ff' : '#9fb7ff';
    g.beginPath(); g.arc(px(b.x), py(b.y), ER, 0, Math.PI * 2); g.fill();
    if (b.kind === 'chaser') {
      g.strokeStyle = '#fff'; g.lineWidth = Math.max(1.5, ER * 0.28);
      g.beginPath(); g.moveTo(px(b.x), py(b.y)); g.lineTo(px(b.x + Math.cos(b.cam) * E.R * 0.95), py(b.y + Math.sin(b.cam) * E.R * 0.95)); g.stroke();
      if (b === sel) { g.strokeStyle = '#2563ff'; g.lineWidth = 2; g.beginPath(); g.arc(px(b.x), py(b.y), ER * 1.6, 0, Math.PI * 2); g.stroke(); }
    }
  }
  if (S.truth === 'mind') {
    g.font = '600 12px "Funnel Sans", system-ui, sans-serif'; g.fillStyle = 'rgba(20,20,22,.6)'; g.textAlign = 'left'; g.textBaseline = 'bottom';
    g.fillText('Real red balls hidden: this is only what it knows', px(0) + 8, py(FH) - 8);
  }
}

// ---------------- main render + its camera ----------------
function renderMain() {
  const W = L.W, H = L.H;
  renderer.setScissorTest(true);
  renderer.setViewport(0, 0, W, H); renderer.setScissor(0, 0, W, H);
  if (S.view === '3d') renderer.setClearColor(0xe7e5df, 1); else renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.shadowMap.needsUpdate = true;
  if (S.view === '3d') {
    placeCam(W / H);
    renderer.render(scene, cam3);
  }
  if (S.bot) {
    const sel = selBall(), b = L.bot, hf = sim.cam.fov / DEG;
    botCam.fov = 2 * Math.atan(Math.tan(hf / 2) * 0.75) * DEG;
    botCam.aspect = 4 / 3; botCam.far = sim.cam.range + 8;
    botCam.position.set(X(sel.x + Math.cos(sel.cam) * 0.09), hAt(sel.x, sel.y) + E.R + E.CAM_UP, Z(sel.y + Math.sin(sel.cam) * 0.09));
    botCam.rotation.set(0, sel.cam - Math.PI / 2, 0);
    botCam.updateProjectionMatrix();
    const o = balls3[sim.balls.indexOf(sel)];
    if (o) o.g.visible = false;
    renderer.setViewport(b.x, H - b.y - b.h, b.w, b.h); renderer.setScissor(b.x, H - b.y - b.h, b.w, b.h);
    renderer.setClearColor(0xe7e5df, 1); renderer.clear();
    renderer.render(scene, botCam);
    if (o) o.g.visible = true;
  }
  renderer.setScissorTest(false);
}
function proj(cam, x, y, z) {
  tmpV.set(X(x), z, Z(y)).project(cam);
  return { x: ((tmpV.x + 1) / 2) * L.W, y: ((1 - tmpV.y) / 2) * L.H, ok: tmpV.z > -1 && tmpV.z < 1 };
}
function tag(g, text, x, y, color, bg) {
  const w = g.measureText(text).width + 10, b = L.bot;
  if (S.bot && b && x + w / 2 > b.x - 4 && y + 9 > b.y - 4) return; // don't draw over its camera view
  g.fillStyle = bg; g.beginPath(); g.roundRect(x - w / 2, y - 9, w, 18, 5); g.fill();
  g.fillStyle = color; g.fillText(text, x, y + 0.5);
}
function drawOverlay() {
  const g = gov;
  g.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
  g.clearRect(0, 0, L.W, L.H);
  if (!renderer) return;
  const sel = selBall(), br = sel.brain, now = sim.t;
  if (S.view === '3d' && S.mind) {
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 12px "Victor Mono", ui-monospace, monospace';
    for (const [t, x, y, z] of [['x', 1.25, 0, 0.03], ['y', 0, 1.25, 0.03], ['z', 0, 0, 0.85], ['0', -0.22, -0.22, 0.03]]) {
      const p = proj(cam3, x, y, z);
      if (p.ok) tag(g, t, p.x, p.y, '#fff', 'rgba(20,20,22,.8)');
    }
    g.font = '600 11.5px "Funnel Sans", system-ui, sans-serif';
    for (const tr of br.tracks) {
      if (!tr.conf) continue;
      const pk = br.peek(tr, now), p = proj(cam3, pk.x, pk.y, hAt(pk.x, pk.y) + E.R * 2.9);
      if (p.ok) tag(g, `#${tr.id}`, p.x, p.y, tr === br.target ? '#fff' : '#141416', tr === br.target ? '#2563ff' : 'rgba(255,255,255,.85)');
    }
    const fr = br.last, F = br.math.frame;
    if (fr && F && F.t === fr.t && F.focus >= 0) {
      const d = fr.dets[F.focus];
      if (d && d.x !== undefined) {
        const p = proj(cam3, fr.x + (d.x - fr.x) * 0.62, fr.y + (d.y - fr.y) * 0.62, fr.z + (d.z - fr.z) * 0.62 + 0.14);
        g.font = '600 11px "Victor Mono", ui-monospace, monospace';
        if (p.ok) tag(g, `r ${d.r.toFixed(2)} m`, p.x, p.y, '#fff', 'rgba(217,42,31,.9)');
      }
    }
  }
  if (!S.bot) return;
  const b = L.bot, fr = br.last;
  g.save(); g.beginPath(); g.rect(b.x, b.y, b.w, b.h); g.clip();
  if (fr) {
    // boxes where it saw things in the last frame it processed, drawn on today's picture: the gap is the delay
    const f = b.h / 2 / Math.tan(botCam.fov / 2 / DEG);
    for (const d of fr.dets) {
      if (d.x === undefined) continue;
      tmpV.set(X(d.x), d.z, Z(d.y)).project(botCam);
      if (tmpV.z > 1 || tmpV.z < -1) continue;
      const x = b.x + ((tmpV.x + 1) / 2) * b.w, y = b.y + ((1 - tmpV.y) / 2) * b.h;
      const sz = clamp((E.R / Math.max(d.r, 0.3)) * f * 1.2, 4, b.h * 0.45);
      g.strokeStyle = !d.c ? '#2563ff' : d.ground ? '#ff3b2f' : '#8a8890';
      g.lineWidth = 1.6;
      g.setLineDash(d.c && !d.ground ? [3, 3] : []);
      g.strokeRect(x - sz, y - sz, sz * 2, sz * 2);
    }
    g.setLineDash([]);
    g.font = '600 10.5px "Funnel Sans", system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    const txt = b.w < 230 ? `boxes: ${Math.round(sim.cam.latency)} ms old` : `boxes = what it saw ${Math.round(sim.cam.latency)} ms ago`;
    const tw = g.measureText(txt).width + 10;
    g.fillStyle = 'rgba(20,20,22,.72)'; g.fillRect(b.x + b.w - tw - 6, b.y + b.h - 21, tw, 16);
    g.fillStyle = '#fff'; g.fillText(txt, b.x + b.w - 11, b.y + b.h - 7.5);
  }
  g.restore();
}

// ---------------- the maths panel ----------------
const MI = '−';
const n = (v, d = 2) => { if (v == null || !Number.isFinite(v)) return '–'; const s = Math.abs(v).toFixed(d); return (v < 0 && +s !== 0 ? MI : '') + s; };
const sn = (v, d = 2) => { if (v == null || !Number.isFinite(v)) return '–'; const s = Math.abs(v).toFixed(d); return (v < 0 && +s !== 0 ? MI : '+') + s; };
const pn = (v, d = 3) => (v < 0 && +Math.abs(v).toFixed(d) !== 0 ? `(${n(v, d)})` : n(v, d));
const vec = (a, cls = '') => `<span class="vec ${cls}">${a.map((x) => `<i>${x}</i>`).join('')}</span>`;
const mat = (rows, cls = '') => `<span class="mat ${cls}" style="grid-template-columns:repeat(${rows[0].length},auto)">${rows.flat().map((x) => `<i>${x}</i>`).join('')}</span>`;
const ln = (s) => `<div class="l">${s}</div>`;
const gap = '<div class="gap"></div>';
function sec(num, title, tagline, plain, body) {
  return `<section class="sec"><div class="sh"><b>${num}</b><h3>${title}</h3><span>${tagline}</span></div><p class="plain">${plain}</p>${body}</section>`;
}
const wait = (t) => `<p class="wait">${t}</p>`;

function mSee(br) {
  const F = br.math.frame;
  const plain = 'Each camera frame gives a distance and two angles for every ball it can see. That is all it gets. It turns them into coordinates on the field.';
  if (!F) return sec(1, 'See', 'range, angles → x, y, z', plain, wait('Waiting for its first camera frame…'));
  const [cx, cy, cz, ps] = F.pose;
  let h = ln(`camera at c = (${n(cx)}, ${n(cy)}, ${n(cz)}) m`) + ln(`pointing  ψ = ${n(ps * DEG, 1)}°`);
  const d = F.focus >= 0 ? F.dets[F.focus] : null;
  if (d) {
    const lab = d.row >= 0 ? `D${d.row + 1}` : !d.c ? 'blue ball' : 'red report';
    const ce = Math.cos(d.e), se = Math.sin(d.e), c = Math.cos(d.th), s = Math.sin(d.th);
    h += gap;
    h += ln(`<span class="k">${lab}</span>  <span class="r">r = ${n(d.r)} m   b = ${sn(d.b * DEG, 1)}°   e = ${sn(d.e * DEG, 1)}°</span>`);
    h += ln(`<span class="c">noise: ±${n(d.sr)} m in range, ±${n(d.sa * DEG, 1)}° in angle</span>`);
    h += ln(`θ = ψ + b = ${n(d.th * DEG, 1)}°   <span class="c">(bearing on the field)</span>`);
    h += ln(`p = c + r·(cos e·cos θ, cos e·sin θ, sin e)`);
    h += ln(`  = (${n(cx)}, ${n(cy)}, ${n(cz)}) + ${n(d.r)}·(${n(ce * c, 3)}, ${n(ce * s, 3)}, ${n(se, 3)})`);
    h += ln(`  = <span class="bl">(${n(d.x)}, ${n(d.y)}, ${n(d.z)})</span>`);
    h += ln(`ground there: h(x, y) + R = ${n(d.zg)}, so z is off by ${sn(d.dz)} m (±${n(3 * d.sz + 0.05)} allowed) → ${d.ground ? '<span class="ok">on the ground</span>' : '<span class="no">floating: ignored</span>'}`);
  }
  const reds = F.dets.filter((x) => x.c).length, blues = F.dets.length - reds;
  h += gap + ln(`<span class="c">this frame: ${F.dets.length} report${F.dets.length === 1 ? '' : 's'} (${reds} red, ${blues} blue)${F.floating ? `, ${F.floating} floating` : ''}${F.skipped ? `, ${F.skipped} of a ball just tagged` : ''}</span>`);
  return sec(1, 'See', 'range, angles → x, y, z', plain, `<div class="mx">${h}</div>`);
}
function mMatch(br) {
  const M = br.math.match;
  const plain = 'Which report is which ball it remembers? It scores every pair by how surprising the report would be, then picks the matching with the lowest total.';
  if (!M) return sec(2, 'Match', 'Hungarian algorithm', plain, wait('Nothing yet.'));
  if (!M.n) return sec(2, 'Match', 'Hungarian algorithm', plain, `<div class="mx">${ln(`No red reports this frame. It still remembers ${M.m} ball${M.m === 1 ? '' : 's'}.`)}</div>`);
  // columns: matched tracks and the target first, then the closest others (5 at most)
  const cols = [], m = M.m;
  const best = (j) => { let v = Infinity; for (let i = 0; i < M.n; i++) { const x = M.d2[i * m + j]; if (x != null && x < v) v = x; } return v; };
  for (let j = 0; j < m; j++) if (M.assign.includes(j) || M.ids[j] === M.tgt) cols.push(j);
  const rest = [];
  for (let j = 0; j < m; j++) if (!cols.includes(j)) rest.push(j);
  rest.sort((a, b) => best(a) - best(b));
  while (cols.length < 5 && rest.length) cols.push(rest.shift());
  cols.splice(5);
  cols.sort((a, b) => M.ids[a] - M.ids[b]);
  let t = `<table class="tbl"><tr><th></th>${cols.map((j) => `<th>#${M.ids[j]}</th>`).join('')}<th>new</th></tr>`;
  for (let i = 0; i < Math.min(M.n, 5); i++) {
    t += `<tr><td class="r">D${i + 1}</td>`;
    for (const j of cols) {
      const v = M.d2[i * m + j];
      t += `<td class="${M.assign[i] === j ? 'hl' : v == null || v >= E.GATE ? 'c' : ''}">${v == null ? '·' : v >= 100 ? '>99' : n(v, 1)}</td>`;
    }
    t += `<td class="${M.assign[i] < 0 ? 'hl' : 'c'}">${n(E.GATE, 1)}</td></tr>`;
  }
  t += '</table>';
  let h = ln('d² = yᵀ·S⁻¹·y   (y = report − its guess, S = how unsure both are)'.replace('ᵀ', '<sup>T</sup>'));
  h += t;
  if (M.n > 5) h += ln(`<span class="c">…and ${M.n - 5} more</span>`);
  h += ln(`<span class="c">blue = chosen. Over ${E.GATE} is too unlikely to be the same ball (99.9% gate).</span>`);
  if (M.born.length) h += ln(`new track${M.born.length > 1 ? 's' : ''}: ${M.born.map((x) => '#' + x).join(', ')} <span class="c">(needs 3 sightings to count)</span>`);
  return sec(2, 'Match', 'Hungarian algorithm', plain, `<div class="mx">${h}</div>`);
}
function mUpdate(br) {
  const U = br.math.upd;
  const plain = 'A Kalman filter blends its guess with the new report, trusting whichever is less uncertain. It runs two models at once and weighs them by how well each explained the report.';
  const tagline = sim.tracker === 'kf' ? 'Kalman filter' : 'Kalman filter × 2 (IMM)';
  if (!U) return sec(3, 'Update', tagline, plain, wait('No ball updated yet.'));
  const name = U.models === 1 ? 'constant velocity (the only model)' : U.k ? '“changing” (speeding up, slowing, turning)' : '“steady” (constant velocity)';
  const st = (x) => vec([`<em>p</em>${n(x[0])}`, n(x[1]), `<em>v</em>${n(x[2])}`, n(x[3]), `<em>a</em>${n(x[4])}`, n(x[5])]);
  let h = ln(`ball <span class="k">#${U.id}</span>, using its ${name} model`);
  h += ln(`x⁻ = F·x  ${st(U.xm)}`);
  h += ln(`z  = ${vec([n(U.z[0]), n(U.z[1])], 'r')} <span class="c">from the camera</span>`);
  h += ln(`y  = z − H·x⁻ = ${vec([sn(U.y[0], 3), sn(U.y[1], 3)])}`);
  h += ln(`S  = H·P⁻·H<sup>T</sup> + R = ${mat([[n(U.S[0], 4), n(U.S[1], 4)], [n(U.S[2], 4), n(U.S[3], 4)]])}`);
  const K = U.K, kr = [];
  for (let i = 0; i < 6; i++) kr.push([n(K[i * 2], 2), n(K[i * 2 + 1], 2)]);
  h += ln(`K  = P⁻·H<sup>T</sup>·S⁻¹ = ${mat(kr)}`);
  h += ln(`x⁺ = x⁻ + K·y  ${st(U.xk).replace('class="vec "', 'class="vec bl"')}`);
  if (U.models > 1) {
    const L0 = U.like[0], L1 = U.like[1];
    h += gap + ln('how likely each model made this report: L = e<sup>−d²/2</sup> / (2π·√|S|)');
    h += ln(`steady    L = ${n(L0, 1).padStart(6)}   μ ${n(U.muPrev[0])} → <span class="k">${n(U.mu[0])}</span>  <span class="bar"><i style="width:${Math.round(U.mu[0] * 100)}%"></i></span>`);
    h += ln(`changing  L = ${n(L1, 1).padStart(6)}   μ ${n(U.muPrev[1])} → <span class="k">${n(U.mu[1])}</span>  <span class="bar"><i style="width:${Math.round(U.mu[1] * 100)}%"></i></span>`);
    h += ln(`<span class="c">μ ∝ L·μ. Blended guess x = Σ μ·x:</span>`);
    h += ln(`  p = (${n(U.xc[0])}, ${n(U.xc[1])})  v = (${n(U.xc[2])}, ${n(U.xc[3])})`);
  }
  return sec(3, 'Update', tagline, plain, `<div class="mx">${h}</div>`);
}
function mPredict(br) {
  const P = br.math.pred;
  const plain = 'From its blended guess it rolls the ball forward: speed changing, heading turning, both fading out, bouncing off walls and pillars, height from the map.';
  if (!sim.predict) return sec(4, 'Predict', 'where it\'s going', plain, `<div class="mx">${ln('Prediction is off: it heads for where it last saw each ball.')}</div>`);
  if (!P) return sec(4, 'Predict', 'where it\'s going', plain, wait(br.mode === 'search' ? 'Nothing to predict: no red in memory.' : 'Waiting…'));
  let h = ln(`ball <span class="k">#${P.id}</span>: speed ${n(P.sp)} m/s`);
  h += ln(`${P.at >= 0 ? 'speeding up' : 'slowing'} a = ${n(Math.abs(P.at))} m/s², turning ω = ${sn(P.om * DEG, 0)}°/s`);
  h += ln(`<span class="c">each 0.05 s: speed += a·Δt, heading += ω·Δt, a and ω × e<sup>−Δt/τ</sup> (τ = ${n(P.tau, 1)} s)</span>`);
  let t = '<table class="tbl"><tr><th>t</th><th>x</th><th>y</th><th>z</th><th>speed</th><th>±</th></tr>';
  for (const [dt, x, y, z, sp, sig] of P.pts) t += `<tr><td>${dt ? '+' + n(dt, 1) + ' s' : 'now'}</td><td class="bl">${n(x)}</td><td class="bl">${n(y)}</td><td>${n(z)}</td><td>${n(sp)}</td><td class="c">${n(sig)}</td></tr>`;
  h += t + '</table>';
  h += ln('<span class="c">± = how far off it could be (√ of the position variance), growing with time</span>');
  return sec(4, 'Predict', 'where it\'s going', plain, `<div class="mx">${h}</div>`);
}
function mChoose(br) {
  const C = br.math.choose;
  const plain = 'It checks each ball it remembers and goes for the one it can catch soonest, with a penalty for old or fuzzy guesses.';
  if (!C) return sec(5, 'Choose', 'who to chase', plain, wait('Waiting…'));
  if (C.search) {
    const h = ln('No red in memory, so it searches.') + ln(`lookout = argmax(unchecked seconds it could see − 1.8·distance) = (${n(C.search.x)}, ${n(C.search.y)})`) + ln(`<span class="c">it could see ${Math.round(C.search.gain)} s worth of ground it hasn't looked at</span>`);
    return sec(5, 'Choose', 'who to chase', plain, `<div class="mx">${h}</div>`);
  }
  let h = '';
  if (C.rule === 'smart') {
    h += ln('catch time = first t where time to reach p(t) ≤ t');
    h += ln('score = catch + 0.25·age + 0.6·± <span class="c">(minus 0.6 to stick with its pick, 1.2 when it\'s close)</span>');
  } else if (C.rule === 'near') h += ln('score = distance to its guess now / top speed');
  else h += ln('score = distance to where it last saw it / top speed');
  let t = '<table class="tbl"><tr><th>ball</th><th>catch</th><th>away</th><th>age</th><th>±</th><th>score</th></tr>';
  for (const r of C.rows) t += `<tr class="${r.id === C.pick ? 'pick' : r.claimed ? 'cl' : ''}"><td>#${r.id}${r.id === C.pick ? ' ◂' : ''}</td><td>${r.eta > 8 ? '>8' : n(r.eta, 1)} s</td><td>${n(r.d, 1)} m</td><td>${n(r.age, 1)} s</td><td>${n(r.sig)}</td><td>${n(r.score)}</td></tr>`;
  h += t + '</table>';
  if (C.more) h += ln(`<span class="c">…and ${C.more} more</span>`);
  if (C.rows.some((r) => r.claimed)) h += ln('<span class="c">crossed out = a teammate called it and gets there first (+4)</span>');
  h += ln(`aim at (${n(C.aim[0])}, ${n(C.aim[1])})${C.rule === 'smart' ? `, catch in ${n(C.eta, 1)} s` : ''}`);
  return sec(5, 'Choose', 'who to chase', plain, `<div class="mx">${h}</div>`);
}
function mMove(br, sel) {
  const V = br.math.move;
  const plain = 'It drives at top speed toward the next corner of its route and turns its camera toward the ball (or glances away to check others).';
  if (!V) return sec(6, 'Move', 'route + camera', plain, wait('Waiting…'));
  const sp = Math.hypot(V.vel[0], V.vel[1]);
  let h = ln(`at (${n(V.pos[0])}, ${n(V.pos[1])}, ${n(V.pos[2])})   v = (${n(V.vel[0])}, ${n(V.vel[1])}) = ${n(sp)} m/s`);
  h += ln(V.wps ? `route: A* searched ${V.cells} cells → ${V.wps} steps around the pillars` : 'route: straight line, nothing in the way');
  h += ln(`steer to (${n(V.steer[0])}, ${n(V.steer[1])}):  command v = ${n(sim.speed, 1)}·unit(steer − here) = (${n(V.cmd[0])}, ${n(V.cmd[1])})`);
  if (!sim.ter.flat) {
    const gr = [0, 0];
    sim.ter.grad(V.pos[0], V.pos[1], gr);
    const g = (9.81 * 5) / 7;
    if (Math.hypot(gr[0], gr[1]) > 0.005) h += ln(`slope here: ∇h = (${n(gr[0], 3)}, ${n(gr[1], 3)}) → pull = −(5/7)·g·∇h = (${n(-g * gr[0])}, ${n(-g * gr[1])}) m/s²`);
    else h += ln('<span class="c">flat ground here: no pull from slopes</span>');
  }
  h += ln(V.camDes == null ? 'camera: sweeping round to look for reds' : `camera: pointing ${n(wrapDeg(V.cam * DEG), 0)}°, wants ${n(wrapDeg(V.camDes * DEG), 0)}° (${V.camNote}), turns ≤ 270°/s`);
  return sec(6, 'Move', 'route + camera', plain, `<div class="mx">${h}</div>`);
}
const wrapDeg = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
let mathT = 0, mathKey = '';
function renderMath(force) {
  if (!S.maths) return;
  const sel = selBall(), br = sel.brain;
  const key = `${sim.t.toFixed(3)}|${sel.id}|${S.paused}`;
  if (!force && key === mathKey) return;
  mathKey = key;
  $('#mWho').textContent = label(sel);
  const F = br.math.frame;
  $('#mFr').textContent = F ? `frame ${F.n} · taken ${Math.round((sim.t - F.t) * 1000)} ms ago · now t = ${sim.t.toFixed(2)} s` : `now t = ${sim.t.toFixed(2)} s`;
  $('#mBody').innerHTML = mSee(br) + mMatch(br) + mUpdate(br) + mPredict(br) + mChoose(br) + mMove(br, sel);
}
function stepFrame() {
  const br = selBall().brain, n0 = br.frameN;
  for (let k = 0; k < 240 && br.frameN === n0 && !sim.done; k++) sim.step();
  // then let it think about that frame, stopping before the next one arrives
  for (let k = 0; k < 7 && !sim.done; k++) {
    if (br.frames.length && br.frames[0].at <= sim.t + E.DT + 1e-9) break;
    const th = br.thinkAt;
    sim.step();
    if (br.thinkAt !== th) break;
  }
  renderMath(true);
}

// ---------------- settings ----------------
function seg(id, get, set) {
  const el = $(id);
  const paint = () => el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === String(get()))));
  el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b || b.dataset.v === String(get())) return; set(b.dataset.v); paint(); });
  paint();
  return paint;
}
function slider(host, o) {
  const w = document.createElement('div');
  w.className = 's';
  const id = 'sl-' + o.key;
  w.innerHTML = `<label for="${id}">${o.label}</label><output for="${id}"></output><input type="range" id="${id}" min="${o.min}" max="${o.max}" step="${o.step}">`;
  const inp = w.querySelector('input'), out = w.querySelector('output');
  const paint = () => { out.textContent = o.fmt(+inp.value); inp.style.setProperty('--p', ((+inp.value - o.min) / (o.max - o.min)) * 100 + '%'); };
  inp.addEventListener('input', () => { paint(); o.set(+inp.value, false); });
  inp.addEventListener('change', () => o.set(+inp.value, true));
  host.appendChild(w);
  const api = { sync() { inp.value = o.get(); paint(); } };
  api.sync();
  return api;
}
const restart = () => { makeSim(); paintAll(); };
const fresh = () => { S.seed = newSeed(); restart(); };
seg('#mode', () => S.mode, (v) => { S.mode = v; restart(); });
seg('#runners', () => S.runners, (v) => { S.runners = v; restart(); });
seg('#arena', () => S.arena, (v) => { S.arena = v; restart(); });
slider($('#gameSl'), { key: 'reds', label: 'Red balls', min: 3, max: 16, step: 1, fmt: (v) => String(v), get: () => S.reds, set: (v, done) => { S.reds = v; if (done) restart(); } });
const camDefs = [
  { key: 'fov', label: 'View width', min: 40, max: 150, step: 5, fmt: (v) => `${v}°` },
  { key: 'range', label: 'Range', min: 2, max: 12, step: 0.5, fmt: (v) => `${v} m` },
  { key: 'latency', label: 'Delay', min: 0, max: 400, step: 10, fmt: (v) => `${v} ms` },
  { key: 'fps', label: 'Frame rate', min: 5, max: 60, step: 1, fmt: (v) => `${v} fps` },
  { key: 'noise', label: 'Noise', min: 0, max: 6, step: 0.5, fmt: (v) => (v ? `${v}×` : 'none') },
  { key: 'miss', label: 'Missed detections', min: 0, max: 40, step: 1, fmt: (v) => `${v}%` },
  { key: 'ghosts', label: 'False sightings', min: 0, max: 3, step: 0.1, fmt: (v) => `${v.toFixed(1)}/s` },
];
const paintCamp = seg('#camp', () => S.camPreset, (v) => { S.camPreset = v; S.cam = { ...E.CAMS[v] }; camSl.forEach((x) => x.sync()); paintCamSum(); restart(); });
const camSl = camDefs.map((d) => slider($('#camSl'), {
  ...d,
  get: () => S.cam[d.key],
  set: (v, done) => { S.cam[d.key] = v; S.camPreset = ''; paintCamp(); paintCamSum(); if (done) restart(); },
}));
function paintCamSum() { $('#camSum').textContent = `${S.cam.fov}° · ${S.cam.range} m · ${S.cam.latency} ms · ${S.cam.fps} fps`; }
seg('#tracker', () => S.tracker, (v) => { S.tracker = v; restart(); });
$('#pred').addEventListener('change', (e) => { S.predict = e.target.checked; sim.predict = S.predict; mathDirty = true; });
seg('#pick', () => S.pick, (v) => { S.pick = v; sim.pick = v; });
$('#radio').addEventListener('change', (e) => { S.radio = e.target.checked; sim.radio = S.radio; });
slider($('#brainSl'), { key: 'speed', label: 'Chaser top speed', min: 1.5, max: 5, step: 0.1, fmt: (v) => `${v.toFixed(1)} m/s (reds 1–2.5)`, get: () => S.speed, set: (v) => { S.speed = v; sim.speed = v; } });
$('#mathT').addEventListener('change', (e) => { S.maths = e.target.checked; app.classList.toggle('nomath', !S.maths); if (S.maths) renderMath(true); });
$('#mind').addEventListener('change', (e) => { S.mind = e.target.checked; });
$('#botT').addEventListener('change', (e) => { S.bot = e.target.checked; paintAll(); layout(); });
seg('#truth', () => S.truth, (v) => { S.truth = v; if (S.view !== '2d') setView('2d'); });
seg('#spd', () => String(S.tscale), (v) => { S.tscale = +v; });
const paintViews = seg('#views', () => S.view, (v) => setView(v));
function setView(v) {
  if (v === '3d' && !renderer) return;
  S.view = v;
  app.classList.toggle('v3d', v === '3d'); app.classList.toggle('v2d', v === '2d');
  paintViews();
}
function paintAll() {
  $('#radioT').classList.toggle('off', S.mode !== 'infect');
  $('#bot').hidden = !(S.bot && renderer);
  stage.classList.toggle('has-bot', S.bot && !!renderer);
}
function setPaused(p) {
  S.paused = p;
  stage.classList.toggle('paused', p);
  $('#ppL').textContent = p ? 'Play' : 'Pause';
  $('#pp').setAttribute('aria-label', p ? 'Play' : 'Pause');
  $('#ppI').setAttribute('d', p ? 'M3 1.5l7 4.5-7 4.5z' : 'M3 1.5h2v9H3zM7 1.5h2v9H7z');
  $('#mStep').hidden = !p;
  renderMath(true);
}
$('#pp').addEventListener('click', () => setPaused(!S.paused));
$('#fresh').addEventListener('click', fresh);
$('#mStep').addEventListener('click', stepFrame);
const sheet = $('#sheet');
let sheetFrom = null;
function openSheet() { sheetFrom = document.activeElement; sheet.classList.add('on'); setTimeout(() => $('#closeSet').focus(), 50); }
function closeSheet() { sheet.classList.remove('on'); if (sheetFrom && sheetFrom.focus) sheetFrom.focus(); }
$('#openSet').addEventListener('click', openSheet);
$('#closeSet').addEventListener('click', closeSheet);
$('#sheetBg').addEventListener('click', closeSheet);
let toastT = 0;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200); }
addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input, textarea, select')) return;
  if (e.key === 'Escape') { if (res.classList.contains('on')) closeRes(); else if (sheet.classList.contains('on')) closeSheet(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); setPaused(!S.paused); } else if (e.key === '.') { if (!S.paused) setPaused(true); stepFrame(); } else if (e.key === 'n' || e.key === 'N') fresh();
  else if (e.key === 's' || e.key === 'S') { if (sheet.classList.contains('on')) closeSheet(); else openSheet(); }
});

// ---------------- pointer: turn, zoom, pick a chaser ----------------
const ptrs = new Map();
let drag = null, pinch = 0;
stage.addEventListener('pointerdown', (e) => {
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  stage.setPointerCapture(e.pointerId);
  if (ptrs.size === 1) drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, id: e.pointerId };
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); if (drag) drag.moved = true; }
});
stage.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch && S.view === '3d') orbit.tZoom = clamp(orbit.tZoom * (pinch / d), 0.35, 1.8);
    pinch = d;
    return;
  }
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) drag.moved = true;
  if (S.view === '3d' && drag.moved) {
    orbit.tAz -= dx * 0.006;
    orbit.tEl = clamp(orbit.tEl + dy * 0.005, 0.15, 1.5);
  }
});
function endPtr(e) {
  ptrs.delete(e.pointerId);
  if (ptrs.size < 2) pinch = 0;
  if (!drag || e.pointerId !== drag.id) return;
  const was = drag;
  drag = null;
  if (was.moved || e.type === 'pointercancel') return;
  const r = stage.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  let best = null, bd = 44;
  for (const b of sim.balls) {
    if (b.kind !== 'chaser') continue;
    const p = S.view === '2d' ? { x: px(b.x), y: py(b.y) } : proj(cam3, b.x, b.y, hAt(b.x, b.y) + E.R);
    const d = Math.hypot(p.x - mx, p.y - my);
    if (d < bd) { bd = d; best = b; }
  }
  if (best && best.id !== S.sel) { S.sel = best.id; mathDirty = true; toast(`Following ${label(best)}`); }
}
stage.addEventListener('pointerup', endPtr);
stage.addEventListener('pointercancel', endPtr);
stage.addEventListener('wheel', (e) => {
  if (S.view !== '3d') return;
  e.preventDefault();
  orbit.tZoom = clamp(orbit.tZoom * Math.exp(e.deltaY * 0.001), 0.35, 1.8);
}, { passive: false });
stage.addEventListener('dblclick', () => { const a0 = portrait ? -Math.PI / 2 : 0; orbit.tAz = a0 + Math.round((orbit.az - a0) / (2 * Math.PI)) * 2 * Math.PI; orbit.tEl = portrait ? 0.9 : ORB.el; orbit.tZoom = 1; });

// ---------------- results + race ----------------
const res = $('#res');
function closeRes() { res.classList.remove('on'); }
$('#rClose').addEventListener('click', closeRes);
$('#rAgain').addEventListener('click', restart);
$('#rFresh').addEventListener('click', fresh);
res.addEventListener('click', (e) => { if (e.target === res) closeRes(); });
const fmtCm = (m) => (m ? `${Math.round(m * 100)} cm` : '–');
let raceWorker;
const brainDefs = [
  ['Two models (IMM)', { predict: true, pick: 'smart', tracker: 'imm' }],
  ['Basic Kalman', { predict: true, pick: 'smart', tracker: 'kf' }],
  ['Nearest first', { predict: true, pick: 'near', tracker: 'imm' }],
  ['No prediction', { predict: false, pick: 'smart', tracker: 'imm' }],
];
const currentBrain = () => (!S.predict ? 'No prediction' : S.pick === 'near' ? 'Nearest first' : S.tracker === 'kf' ? 'Basic Kalman' : 'Two models (IMM)');
function runRace() {
  const base = { seed: S.seed, reds: S.reds, mode: S.mode, arena: S.arena, runners: S.runners, cam: { ...S.cam }, radio: S.radio, speed: S.speed };
  const list = brainDefs.map(([lab, b]) => [lab, { ...base, ...b }]);
  const rows = $('#rRows'), results = list.map(() => null), me = currentBrain();
  const paint = () => {
    const done = results.filter(Boolean);
    const best = done.length ? Math.min(...done.map((r) => r.t)) : 1;
    rows.innerHTML = '<p class="sub" style="margin:0 0 2px">Same start, four brains: time to tag every red</p>' + list.map(([lab], i) => {
      const r = results[i], w = r ? Math.round((best / r.t) * 100) : 0;
      const v = r ? (r.cleared ? `${r.t.toFixed(1)} s` : `${r.tagged}/${r.total}`) : '…';
      return `<div class="row${lab === me ? ' me' : ''}"><span>${lab}</span><s style="--w:${w}%"></s><b>${v}</b></div>`;
    }).join('');
  };
  paint();
  const onDone = (i, r) => { results[i] = r; paint(); };
  try {
    if (raceWorker === undefined) raceWorker = new Worker(new URL('./race-worker.js', import.meta.url), { type: 'module' });
    if (!raceWorker) throw new Error('no worker');
    raceWorker.onmessage = (e) => onDone(e.data.i, e.data.r);
    raceWorker.onerror = () => { raceWorker = null; runHere(); };
    raceWorker.postMessage(list.map((x) => x[1]));
  } catch (e) { raceWorker = null; runHere(); }
  function runHere() {
    let i = 0;
    const next = () => { if (i >= list.length) return; onDone(i, E.runRound(list[i][1])); i++; setTimeout(next, 20); };
    setTimeout(next, 30);
  }
}
function showResult() {
  const r = sim.summary();
  let glances = 0;
  for (const b of sim.balls) if (b.brain) glances += b.brain.glances;
  $('#rT').textContent = r.cleared ? `Cleared in ${r.t.toFixed(1)} s` : `Time's up: ${r.tagged} of ${r.total}`;
  $('#rSub').textContent = `${S.mode === 'infect' ? 'Tagged join in' : 'One chaser'} · ${S.reds} red · ${E.ARENAS[S.arena].label} · ${S.camPreset ? E.CAMS[S.camPreset].label + ' camera' : 'custom camera'} · ${currentBrain()}`;
  $('#rFacts').innerHTML = [
    ['typical tracking error', fmtCm(r.trackMed)], ['typical 1 s guess off by', fmtCm(r.predMed)], ['choices made', r.decisions],
    ['false sightings', r.ghosts], ['glances away', glances], ['ghost balls believed', r.ghostTracks],
  ].map(([k, v]) => `<div><b>${v}</b>${k}</div>`).join('');
  res.classList.add('on');
  runRace();
}
$('#race').addEventListener('click', () => {
  closeSheet();
  $('#rT').textContent = 'Brain race';
  $('#rSub').textContent = 'This round replayed in the background with each brain';
  $('#rFacts').innerHTML = '';
  res.classList.add('on');
  runRace();
});

// ---------------- readouts ----------------
const nR = $('#nR'), nB = $('#nB'), tm = $('#tm'), say = $('#say');
function readout() {
  let r = 0, b = 0;
  for (const x of sim.balls) { if (x.kind === 'red') r++; else if (x.kind === 'chaser') b++; }
  nR.textContent = r; nB.textContent = b; tm.textContent = sim.t.toFixed(1);
  const sel = selBall();
  say.textContent = (b > 1 ? `${label(sel)}: ` : '') + sel.brain.say;
}

// ---------------- loop ----------------
if (!CanvasRenderingContext2D.prototype.roundRect) CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h) { this.rect(x, y, w, h); };
makeSim();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { mapKey = ''; });
paintAll();
paintCamSum();
setView(S.view);
layout();
let last = performance.now(), uiT = 0;
function loop(now) {
  requestAnimationFrame(loop);
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.1) dt = 0.1;
  if (dt < 0) dt = 0;
  if (!S.paused && !sim.done) {
    acc += dt * S.tscale;
    let k = Math.floor(acc / E.DT);
    acc -= k * E.DT;
    if (k > 60) k = 60;
    while (k-- > 0 && !sim.done) sim.step();
  }
  if (sim.done && !shown) { shown = true; setTimeout(showResult, 500); }
  const sel = selBall();
  if (renderer) {
    const dSim = sim.t - lastSimT;
    syncBalls(dSim > 0 && dSim < 0.5 ? dSim : 0);
    lastSimT = sim.t;
    syncMind(sel);
    renderMain();
  }
  if (S.view === '2d') draw2D();
  drawOverlay();
  if (now - uiT > 120) { readout(); uiT = now; }
  if (S.maths && (mathDirty || now - mathT > 220)) { renderMath(mathDirty); mathT = now; mathDirty = false; }
}
requestAnimationFrame(loop);
window.autoTag = { get sim() { return sim; }, S, E, orbit, setView, setPaused, stepFrame, renderMath };
