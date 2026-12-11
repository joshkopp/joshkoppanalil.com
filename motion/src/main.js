// JK Grand Prix — race nine rivals around ten real circuits.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Track, TRACKS, TIMES, skyMesh } from './track.js';
import { TEAMS, buildCar, setLeds, AX } from './car.js';
import { Audio } from './audio.js';
import { P as PH, stepDyn, lockAt, maxAccel, maxBrake, ERS_W } from './physics.js';
import { LB, loadRecords, submitLap, openBoard, fmtMs } from './lb.js';
import { Debris, impact, wreck, wreckStep } from './damage.js';
import { F, PARTS, MAX, ROUNDS, rating, saveF, season, newSeason, endSeason, scoreRound, table, buildRain, rainOn, rainStep, openFactory } from './garage.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const angD = (a, b) => { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; };
const isTouch = matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window;
const fmt = t => { if (!isFinite(t) || t <= 0) return '–:––.–––'; const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(3); };
const fmtGap = t => (t >= 0 ? '+' : '−') + Math.abs(t).toFixed(3);

/* ------------------------------------------------------------------ settings */
const DEF = { track: 'silverstone', mode: 'race', dmg: 'arcade', laps: 3, diff: 'pro', team: 'jk', grid: 'mid', cam: 'chase', weather: 'dry', line: true, tc: true, abs: true, autoDrs: isTouch, quality: 'auto' };
let S = { ...DEF }; try { Object.assign(S, JSON.parse(localStorage.getItem('jkgp-settings') || '{}')); } catch (e) {}
// the old made-up circuits and the steering/brake assists are gone
if (!TRACKS[S.track]) S.track = DEF.track; delete S.steer; delete S.brake; if (S.tc === undefined) S.tc = true; if (S.abs === undefined) S.abs = true;
const save = () => { try { localStorage.setItem('jkgp-settings', JSON.stringify(S)); } catch (e) {} };
let stats = { races: 0, wins: 0, podiums: 0 }; try { Object.assign(stats, JSON.parse(localStorage.getItem('jkgp-stats') || '{}')); } catch (e) {}
const bestOf = id => { try { return +localStorage.getItem('jkgp-best-' + id) || 0; } catch (e) { return 0; } };
const Q = S.quality === 'auto' ? (isTouch ? 'medium' : 'high') : S.quality;
const DIFF = { rookie: [.84, .89], pro: [.9, .945], legend: [.955, .995] };
const RATING = { bull: 1, rossa: .993, silver: .99, papaya: .988, jk: .985, verde: .978, neon: .975, azure: .972, steel: .968, oxford: .965 };
const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

/* ------------------------------------------------------------------ renderer */
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: Q !== 'low', powerPreference: 'high-performance' });
const basePR = Math.min(devicePixelRatio || 1, Q === 'high' ? 2 : Q === 'medium' ? 1.5 : 1); let prScale = 1;
renderer.setPixelRatio(basePR); renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = Q !== 'low'; renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, .1, 7000);
const pmrem = new THREE.PMREMGenerator(renderer); const ENV = {}; // reflections come from each time-of-day's own sky over a dim ground; all baked up front
for (const [k, T] of Object.entries(TIMES)) { const es = new THREE.Scene(), sky = skyMesh(T, k === 'night'); sky.scale.setScalar(.01); es.add(sky);
  const gnd = new THREE.Mesh(new THREE.CircleGeometry(40, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(T.grass).multiplyScalar(.35) })); gnd.position.y = -2; es.add(gnd);
  ENV[k] = pmrem.fromScene(es, .02, .1, 200).texture; es.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); }
const hemi = new THREE.HemisphereLight('#fff', '#444', 1); scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff', 3); sun.castShadow = Q !== 'low'; const SH = Q === 'high' ? 2048 : 1024; sun.shadow.mapSize.set(SH, SH);
Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 500 }); sun.shadow.bias = -.0004; sun.shadow.normalBias = .03; scene.add(sun, sun.target);
const sunDir = new THREE.Vector3(0, 1, 0);
let composer = null, bloom = null;
if (Q === 'high') {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }); rt.depthTexture = new THREE.DepthTexture(1, 1); rt.depthTexture.type = THREE.FloatType;
  composer = new EffectComposer(renderer, rt); composer.addPass(new RenderPass(scene, cam));
  bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), .3, .55, .88); composer.addPass(bloom); composer.addPass(new OutputPass());
}
function resize() { const w = innerWidth, h = innerHeight; cam.aspect = w / h; cam.updateProjectionMatrix(); renderer.setPixelRatio(basePR * prScale); renderer.setSize(w, h, false); if (composer) { composer.setPixelRatio(basePR * prScale); composer.setSize(w, h); } }
addEventListener('resize', resize); resize();
function applyTime(T) {
  scene.fog = new THREE.Fog(T.fog, 450, 3400); scene.background = new THREE.Color(T.fog);
  hemi.color.set(T.hemi[0]); hemi.groundColor.set(T.hemi[1]); hemi.intensity = T.hemi[2];
  sun.color.set(T.sun); sun.intensity = T.sunI; sunDir.set(...T.dir).normalize(); renderer.toneMappingExposure = T.exp;
  scene.environmentIntensity = T.lamps >= 1 ? .9 : 1; if (bloom) { bloom.strength = T.lamps >= 1 ? .7 : T.lamps ? .3 : .22; bloom.threshold = T.lamps >= 1 ? .85 : 1.35; }
}
function disposeTree(o) { o.traverse(m => { if (m.geometry) m.geometry.dispose(); if (m.material) [].concat(m.material).forEach(mt => { if (mt.map) mt.map.dispose(); mt.dispose(); }); }); }

/* ------------------------------------------------------------------ particles */
class Parts {
  constructor(max, additive) {
    this.max = max; this.i = 0; this.p = new Float32Array(max * 3); this.v = new Float32Array(max * 3); this.c = new Float32Array(max * 3); this.sz = new Float32Array(max); this.al = new Float32Array(max);
    this.age = new Float32Array(max).fill(1e9); this.life = new Float32Array(max).fill(1); this.s0 = new Float32Array(max); this.gr = new Float32Array(max); this.a0 = new Float32Array(max); this.drag = new Float32Array(max); this.grav = new Float32Array(max);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('color', new THREE.BufferAttribute(this.c, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.sz, 1).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('alpha', new THREE.BufferAttribute(this.al, 1).setUsage(THREE.DynamicDrawUsage)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.mat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, uniforms: { scale: { value: 500 } },
      vertexShader: 'attribute float size; attribute float alpha; attribute vec3 color; varying vec3 vC; varying float vA; uniform float scale; void main(){ vC=color; vA=alpha; vec4 mv=modelViewMatrix*vec4(position,1.); gl_PointSize=min(size*scale/-mv.z,420.); gl_Position=projectionMatrix*mv; }',
      fragmentShader: 'varying vec3 vC; varying float vA; void main(){ float r=length(gl_PointCoord-.5); if(r>.5||vA<.004) discard; gl_FragColor=vec4(vC, vA*smoothstep(.5,.0,r)); }' });
    this.pts = new THREE.Points(g, this.mat); this.pts.frustumCulled = false; this.pts.renderOrder = 3; scene.add(this.pts); this.g = g;
  }
  emit(x, y, z, vx, vy, vz, life, size, grow, col, alpha, drag = 1, grav = 0) { const i = this.i; this.i = (i + 1) % this.max;
    this.p.set([x, y, z], i * 3); this.v.set([vx, vy, vz], i * 3); this.c.set(col, i * 3); this.age[i] = 0; this.life[i] = life; this.s0[i] = size; this.gr[i] = grow; this.a0[i] = alpha; this.drag[i] = drag; this.grav[i] = grav; }
  update(dt) { for (let i = 0; i < this.max; i++) { const a = this.age[i] += dt, L = this.life[i]; if (a > L) { this.al[i] = 0; continue; } const k = i * 3, d = Math.pow(this.drag[i], dt);
    this.v[k] *= d; this.v[k + 1] = this.v[k + 1] * d - this.grav[i] * dt; this.v[k + 2] *= d; this.p[k] += this.v[k] * dt; this.p[k + 1] += this.v[k + 1] * dt; this.p[k + 2] += this.v[k + 2] * dt; if (this.p[k + 1] < .02) { this.p[k + 1] = .02; this.v[k + 1] *= -.3; }
    const f = a / L; this.sz[i] = this.s0[i] * (1 + this.gr[i] * a); this.al[i] = this.a0[i] * (1 - f) * Math.min(1, a * 12); }
    for (const n of ['position', 'color', 'size', 'alpha']) this.g.attributes[n].needsUpdate = true; }
}
const smoke = new Parts(Q === 'low' ? 500 : 1400, false), sparks = new Parts(500, true);
const debris = new Debris(scene); buildRain(scene); let wet = false;
// rain: slick shiny road, grey sky, spray, and everybody brakes earlier
function setWet(v) { wet = v; rainOn(v); const T = TIMES[track.def.time], rd = trackGroup.userData.road; applyTime(T); if (rd) { rd.material.roughness = v ? .16 : .82; rd.material.metalness = v ? .12 : 0; rd.material.color.set(v ? '#4d535c' : '#ffffff'); } if (v) { const f = new THREE.Color(T.fog).lerp(new THREE.Color(T.lamps >= 1 ? '#10161f' : '#76808a'), .75); scene.fog = new THREE.Fog(f, 60, 900); scene.background = f; sun.intensity *= .3; hemi.intensity *= .9; } trackGroup.userData.sky.visible = !v; }
const SMOKE = [.82, .82, .84], DUST = [.62, .52, .38], GRASS = [.4, .45, .28], SPARK = [1, .55, .15];

/* ------------------------------------------------------------------ track + cars */
let track = null, trackGroup = null, lineMesh = null; const trackCache = {};
function buildLine() {
  const N = track.N, pos = [], col = [], idx = [], w = .45;
  for (let k = 0; k <= N; k++) { const i = k % N, l = track.RL[i], x = track.X[i] + track.nx(i) * l, z = track.Z[i] + track.nz(i) * l;
    const y = .07 + track.Y[i]; pos.push(x + track.nx(i) * w, y, z + track.nz(i) * w, x - track.nx(i) * w, y, z - track.nz(i) * w);
    const dv = track.VP[(i + 18) % N] - track.VP[i], c = dv < -3 ? [1, .15, .12] : track.VP[i] < 86 && dv < 3 ? [1, .8, .1] : [.2, 1, .35]; col.push(...c, ...c);
    if (k < N) { const a = k * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: .5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, fog: true })); m.renderOrder = 2; return m;
}
const mmBase = $('mmBase'), mmDots = $('mmDots');
function loadTrack(id) {
  if (track && track.id === id) return;
  if (trackGroup) { scene.remove(trackGroup); disposeTree(trackGroup); }
  track = trackCache[id] || (trackCache[id] = new Track(id)); trackGroup = track.build(renderer); scene.add(trackGroup); applyTime(TIMES[track.def.time]);
  scene.environment = ENV[track.def.time];
  lineMesh = buildLine(); trackGroup.add(lineMesh);
  const mm = track.minimap(200), x = mmBase.getContext('2d'); mmBase.width = mmBase.height = mmDots.width = mmDots.height = 200; x.clearRect(0, 0, 200, 200); x.drawImage(mm, 0, 0);
}
let cars = [], player = null, ghost = null;
function newCar(team, isPlayer) {
  const mesh = buildCar(team, isPlayer ? 'soft' : ['soft', 'medium', 'hard'][Math.floor(Math.random() * 3)]); scene.add(mesh);
  return { team, mesh, ai: !isPlayer, isPlayer, s: 0, lat: 0, v: 0, x: 0, z: 0, yaw: 0, idx: -1, lap: 0, prevS: 0, lapStart: 0, last: 0, best: 0, done: false, finishT: 0, cp: new Map(), cpK: -1, lane: 0, laneT: 0, laneTimer: 0,
    drsOpen: false, drsAvail: false, inDrs: false, ers: 1, ersOn: false, slip: false, mistake: 0, react: 0, steerA: 0, latV: 0, wheel: 0, gear: 1, rpm: 4000, pitch: 0, roll: 0, grip: 1, surface: 'road', slideAmt: 0, harvest: false, skill: 1, prog: 0, pos: 0, inval: false, wrong: 0,
    dmg: { fw: 0, rw: 0, susp: 0 }, lost: {}, wr: null, dnf: false, kx: 0, kz: 0, spin: 0 };
}
function placeCar(c, s, lat) { const o = track.pos(s, lat, {}); c.s = s; c.prevS = s; c.lat = lat; c.x = o.x; c.z = o.z; c.y = o.y; c.yaw = Math.atan2(o.tx, o.tz); c.idx = track.idx(s); c.v = 0; c.vr = 0; c.om = 0; c.ax = 0; }
function clearCars() { cars.forEach(c => { scene.remove(c.mesh); c.mesh.traverse(o => { if (o.material && !o.material.vertexColors && o.material.map) o.material.map.dispose(); }); }); cars = []; if (ghost) { scene.remove(ghost.mesh); ghost = null; } }
function setupGrid(demo) {
  clearCars(); const me = TEAMS.find(t => t.id === S.team) || TEAMS[0];
  if (S.mode === 'tt' && !demo) { player = newCar(me, true); cars = [player]; placeCar(player, track.L - 170, track.RL[track.idx(track.L - 170)]); player.v = 55; setupGhost(me); return; }
  const rivals = TEAMS.filter(t => t !== me).map(t => ({ t, q: RATING[t.id] + (Math.random() - .5) * .02 })).sort((a, b) => b.q - a.q).map(o => o.t);
  const slot = demo ? 0 : { pole: 0, mid: 5, back: 9 }[S.grid]; rivals.splice(slot, 0, me);
  const [lo, hi] = DIFF[S.diff];
  rivals.forEach((t, k) => { const c = newCar(t, t === me); if (t === me) player = c;
    c.skill = lerp(lo, hi, (RATING[t.id] - .96) / .04) + (Math.random() - .5) * .01; c.react = .18 + Math.random() * (S.diff === 'rookie' ? .5 : .3);
    placeCar(c, track.L - 12 - k * 9, k % 2 ? -3 : 3); cars.push(c); });
}
function setupGhost(me) {
  ghost = { rec: [], best: null, t: 0, mesh: buildCar(me, 'soft') };
  ghost.mesh.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = .28; o.material.depthWrite = false; o.castShadow = false; } });
  ghost.mesh.visible = false; scene.add(ghost.mesh);
  try { const g = JSON.parse(localStorage.getItem('jkgp-ghost2-' + track.id) || 'null'); if (g && g.length) ghost.best = g; } catch (e) {}
}

/* ------------------------------------------------------------------ input */
const keys = {}, touchK = {}; let pad = null;
addEventListener('keydown', e => { if (e.repeat && !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return; keys[e.code] = true; Audio.init();
  if (R.phase === 'menu') { if (e.code === 'Enter') startRace(); return; }
  if (e.code === 'Escape' || e.code === 'KeyP') togglePause();
  if (e.code === 'KeyC') cycleCam(); if (e.code === 'KeyM') $('snd').textContent = Audio.toggle() ? '🔊' : '🔇';
  if (e.code === 'KeyR' && !R.paused && (R.phase === 'race')) respawn();
  if (e.code === 'KeyL') { S.line = !S.line; save(); lineMesh.visible = S.line; showMsg(S.line ? 'RACING LINE ON' : 'RACING LINE OFF', '', 1); }
  if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault(); });
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
document.querySelectorAll('[data-k]').forEach(b => { const k = b.dataset.k;
  const on = e => { e.preventDefault(); Audio.init(); touchK[k] = true; b.classList.add('on'); if (k === 'cam') cycleCam(); if (k === 'pause') togglePause(); };
  const off = e => { e.preventDefault(); touchK[k] = false; b.classList.remove('on'); };
  b.addEventListener('pointerdown', on); ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => b.addEventListener(ev, off)); });
function pollPad() { pad = null; const ps = navigator.getGamepads ? navigator.getGamepads() : []; for (const p of ps) if (p && p.connected) { pad = p; break; } }
let padPrev = {};
function readInput() {
  let thr = (keys.KeyW || keys.ArrowUp || touchK.gas) ? 1 : 0, brk = (keys.KeyS || keys.ArrowDown || touchK.brake) ? 1 : 0, st = ((keys.KeyD || keys.ArrowRight || touchK.right) ? 1 : 0) - ((keys.KeyA || keys.ArrowLeft || touchK.left) ? 1 : 0), analog = false;
  let drs = keys.Space || touchK.drs, ers = keys.ShiftLeft || keys.ShiftRight || keys.KeyE || touchK.ers;
  if (pad) { const ax = pad.axes[0] || 0; if (Math.abs(ax) > .08) { st = Math.sign(ax) * ((Math.abs(ax) - .08) / .92) ** 1.4; analog = true; }
    const b = i => pad.buttons[i] ? pad.buttons[i].value : 0; thr = Math.max(thr, b(7)); brk = Math.max(brk, b(6)); drs = drs || b(0) > .5; ers = ers || b(1) > .5 || b(5) > .5;
    const press = i => { const p = b(i) > .5, was = padPrev[i]; padPrev[i] = p; return p && !was; }; if (press(3)) cycleCam(); if (press(9)) togglePause(); }
  return { thr, brk, st, analog, drs, ers };
}

/* ------------------------------------------------------------------ race state */
const R = { phase: 'menu', paused: false, t: 0, lt: 0, lights: 0, hold: 0, order: [], fast: { t: 0, c: null }, finishAt: 0, resultsShown: false, camMode: 'orbit', orbitT: 0, shake: 0, laps: 3 };
const H = 1 / 120;
function dS(a, b) { const L = track.L; return ((b - a) % L + L * 1.5) % L - L / 2; }
function progress(c) { return (c.lap - 1) * track.L + c.s; }
const tmp = {};

function autoDrive(c, pace = 1) { // drives your car home on the cool-down lap after the flag: pure pursuit on the racing line, smooth pedals
  const Ld = 9 + Math.abs(c.v) * .45, la = c.s + Ld, o = track.pos(la, track.RL[track.idx(la)] + (c.lane || 0), tmp), al = angD(Math.atan2(o.x - c.x, o.z - c.z), c.yaw);
  const kap = 2 * Math.sin(al) / Ld, delta = -Math.atan(3.6 * kap) - ((c.om || 0) - c.v * -kap) * .02;
  const vt = Math.min(track.VP[track.idx(c.s + c.v * .5)], track.VP[track.idx(c.s + c.v * 1.1)]) * pace * (wet ? .88 : 1);
  const wash = clamp(1 - (Math.abs(c.slipF || 0) - .08) * 10, .15, 1); // ease off the power if the nose is washing wide
  return { st: clamp(delta / Math.max(.01, lockAt(c.v)), -1, 1), thr: clamp((vt - c.v) * .6, 0, 1) * wash, brk: clamp((c.v - vt) * .3, 0, 1) };
}
const GEARS = [0, 22, 33, 44, 54, 64, 74, 85, 99];
function stepPlayer(c, h, inp) {
  const i0 = c.idx, loc = track.locate(c.x, c.z, c.idx); c.idx = loc.i; c.s = loc.s; c.lat = loc.lat; c.y = track.Y[loc.i]; const i = loc.i, half = track.W / 2, al = Math.abs(c.lat);
  let surf = 'road'; if (al > half + .3) { if (track.kerb[i] && al < half + 1.6) surf = 'kerb'; else if (track.runoff[i] > 13) surf = 'gravel'; else surf = al < half + 4 ? 'runoff' : 'grass'; }
  c.surface = surf; let gm = { road: 1, kerb: .92, runoff: .88, grass: .5, gravel: .45 }[surf]; gm *= 1 + F.tyre * .012; if (wet) gm *= surf === 'kerb' ? .55 : .72 + F.tyre * .01;
  let { thr, brk, st } = inp;
  if (c.auto) { const a = autoDrive(c, c.done ? .82 : (c.pace || 1)); thr = a.thr; brk = a.brk; st = a.st; }
  if (R.phase === 'lights') { c.rpm = lerp(c.rpm, 4000 + thr * 8000, 1 - Math.exp(-h * 8)); c.thr = thr; return; }
  if (c.wr) { wreckStep(c, h, track); c.rpm = lerp(c.rpm, 3000, h * 2); c.thr = 0; c.brk = 0; c.slideAmt = c.v > 1 ? 1 : 0; return; }
  const D = c.dmg, real = S.dmg === 'real';
  // DRS / ERS / slipstream
  c.inDrs = !!track.drs[i]; if (c.inDrs && !track.drs[i0]) c.drsAvail = S.mode === 'tt' || (c.lap >= 2 && gapAhead(c) < 1);
  if (!c.inDrs) c.drsAvail = false;
  if (c.drsAvail && (inp.drs || S.autoDrs || c.auto) && !c.drsOpen && brk < .1) { c.drsOpen = true; Audio.drs(); }
  if (c.drsOpen && (brk > .1 || !c.inDrs)) c.drsOpen = false;
  c.ersOn = !!(inp.ers && c.ers > 0 && thr > .5 && c.v > 8); c.ers = clamp(c.ers + (c.ersOn ? -.14 * (1 - F.ers * .07) : 0) * h + (brk * .1 + (thr < .1 ? .025 : .006)) * h, 0, 1); c.harvest = brk > .2 || thr < .1;
  c.slip = slipstream(c);
  // steering: your hands only. Keys swing the wheel at a steady rate, pads are proportional; the lock you get shrinks with speed like a real wheel's useful range
  if (c.auto || inp.analog) c.steerA = st; else { const rate = st === 0 || Math.sign(st) !== Math.sign(c.steerA) ? 6.5 : 3.4; c.steerA += clamp(st - c.steerA, -rate * h, rate * h); }
  const pull = real ? D.susp * .03 * (c.pullSide || 1) : 0, delta = clamp(c.steerA + pull, -1, 1) * lockAt(c.v) * (inp.analog ? 1.15 : 1) * (c.lost.fw ? .8 : 1);
  const extra = surf === 'grass' ? 1500 + 2.2 * c.v * c.v : surf === 'gravel' ? 6500 + 70 * Math.abs(c.v) : 0;
  if (c.dmg.fw || c.dmg.rw) gm *= 1 - .12 * Math.min(1, c.dmg.fw) - .08 * Math.min(1, c.dmg.rw);
  const env = { mu: PH.mu * gm, power: 1 + F.eng * .012, brake: 1 + F.brk * .04, ers: c.ersOn ? ERS_W * (1 + F.ers * .05) : 0, extra,
    aero: (1 + F.aero * .03) * (c.drsOpen ? .9 : 1) * (c.lost.rw ? .55 : 1) * (c.lost.fw ? .85 : 1), drag: (c.drsOpen ? .86 : 1) * (c.slip ? .8 : 1) };
  const ctl = { thr, brk, delta, tc: c.auto || S.tc, abs: c.auto || S.abs };
  for (let k = 0; k < 3; k++) stepDyn(c, h / 3, ctl, env);
  if (c.v <= .3 && brk > .5 && thr < .05) { c.rev = (c.rev || 0) + h; if (c.rev > .4) c.v = Math.max(-6, c.v - 6 * h); } else c.rev = 0;
  if (c.kx || c.kz) { c.x += c.kx * h; c.z += c.kz * h; const k = Math.exp(-h * 3.2); c.kx *= k; c.kz *= k; if (Math.abs(c.kx) + Math.abs(c.kz) < .05) c.kx = c.kz = 0; }
  if (c.spin) { c.yaw += c.spin * h; c.slideAmt = Math.max(c.slideAmt, Math.abs(c.spin) * .4); c.v *= 1 - Math.min(.4, Math.abs(c.spin) * h * .5); c.spin *= Math.exp(-h * 2.4); if (Math.abs(c.spin) < .05) c.spin = 0; }
  // walls
  const wl = track.wall(i) - 1.05, nx = track.nx(i), nz = track.nz(i);
  if (Math.abs(c.lat) > wl) { const sgn = Math.sign(c.lat), pen = Math.abs(c.lat) - wl; c.x -= nx * sgn * pen; c.z -= nz * sgn * pen;
    const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), vr0 = c.vr || 0, vx = sy * c.v - cy * vr0, vz = cy * c.v + sy * vr0, vn = (vx * nx + vz * nz) * sgn;
    if (vn > 0) { const tx = vx - nx * sgn * vn * 1.3, tz = vz - nz * sgn * vn * 1.3, sp = Math.hypot(tx, tz); c.yaw = Math.atan2(tx, tz); c.v = sp * (vn > 20 ? .55 : .86) * Math.sign(c.v || 1); c.vr = 0; c.om = (c.om || 0) * .3;
      if (c.v < 0) c.yaw += Math.PI, c.v = -c.v;
      if (vn > 3) { hit(c, vn, c.x + nx * sgn, c.z + nz * sgn); }
      if (real && vn > 15) { const fwdHit = Math.abs(Math.sin(c.yaw) * nx + Math.cos(c.yaw) * nz) > .5;
        if (fwdHit) hurt(c, 'fw', (vn - 12) / 10); else hurt(c, 'susp', (vn - 12) / 14, sgn);
        if (vn > 30) crashOut(c, (Math.random() - .5) * 6); } } }
  // gearbox
  const vv = Math.abs(c.v); let g = 1; while (g < 8 && vv > GEARS[g] * .985) g++;
  if (g !== c.gear) { Audio.shift(g > c.gear); c.gear = g; } const lo = GEARS[g - 1], hi = GEARS[g];
  c.rpm = vv < 2 ? 4000 + thr * 3000 : clamp(5200 + 7300 * (vv - lo * .85) / (hi - lo * .85), 4500, 12500); c.thr = thr; c.brk = brk;
  if (Math.abs(c.lat) > half + 2.2 && !c.done) { if (!c.offT) { c.offT = R.t; } if (!c.inval && c.lap >= 1 && R.phase === 'race') { c.inval = true; showMsg('TRACK LIMITS', 'warn', 1.4, 'Lap time deleted'); } } else c.offT = 0;
  const fwdDot = Math.sin(c.yaw) * track.TX[i] + Math.cos(c.yaw) * track.TZ[i]; c.wrong = fwdDot < -.4 && c.v > 3 ? c.wrong + h : 0; if (c.wrong > 1.2 && !R.wrongShown) { R.wrongShown = true; showMsg('WRONG WAY', 'warn', 1.6, 'Press R to reset'); } if (!c.wrong) R.wrongShown = false;
}
function respawn() { const c = player; if (c.dnf) return; const s = c.s, l = track.RL[track.idx(s)]; placeCar(c, s, l); c.v = 0; c.vr = 0; c.om = 0; c.ax = 0; c.steerA = 0; c.inval = true; showMsg('RESET', '', .8, 'This lap won’t count'); }
function hit(c, vn, x, z) { const big = vn > 14; for (let k = 0; k < (big ? 40 : 14); k++) sparks.emit(x, .3 + Math.random() * .4 + (c.y || 0), z, (Math.random() - .5) * 10, Math.random() * 6, (Math.random() - .5) * 10, .4 + Math.random() * .4, .09, 0, SPARK, 1, .2, 9);
  if (c.isPlayer) { Audio.crash(vn); R.shake = Math.min(1.2, vn * .05); if (big) showMsg('CRASH!', 'warn', 1); } }
function gapAhead(c) { let best = 1e9; for (const o of cars) { if (o === c) continue; const d = progress(o) - progress(c); if (d > 0 && d < best) best = d; } return best / Math.max(c.v, 20); }
function slipstream(c) { if (c.v < 45) return false; for (const o of cars) { if (o === c) continue; const d = dS(c.s, o.s); if (d > 3 && d < 38 && Math.abs(o.lat - c.lat) < 2.2) return true; } return false; }

function stepAI(c, h) {
  if (R.phase === 'lights') { c.rpm = 5000 + Math.random() * 4000; return; }
  if (c.wr) { const sp = wreckStep(c, h, track); if (sp > 3 && Math.random() < .5) smoke.emit(c.x, .3, c.z, (Math.random() - .5) * 2, .8, (Math.random() - .5) * 2, 1.6, .9, 2.6, SMOKE, .35, .5); c.rpm = 3000; return; }
  if (c.react > 0) { c.react -= h; return; }
  const i = track.idx(c.s); c.inDrs = !!track.drs[i];
  if (c.inDrs && !c.wasDrs) c.drsAvail = c.lap >= 2 && gapAhead(c) < 1; if (!c.inDrs) c.drsAvail = false; c.wasDrs = c.inDrs; c.drsOpen = c.drsAvail;
  c.slip = slipstream(c);
  let rub = 1; if (player && S.diff !== 'legend' && !player.done && S.mode !== 'tt') { const gap = progress(c) - progress(player), k = S.diff === 'rookie' ? 1 : .5; if (gap > 120) rub -= .025 * k; else if (gap < -160) rub += .02 * k; }
  let vt = track.VP[track.idx(c.s + c.v * .12)] * c.skill * rub * (wet ? .905 : 1) * (c.drsOpen ? 1.05 : 1) * (c.slip ? 1.02 : 1);
  if (Math.abs(c.lane) > 1.2 && track.VP[i] < 75) vt *= .975;
  if (c.mistake > 0) { c.mistake -= h; vt *= .78; if (Math.random() < .3) smoke.emit(c.x, .25, c.z, 0, .5, 0, 1.2, .7, 2.2, SMOKE, .35, .5); }
  else if (Math.random() < h * (S.diff === 'rookie' ? .012 : S.diff === 'pro' ? .006 : .002) && track.VP[i] < 60 && c.v > 40) c.mistake = .8 + Math.random() * .8;
  // traffic: find nearest car ahead
  let ahead = null, ad = 1e9; for (const o of cars) { if (o === c) continue; const d = dS(c.s, o.s); if (d > 0 && d < ad && Math.abs(o.lat - c.lat) < 2.4) { ad = d; ahead = o; } }
  c.laneTimer -= h; if (c.laneTimer <= 0) { c.laneTimer = .3 + Math.random() * .3;
    if (ahead && ad < 26 && ahead.v < c.v + 2) { const rl = track.RL[i], side = ahead.lat - rl > 0 ? -1 : 1, room = side > 0 ? track.W / 2 - 1.2 - rl : track.W / 2 - 1.2 + rl; c.laneT = side * Math.min(3.4, room); }
    else if (!ahead || ad > 40) c.laneT = 0; }
  if (ahead && ad < 8.5) vt = Math.min(vt, ahead.v - (8.5 - ad) * .8);
  const mu = PH.mu * (wet ? .72 : 1), acc = Math.max(.5, maxAccel(c.v, mu)) * c.skill * c.skill, v0 = c.v; c.v = c.v < vt ? Math.min(vt, c.v + acc * h) : Math.max(vt, c.v - maxBrake(c.v, mu) * h); c.v = Math.max(0, c.v);
  c.harvest = c.v < v0 - .01; c.lane += clamp(c.laneT - c.lane, -3.2 * h, 3.2 * h);
  const lim = track.W / 2 - 1.15, tl = clamp(track.RL[i] + c.lane, -lim, lim), ol = c.lat; c.lat += (tl - c.lat) * Math.min(1, h * 2.4); c.latV = (c.lat - ol) / h;
  c.s += c.v * h; if (c.s >= track.L) c.s -= track.L;
  track.pos(c.s, c.lat, tmp); c.x = tmp.x; c.z = tmp.z; c.y = tmp.y; c.yaw = Math.atan2(tmp.tx, tmp.tz) + Math.atan2(c.latV, Math.max(c.v, 3));
  c.yawRate = -track.K[i] * c.v; c.steerA = clamp(track.K[i] * 30, -1, 1);
  const vv = c.v; let g = 1; while (g < 8 && vv > GEARS[g] * .985) g++; c.gear = g; c.rpm = clamp(5200 + 7300 * (vv - GEARS[g - 1] * .85) / (GEARS[g] - GEARS[g - 1] * .85), 4500, 12500); c.thr = c.v >= v0 ? 1 : 0;
}
function collide() {
  for (let a = 0; a < cars.length; a++) for (let b = a + 1; b < cars.length; b++) {
    const A = cars[a], B = cars[b], ds = dS(A.s, B.s), dl = B.lat - A.lat; if (Math.abs(ds) > 5.3 || Math.abs(dl) > 1.95) continue;
    if (S.dmg === 'real' && R.phase === 'race') { realContact(A, B, ds, dl); continue; }
    const pl = 1.95 - Math.abs(dl), ps = 5.3 - Math.abs(ds), front = ds > 0 ? B : A, back = ds > 0 ? A : B;
    if (pl < ps * .45) { const sg = Math.sign(dl) || 1; shiftLat(A, -sg * pl * .5); shiftLat(B, sg * pl * .5); A.v *= .999; B.v *= .999; if (A.isPlayer || B.isPlayer) { if (!R.touchCd) { Audio.touch(); R.touchCd = .4; R.shake = .25; } } }
    else { const rel = back.v - front.v; if (rel > 0) { back.v -= rel * .6; front.v += rel * .35; } shiftS(back, -ps * .6);
      if (rel > 4) { const x = (A.x + B.x) / 2, z = (A.z + B.z) / 2; for (let k = 0; k < 12; k++) sparks.emit(x, .3, z, (Math.random() - .5) * 8, Math.random() * 4, (Math.random() - .5) * 8, .5, .08, 0, SPARK, 1, .2, 9);
        if (A.isPlayer || B.isPlayer) { Audio.crash(rel); R.shake = Math.min(1, rel * .06); } if (rel > 12 && front.ai) front.mistake = 1.2; } }
  }
}
/* ------------------------------------------------------------------ realistic contact */
const HOOKS = { damage(c, mag, at, sideAt) {
  if (mag < 3) return;
  if (at > 1.3) hurt(c, 'fw', mag / 9); else if (at < -1.3) hurt(c, 'rw', mag / 12); else hurt(c, 'susp', mag / 11, Math.sign(sideAt) || 1);
  if (c.ai && (mag > 11 || Math.abs(c.spin) > 3.2)) crashOut(c);
  else if (c.isPlayer && mag > 15) crashOut(c);
  else if (c.ai && mag > 6) c.mistake = 1 + mag * .1;
} };
function hurt(c, part, amt, side) {
  const D = c.dmg; D[part] = Math.min(1.5, D[part] + amt); if (side) c.pullSide = side;
  if (part !== 'susp' && D[part] >= 1 && !c.lost[part]) { c.lost[part] = true; const u = c.mesh.userData, src = part === 'fw' ? u.fwing : u.rwing; const [vx, vz] = [Math.sin(c.yaw) * c.v, Math.cos(c.yaw) * c.v];
    debris.launch(src, vx * .7 + (Math.random() - .5) * 6, 2 + Math.random() * 3, vz * .7 + (Math.random() - .5) * 6, 9); src.visible = false;
    if (c.ai) c.skill *= part === 'fw' ? .94 : .96;
    if (c.isPlayer) { showMsg(part === 'fw' ? 'FRONT WING GONE' : 'REAR WING GONE', 'warn', 1.8, part === 'fw' ? 'Heavy understeer' : 'No rear grip in fast corners'); paintDmg(); } else if (c.mesh.position.distanceTo(cam.position) < 120) note(`${c.team.code} lost the ${part === 'fw' ? 'front' : 'rear'} wing`); }
  if (part === 'susp' && D.susp >= 1 && !c.lost.wheel) { c.lost.wheel = true; const u = c.mesh.userData, k = side > 0 ? (Math.random() < .5 ? 0 : 2) : (Math.random() < .5 ? 1 : 3), piv = u.wheels[k].parent;
    debris.launch(piv, Math.sin(c.yaw) * c.v * .6 + side * 4, 3 + Math.random() * 3, Math.cos(c.yaw) * c.v * .6, 12); piv.visible = false; crashOut(c); }
  if (c.isPlayer) paintDmg();
}
function crashOut(c, spin) {
  if (c.dnf) return; wreck(c, spin); c.dnf = true; c.dnfT = R.t; c.done = false;
  if (c.isPlayer) { R.shake = 1.2; Audio.crash(30); showMsg('CRASHED OUT', 'warn', 3.2, 'Did not finish'); R.finishAt = R.t; stats.races++; try { localStorage.setItem('jkgp-stats', JSON.stringify(stats)); } catch (e) {}
    setTimeout(() => { if (R.phase === 'menu') return; R.camMode = 'orbit'; showResults(); }, 3800); }
  else { note(`🟡 Yellow flag · ${c.team.code} crashed out`); }
}
function realContact(A, B, ds, dl) {
  // separate the bodies first
  const pl = 1.95 - Math.abs(dl), ps = 5.3 - Math.abs(ds), front = ds > 0 ? B : A, back = ds > 0 ? A : B;
  if (pl < ps * .45) { const sg = Math.sign(dl) || 1; shiftLat(A, -sg * pl * .5); shiftLat(B, sg * pl * .5); } else { shiftS(back, -ps * .5); shiftS(front, ps * .2); }
  const sev = impact(A, B, HOOKS); if (sev <= 0) return;
  const x = (A.x + B.x) / 2, z = (A.z + B.z) / 2, n = Math.min(60, 6 + sev * 4);
  for (let k = 0; k < n; k++) sparks.emit(x, .35, z, (Math.random() - .5) * (6 + sev), Math.random() * (2 + sev * .3), (Math.random() - .5) * (6 + sev), .4 + Math.random() * .4, .09, 0, SPARK, 1, .2, 9);
  if (sev > 6) for (let k = 0; k < 8; k++) smoke.emit(x, .4, z, (Math.random() - .5) * 3, 1, (Math.random() - .5) * 3, 1.4, .9, 2.4, SMOKE, .4, .5);
  if (A.isPlayer || B.isPlayer) { if (sev > 4) { Audio.crash(sev * 1.5); R.shake = Math.min(1.2, sev * .07); if (sev > 9) showMsg('CONTACT!', 'warn', 1); } else if (!R.touchCd) { Audio.touch(); R.touchCd = .4; R.shake = .25; } }
}
function paintDmg() { const d = player && player.dmg, el = $('dmgHud'); if (!el) return; el.classList.toggle('on', S.dmg === 'real' && S.mode !== 'tt');
  if (!d) return; [['dFW', 'fw'], ['dRW', 'rw'], ['dSU', 'susp']].forEach(([id, k]) => { const v = player.lost[k === 'susp' ? 'wheel' : k] ? 2 : d[k]; $(id).className = v >= 1 ? 'x' : v > .55 ? 'r' : v > .2 ? 'y' : ''; }); }
function shiftLat(c, d) { if (c.ai && !c.wr) { c.lat += d; return; } c.x += track.nx(c.idx) * d; c.z += track.nz(c.idx) * d; }
function shiftS(c, d) { if (c.ai && !c.wr) { c.s = (c.s + d + track.L) % track.L; return; } c.x += track.TX[c.idx] * d; c.z += track.TZ[c.idx] * d; }

function lapLogic(c) {
  if (c.dnf) return;
  const L = track.L, crossedF = c.prevS > L * .75 && c.s < L * .25, crossedB = c.prevS < L * .25 && c.s > L * .75; c.prevS = c.s;
  if (crossedB) { c.lap--; return; }
  if (crossedF) {
    if (c.lap >= 1 && !(c.isPlayer && c.lapsDeleted)) { const lt = R.t - c.lapStart; c.last = lt; const valid = !c.inval;
      if (valid && (!c.best || lt < c.best)) c.best = lt;
      if (valid && S.mode !== 'tt' && (!R.fast.t || lt < R.fast.t)) { R.fast = { t: lt, c }; if (c.isPlayer) { showMsg('FASTEST LAP', 'purple', 2, fmt(lt)); Audio.purple(); } else if (R.t > 5) note(`Fastest lap · ${c.team.code} ${fmt(lt)}`); }
      else if (c.isPlayer) { showMsg(valid ? 'LAP ' + c.lap : 'LAP DELETED', valid ? '' : 'warn', 1.6, fmt(lt)); Audio.lap(); }
      if (c.isPlayer && S.mode === 'tt' && valid) ttLap(lt);
      if (c.isPlayer && valid && !c.auto) boardLap(lt); }
    c.lap++; c.lapStart = R.t; c.inval = false; c.cpK = -1;
    if (c.isPlayer && ghost) ghost.rec = [];
    if (S.mode !== 'tt' && c.lap > R.laps && !c.done) { c.done = true; c.finishT = R.t; if (c.isPlayer) playerFinish(); }
    else if (c.isPlayer && S.mode !== 'tt' && c.lap === R.laps && R.laps > 1) setTimeout(() => showMsg('FINAL LAP', 'final', 2), 1700);
  }
  if (c.lap >= 1) { const L3 = track.L / 3, sk = c.s < L3 ? 0 : c.s < 2 * L3 ? 1 : 2;
    if (c.sk === undefined) { c.sk = sk; c.secStart = R.t; } else if (sk !== c.sk) { if (sk === (c.sk + 1) % 3) sector(c, c.sk, R.t - c.secStart); c.sk = sk; c.secStart = R.t; } }
  if (c.lap >= 1) { const k = Math.floor(c.s / 100); if (k !== c.cpK) { c.cpK = k; c.cp.set(c.lap * 1000 + k, R.t); c.lastKey = c.lap * 1000 + k; } }
}
function sector(c, k, t) {
  c.bestSec = c.bestSec || []; let col = 'y';
  if (!R.bestSec[k] || t < R.bestSec[k]) { R.bestSec[k] = t; col = 'p'; } else if (!c.bestSec[k] || t < c.bestSec[k]) col = 'g';
  if (!c.bestSec[k] || t < c.bestSec[k]) c.bestSec[k] = t;
  if (c.isPlayer) { if (k === 0) R.sec = [null, null, null]; R.sec[k] = [col, t]; paintSectors(); }
}
function paintSectors() { for (let k = 0; k < 3; k++) { const e = $('s' + (k + 1)), v = R.sec[k]; e.className = v ? v[0] : ''; e.textContent = v ? v[1].toFixed(3) : 'S' + (k + 1); } }
function ttLap(lt) { const prev = bestOf(track.id); if (!prev || lt < prev) { try { localStorage.setItem('jkgp-best-' + track.id, lt.toFixed(3)); } catch (e) {} showMsg('NEW RECORD', 'purple', 2.2, fmt(lt)); Audio.purple();
  if (ghost && ghost.rec.length) { ghost.best = ghost.rec.slice(); try { localStorage.setItem('jkgp-ghost2-' + track.id, JSON.stringify(ghost.best.map(v => Math.round(v * 100) / 100))); } catch (e) {} } } }

async function boardLap(lt) {
  const r = await submitLap(track.id, lt, S.team, wet); if (!r) return; if (r.error) { if (/rejected/.test(r.error)) note('That lap didn’t look right, it wasn’t sent'); return; }
  if (r.improved) { R.pb = r; note(`🏁 Personal best on the lap board · #${r.rank} at ${track.def.name}`); }
}
function step(h) {
  if (R.touchCd > 0) R.touchCd -= h;
  if (R.phase === 'lights') { R.lt += h; const n = Math.min(5, Math.floor(R.lt)); if (n > R.lights) { R.lights = n; Audio.light(); paintLights(); }
    if (R.lt >= 5 + R.hold) { R.phase = 'race'; R.lights = 0; paintLights(); Audio.go(); showMsg('LIGHTS OUT', 'go', 1.4, 'Go go go!'); cars.forEach(c => c.lapStart = 0); } }
  else R.t += h;
  const inp = R.inp || { thr: 0, brk: 0, st: 0 };
  for (const c of cars) { if (c.ai) stepAI(c, h); else stepPlayer(c, h, inp); }
  if (R.phase !== 'lights') { collide(); for (const c of cars) lapLogic(c); }
  if (ghost && R.phase === 'race' && player.lap >= 1) { if (ghost.rec.length === 0) ghost.t = 0; if (ghost.t++ % 6 === 0) ghost.rec.push(player.x, player.z, player.yaw, player.y || 0); }
}

/* ------------------------------------------------------------------ flow */
function startRace() {
  Audio.init(); R.awarded = false; if (S.mode === 'champ') { if (!season) newSeason(S.team); S.team = season.team; S.track = ROUNDS[season.round][0]; } save(); loadTrack(S.track); setWet(S.mode === 'champ' ? ROUNDS[season.round][1] === 'wet' : S.mode === 'tt' ? false : S.weather === 'wet' || (S.weather === 'mixed' && Math.random() < .5)); R.laps = S.mode === 'tt' ? 999 : S.laps;
  debris.clear(); setupGrid(false); Object.assign(R, { phase: S.mode === 'tt' ? 'race' : 'lights', paused: false, t: 0, lt: 0, lights: 0, hold: .4 + Math.random() * 1.6, bestSec: [], sec: [null, null, null], lastPos: 0, pb: null, fast: { t: 0, c: null }, finishAt: 0, resultsShown: false, camMode: S.cam, shake: 0 });
  cars.forEach(c => { c.lap = 0; c.lapStart = 0; }); if (S.mode === 'tt') { player.lap = 0; }
  lineMesh.visible = S.line; buildTower(); document.body.className = 'playing' + (isTouch ? ' touch' : '') + (S.mode === 'tt' ? ' tt' : '');
  $('menu').classList.remove('on'); $('results').classList.remove('on'); $('pause').classList.remove('on'); $('hud').classList.add('on');
  $('lapsTot').textContent = S.mode === 'tt' ? '' : '/' + R.laps; camInit = false; setCockpit(); paintDmg();
  if (S.mode === 'tt') showMsg('TIME TRIAL', '', 2, bestOf(track.id) ? 'Record ' + fmt(bestOf(track.id)) : 'Set a lap time'); else showMsg(track.def.name.toUpperCase(), '', 2.4, `${S.mode === 'champ' ? `Round ${season.round + 1} of ${ROUNDS.length} · ` : ''}${R.laps} lap${R.laps > 1 ? 's' : ''}${wet ? ' · Wet race' : ''}`);
  paintLights(); paintSectors(); last = performance.now();
}
function playerFinish() {
  player.auto = true; const pos = order().indexOf(player) + 1; R.finishAt = R.t; stats.races++; if (pos === 1) stats.wins++; if (pos <= 3) stats.podiums++; try { localStorage.setItem('jkgp-stats', JSON.stringify(stats)); } catch (e) {}
  showMsg(pos === 1 ? 'VICTORY!' : 'P' + pos, pos === 1 ? 'purple' : pos <= 3 ? 'go' : '', 3, pos === 1 ? 'You win the ' + track.def.name : pos <= 3 ? 'Podium finish!' : 'Chequered flag'); if (pos <= 3) Audio.win(); else Audio.lap();
  setTimeout(() => { R.camMode = 'orbit'; showResults(); }, 3800);
}
function order() { return cars.slice().sort((a, b) => a.dnf !== b.dnf ? (a.dnf ? 1 : -1) : a.dnf ? b.dnfT - a.dnfT : (a.done && b.done) ? a.finishT - b.finishT : a.done ? -1 : b.done ? 1 : progress(b) - progress(a)); }
function toMenu() {
  R.phase = 'menu'; R.paused = false; Audio.stopLoops(); document.body.className = isTouch ? 'touch' : ''; $('hud').classList.remove('on'); $('results').classList.remove('on'); $('pause').classList.remove('on'); $('menu').classList.add('on');
  loadTrack(S.track); setWet(false); setupGrid(true); R.camMode = 'orbit'; lineMesh.visible = false; setCockpit(); paintMenu(); loadRecords().then(() => { if (R.phase === 'menu') paintMenu(); });
}
function togglePause(force) { if (R.phase === 'menu' || R.resultsShown) return; R.paused = force !== undefined ? force : !R.paused; $('pause').classList.toggle('on', R.paused); if (R.paused) Audio.stopLoops(); last = performance.now(); }
document.addEventListener('visibilitychange', () => { if (document.hidden && R.phase !== 'menu') togglePause(true); });
function cycleCam() { if (R.phase === 'menu' || R.resultsShown) return; const L = ['chase', 'far', 'tcam', 'cockpit']; S.cam = L[(L.indexOf(S.cam) + 1) % L.length]; R.camMode = S.cam; save(); setCockpit(); camInit = false; showMsg({ chase: 'CHASE CAM', far: 'FAR CHASE', tcam: 'T-CAM', cockpit: 'COCKPIT' }[S.cam], '', .8); }
function setCockpit() { cars.forEach(c => { const u = c.mesh.userData, ck = c.isPlayer && R.camMode === 'cockpit'; u.sw.visible = ck; u.helm.visible = !ck; }); cam.near = R.camMode === 'cockpit' || R.camMode === 'tcam' ? .05 : .25; cam.updateProjectionMatrix(); }

/* ------------------------------------------------------------------ visuals */
const v3 = new THREE.Vector3(), q0 = new THREE.Quaternion();
function updateCars(dt) {
  for (const c of cars) {
    const m = c.mesh, u = m.userData, cy = c.y || 0; m.position.set(c.x, cy, c.z); m.rotation.y = c.yaw;
    const accel = c.lastV !== undefined ? (c.v - c.lastV) / Math.max(dt, 1e-3) : 0; c.lastV = c.v;
    c.pitch = lerp(c.pitch, clamp(-accel * .0012, -.025, .02), 1 - Math.exp(-dt * 6)); c.roll = lerp(c.roll, clamp((c.yawRate || 0) * c.v * .0007, -.03, .03), 1 - Math.exp(-dt * 6));
    const bump = c.surface === 'kerb' ? (Math.random() - .5) * .012 : c.surface === 'gravel' || c.surface === 'grass' ? (Math.random() - .5) * .02 : 0;
    u.body.rotation.set(c.pitch, 0, c.roll + (c.wr ? c.wr.roll : 0)); u.body.position.y = bump - Math.min(.03, c.v * c.v * .000004);
    c.wheel += c.v * dt / AX.r; u.wheels.forEach(w => w.rotation.x = c.wheel); u.steer.forEach(p => p.rotation.y = -c.steerA * .3);
    u.flap.rotation.x = lerp(u.flap.rotation.x, c.drsOpen ? .06 : .55, 1 - Math.exp(-dt * 14));
    u.glow.emissiveIntensity = c.harvest && c.v > 15 ? (Math.sin(performance.now() * .025) > 0 ? 4 : .3) : .6;
    // effects
    const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw), rx = c.x - fx * 1.8, rz = c.z - fz * 1.8;
    if (c.isPlayer) {
      const slide = c.slideAmt > .12 || c.lockup;
      if (slide && c.v > 8 && Math.random() < .9) [1, -1].forEach(s => smoke.emit(rx + fz * .8 * s, .3 + cy, rz - fx * .8 * s, (Math.random() - .5) * 2, .6, (Math.random() - .5) * 2, 1.4, .8, 2.4, SMOKE, .3, .5));
      if ((c.surface === 'gravel' || c.surface === 'grass') && c.v > 6) for (let k = 0; k < 2; k++) smoke.emit(rx + (Math.random() - .5) * 1.8, .3 + cy, rz, -fx * c.v * .15 + (Math.random() - .5) * 3, 1 + Math.random() * 2, -fz * c.v * .15 + (Math.random() - .5) * 3, 1.3, .9, 2, c.surface === 'gravel' ? DUST : GRASS, .45, .4, 2);
    }
    if (c.v > 72 && Math.random() < dt * (c.isPlayer ? 6 : 2) && Q !== 'low') for (let k = 0; k < 6; k++) sparks.emit(rx + (Math.random() - .5) * .8, .05 + cy, rz, -fx * c.v * .5 + (Math.random() - .5) * 4, Math.random() * 2.5, -fz * c.v * .5 + (Math.random() - .5) * 4, .25 + Math.random() * .25, .06, 0, SPARK, 1, .3, 9);
    if (wet && c.v > 18 && Math.random() < (c.isPlayer ? .9 : .6)) for (let k = 0; k < 2; k++) smoke.emit(rx + (Math.random() - .5) * 1.6, .3 + cy, rz + (Math.random() - .5), -fx * c.v * .1 + (Math.random() - .5) * 2, 1.2 + Math.random() * 1.6, -fz * c.v * .1 + (Math.random() - .5) * 2, .8, 1, 2.6, SMOKE, .17, .5);
    u.blob.visible = true;
  }
  if (ghost) { const b = ghost.best, gm = ghost.mesh; if (b && R.phase === 'race' && player.lap >= 1 && S.mode === 'tt') { const f = (R.t - player.lapStart) / .05, k = Math.floor(f) * 4;
      if (k + 7 < b.length) { const t = f - Math.floor(f); gm.visible = true; gm.position.set(lerp(b[k], b[k + 4], t), lerp(b[k + 3], b[k + 7], t), lerp(b[k + 1], b[k + 5], t)); gm.rotation.y = b[k + 2] + angD(b[k + 6], b[k + 2]) * t; if (gm.position.distanceToSquared(player.mesh.position) < 30) gm.visible = false; } else gm.visible = false; } else gm.visible = false; }
}
let camInit = false; const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(); let camYaw = 0;
function updateCamera(dt) {
  const c = player; if (!c) return; let fov = 62;
  if (R.camMode === 'debug') { window.__dbg && window.__dbg(); return; }
  if (R.camMode === 'orbit') { R.orbitT += dt * .12; const r = R.phase === 'menu' ? 7.4 : 11, a = R.orbitT + (R.phase === 'menu' ? 2.4 : 0);
    const tx = c.x + Math.sin(a) * r, tz = c.z + Math.cos(a) * r; const cy = c.y || 0; if (R.phase === 'menu') { cam.position.set(tx, 1.55 + cy + Math.sin(R.orbitT * .7) * .3, tz); cam.lookAt(c.x, .55 + cy, c.z); } else { camPos.lerp(v3.set(tx, 3.2 + cy, tz), 1 - Math.exp(-dt * 2)); cam.position.copy(camPos); cam.lookAt(c.x, .6 + cy, c.z); } fov = R.phase === 'menu' ? 40 : 50; }
  else if (R.camMode === 'chase' || R.camMode === 'far') {
    const far = R.camMode === 'far', dist = (far ? 9.6 : 6.0) + c.v * .012, hgt = far ? 3.1 : 1.8;
    if (!camInit) { camYaw = c.yaw; camInit = true; } camYaw += angD(c.yaw, camYaw) * (1 - Math.exp(-dt * (far ? 5 : 7)));
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw); c.camY = lerp(c.camY ?? (c.y || 0), c.y || 0, 1 - Math.exp(-dt * 8)); cam.position.set(c.x - fx * dist, hgt + c.camY, c.z - fz * dist); cam.lookAt(c.x + Math.sin(c.yaw) * 5, (far ? 1 : .95) + (c.y || 0), c.z + Math.cos(c.yaw) * 5);
    fov = 60 + Math.max(0, c.v) * .16 + (c.ersOn ? 2 : 0);
  } else { const ck = R.camMode === 'cockpit', m = c.mesh; m.updateMatrixWorld(true); const body = m.userData.body;
    v3.set(0, ck ? .9 : 1.22, ck ? -.08 : -.62); body.localToWorld(v3); cam.position.copy(v3); body.getWorldQuaternion(q0); cam.quaternion.copy(q0); cam.rotateY(Math.PI); cam.rotateX(ck ? -.06 : -.1);
    fov = (ck ? 70 : 66) + Math.max(0, c.v) * .1; }
  if (R.shake > 0) { R.shake = Math.max(0, R.shake - dt * 2); const s = R.shake * .12; cam.position.x += (Math.random() - .5) * s; cam.position.y += (Math.random() - .5) * s; }
  if (R.camMode !== 'orbit' && (c.surface === 'kerb' || c.surface === 'gravel') && c.v > 5) { cam.position.y += (Math.random() - .5) * .025; }
  cam.fov = clamp(lerp(cam.fov, fov, 1 - Math.exp(-dt * 4)), 30, 100); cam.updateProjectionMatrix();
  sun.position.set(c.x + sunDir.x * 200, sunDir.y * 200, c.z + sunDir.z * 200); sun.target.position.set(c.x, 0, c.z);
  if (trackGroup) trackGroup.userData.sky.position.set(cam.position.x, 0, cam.position.z);
  const sc = renderer.domElement.height / (2 * Math.tan(cam.fov * Math.PI / 360)); smoke.mat.uniforms.scale.value = sparks.mat.uniforms.scale.value = sc;
}

/* ------------------------------------------------------------------ HUD */
const towerRows = []; let towerT = 0;
function buildTower() { const el = $('tower'); el.innerHTML = ''; towerRows.length = 0;
  cars.forEach(c => { const d = document.createElement('div'); d.className = 'tr' + (c.isPlayer ? ' me' : ''); d.innerHTML = `<b></b><i style="background:${c.team.paint};box-shadow:inset -3px 0 ${c.team.accent}"></i><span>${c.team.code}</span><em></em>`; el.appendChild(d); towerRows.push({ c, d, b: d.children[0], em: d.children[3] }); });
  el.style.height = cars.length * 26 + 'px'; }
function updateTower() {
  const o = order(); R.order = o; const lead = o[0];
  if (player && S.mode !== 'tt' && R.phase === 'race' && R.t > 4 && !player.done) { const p = o.indexOf(player) + 1; if (R.lastPos && p !== R.lastPos) { const up = p < R.lastPos, pw = $('posW'); pw.classList.remove('up', 'dn'); void pw.offsetWidth; pw.classList.add(up ? 'up' : 'dn'); if (up) note('▲ Overtake · P' + p); } R.lastPos = p; }
  o.forEach((c, k) => { c.pos = k + 1; });
  towerRows.forEach(r => { const c = r.c, k = c.pos - 1; r.d.style.transform = `translateY(${k * 26}px)`; r.b.textContent = c.pos;
    let gap = ''; if (c.dnf) gap = 'OUT'; else if (S.mode === 'tt') gap = c.best ? fmt(c.best) : '';
    else if (R.phase === 'lights' || R.t < 3) gap = '';
    else if (k === 0) gap = c.done ? 'FINISH' : 'LAP ' + Math.max(1, Math.min(c.lap, R.laps));
    else if (c.done && lead.done) gap = fmtGap(c.finishT - lead.finishT);
    else { const laps = Math.floor((progress(lead) - progress(c)) / track.L); if (laps >= 1) gap = '+' + laps + ' LAP'; else { const t0 = lead.cp.get(c.lastKey), t1 = c.cp.get(c.lastKey); gap = t0 !== undefined && t1 !== undefined ? fmtGap(t1 - t0) : ''; } }
    if (R.fast.c === c && S.mode !== 'tt') r.d.classList.add('fl'); else r.d.classList.remove('fl');
    r.em.textContent = gap; });
}
const rpmEls = [...document.querySelectorAll('#rpm i')]; let lastHud = {};
function setTxt(id, v) { if (lastHud[id] !== v) { lastHud[id] = v; $(id).textContent = v; } }
function updateHUD(dt) {
  const c = player; if (!c || R.phase === 'menu') return;
  towerT -= dt; if (towerT <= 0) { towerT = .2; updateTower(); }
  setTxt('spd', Math.round(Math.abs(c.v) * 3.6)); setTxt('gear', c.v < -.5 ? 'R' : R.phase === 'lights' ? 'N' : c.gear);
  const f = clamp((c.rpm - 5000) / 7300, 0, 1), lim = c.rpm > 12300; rpmEls.forEach((e, k) => { const on = f * rpmEls.length > k; e.className = on ? (lim ? 'b' : k < 5 ? 'g' : k < 10 ? 'r' : 'p') : ''; });
  setLeds(c.mesh, f, lim);
  const pos = c.pos || 1; setTxt('pos', S.mode === 'tt' ? 'TT' : 'P' + pos); setTxt('posOf', S.mode === 'tt' ? '' : '/' + cars.length);
  setTxt('lapN', Math.max(1, Math.min(c.lap, R.laps)));
  $('thrB').style.transform = `scaleY(${(c.thr || 0).toFixed(2)})`; $('brkB').style.transform = `scaleY(${(c.brk || 0).toFixed(2)})`; setTxt('tLap', 'LAP ' + Math.max(1, Math.min(c.lap, R.laps)) + (S.mode === 'tt' ? '' : ' / ' + R.laps));
  setTxt('tCur', c.lap >= 1 && R.phase !== 'lights' ? fmt(R.t - c.lapStart) : fmt(0)); setTxt('tLast', fmt(c.last)); setTxt('tBest', fmt(S.mode === 'tt' ? (bestOf(track.id) || c.best) : c.best));
  $('tCur').classList.toggle('inv', !!c.inval);
  // delta vs ghost (TT)
  if (S.mode === 'tt' && ghost && ghost.best && c.lap >= 1) { const b = ghost.best; let bi = 0, bd = 1e18; const lapT = R.t - c.lapStart, k0 = Math.max(0, Math.floor(lapT / .05) - 60);
    for (let k = k0; k < Math.min(b.length / 4, k0 + 140); k++) { const d = (b[k * 4] - c.x) ** 2 + (b[k * 4 + 1] - c.z) ** 2; if (d < bd) { bd = d; bi = k; } }
    const delta = lapT - bi * .05; setTxt('tDelta', fmtGap(delta)); $('tDelta').className = delta > 0 ? 'up' : 'dn'; } else setTxt('tDelta', '');
  const drsEl = $('drs'); drsEl.className = c.drsOpen ? 'open' : c.drsAvail ? 'avail' : '';
  $('ersBar').style.width = (c.ers * 100).toFixed(1) + '%'; $('ers').classList.toggle('on', c.ersOn); $('slip').classList.toggle('on', !!c.slip);
  $('vig').style.opacity = clamp((c.v - 55) / 50, 0, .9) + (c.ersOn ? .15 : 0);
  // minimap
  const g = mmDots.getContext('2d'); g.clearRect(0, 0, 200, 200);
  for (const o of cars) { if (o === c) continue; const [x, y] = track.toMap(o.x, o.z); g.fillStyle = o.team.paint; g.strokeStyle = o.team.accent; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 4.2, 0, 7); g.fill(); g.stroke(); }
  if (ghost && ghost.mesh.visible) { const [x, y] = track.toMap(ghost.mesh.position.x, ghost.mesh.position.z); g.fillStyle = 'rgba(255,255,255,.45)'; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); }
  const [px, py] = track.toMap(c.x, c.z); g.fillStyle = '#e10600'; g.strokeStyle = '#000'; g.lineWidth = 2.5; g.beginPath(); g.arc(px, py, 6, 0, 7); g.fill(); g.stroke();
  // sound
  if (!R.paused && !R.resultsShown) { Audio.engine(c.rpm, c.thr || 0, true); let nd = 1e9, nc = null; for (const o of cars) { if (o === c) continue; const d = Math.hypot(o.x - c.x, o.z - c.z); if (d < nd) { nd = d; nc = o; } }
    if (nc) { const dx = nc.x - c.x, dz = nc.z - c.z, rel = ((c.v * Math.sin(c.yaw) - nc.v * Math.sin(nc.yaw)) * dx + (c.v * Math.cos(c.yaw) - nc.v * Math.cos(nc.yaw)) * dz) / Math.max(nd, 1), side = -(dx * Math.cos(c.yaw) - dz * Math.sin(c.yaw)) / Math.max(nd, 1); Audio.rivals(nd, rel, nc.rpm, side); }
    Audio.surface(c.slideAmt * 3 + (c.lockup ? 1.5 : 0), c.v, c.surface === 'kerb' && c.v > 5); }
}
function paintLights() { document.querySelectorAll('#lights i').forEach((e, k) => e.classList.toggle('on', R.lights > k)); $('lights').classList.toggle('on', R.phase === 'lights'); cars.length && track && track.lights.forEach((m, k) => m.emissiveIntensity = R.phase === 'lights' && R.lights > k ? 6 : 0); }
let msgTimer = 0;
function showMsg(t, cls, dur = 1.5, sub = '') { const m = $('msg'); m.className = 'on' + (cls ? ' m-' + cls : ''); $('msgT').textContent = t; $('msgS').textContent = sub; void m.offsetWidth; m.classList.add('pop'); msgTimer = dur; }
function note(t) { const n = $('note'); n.textContent = t; n.classList.add('on'); clearTimeout(note.tm); note.tm = setTimeout(() => n.classList.remove('on'), 2600); }
function showResults() {
  R.resultsShown = true; Audio.stopLoops(); const o = order(), lead = o[0], me = o.indexOf(player) + 1;
  $('resTitle').textContent = player.dnf ? 'DNF · Crashed out' : me === 1 ? 'Victory' : 'P' + me + (me <= 3 ? ' · Podium' : ''); $('resSub').textContent = `${track.def.name} · ${R.laps} lap${R.laps > 1 ? 's' : ''} · ${S.diff[0].toUpperCase() + S.diff.slice(1)}`;
  $('resRows').innerHTML = o.map((c, k) => { let t; if (c.dnf) t = 'DNF'; else if (k === 0) t = fmt(c.finishT); else if (c.done) t = fmtGap(c.finishT - lead.finishT); else { const laps = Math.floor((progress(lead) - progress(c)) / track.L + (lead.done ? 0 : 0)); t = laps >= 1 ? '+' + laps + ' lap' + (laps > 1 ? 's' : '') : 'on track'; }
    return `<div class="rr${c.isPlayer ? ' me' : ''}"><b>${k + 1}</b><i style="background:${c.team.paint};box-shadow:inset -4px 0 ${c.team.accent}"></i><span><strong>${c.team.driver}</strong><small>${c.team.name}</small></span><em>${t}</em><em class="${R.fast.c === c ? 'fl' : ''}">${fmt(c.best)}</em><u>${c.dnf ? 0 : POINTS[k] || 0}</u></div>`; }).join('');
  $('results').classList.add('on'); if (!R.awarded && S.mode !== 'tt') { R.awarded = true; award(o, me); }
}
/** research points for the factory, championship points, and the trophy when a season ends */
function award(o, me) {
  const mult = { rookie: .8, pro: 1, legend: 1.4 }[S.diff] * (wet ? 1.25 : 1) * { 1: .5, 3: 1, 5: 1.5, 10: 2.6 }[R.laps], rp = player.dnf ? 3 : Math.round((8 + (POINTS[me - 1] || 0) * .8 + (R.fast.c === player ? 4 : 0)) * mult); F.rp += rp; saveF();
  let h = `<div class="rpw"><b>+${rp}</b> research points</div>`, over = false; if (S.mode === 'champ') { over = scoreRound(o.map(c => [c.team.id, c.dnf]), POINTS); h += standings(over ? 'Final standings' : `After round ${season.round} of ${ROUNDS.length}`); }
  if (player.best) h += `<div class="rlb"><span>Your best lap <b>${fmt(player.best)}</b>${R.pb ? ` · <b>#${R.pb.rank}</b> on the ${track.def.name} board` : ''}</span><button class="btn" id="resBoard">Lap records</button></div>`;
  $('resExtra').innerHTML = h; const rb = $('resBoard'); if (rb) rb.onclick = () => { Audio.click(); openBoard(TRACKS, track.id, () => Audio.click()); }; $('resAgain').textContent = S.mode === 'champ' ? over ? 'New season' : 'Next round' : 'Race again'; if (over) { const p = table(TEAMS).findIndex(r => r.t.id === season.team) + 1, w = season.wins; if (p === 1) { F.titles++; F.rp += 60; saveF(); } endSeason(); setTimeout(() => trophy(p, w), 900); }
}
const standings = cap => `<div class="stand"><h4>${cap}</h4>${table(TEAMS).map((r, k) => `<div class="${season && r.t.id === season.team ? 'me' : ''}" style="--w:${Math.max(2, r.p / Math.max(1, table(TEAMS)[0].p) * 100)}%;--c:${r.t.paint};--a:${r.t.accent};animation-delay:${k * 50}ms"><b>${k + 1}</b><span>${r.t.driver}</span><em>${r.p}</em></div>`).join('')}</div>`;
function trophy(p, w) { const el = document.createElement('div'); el.className = 'champ'; const c = ['#ffcf4a', '#d7dde4', '#d08a4e'][p - 1] || '#5a5a66'; el.innerHTML = `<svg viewBox="0 0 200 240" width="200"><g fill="${c}"><path d="M50 20h100c0 70-14 110-50 120-36-10-50-50-50-120Z"/><path d="M88 138h24l6 50H82Z"/><rect x="56" y="188" width="88" height="30" rx="4"/></g><path d="M52 34C10 30 14 100 66 104M148 34c42-4 38 66-14 70" fill="none" stroke="${c}" stroke-width="10"/><text x="100" y="96" text-anchor="middle" font-size="58" font-weight="900" fill="rgba(0,0,0,.55)">${p}</text></svg><h2>${p === 1 ? 'World champion' : p <= 3 ? 'P' + p + ' in the championship' : 'P' + p + ' this season'}</h2><p>${w} win${w === 1 ? '' : 's'} in ${ROUNDS.length} rounds${p === 1 ? ', and 60 bonus research points' : ''}</p>` + Array.from({ length: p <= 3 ? 60 : 0 }, (_, i) => `<i style="left:${Math.random() * 100}%;background:${['#e10600', '#fff', '#ffcf4a', c][i % 4]};animation-delay:${Math.random() * 3}s"></i>`).join(''); document.body.append(el); Audio.win(); el.onclick = () => el.remove(); }
$('resAgain').onclick = () => { Audio.click(); startRace(); }; $('resMenu').onclick = () => { Audio.click(); toMenu(); };
$('pResume').onclick = () => togglePause(false); $('pRestart').onclick = () => startRace(); $('pMenu').onclick = () => toMenu();
$('snd').onclick = () => { Audio.init(); $('snd').textContent = Audio.toggle() ? '🔊' : '🔇'; }; $('snd').textContent = Audio.on ? '🔊' : '🔇';

/* ------------------------------------------------------------------ menu */
function chips(id, opts, key, after) { const el = $(id); el.innerHTML = ''; opts.forEach(([v, label]) => { const b = document.createElement('button'); b.className = 'chip' + (S[key] === v ? ' on' : ''); b.textContent = label;
  b.onclick = () => { Audio.init(); Audio.click(); S[key] = v; save(); [...el.children].forEach(x => x.classList.remove('on')); b.classList.add('on'); after && after(v); }; el.appendChild(b); }); }
function toggles(id, opts) { const el = $(id); el.innerHTML = ''; opts.forEach(([k, label]) => { const b = document.createElement('button'); b.className = 'chip' + (S[k] ? ' on' : ''); b.textContent = label; b.onclick = () => { Audio.init(); Audio.click(); S[k] = !S[k]; save(); b.classList.toggle('on', S[k]); }; el.appendChild(b); }); }
function paintMenu() {
  const tl = $('mTracks'); tl.innerHTML = '';
  Object.entries(TRACKS).forEach(([id, d]) => { const b = document.createElement('button'); b.className = 'tcard' + (S.track === id ? ' on' : ''); const best = bestOf(id);
    const t = id === (track && track.id) ? track : (trackCache[id] || (trackCache[id] = new Track(id))), wr = LB.rec[id], mine = wr && wr.mine, nm = wr ? String(wr.name).replace(/[<>&"]/g, '') : '';
    const rec = wr ? `Record <b>${fmtMs(wr.ms)}</b> ${nm}${mine && mine !== wr.ms ? ' · you ' + fmtMs(mine) : mine ? ' (you!)' : ''}` : best ? 'Your best ' + fmt(best) : 'No laps on the board yet';
    b.innerHTML = `<canvas width="88" height="88"></canvas><div><b>${d.name}</b><small>${d.blurb}</small><span>${(t.L / 1000).toFixed(3)} km · ${rec}</span></div>`;
    b.querySelector('canvas').getContext('2d').drawImage(t.minimap(88), 0, 0);
    b.onclick = () => { if (S.track === id) return; Audio.init(); Audio.click(); S.track = id; save(); $('loading').classList.add('on'); setTimeout(() => { loadTrack(id); setupGrid(true); setCockpit(); $('loading').classList.remove('on'); paintMenu(); }, 30); };
    tl.appendChild(b); });
  const md = () => { $('menu').classList.toggle('tt', S.mode === 'tt'); $('menu').classList.toggle('ch', S.mode === 'champ'); const r = season ? season.round : 0; $('mSeason').innerHTML = S.mode !== 'champ' ? '' : `<div class="rnds">${ROUNDS.map(([t, w], i) => `<div class="${i < r ? 'done' : i === r ? 'now' : ''}"><b>${i + 1}</b><span>${TRACKS[t].name}</span><em>${w === 'wet' ? 'Rain' : 'Dry'}</em></div>`).join('')}</div>${season && r ? standings('Standings') : ''}`; $('go').textContent = S.mode === 'champ' ? (r ? 'ROUND ' + (r + 1) : 'START THE SEASON') : 'START ENGINE'; };
  chips('mMode', [['race', 'Grand Prix'], ['champ', 'Championship'], ['tt', 'Time Trial']], 'mode', md); md(); chips('mWx', [['dry', 'Dry'], ['wet', 'Rain'], ['mixed', 'Surprise me']], 'weather'); $('mFac').onclick = () => { Audio.init(); Audio.click(); openFactory(() => { Audio.shift(true); Audio.purple(); paintStats(); }, () => Audio.click()); };
  chips('mLaps', [[1, '1'], [3, '3'], [5, '5'], [10, '10']], 'laps'); chips('mDiff', [['rookie', 'Rookie'], ['pro', 'Pro'], ['legend', 'Legend']], 'diff');
  chips('mGrid', [['pole', 'Pole'], ['mid', 'Midfield'], ['back', 'Back row']], 'grid');
  chips('mDmg', [['arcade', 'Arcade'], ['real', 'Realistic crashes']], 'dmg');
  const tm = $('mTeams'); tm.innerHTML = ''; TEAMS.forEach(t => { const b = document.createElement('button'); b.className = 'sw' + (S.team === t.id ? ' on' : ''); b.title = t.name; b.style.background = `linear-gradient(135deg,${t.paint} 0 55%,${t.accent} 55%)`;
    b.onclick = () => { Audio.init(); Audio.click(); S.team = t.id; save(); [...tm.children].forEach(x => x.classList.remove('on')); b.classList.add('on'); paintTeam(); setupGrid(true); setCockpit(); }; tm.appendChild(b); }); paintTeam();
  toggles('mAssist', [['line', 'Racing line'], ['tc', 'Traction control'], ['abs', 'ABS'], ['autoDrs', 'Auto DRS']]);
  $('mBoard').onclick = () => { Audio.init(); Audio.click(); openBoard(TRACKS, S.track, () => Audio.click()); };
  chips('mCam', [['chase', 'Chase'], ['far', 'Far'], ['tcam', 'T-Cam'], ['cockpit', 'Cockpit']], 'cam');
  chips('mQual', [['auto', 'Auto'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']], 'quality', () => location.reload());
  paintStats();
}
function paintStats() { $('mStats').innerHTML = `<span>Races <b>${stats.races}</b></span><span>Wins <b>${stats.wins}</b></span><span>Titles <b>${F.titles}</b></span>`; $('mFac').innerHTML = `<b>Factory</b><span>${F.rp} points to spend</span><i style="--v:${rating() / (MAX * Object.keys(PARTS).length) * 100}%"></i>`; }
function paintTeam() { const t = TEAMS.find(x => x.id === S.team) || TEAMS[0]; $('mTeamName').innerHTML = `<b>#${t.num} ${t.driver}</b> · ${t.name}`; }
$('go').onclick = () => { Audio.init(); Audio.click(); startRace(); };

/* ------------------------------------------------------------------ loop */
let last = performance.now(), acc = 0, fpsT = 0, fpsN = 0;
function frame(now) {
  requestAnimationFrame(frame); const dt = clamp((now - last) / 1000, 0, .05); last = Math.max(last, now);
  pollPad(); R.inp = readInput();
  if (R.phase !== 'menu' && !R.paused) { acc += dt; let n = 0; while (acc >= H && n < 12) { step(H); acc -= H; n++; } if (n >= 12) acc = 0; }
  if (R.phase === 'menu') { player && (player.v = 0); }
  if (!R.paused) { updateCars(R.phase === 'menu' ? 0 : dt); smoke.update(dt); sparks.update(dt); debris.step(dt); }
  updateCamera(dt); updateHUD(dt); if (player) rainStep(dt, cam.position, player.v, player.yaw);
  if (msgTimer > 0) { msgTimer -= dt; if (msgTimer <= 0) $('msg').className = ''; }
  if (R.resultsShown && R.phase !== 'menu') { if (Math.random() < .05) showResultsLive(); }
  if (composer && !window.__direct) composer.render(); else renderer.render(scene, cam);
  // adaptive resolution
  fpsT += dt; fpsN++; if (fpsT > 2) { const fps = fpsN / fpsT; fpsT = 0; fpsN = 0; const ps = prScale; if (fps < 42 && prScale > .6) prScale = Math.max(.6, prScale - .1); else if (fps > 57 && prScale < 1) prScale = Math.min(1, prScale + .05); if (ps !== prScale) resize(); }
}
function showResultsLive() { if ($('results').classList.contains('on')) showResults(); }

// boot
loadTrack(S.track); setupGrid(true); setCockpit(); paintMenu(); R.camMode = 'orbit';
renderer.compile(scene, cam); $('menu').classList.add('on'); $('loading').classList.remove('on'); requestAnimationFrame(frame);
(function waitJK(n) { if (window.JK && window.JK.S && window.JK.S.at) loadRecords().then(() => { if (R.phase === 'menu') paintMenu(); }); else if (n < 40) setTimeout(() => waitJK(n + 1), 500); })(0);
window.__gp = { S, R, get cars() { return cars; }, get player() { return player; }, get track() { return track; }, setWet, award, F, trophy, step, startRace, toMenu, cam, renderer, keys, order, showResults };
