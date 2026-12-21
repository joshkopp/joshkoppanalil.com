// Auto Tag: page code. The game itself lives in engine.js.
import * as T from './three.min.js';
import * as E from './engine.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const newSeed = () => 1000 + Math.floor(Math.random() * 899000);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------- state ----------------
const qs = new URLSearchParams(location.search);
const S = {
  seed: parseInt(qs.get('seed'), 10) > 0 ? parseInt(qs.get('seed'), 10) : newSeed(),
  reds: 8, mode: 'solo', runners: 'cruise', arena: 'pillars',
  camPreset: 'normal', cam: Object.assign({}, E.CAMS.normal),
  predict: true, pick: 'smart', radio: true, speed: 3,
  view: '3d', mind: true, bot: true, truth: 'both', tscale: 1, paused: false, sel: 0,
};
const app = $('#app'), stage = $('#stage');
let sim;
function makeSim() {
  sim = new E.Sim({
    seed: S.seed, reds: S.reds, mode: S.mode, arena: S.arena, runners: S.runners,
    cam: Object.assign({}, S.cam), predict: S.predict, pick: S.pick, radio: S.radio, speed: S.speed,
  });
  S.sel = 0; shown = false; acc = 0;
  buildObstacles();
  closeRes();
}
let shown = false, acc = 0;
const selBall = () => {
  let b = sim.balls.find((x) => x.id === S.sel && x.kind === 'chaser');
  if (!b) { b = sim.balls.find((x) => x.kind === 'chaser'); S.sel = b.id; }
  return b;
};

// ---------------- 3D ----------------
const glc = $('#gl');
let renderer = null;
try { renderer = new T.WebGLRenderer({ canvas: glc, antialias: true, alpha: true, powerPreference: 'high-performance' }); } catch (e) { renderer = null; }
const MIND = 1; // layer: overlays the main view shows but the bot cam doesn't
let scene, cam3, botCam, ballG = [], obsG, cone, coneKey = '', selRing, mindG, pathLine, routeLine, aimMark, ringPool = [];
const W2 = E.FIELD.w / 2, H2 = E.FIELD.h / 2;
const X = (x) => x - W2, Z = (y) => y - H2;
if (renderer) {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.autoClear = false;
  scene = new T.Scene();
  scene.background = new T.Color(0xe7e5df);
  scene.add(new T.HemisphereLight(0xffffff, 0xd6d2c9, 1.5));
  const sun = new T.DirectionalLight(0xffffff, 1.9);
  sun.position.set(-5, 14, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 1024);
  Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 6, bottom: -6, near: 2, far: 30 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  sun.shadow.camera.layers.enable(MIND);
  scene.add(sun);
  // field
  const fc = document.createElement('canvas'); fc.width = 2048; fc.height = 1024;
  const g = fc.getContext('2d'), k = 128;
  g.fillStyle = '#f6f5f1'; g.fillRect(0, 0, 2048, 1024);
  g.strokeStyle = 'rgba(20,20,22,.07)'; g.lineWidth = 2;
  g.beginPath(); for (let i = 1; i < 16; i++) { g.moveTo(i * k, 0); g.lineTo(i * k, 1024); } for (let j = 1; j < 8; j++) { g.moveTo(0, j * k); g.lineTo(2048, j * k); } g.stroke();
  g.strokeStyle = 'rgba(20,20,22,.22)'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(1024, 0); g.lineTo(1024, 1024); g.stroke();
  g.beginPath(); g.arc(1024, 512, 1.5 * k, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 10; g.strokeStyle = '#2563ff'; g.beginPath(); g.moveTo(1.5 * k, 3 * k); g.lineTo(1.5 * k, 5 * k); g.stroke();
  const ft = new T.CanvasTexture(fc); ft.colorSpace = T.SRGBColorSpace; ft.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const field = new T.Mesh(new T.PlaneGeometry(E.FIELD.w, E.FIELD.h), new T.MeshStandardMaterial({ map: ft, roughness: 0.95 }));
  field.rotation.x = -Math.PI / 2; field.receiveShadow = true; scene.add(field);
  const ground = new T.Mesh(new T.PlaneGeometry(80, 80), new T.MeshStandardMaterial({ color: 0xdcd9d1, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.005; ground.receiveShadow = true; scene.add(ground);
  const railM = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
  const rail = (w, d, x, z) => { const m = new T.Mesh(new T.BoxGeometry(w, 0.3, d), railM); m.position.set(x, 0.15, z); m.castShadow = true; m.receiveShadow = true; scene.add(m); };
  rail(E.FIELD.w + 0.16, 0.08, 0, -H2 - 0.04); rail(E.FIELD.w + 0.16, 0.08, 0, H2 + 0.04);
  rail(0.08, E.FIELD.h, -W2 - 0.04, 0); rail(0.08, E.FIELD.h, W2 + 0.04, 0);
  obsG = new T.Group(); scene.add(obsG);
  // view cone, selection ring, mind overlays (main view only)
  cone = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({ color: 0x2563ff, transparent: true, opacity: 0.11, depthWrite: false }));
  cone.rotation.x = -Math.PI / 2; cone.position.y = 0.01; cone.layers.set(MIND); cone.renderOrder = 1; scene.add(cone);
  selRing = new T.Mesh(new T.RingGeometry(E.R * 1.35, E.R * 1.6, 40), new T.MeshBasicMaterial({ color: 0x2563ff, transparent: true, opacity: 0.85, depthWrite: false }));
  selRing.rotation.x = -Math.PI / 2; selRing.position.y = 0.012; selRing.layers.set(MIND); scene.add(selRing);
  mindG = new T.Group(); scene.add(mindG);
  const lineOf = (color, op) => { const l = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false })); l.layers.set(MIND); l.frustumCulled = false; l.renderOrder = 2; mindG.add(l); return l; };
  pathLine = lineOf(0x2563ff, 0.95);
  routeLine = lineOf(0x141416, 0.45);
  aimMark = new T.Mesh(new T.RingGeometry(0.07, 0.12, 4), new T.MeshBasicMaterial({ color: 0x2563ff, depthWrite: false }));
  aimMark.rotation.x = -Math.PI / 2; aimMark.position.y = 0.02; aimMark.layers.set(MIND); mindG.add(aimMark);
  cam3 = new T.PerspectiveCamera(40, 1, 0.1, 120);
  cam3.layers.enable(MIND);
  botCam = new T.PerspectiveCamera(60, 4 / 3, 0.05, 60);
  botCam.rotation.order = 'YXZ';
} else {
  app.classList.add('nogl');
  S.view = '2d';
}
const sphere = renderer ? new T.SphereGeometry(E.R, 32, 20) : null;
const mats = renderer ? {
  red: new T.MeshStandardMaterial({ color: 0xff3b2f, roughness: 0.38 }),
  chaser: new T.MeshStandardMaterial({ color: 0x2563ff, roughness: 0.38 }),
  out: new T.MeshStandardMaterial({ color: 0x9fb7ff, roughness: 0.5 }),
  eye: new T.MeshStandardMaterial({ color: 0x141416, roughness: 0.2, metalness: 0.4 }),
  obs: new T.MeshStandardMaterial({ color: 0xd8d5ce, roughness: 0.7 }),
  ring: new T.MeshBasicMaterial({ color: 0x141416, transparent: true, opacity: 0.4, depthWrite: false }),
  ringT: new T.MeshBasicMaterial({ color: 0x2563ff, transparent: true, opacity: 0.9, depthWrite: false }),
} : null;
function buildObstacles() {
  if (!renderer) return;
  while (obsG.children.length) obsG.remove(obsG.children[0]);
  for (const o of sim.obs) {
    const m = o.k === 'c' ? new T.Mesh(new T.CylinderGeometry(o.r, o.r, 0.9, 48), mats.obs) : new T.Mesh(new T.BoxGeometry(o.w, 0.9, o.h), mats.obs);
    m.position.set(X(o.x), 0.45, Z(o.y)); m.castShadow = true; m.receiveShadow = true;
    obsG.add(m);
  }
  for (const g of ballG) scene.remove(g);
  ballG = [];
}
function ballMesh(i) {
  if (ballG[i]) return ballG[i];
  const g = new T.Group();
  const m = new T.Mesh(sphere, mats.red); m.castShadow = true; m.position.y = E.R;
  const eye = new T.Mesh(new T.CylinderGeometry(0.06, 0.06, 0.05, 20), mats.eye);
  eye.rotation.z = Math.PI / 2; eye.position.set(E.R * 0.92, E.R * 1.15, 0);
  const pivot = new T.Group(); pivot.add(eye); g.add(m, pivot);
  g.userData = { m, pivot };
  scene.add(g);
  ballG[i] = g;
  return g;
}
function fanGeo(fov, range) {
  const n = 40, half = (fov * Math.PI) / 360;
  const pos = new Float32Array((n + 2) * 3);
  for (let i = 0; i <= n; i++) { const a = -half + (2 * half * i) / n; pos[(i + 1) * 3] = Math.cos(a) * range; pos[(i + 1) * 3 + 1] = Math.sin(a) * range; }
  const idx = []; for (let i = 1; i <= n; i++) idx.push(0, i, i + 1);
  const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setIndex(idx);
  return geo;
}
function setLine(line, pts) {
  const n = pts.length / 2;
  let a = line.geometry.attributes.position;
  if (!a || a.count < n) { line.geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(Math.max(n, 64) * 3), 3)); a = line.geometry.attributes.position; }
  for (let i = 0; i < n; i++) { a.array[i * 3] = X(pts[i * 2]); a.array[i * 3 + 1] = 0.03; a.array[i * 3 + 2] = Z(pts[i * 2 + 1]); }
  a.needsUpdate = true;
  line.geometry.setDrawRange(0, n);
}
function sync3D() {
  const now = sim.t, sel = selBall();
  sim.balls.forEach((b, i) => {
    const g = ballMesh(i);
    g.position.set(X(b.x), 0, Z(b.y));
    g.userData.m.material = mats[b.kind];
    g.userData.pivot.visible = b.kind === 'chaser';
    g.userData.pivot.rotation.y = -b.cam;
  });
  for (let i = sim.balls.length; i < ballG.length; i++) ballG[i].visible = false;
  // selected chaser: view cone, ring
  const key = sim.cam.fov + '/' + sim.cam.range;
  if (key !== coneKey) { cone.geometry.dispose(); cone.geometry = fanGeo(sim.cam.fov, sim.cam.range); coneKey = key; }
  cone.position.set(X(sel.x), 0.01, Z(sel.y));
  cone.rotation.z = -sel.cam;
  selRing.position.set(X(sel.x), 0.012, Z(sel.y));
  // its mind
  const br = sel.brain;
  mindG.visible = S.mind;
  let used = 0;
  if (S.mind) {
    for (const tr of br.tracks) {
      if (!tr.conf) continue;
      const p = br.peek(tr, now), sig = Math.sqrt(tr.pxx + tr.pyy);
      let r = ringPool[used];
      if (!r) { r = new T.Mesh(new T.RingGeometry(0.92, 1, 48), mats.ring); r.rotation.x = -Math.PI / 2; r.layers.set(MIND); r.renderOrder = 2; mindG.add(r); ringPool[used] = r; }
      r.visible = true;
      const me = tr === br.target;
      if (!r.userData.own) { r.material = r.material.clone(); r.userData.own = true; }
      r.material.color.set(me ? 0x2563ff : 0x141416);
      r.material.opacity = me ? 0.9 : clamp(0.55 - sig * 0.35, 0.12, 0.55);
      const sc = clamp(2 * sig, E.R * 1.25, 1.1);
      r.scale.set(sc, sc, sc);
      r.position.set(X(p.x), 0.016, Z(p.y));
      used++;
    }
    if (br.roll && br.mode === 'chase') { setLine(pathLine, br.roll); pathLine.visible = true; } else pathLine.visible = false;
    if (br.aim) {
      aimMark.visible = true; aimMark.position.set(X(br.aim[0]), 0.02, Z(br.aim[1]));
      const pts = [sel.x, sel.y];
      if (br.path) { for (const [px, py] of br.path) pts.push(px, py); } else pts.push(br.aim[0], br.aim[1]);
      setLine(routeLine, pts); routeLine.visible = true;
    } else { aimMark.visible = false; routeLine.visible = false; }
  }
  for (let i = used; i < ringPool.length; i++) ringPool[i].visible = false;
}

// orbit view
const ORB = { az: 0, el: 1.08, dist: 14 };
const orbit = Object.assign({ tAz: ORB.az, tEl: ORB.el, tDist: ORB.dist }, ORB);
function placeCam(aspect) {
  orbit.az += (orbit.tAz - orbit.az) * 0.15; orbit.el += (orbit.tEl - orbit.el) * 0.15; orbit.dist += (orbit.tDist - orbit.dist) * 0.15;
  const d = orbit.dist * clamp(1.75 / aspect, 1, 2.3);
  cam3.position.set(d * Math.sin(orbit.az) * Math.cos(orbit.el), d * Math.sin(orbit.el), d * Math.cos(orbit.az) * Math.cos(orbit.el) + 0.7);
  cam3.lookAt(0, 0, 0.7);
}

// ---------------- 2D ----------------
const c2 = $('#c2'), g2 = c2.getContext('2d');
const ov = $('#ov'), gov = ov.getContext('2d');
const L = { W: 1, H: 1, dpr: 1, s: 1, ox: 0, oy: 0, bot: null };
function layout() {
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H) return;
  L.W = W; L.H = H; L.dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (const c of [c2, ov]) { c.width = Math.round(W * L.dpr); c.height = Math.round(H * L.dpr); }
  if (renderer) renderer.setSize(W, H, false);
  const bw = W < 700 ? Math.round(clamp(W * 0.4, 130, 190)) : Math.round(clamp(W * 0.27, 200, 320));
  L.bot = { w: bw, h: Math.round((bw * 3) / 4) };
  const top = W < 860 ? 50 : 60, below = S.bot && renderer ? L.bot.h + 22 : 56;
  L.s = Math.max(10, Math.min((W - 24) / E.FIELD.w, (H - top - below) / E.FIELD.h));
  L.ox = (W - E.FIELD.w * L.s) / 2; L.oy = top + Math.max(0, (H - top - below - E.FIELD.h * L.s) / 2);
  L.bot.x = W - bw - (W < 860 ? 10 : 14); L.bot.y = H - L.bot.h - (W < 860 ? 10 : 14);
  const bot = $('#bot');
  Object.assign(bot.style, { width: bw + 'px', height: L.bot.h + 'px' });
  stage.style.setProperty('--botw', bw + 'px');
}
new ResizeObserver(layout).observe(stage);
const px = (x) => L.ox + x * L.s, py = (y) => L.oy + y * L.s;
function draw2D() {
  const g = g2, s = L.s, now = sim.t, sel = selBall(), br = sel.brain;
  g.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
  g.fillStyle = '#e7e5df'; g.fillRect(0, 0, L.W, L.H);
  g.fillStyle = '#f8f7f3'; g.strokeStyle = '#cfccc4'; g.lineWidth = 1.5;
  g.beginPath(); g.roundRect(px(0), py(0), E.FIELD.w * s, E.FIELD.h * s, 6); g.fill(); g.stroke();
  g.strokeStyle = 'rgba(20,20,22,.06)'; g.lineWidth = 1;
  g.beginPath(); for (let i = 1; i < 16; i++) { g.moveTo(px(i), py(0)); g.lineTo(px(i), py(8)); } for (let j = 1; j < 8; j++) { g.moveTo(px(0), py(j)); g.lineTo(px(16), py(j)); } g.stroke();
  g.strokeStyle = 'rgba(20,20,22,.16)'; g.beginPath(); g.moveTo(px(8), py(0)); g.lineTo(px(8), py(8)); g.stroke();
  g.beginPath(); g.arc(px(8), py(4), 1.5 * s, 0, Math.PI * 2); g.stroke();
  const showTruth = S.truth !== 'mind', showMind = S.mind && S.truth !== 'truth';
  // patches it hasn't looked at for a while
  if (showMind) {
    const pw = E.FIELD.w / 8, ph = E.FIELD.h / 4;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) {
      const st = Math.min(1, (now - br.seen[j * 8 + i]) / 14);
      if (st < 0.05) continue;
      g.fillStyle = `rgba(20,20,22,${(st * 0.055).toFixed(3)})`;
      g.fillRect(px(i * pw) + 1, py(j * ph) + 1, pw * s - 2, ph * s - 2);
    }
  }
  // pillars
  g.fillStyle = '#d6d3cc'; g.strokeStyle = '#bdb9b0'; g.lineWidth = 1.2;
  for (const o of sim.obs) {
    g.beginPath();
    if (o.k === 'c') g.arc(px(o.x), py(o.y), o.r * s, 0, Math.PI * 2); else g.roundRect(px(o.x0), py(o.y0), o.w * s, o.h * s, 3);
    g.fill(); g.stroke();
  }
  // view cones (selected one stronger), kept inside the field
  g.save(); g.beginPath(); g.rect(px(0), py(0), E.FIELD.w * s, E.FIELD.h * s); g.clip();
  for (const b of sim.balls) {
    if (b.kind !== 'chaser') continue;
    const half = (sim.cam.fov * Math.PI) / 360, me = b === sel;
    if (!me && !showMind) continue;
    g.fillStyle = me ? 'rgba(37,99,255,.1)' : 'rgba(37,99,255,.035)';
    g.beginPath(); g.moveTo(px(b.x), py(b.y)); g.arc(px(b.x), py(b.y), sim.cam.range * s, b.cam - half, b.cam + half); g.closePath(); g.fill();
    if (me) { g.strokeStyle = 'rgba(37,99,255,.35)'; g.lineWidth = 1; g.stroke(); }
  }
  g.restore();
  const R = E.R * s;
  if (showMind) {
    // raw detections from the last frame it processed (late and a bit off)
    if (br.last) {
      for (const d of br.last.dets) {
        g.strokeStyle = d.c ? 'rgba(255,59,47,.9)' : 'rgba(37,99,255,.7)'; g.lineWidth = 1.5;
        const x = px(d.x), y = py(d.y), k = Math.max(3, R * 0.55);
        g.beginPath(); g.moveTo(x - k, y - k); g.lineTo(x + k, y + k); g.moveTo(x + k, y - k); g.lineTo(x - k, y + k); g.stroke();
      }
    }
    // what it remembers: estimate + uncertainty
    g.font = `600 ${Math.max(10, Math.round(s * 0.3))}px Barlow, system-ui, sans-serif`;
    g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const tr of br.tracks) {
      if (!tr.conf) continue;
      const p = br.peek(tr, now), sig = Math.sqrt(tr.pxx + tr.pyy);
      const me = tr === br.target;
      g.setLineDash(tr.lost || tr.src === 'radio' ? [4, 4] : []);
      const a = me ? 1 : clamp(0.6 - sig * 0.35, 0.15, 0.6), rr = clamp(2 * sig * s, R * 1.25, 1.3 * s);
      g.strokeStyle = me ? '#2563ff' : `rgba(20,20,22,${a.toFixed(2)})`; g.lineWidth = me ? 2 : 1.3;
      g.beginPath(); g.arc(px(p.x), py(p.y), rr, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
      g.fillStyle = me ? '#2563ff' : `rgba(20,20,22,${Math.min(0.7, a + 0.1).toFixed(2)})`;
      g.fillText(`#${tr.id}`, px(p.x) + rr + 3, py(p.y) - R);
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
    const col = b.kind === 'red' ? '#ff3b2f' : b.kind === 'chaser' ? '#2563ff' : '#9fb7ff';
    g.fillStyle = col;
    g.beginPath(); g.arc(px(b.x), py(b.y), R, 0, Math.PI * 2); g.fill();
    if (b.kind === 'chaser') {
      g.strokeStyle = '#fff'; g.lineWidth = Math.max(1.5, R * 0.28);
      g.beginPath(); g.moveTo(px(b.x), py(b.y)); g.lineTo(px(b.x + Math.cos(b.cam) * E.R * 0.95), py(b.y + Math.sin(b.cam) * E.R * 0.95)); g.stroke();
      if (b === sel) { g.strokeStyle = '#2563ff'; g.lineWidth = 2; g.beginPath(); g.arc(px(b.x), py(b.y), R * 1.6, 0, Math.PI * 2); g.stroke(); }
    }
  }
  if (S.truth === 'mind') {
    g.font = '600 12px Barlow, system-ui, sans-serif'; g.fillStyle = 'rgba(20,20,22,.55)'; g.textAlign = 'left';
    g.fillText('Real red balls hidden: this is only what it knows', px(0) + 8, py(0) - 9);
  }
}

// ---------------- bot cam ----------------
const tmpV = renderer ? new T.Vector3() : null;
function renderMain() {
  const W = L.W, H = L.H;
  renderer.setScissorTest(true);
  renderer.setViewport(0, 0, W, H); renderer.setScissor(0, 0, W, H);
  if (S.view === '3d') renderer.setClearColor(0xe7e5df, 1); else renderer.setClearColor(0x000000, 0); // 2D: only the bot cam is drawn here
  renderer.clear();
  renderer.shadowMap.needsUpdate = true;
  if (S.view === '3d') {
    placeCam(W / H);
    cam3.aspect = W / H; cam3.updateProjectionMatrix();
    renderer.render(scene, cam3);
  }
  if (S.bot) {
    const sel = selBall(), b = L.bot;
    const hf = (sim.cam.fov * Math.PI) / 180;
    botCam.fov = (2 * Math.atan(Math.tan(hf / 2) / (4 / 3)) * 180) / Math.PI;
    botCam.aspect = 4 / 3; botCam.far = sim.cam.range + 6;
    botCam.position.set(X(sel.x + Math.cos(sel.cam) * E.R * 0.9), E.R * 1.15, Z(sel.y + Math.sin(sel.cam) * E.R * 0.9));
    botCam.rotation.set(-0.05, -sel.cam - Math.PI / 2, 0);
    botCam.updateProjectionMatrix();
    const i = sim.balls.indexOf(sel);
    if (ballG[i]) ballG[i].visible = false;
    renderer.setViewport(b.x, H - b.y - b.h, b.w, b.h); renderer.setScissor(b.x, H - b.y - b.h, b.w, b.h);
    renderer.setClearColor(0xe7e5df, 1); renderer.clear();
    renderer.render(scene, botCam);
    if (ballG[i]) ballG[i].visible = true;
  }
  renderer.setScissorTest(false);
}
function drawOverlay() {
  const g = gov;
  g.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
  g.clearRect(0, 0, L.W, L.H);
  if (!S.bot || !renderer) return;
  const sel = selBall(), br = sel.brain, b = L.bot, fr = br.last;
  g.save(); g.beginPath(); g.rect(b.x, b.y, b.w, b.h); g.clip();
  if (fr) {
    // boxes where it saw things in its last processed frame, drawn in today's view: the gap is the delay
    for (const d of fr.dets) {
      tmpV.set(X(d.x), E.R, Z(d.y)).project(botCam);
      if (tmpV.z > 1 || tmpV.z < -1) continue;
      const x = b.x + (tmpV.x + 1) / 2 * b.w, y = b.y + (1 - tmpV.y) / 2 * b.h;
      const dist = Math.hypot(d.x - sel.x, d.y - sel.y);
      const sz = clamp((E.R / Math.max(dist, 0.3)) * (b.h / 2) / Math.tan((botCam.fov * Math.PI) / 360) * 1.25, 5, b.h * 0.45);
      g.strokeStyle = d.c ? '#ff3b2f' : '#2563ff'; g.lineWidth = 1.6;
      g.strokeRect(x - sz, y - sz, sz * 2, sz * 2);
    }
    g.font = '600 10.5px Barlow, system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    g.fillStyle = 'rgba(20,20,22,.72)';
    const txt = b.w < 240 ? `seen ${Math.round(sim.cam.latency)} ms ago` : `boxes = what it saw ${Math.round(sim.cam.latency)} ms ago`;
    const tw = g.measureText(txt).width + 10;
    g.fillRect(b.x + b.w - tw - 6, b.y + b.h - 20, tw, 16);
    g.fillStyle = '#fff'; g.fillText(txt, b.x + b.w - 11, b.y + b.h - 6.5);
  }
  g.restore();
}

// ---------------- panel ----------------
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
const redsSl = slider($('#gameSl'), { key: 'reds', label: 'Red balls', min: 3, max: 20, step: 1, fmt: (v) => String(v), get: () => S.reds, set: (v, done) => { S.reds = v; if (done) restart(); } });
const camDefs = [
  { key: 'fov', label: 'View width', min: 40, max: 150, step: 5, fmt: (v) => `${v}°` },
  { key: 'range', label: 'Range', min: 2, max: 12, step: 0.5, fmt: (v) => `${v} m` },
  { key: 'latency', label: 'Delay', min: 0, max: 400, step: 10, fmt: (v) => `${v} ms` },
  { key: 'fps', label: 'Frame rate', min: 5, max: 60, step: 1, fmt: (v) => `${v} fps` },
  { key: 'noise', label: 'Noise', min: 0, max: 6, step: 0.5, fmt: (v) => (v ? `${v}×` : 'none') },
  { key: 'miss', label: 'Missed detections', min: 0, max: 40, step: 1, fmt: (v) => `${v}%` },
  { key: 'ghosts', label: 'False sightings', min: 0, max: 3, step: 0.1, fmt: (v) => `${v.toFixed(1)}/s` },
];
const paintCamp = seg('#camp', () => S.camPreset, (v) => { S.camPreset = v; S.cam = Object.assign({}, E.CAMS[v]); Object.assign(sim.cam, S.cam); camSl.forEach((x) => x.sync()); paintCamSum(); });
const camSl = camDefs.map((d) => slider($('#camSl'), Object.assign({}, d, {
  get: () => S.cam[d.key],
  set: (v) => { S.cam[d.key] = v; sim.cam[d.key] = v; S.camPreset = ''; paintCamp(); paintCamSum(); },
})));
function paintCamSum() { $('#camSum').textContent = `${S.cam.fov}° · ${S.cam.range} m · ${S.cam.latency} ms · ${S.cam.fps} fps`; }
$('#pred').addEventListener('change', (e) => { S.predict = e.target.checked; sim.predict = S.predict; });
seg('#pick', () => S.pick, (v) => { S.pick = v; sim.pick = v; });
$('#radio').addEventListener('change', (e) => { S.radio = e.target.checked; sim.radio = S.radio; });
const speedSl = slider($('#brainSl'), { key: 'speed', label: 'Chaser top speed', min: 1.5, max: 5, step: 0.1, fmt: (v) => `${v.toFixed(1)} m/s (reds ~1.3)`, get: () => S.speed, set: (v) => { S.speed = v; sim.speed = v; } });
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
  const bot = $('#bot');
  bot.hidden = !(S.bot && renderer);
  stage.classList.toggle('has-bot', S.bot && !!renderer);
}
$('#pp').addEventListener('click', () => {
  S.paused = !S.paused;
  stage.classList.toggle('paused', S.paused);
  $('#ppL').textContent = S.paused ? 'Play' : 'Pause';
  $('#ppI').setAttribute('d', S.paused ? 'M3 1.5l7 4.5-7 4.5z' : 'M3 1.5h2v9H3zM7 1.5h2v9H7z');
});
$('#again').addEventListener('click', restart);
$('#fresh').addEventListener('click', fresh);
let toastT = 0;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200); }

// ---------------- picking a chaser ----------------
let drag = null;
stage.addEventListener('pointerdown', (e) => {
  const b = stage.getBoundingClientRect();
  drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, id: e.pointerId };
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) drag.moved = true;
  if (S.view === '3d' && drag.moved) {
    orbit.tAz = clamp(orbit.tAz - dx * 0.006, -1.4, 1.4);
    orbit.tEl = clamp(orbit.tEl + dy * 0.005, 0.25, 1.45);
  }
});
stage.addEventListener('pointerup', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const was = drag; drag = null;
  if (was.moved) return;
  const r = stage.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  let best = null, bd = 44;
  for (const b of sim.balls) {
    if (b.kind !== 'chaser') continue;
    let sx, sy;
    if (S.view === '2d') { sx = px(b.x); sy = py(b.y); } else { tmpV.set(X(b.x), E.R, Z(b.y)).project(cam3); sx = (tmpV.x + 1) / 2 * L.W; sy = (1 - tmpV.y) / 2 * L.H; }
    const d = Math.hypot(sx - mx, sy - my);
    if (d < bd) { bd = d; best = b; }
  }
  if (best) S.sel = best.id;
});
stage.addEventListener('pointercancel', () => { drag = null; });
stage.addEventListener('wheel', (e) => {
  if (S.view !== '3d') return;
  e.preventDefault();
  orbit.tDist = clamp(orbit.tDist * Math.exp(e.deltaY * 0.001), 7, 30);
}, { passive: false });
stage.addEventListener('dblclick', () => { orbit.tAz = ORB.az; orbit.tEl = ORB.el; orbit.tDist = ORB.dist; });

// ---------------- results + race ----------------
const res = $('#res');
function closeRes() { res.classList.remove('on'); }
$('#rClose').addEventListener('click', closeRes);
$('#rAgain').addEventListener('click', restart);
$('#rFresh').addEventListener('click', fresh);
res.addEventListener('click', (e) => { if (e.target === res) closeRes(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRes(); });
const fmtCm = (m) => (m ? `${Math.round(m * 100)} cm` : '-');
let raceWorker;
function brainsToRace() {
  const base = { seed: S.seed, reds: S.reds, mode: S.mode, arena: S.arena, runners: S.runners, cam: Object.assign({}, S.cam), radio: S.radio, speed: S.speed };
  return [
    ['Fastest to catch', Object.assign({}, base, { predict: true, pick: 'smart' })],
    ['Nearest', Object.assign({}, base, { predict: true, pick: 'near' })],
    ['No prediction', Object.assign({}, base, { predict: false, pick: 'smart' })],
  ];
}
function runRace(currentLabel) {
  const list = brainsToRace();
  const rows = $('#rRows');
  const results = list.map(() => null);
  const paint = () => {
    const done = results.filter(Boolean);
    const best = done.length ? Math.min(...done.map((r) => r.t)) : 1;
    rows.innerHTML = '<p class="sub" style="margin:0 0 2px">Same start, three brains (time to tag every red)</p>' + list.map(([lab], i) => {
      const r = results[i];
      const w = r ? Math.round((best / r.t) * 100) : 0;
      const v = r ? (r.cleared ? `${r.t.toFixed(1)} s` : `${r.tagged}/${r.total}`) : '…';
      return `<div class="row${lab === currentLabel ? ' me' : ''}"><span>${lab}</span><s style="--w:${w}%"></s><b>${v}</b></div>`;
    }).join('');
  };
  paint();
  const onDone = (i, r) => { results[i] = r; paint(); };
  try {
    if (raceWorker === undefined) raceWorker = new Worker(new URL('./race-worker.js', import.meta.url), { type: 'module' });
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
const currentBrainLabel = () => (!S.predict ? 'No prediction' : S.pick === 'near' ? 'Nearest' : 'Fastest to catch');
function showResult() {
  const r = sim.summary();
  let glances = 0;
  for (const b of sim.balls) if (b.brain) glances += b.brain.glances;
  $('#rT').textContent = r.cleared ? `Cleared in ${r.t.toFixed(1)} s` : `Time's up: ${r.tagged} of ${r.total}`;
  $('#rSub').textContent = `${S.mode === 'infect' ? 'Tagged join in' : 'One chaser'} · ${S.reds} red · ${S.camPreset ? E.CAMS[S.camPreset].label + ' camera' : 'custom camera'} · ${currentBrainLabel()}`;
  $('#rFacts').innerHTML = [
    ['choices made', r.decisions], ['tracking error', fmtCm(r.trackErr)], ['1 s guesses off by', fmtCm(r.predErr)],
    ['false sightings', r.ghosts], ['glances away', glances], ['ghost tracks believed', r.ghostTracks],
  ].map(([k, v]) => `<div><b>${v}</b>${k}</div>`).join('');
  res.classList.add('on');
  runRace(currentBrainLabel());
}
$('#race').addEventListener('click', () => {
  $('#rT').textContent = 'Brain race';
  $('#rSub').textContent = 'The same round, replayed in the background with each brain';
  $('#rFacts').innerHTML = '';
  res.classList.add('on');
  runRace(currentBrainLabel());
});

// ---------------- readouts ----------------
const nR = $('#nR'), nB = $('#nB'), tm = $('#tm'), say = $('#say');
function readout() {
  let r = 0, b = 0;
  for (const x of sim.balls) { if (x.kind === 'red') r++; else if (x.kind === 'chaser') b++; }
  nR.textContent = r; nB.textContent = b; tm.textContent = sim.t.toFixed(1);
  const sel = selBall(), br = sel.brain;
  say.textContent = (b > 1 ? `#${sel.id}: ` : '') + br.say;
  $('#sKnow').textContent = br.tracks.filter((t) => t.conf).length;
  const st = sim.stats;
  $('#sErr').innerHTML = st.errN ? `${Math.round(Math.sqrt(st.errSq / st.errN) * 100)}<small>cm</small>` : '-';
  $('#sPred').innerHTML = st.predN ? `${Math.round(Math.sqrt(st.predSq / st.predN) * 100)}<small>cm</small>` : '-';
  $('#sDec').textContent = st.decisions;
}

// ---------------- loop ----------------
if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) { this.rect(x, y, w, h); };
}
makeSim();
paintAll();
paintCamSum();
setView(S.view);
layout();
let last = performance.now(), uiT = 0;
function loop(now) {
  requestAnimationFrame(loop);
  let dt = (now - last) / 1000; last = now;
  if (dt > 0.1) dt = 0.1; if (dt < 0) dt = 0;
  if (!S.paused && !sim.done) {
    acc += dt * S.tscale;
    let n = Math.floor(acc / E.DT);
    acc -= n * E.DT;
    if (n > 60) n = 60;
    while (n-- > 0 && !sim.done) sim.step();
  }
  if (sim.done && !shown) { shown = true; setTimeout(showResult, 500); }
  if (renderer) { sync3D(); renderMain(); }
  if (S.view === '2d') draw2D();
  drawOverlay();
  if (now - uiT > 120) { readout(); uiT = now; }
}
requestAnimationFrame(loop);
window.autoTag = { get sim() { return sim; }, S, E, orbit, setView };
