// The JK lobby. A black gate where you type your name in letter blocks, then a white plaza with a doorway to every game.
import * as THREE from 'three';
import { makeTalk } from './talk.js?v=3';
import { makeAdmin } from './admin.js?v=4';
import { makeAvatar, randomLook, OUTFITS, HATS, FACES, BACKS, TRAILS, BRIGHT, SKINS, HAIRS, EMOTES } from '/jk/avatar.js';
import { makePet, followPet as follow, SPECIES, RARITY, describe } from '/jk/pets.js';
import { WORLDS, buildWorld } from './worlds.js';

const $ = s => document.querySelector(s), clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, k) => a + (b - a) * k, sleep = ms => new Promise(r => setTimeout(r, ms));
const TOUCH = matchMedia('(pointer:coarse)').matches, RM = matchMedia('(prefers-reduced-motion:reduce)').matches, TAU = Math.PI * 2;
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const ease = { out: t => 1 - (1 - t) ** 3, io: t => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2, spin: t => 1 - (1 - t) ** 4 };
const tween = (ms, f, e = ease.out) => new Promise(r => { const t0 = performance.now(); (function go(n) { const k = clamp((n - t0) / ms, 0, 1); f(e(k), k); k < 1 ? requestAnimationFrame(go) : r(); })(t0); });
const NEXT = (() => { const n = new URLSearchParams(location.search).get('next') || ''; return /^\/(?![\/\\])/.test(n) && !n.startsWith('/study') ? n : ''; })();
let ME = null;

/* ================================================= renderer */
const canvas = $('#c'), renderer = new THREE.WebGLRenderer({ canvas, antialias: !TOUCH, stencil: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.shadowMap.enabled = !TOUCH; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
let PR = Math.min(devicePixelRatio || 1, TOUCH ? 1.25 : 1.5), stage = 'gate', slow = 0;
const cam = new THREE.PerspectiveCamera(60, 1, .1, 120);
function size() { const h = stage === 'gate' && window.visualViewport ? visualViewport.height : innerHeight; document.documentElement.style.setProperty('--vv', h + 'px'); renderer.setPixelRatio(PR); renderer.setSize(innerWidth, h, false); canvas.style.height = h + 'px'; cam.aspect = innerWidth / h; cam.fov = stage === 'gate' ? 40 : cam.aspect < 1 ? 72 : 52; cam.updateProjectionMatrix(); }
addEventListener('resize', size); window.visualViewport && visualViewport.addEventListener('resize', size);

/* ================================================= sound: the floor is an instrument */
const Snd = (() => {
  let ac = null, out, on = true; try { on = localStorage.getItem('jk-sound') !== '0'; } catch (e) {}
  const go = () => { if (!on) return null; if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); out = ac.createGain(); out.gain.value = .5; out.connect(ac.destination); } catch (e) { return null; } } if (ac.state === 'suspended') ac.resume(); return ac; };
  const tone = (f, d = .2, type = 'sine', v = .15, at = 0, to = 0) => { const a = go(); if (!a) return; const t = a.currentTime + at, o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); if (to) o.frequency.exponentialRampToValueAtTime(to, t + d); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(v, t + .006); g.gain.exponentialRampToValueAtTime(.0001, t + d); o.connect(g).connect(out); o.start(t); o.stop(t + d + .02); };
  const P = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];
  return { unlock: go, get on() { return on; }, toggle() { on = !on; try { localStorage.setItem('jk-sound', on ? '1' : '0'); } catch (e) {} if (ac) out.gain.value = on ? .5 : 0; return on; },
    step(i, v = 1) { const f = 262 * 2 ** (P[((i % 10) + 10) % 10] / 12); tone(f, .35, 'sine', .07 * v); tone(f * 3, .08, 'triangle', .02 * v); },
    thud(p = 1) { tone(150 * p, .12, 'sine', .25, 0, 60); tone(900 * p, .03, 'square', .02); }, tick(p = 1) { tone(1500 * p, .03, 'square', .05); }, no() { tone(150, .25, 'sawtooth', .08, 0, 90); },
    win() { [0, 4, 7, 12, 16].forEach((n, i) => tone(392 * 2 ** (n / 12), .35, 'triangle', .13, i * .08)); }, coin(i = 0) { tone(1318, .08, 'square', .03, i); tone(1760, .16, 'square', .03, i + .06); }, whoosh() { tone(120, .9, 'sawtooth', .1, 0, 900); tone(60, 1, 'sine', .3, 0, 240); }, jump() { tone(260, .16, 'sine', .1, 0, 520); } };
})();
addEventListener('pointerdown', () => Snd.unlock()); addEventListener('keydown', () => Snd.unlock());

/* ================================================= letter blocks */
const CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_!?♠♥♣♦.', GRID = 8;
function atlas(bg, fg) { const c = document.createElement('canvas'); c.width = c.height = 1024; const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, 1024, 1024); g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; [...CH].forEach((ch, i) => { g.font = `400 ${/[♠♥♣♦]/.test(ch) ? 88 : 108}px Tanker, Impact, sans-serif`; g.fillText(ch, (i % GRID) * 128 + 64, Math.floor(i / GRID) * 128 + 70); }); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; }
const cell = ch => { let i = CH.indexOf(String(ch).toUpperCase()); if (i < 0) i = CH.indexOf('?'); return [i % GRID, GRID - 1 - Math.floor(i / GRID)]; };
let ATLAS_W, ATLAS_K; const blockGeo = new Map();
function letterGeo(ch) { const k = String(ch).toUpperCase(); if (!blockGeo.has(k)) { const g = new THREE.BoxGeometry(1, 1, .8), uv = g.attributes.uv, [x, y] = cell(k); for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) + x) / GRID, (uv.getY(i) + y) / GRID); blockGeo.set(k, g); } return blockGeo.get(k); }
/** words as DOM blocks */
let bi = 0; const blocks = (text, cls = '') => { let i = 0; return String(text).split(' ').map(w => `<span class="wd">${[...w].map(c => `<span class="bk ${cls}" style="--i:${i++};--r:${((bi++ * 37) % 9 - 4)}deg">${esc(c)}</span>`).join('')}</span>`).join(''); };
let sayT = 0; function say(text, ms = 1900) { const s = $('#say'); s.className = ''; s.innerHTML = blocks(text.toUpperCase()); clearTimeout(sayT); sayT = setTimeout(() => { s.className = 'out'; sayT = setTimeout(() => s.innerHTML = '', 900); }, ms); }

/* ================================================= the gate */
const gate = new THREE.Scene(); gate.background = new THREE.Color('#000'); const G = { tile: new THREE.Group(), row: new THREE.Group(), list: [], dead: [], text: '', dark: false, shake: 0, t: 0 }; gate.add(G.tile, G.row);
function buildGate() {
  const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d'); g.scale(512 / 136, 512 / 136); g.translate(-32, -32); g.fillStyle = '#fff'; g.beginPath(); g.roundRect(32.5, 32.5, 135, 135, 34); g.fill(); g.globalCompositeOperation = 'destination-out'; g.lineWidth = 14; g.lineCap = g.lineJoin = 'round'; g.stroke(new Path2D('M68 64H96V118Q96 140 76 140Q64 140 60 130M96 108L138 64M114 89L140 140'));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; const pg = new THREE.PlaneGeometry(4, 4), N = 26;
  for (let i = 0; i < N; i++) { const edge = i === 0 || i === N - 1, m = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: t, alphaTest: .5, side: THREE.DoubleSide, color: new THREE.Color(edge ? '#fff' : '#fff').multiplyScalar(edge ? 1 : .16 + i / N * .34) })); m.position.z = (i / (N - 1) - .5) * .9; G.tile.add(m); }
  const gl = document.createElement('canvas'); gl.width = gl.height = 256; const q = gl.getContext('2d'), r = q.createRadialGradient(128, 128, 0, 128, 128, 128); r.addColorStop(0, '#fff'); r.addColorStop(.35, 'rgba(255,255,255,.35)'); r.addColorStop(1, 'rgba(255,255,255,0)'); q.fillStyle = r; q.fillRect(0, 0, 256, 256); const gt = new THREE.CanvasTexture(gl);
  G.glow = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshBasicMaterial({ map: gt, transparent: true, depthWrite: false, opacity: .6 })); G.glow.position.z = -1.6; gate.add(G.glow);
  const n = 260, p = new Float32Array(n * 3); for (let i = 0; i < n; i++) p.set([(Math.random() - .5) * 24, (Math.random() - .5) * 14, (Math.random() - .5) * 14], i * 3); const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(p, 3)); G.dust = new THREE.Points(dg, new THREE.PointsMaterial({ color: '#fff', size: .035, transparent: true, opacity: .5 })); gate.add(G.dust);
  ATLAS_W = atlas('#ffffff', '#0b0b0c'); ATLAS_K = atlas('#17171a', '#ffffff');
  G.mw = new THREE.MeshLambertMaterial({ map: ATLAS_W }); G.mk = new THREE.MeshLambertMaterial({ map: ATLAS_K, emissive: '#111' }); gate.add(new THREE.HemisphereLight('#fff', '#555', 2.2)); const d = new THREE.DirectionalLight('#fff', 1.6); d.position.set(3, 6, 8); gate.add(d);
}
/** drop blocks into the slot until they spell text; secret = black suit blocks */
function spell(text, secret) {
  if (secret !== G.dark) { while (G.list.length) G.dead.push(G.list.pop()); G.dark = secret; }
  const want = secret ? [...text].map((_, i) => '♠♥♣♦'[i % 4]) : [...text]; let same = 0; while (same < G.list.length && same < want.length && G.list[same].ch === want[same].toUpperCase()) same++;
  while (G.list.length > same) { const b = G.list.pop(); b.v.set((Math.random() - .5) * 4, 3 + Math.random() * 2, 2); G.dead.push(b); }
  for (let i = same; i < want.length; i++) { const m = new THREE.Mesh(letterGeo(want[i]), secret ? G.mk : G.mw); m.position.set(0, 7 + (i - same) * 1.1, 0); m.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3); m.scale.setScalar(.001); G.row.add(m); G.list.push({ ch: want[i].toUpperCase(), m, v: new THREE.Vector3(), w: 0, r: (Math.random() - .5) * .16, land: false }); }
}
function gateFrame(dt) {
  G.t += dt; const H = 2 * Math.tan(Math.PI / 9) * 14, W = H * cam.aspect, ts = Math.min(1.12, W * .62 / 4, H * .42 / 4);
  if (!G.fly) { cam.position.set(Math.sin(G.t * .35) * .5 + (mx * .5), my * -.3, 14); cam.lookAt(0, 0, 0); }
  G.tile.scale.setScalar(ts * (G.pulse ? 1 + G.pulse * .08 : 1)); G.pulse = Math.max(0, (G.pulse || 0) - dt * 4); G.tile.position.y = H * .24 + Math.sin(G.t * .9) * .06; if (!G.fly) G.tile.rotation.set(Math.sin(G.t * .7) * .07 - my * .12, Math.sin(G.t * .5) * .28 + mx * .3, 0); G.glow.position.y = G.tile.position.y; G.glow.scale.setScalar(ts * (1 + Math.sin(G.t * 1.3) * .06)); G.glow.material.opacity = .4 + G.list.length * .03; G.dust.rotation.y = G.t * .02;
  const n = Math.max(1, G.list.length), s = Math.min(.95, W * .9 / n / 1.08), y0 = -H * .225; G.shake = Math.max(0, G.shake - dt * 2.2); G.row.position.x = Math.sin(G.t * 46) * G.shake * .25;
  G.list.forEach((b, i) => { const m = b.m, tx = (i - (n - 1) / 2) * s * 1.08, sc = s; m.scale.lerp(_s.setScalar(sc), Math.min(1, dt * 12)); m.position.x += (tx - m.position.x) * Math.min(1, dt * 14); b.v.y -= 46 * dt; m.position.y += b.v.y * dt; if (m.position.y < y0) { m.position.y = y0; if (!b.land) { b.land = true; Snd.thud(.8 + i * .06); G.pulse = 1; } b.v.y *= -.32; if (Math.abs(b.v.y) < 1) b.v.y = 0; } m.position.z *= .9; for (const a of 'xyz') m.rotation[a] += ((a === 'z' ? b.r : a === 'y' ? Math.sin(G.t * 1.4 + i) * .16 : 0) - m.rotation[a]) * Math.min(1, dt * 9); });
  G.dead = G.dead.filter(b => { b.v.y -= 30 * dt; b.m.position.addScaledVector(b.v, dt); b.m.rotation.x += dt * 6; b.m.rotation.z += dt * 4; if (b.m.position.y < -9) { G.row.remove(b.m); return false; } return true; });
  renderer.render(gate, cam);
}
const _s = new THREE.Vector3(); let mx = 0, my = 0;
addEventListener('pointermove', e => { if (e.pointerType === 'mouse') { mx = e.clientX / innerWidth * 2 - 1; my = e.clientY / innerHeight * 2 - 1; } });

let askKey = ''; function ask(t) { if (t === askKey) return; askKey = t; let i = 0; $('#ask').innerHTML = t.split(' ').map(w => `<span style="--i:0;animation:none">${[...w].map(c => `<span style="--i:${i++}">${esc(c)}</span>`).join('')}</span>`).join(' '); }
const gu = $('#gu'), gp = $('#gp'), gf = $('#gate'); let gstep = 'name', gmode = 'in', busy = false;
function setStep(s) { gstep = s; const pw = s === 'pass'; gu.hidden = pw; gp.hidden = !pw; $('#gback').hidden = !pw; $('#gok').textContent = pw ? gmode === 'up' ? 'Make my account' : 'Let me in' : 'That’s me'; gp.autocomplete = gmode === 'up' ? 'new-password' : 'current-password'; spell(pw ? gp.value : gu.value, pw); (pw ? gp : gu).focus({ preventScroll: true }); }
gu.addEventListener('input', () => { const v = gu.value.replace(/[^A-Za-z0-9_]/g, ''); if (v !== gu.value) gu.value = v; spell(v, false); }); gp.addEventListener('input', () => spell(gp.value.slice(0, 22), true));
$('#gback').onclick = () => { gp.value = ''; ask('What do we call you?'); setStep('name'); };
addEventListener('keydown', e => { if (stage === 'gate' && e.key === 'Escape' && gstep === 'pass' && !busy) $('#gback').click(); });
const nope = t => { ask(t); G.shake = 1; Snd.no(); };
gf.onsubmit = async e => {
  e.preventDefault(); if (busy) return; busy = true; gf.classList.add('busy');
  try {
    if (gstep === 'name') {
      const n = gu.value.trim(); if (n.length < 3) nope('At least three letters'); else {
        const st = await JK.nameStatus(n);
        if (st === 'format') nope('Letters, numbers and _ only'); else if (st === 'blocked') { nope('Not that one. Keep it clean'); spell('', false); gu.value = ''; }
        else { gmode = st === 'ok' ? 'up' : 'in'; ask(gmode === 'up' ? `${n} is all yours. Pick a password` : `${n} is taken. If that’s you, password?`); Snd.win(); setStep('pass'); } }
    } else {
      if (!gp.value) nope('Type a password'); else { const n = gu.value.trim(); await JK.auth(gmode === 'up', n, gp.value); gf.classList.add('auto'); await login(true); return; }
    }
  } catch (err) { const m = err.message; if (m === 'taken') { gmode = 'in'; nope('Somebody just took that name'); setStep('name'); } else { nope(m === 'wrong' ? 'Wrong password. Try again' : m === 'slow' ? 'Too many tries. Wait a minute' : m === 'offline' || err instanceof TypeError ? 'Can’t reach JK. Check your connection' : 'That didn’t work. Try again'); if (m === 'wrong') { gp.value = ''; spell('', true); } } }
  finally { busy = false; gf.classList.remove('busy'); }
};
async function login(fresh) {
  gf.classList.add('auto'); document.activeElement && document.activeElement.blur(); ask('Logging you in'); spell(JK.name || '', false); const t0 = performance.now();
  try { ME = await JK.rpc('jk_me'); } catch (e) {
    if (!JK.id) { gf.classList.remove('auto'); ask('What do we call you?'); setStep('name'); return; }
    nope('Can’t reach JK. Tap to try again'); canvas.addEventListener('pointerdown', () => login(), { once: true }); return; }
  await Promise.all([lobbyReady, sleep(Math.max(0, (fresh ? 1500 : 1700) - (performance.now() - t0)))]);
  ask(fresh && gmode === 'up' ? 'Welcome to JK' : 'You’re in'); await sleep(450); await through();
}
/** fly through the hole in the J */
async function through() {
  Snd.whoosh(); G.fly = true; gf.hidden = true; const from = cam.position.clone(), r0 = G.tile.rotation.clone(); G.list.forEach(b => { b.v.set((Math.random() - .5) * 8, 6 + Math.random() * 5, 8); G.dead.push(b); }); G.list = [];
  const s = G.tile.scale.x, hole = new THREE.Vector3((96 - 100) / 136 * 4 * s, -(98 - 100) / 136 * 4 * s + G.tile.position.y, .1); $('#wash').style.background = '#f3f2ee';
  await tween(RM ? 300 : 1250, k => { G.tile.rotation.set(r0.x * (1 - k), r0.y * (1 - k), k * k * .35); cam.position.lerpVectors(from, hole, k); cam.lookAt(hole.x, hole.y, -3); $('#wash').style.opacity = clamp((k - .72) / .24, 0, 1); }, t => t ** 3);
  if (NEXT) { location.replace(NEXT); return; }
  enterLobby();
}

/* ================================================= the lobby */
const scene = new THREE.Scene(), SKY = new THREE.Color('#f3f2ee'); scene.background = SKY; scene.fog = new THREE.Fog(SKY, 34, 78);
scene.add(new THREE.HemisphereLight('#ffffff', '#cfcac0', 2)); const sun = new THREE.DirectionalLight('#fff7ea', 1.7); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 60 }); sun.shadow.bias = -.0006; sun.shadow.normalBias = .04; scene.add(sun, sun.target);
const RING = 21, TILE = 1.5, portals = [], solids = [{ x: 0, z: 0, r: 2 }];
const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .6, ...o }), add = (geo, m, x, y, z, to = scene, sh = true) => { const e = new THREE.Mesh(geo, m); e.position.set(x, y, z); e.castShadow = sh; e.receiveShadow = true; to.add(e); return e; };

/* --- floor: tiles sink and light up under everyone's feet */
const FEET = 16, uF = { value: Array.from({ length: FEET }, () => new THREE.Vector3(0, 0, 0)) }, uC = { value: Array.from({ length: FEET }, () => new THREE.Color()) }, uT = { value: 0 };
function buildFloor() {
  const pos = []; for (let x = -15; x <= 15; x++) for (let z = -15; z <= 15; z++) { const d = Math.hypot(x, z) * TILE; if (d < 22) pos.push([x * TILE, z * TILE, (x + z) & 1]); }
  const m = mat('#ffffff', { roughness: .55 }); m.onBeforeCompile = s => { s.uniforms.uF = uF; s.uniforms.uC = uC; s.uniforms.uT = uT;
    s.vertexShader = `uniform vec3 uF[${FEET}];uniform vec3 uC[${FEET}];uniform float uT;varying vec4 vGlow;\n` + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec2 ip=instanceMatrix[3].xz;float dip=0.;vec3 gc=vec3(0.);for(int i=0;i<${FEET};i++){vec2 d=ip-uF[i].xy;float e=uF[i].z*exp(-dot(d,d)/1.3);dip+=e;gc+=uC[i]*e;}
      float r=length(ip);transformed.y+=sin(r*.55-uT*1.6)*.035-min(dip,1.2)*.2;vGlow=vec4(gc/max(dip,.001),min(dip,1.)*step(.3,normal.y));`);
    s.fragmentShader = 'varying vec4 vGlow;\n' + s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb=mix(diffuseColor.rgb,vGlow.rgb,vGlow.a*.9);'); };
  const im = new THREE.InstancedMesh(new THREE.BoxGeometry(TILE - .08, .5, TILE - .08), m, pos.length), o = new THREE.Object3D(), c = new THREE.Color(); pos.forEach(([x, z, k], i) => { o.position.set(x, -.25, z); o.updateMatrix(); im.setMatrixAt(i, o.matrix); im.setColorAt(i, c.set(k ? '#f6f5f1' : '#e2e0d9')); }); im.receiveShadow = true; im.frustumCulled = false; scene.add(im);
  // loose tiles drifting in the white
  const fl = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, .7, 2.4), mat('#ffffff'), 46), P = Array.from({ length: 46 }, (_, i) => { const a = Math.random() * TAU, d = 34 + Math.random() * 34; return [Math.cos(a) * d, -14 + Math.random() * 40, Math.sin(a) * d, Math.random() * 6, .5 + Math.random() * 1.6, i]; }); P.forEach((p, i) => fl.setColorAt(i, c.set(i % 5 ? '#ffffff' : '#17171a'))); fl.frustumCulled = false; fl.renderOrder = 6; Object.assign(fl.material, { stencilWrite: true, stencilRef: 0, stencilFunc: THREE.EqualStencilFunc }); scene.add(fl);
  ticks.push(t => { P.forEach((p, i) => { o.position.set(p[0], p[1] + Math.sin(t * .3 + p[3]) * 2, p[2]); o.rotation.set(t * .05 + p[3], t * .08 + p[3], p[3]); o.scale.setScalar(p[4]); o.updateMatrix(); fl.setMatrixAt(i, o.matrix); }); fl.instanceMatrix.needsUpdate = true; o.scale.setScalar(1); o.rotation.set(0, 0, 0); });
}
const ticks = [];
const rrect = (w, h, r) => { const s = new THREE.Shape(), x = -w / 2; s.moveTo(x + r, 0); s.lineTo(x + w - r, 0); s.quadraticCurveTo(x + w, 0, x + w, r); s.lineTo(x + w, h - r); s.quadraticCurveTo(x + w, h, x + w - r, h); s.lineTo(x + r, h); s.quadraticCurveTo(x, h, x, h - r); s.lineTo(x, r); s.quadraticCurveTo(x, 0, x + r, 0); return s; };

/* --- doorways */
let letters = null, frameGeo, winGeo, rimGeo;
function buildPortal(i) {
  if (!frameGeo) { const f = rrect(6.8, 7.2, 1.5), hole = rrect(5.6, 6.1, 1.1), h = new THREE.Path(hole.getPoints(6).map(p => new THREE.Vector2(p.x, p.y + .7)).reverse()); f.holes.push(h); frameGeo = new THREE.ExtrudeGeometry(f, { depth: .9, bevelEnabled: true, bevelSize: .12, bevelThickness: .12, bevelSegments: 3, curveSegments: 6 }); frameGeo.translate(0, -.25, -.45); winGeo = new THREE.ShapeGeometry(hole, 6); winGeo.translate(0, .45, 0); const rf = rrect(5.7, 6.2, 1.15), rh = rrect(5.4, 5.9, 1.02); rf.holes.push(new THREE.Path(rh.getPoints(6).map(p => new THREE.Vector2(p.x, p.y + .15)).reverse())); rimGeo = new THREE.ExtrudeGeometry(rf, { depth: 1.3, bevelEnabled: false, curveSegments: 6 }); rimGeo.translate(0, .4, -.6); }
  const w = WORLDS[i], a = i / WORLDS.length * TAU, g = new THREE.Group(); g.position.set(Math.sin(a) * RING, 0, -Math.cos(a) * RING); g.rotation.y = -a; scene.add(g); g.updateMatrixWorld(true);
  add(frameGeo, mat(i % 2 ? '#17171a' : '#ffffff', { roughness: .4 }), 0, 0, 0, g); const rim = add(rimGeo, new THREE.MeshBasicMaterial({ color: w.c }), 0, 0, 0, g, false);
  const win = new THREE.Mesh(winGeo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })); Object.assign(win.material, { stencilWrite: true, stencilRef: i + 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp }); win.renderOrder = 1; g.add(win);
  const inner = new THREE.Group(); inner.position.y = .5; g.add(inner); g.updateMatrixWorld(true); const upd = buildWorld(w, i + 1, inner);
  const n = w.name.length, sc = Math.min(1, 8.6 / n), L = [...w.name].map((ch, k) => ({ ch, x: (k - (n - 1) / 2) * sc * 1.04, s: sc * .98, h: 0, v: 0 }));
  const p = { w, i, a, g, rim, inner, upd, L, x: g.position.x, z: g.position.z, near: 0, t: i * 3.1, n: -1, pop: 0 }; portals.push(p);
  // how many people are in there right now
  const cv = document.createElement('canvas'); cv.width = 320; cv.height = 80; const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx, transparent: true, depthWrite: false, fog: false })); sp.scale.set(2.9, .72, 1); sp.position.set(0, 9.45, .3); sp.visible = w.id !== 'custom'; g.add(sp); p.cnt = { cv, tx, sp };
  if (w.id === 'adam') { const pc = document.createElement('canvas'); pc.width = 640; pc.height = 80; const q = pc.getContext('2d'); const gr = q.createLinearGradient(0, 0, 0, 80); gr.addColorStop(0, '#3a3122'); gr.addColorStop(1, '#16120b'); q.fillStyle = gr; q.beginPath(); q.roundRect(4, 4, 632, 72, 18); q.fill(); q.strokeStyle = '#f2d98a'; q.lineWidth = 4; q.stroke(); q.fillStyle = '#f2d98a'; q.font = '400 46px Tanker, Impact, sans-serif'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText('INSPIRED BY ADAM', 320, 44); for (const x of [26, 614]) { q.beginPath(); q.arc(x, 40, 6, 0, 7); q.fill(); }
    const pt = new THREE.CanvasTexture(pc); pt.colorSpace = THREE.SRGBColorSpace; const pl = new THREE.Mesh(new THREE.PlaneGeometry(3.4, .425), new THREE.MeshBasicMaterial({ map: pt, transparent: true })); pl.position.set(0, 6.75, .64); g.add(pl); }
  if (w.id === 'custom') { const st = new THREE.Mesh(new THREE.CylinderGeometry(.06, .06, 1.4, 8), new THREE.MeshBasicMaterial({ color: '#ffc83d' })); st.position.set(0, 9.3, .2); g.add(st); const star = new THREE.Mesh(new THREE.OctahedronGeometry(.55), new THREE.MeshStandardMaterial({ color: '#ffc83d', emissive: '#7a4a00', emissiveIntensity: .6, metalness: .4, roughness: .3 })); star.position.set(0, 10.2, .2); g.add(star); ticks.push(t => { star.rotation.y = t * 1.6; star.position.y = 10.2 + Math.sin(t * 2.2) * .15; }); }
}
const GKEY = { horror: 'lastshift' };
function drawCount(p, n) { const { cv, tx } = p.cnt, g = cv.getContext('2d'), txt = n ? `${n} PLAYING` : 'NOBODY IN YET'; g.clearRect(0, 0, 320, 80); g.font = '400 38px Tanker, Impact, sans-serif'; const w = Math.min(312, g.measureText(txt).width + (n ? 74 : 44)), x = 160 - w / 2;
  g.fillStyle = n ? '#0b0b0c' : 'rgba(11,11,12,.28)'; g.beginPath(); g.roundRect(x, 10, w, 60, 30); g.fill(); g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.textAlign = 'left'; if (n) { g.fillStyle = '#2ec27e'; g.beginPath(); g.arc(x + 32, 40, 10, 0, 7); g.fill(); g.fillStyle = 'rgba(46,194,126,.35)'; g.beginPath(); g.arc(x + 32, 40, 17, 0, 7); g.fill(); g.fillStyle = '#fff'; g.fillText(txt, x + 54, 43); } else { g.textAlign = 'center'; g.fillText(txt, 160, 43); } tx.needsUpdate = true; }
let COUNTS = {}; async function pollCounts() { try { const r = await fetch(JK.API + '/rest/v1/rpc/jk_online_counts', { method: 'POST', headers: { apikey: JK.PK, 'Content-Type': 'application/json' }, body: '{}' }); if (r.ok) COUNTS = await r.json() || {}; } catch (e) {} for (const p of portals) { if (p.w.id === 'custom') continue; const n = +COUNTS[GKEY[p.w.id] || p.w.id] || 0; if (n !== p.n) { if (p.n >= 0) p.pop = 1; p.n = n; drawCount(p, n); } } walk.pd = undefined; }
ticks.push((t, dt) => { for (const p of portals) { if (!p.cnt) continue; p.pop = Math.max(0, p.pop - dt * 1.8); const s = 1 + Math.sin(p.pop * Math.PI) * .35; p.cnt.sp.scale.set(2.9 * s, .72 * s, 1); p.cnt.sp.position.y = 9.45 + Math.sin(t * 2 + p.i) * .08 + p.pop * .4; } });
function buildLetters() { /* letter blocks for every portal name */
  const total = portals.reduce((n, p) => n + p.L.filter(l => l.ch !== ' ').length, 0), geo = new THREE.BoxGeometry(1, 1, .8), at = new Float32Array(total * 2), m = new THREE.MeshStandardMaterial({ map: ATLAS_W, roughness: .6 });
  m.onBeforeCompile = s => { s.vertexShader = 'attribute vec2 aCh;\n' + s.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>\nvMapUv=(uv+aCh)/${GRID}.;`); };
  letters = new THREE.InstancedMesh(geo, m, total); letters.castShadow = true; letters.frustumCulled = false; let k = 0; for (const p of portals) for (const l of p.L) { if (l.ch === ' ') continue; l.k = k; const [x, y] = cell(l.ch); at.set([x, y], k * 2); k++; } geo.setAttribute('aCh', new THREE.InstancedBufferAttribute(at, 2)); scene.add(letters);
}
const _o = new THREE.Object3D(), _v = new THREE.Vector3(), _f = new THREE.Vector3();
function portalFrame(t, dt) {
  cam.getWorldDirection(_f);
  for (const p of portals) {
    const d = Math.hypot(P.x - p.x, P.z - p.z); p.near += ((d < 9 ? 1 - d / 9 : 0) - p.near) * Math.min(1, dt * 5);
    // only draw worlds you could be looking into
    _v.set(p.x - cam.position.x, 0, p.z - cam.position.z); const dist = _v.length(); _v.normalize(); const facing = Math.sin(p.a) * _v.x - Math.cos(p.a) * _v.z; p.inner.visible = dist < 9 || (_f.x * _v.x + _f.z * _v.z > .2 && facing > .12);
    if (p.inner.visible) { p.t += dt * (1 + p.near * .4); p.upd(p.t, dt); }
    p.rim.scale.setScalar(1 + p.near * .01 * Math.sin(t * 6));
    p.L.forEach((l, i) => { if (l.k === undefined) return; const go = p.near > .12 && Math.sin(t * 5 - i * .55) > .93; if (go && l.h <= 0) l.v = 3 + p.near * 2.2; l.v -= 14 * dt; l.h += l.v * dt; if (l.h < 0) { l.h = 0; l.v = 0; } _o.position.set(l.x, 7.45 + l.s / 2 + l.h * l.s, 0); _o.rotation.set(0, Math.sin(t * 1.2 + i) * .1 + l.h * 1.2, Math.sin(i * 7.3) * .06); _o.scale.setScalar(l.s); _o.updateMatrix(); _o.matrix.premultiply(p.g.matrixWorld); letters.setMatrixAt(l.k, _o.matrix); });
  }
  letters.instanceMatrix.needsUpdate = true;
}

/* --- middle of the plaza */
const spots = []; const at = (deg, r) => ({ x: Math.sin(deg * Math.PI / 180) * r, z: -Math.cos(deg * Math.PI / 180) * r, a: -deg * Math.PI / 180 });
let statue, wheel, caps, stand, alertGeo;
const alertOn = (g, y) => { const m = new THREE.Mesh(letterGeo('!'), new THREE.MeshBasicMaterial({ map: ATLAS_K })); m.position.set(0, y, 0); m.scale.setScalar(.8); g.add(m); ticks.push(t => { if (m.visible) { m.position.y = y + Math.abs(Math.sin(t * 3)) * .5; m.rotation.y = t * 2; } }); return m; };
function buildStatue() { statue = G.tile.clone(); statue.scale.setScalar(.75); statue.position.set(0, 3.1, 0); statue.children.forEach((m, i, a) => { const e = i === 0 || i === a.length - 1; m.material = new THREE.MeshLambertMaterial({ map: m.material.map, alphaTest: .5, side: THREE.DoubleSide, color: e ? '#17171a' : '#4a4a4d' }); m.castShadow = i % 6 === 0; }); scene.add(statue); add(new THREE.CylinderGeometry(1.5, 1.8, .7, 32), mat('#17171a'), 0, .35, 0); add(new THREE.CylinderGeometry(1.1, 1.1, .12, 32), mat('#fff'), 0, .76, 0); statue.userData.k = 0; ticks.push((t, dt) => { const want = ['wheel', 'pick', 'caps', 'busy'].includes(mode) ? 1 : 0, k = statue.userData.k += (want - statue.userData.k) * Math.min(1, dt * 4); statue.rotation.y = t * .45 + k * 6; statue.position.y = 3.1 + Math.sin(t) * .12 - k * 4.4; statue.scale.setScalar(.75 * (1 - k * .7)); statue.visible = k < .97; }); }

const ODDS = [['slime', 18], ['dragon', 3.5], ['cat', 14], ['robot', 7], ['duck', 16], ['cube', 1.5], ['fox', 12], ['octo', 5], ['bunny', 14], ['ghost', 9]];
function buildWheel() {
  const s = at(45, 11.5), g = new THREE.Group(); g.position.set(s.x, 0, s.z); g.rotation.y = s.a; scene.add(g); solids.push({ x: s.x, z: s.z, r: 2.5 });
  add(new THREE.BoxGeometry(4.6, .5, 2), mat('#17171a'), 0, .25, 0, g); for (const k of [-1, 1]) { const l = add(new THREE.BoxGeometry(.5, 5, .5), mat('#17171a'), k * 1.1, 2.4, -.5, g); l.rotation.z = k * .28; }
  const disc = new THREE.Group(); disc.position.set(0, 4.5, 0); g.add(disc); let a0 = 0; const cols = ['#ff4d3d', '#17171a', '#ffd400', '#2f6bff', '#2ec27e', '#ff9f1c', '#ff5fa8', '#8b5cf6', '#12b5cb', '#f4f3ef'], W = [];
  ODDS.forEach(([sp, w], i) => { const th = w / 100 * TAU, m = add(new THREE.CircleGeometry(3.1, 40, a0, th), mat(cols[i], { roughness: .4 }), 0, 0, .18, disc, false); m.receiveShadow = false; const c = a0 + th / 2, pet = makePet({ sp, h: (i * 7 + 3) % 36, p: i % 5, e: i % 4, x: 0 }), ps = clamp(th * 2.4, .34, 1.15); pet.root.scale.setScalar(ps); pet.root.traverse(o => { o.castShadow = false; }); pet.root.position.set(Math.cos(c) * 2.2, Math.sin(c) * 2.2 - .35 * ps, .32); pet.root.rotation.y = Math.PI; disc.add(pet.root); W.push({ sp, c, a0, th, pet, ps }); a0 += th; });
  add(new THREE.CylinderGeometry(3.35, 3.35, .34, 56), mat('#ffffff', { roughness: .35 }), 0, 0, 0, disc).rotation.x = Math.PI / 2; const hub = add(new THREE.CylinderGeometry(.6, .6, .5, 28), mat('#17171a'), 0, 0, .2, disc); hub.rotation.x = Math.PI / 2; const pegs = new THREE.InstancedMesh(new THREE.SphereGeometry(.1, 10, 8), mat('#17171a'), 24); for (let i = 0; i < 24; i++) { _o.position.set(Math.cos(i / 24 * TAU) * 3.22, Math.sin(i / 24 * TAU) * 3.22, .24); _o.rotation.set(0, 0, 0); _o.scale.setScalar(1); _o.updateMatrix(); pegs.setMatrixAt(i, _o.matrix); } disc.add(pegs);
  const ptr = add(new THREE.ConeGeometry(.28, .8, 4), mat('#d4143a'), 0, 8.0, .35, g); ptr.rotation.x = Math.PI; const al = alertOn(g, 9);
  wheel = { g, disc, W, ptr, al, s, th: 0, v: .12, spin: false, kick: 0 }; spots.push({ id: 'wheel', x: s.x - Math.sin(Math.PI / 4) * 1, z: s.z + Math.cos(Math.PI / 4) * 1, r: 5, text: 'Pet wheel' });
  ticks.push((t, dt) => { if (!wheel.spin && !wheel.hold) wheel.th += wheel.v * dt; disc.rotation.z = wheel.th; wheel.kick = Math.max(0, wheel.kick - dt * 8); ptr.rotation.z = -wheel.kick * .5; W.forEach(w => { w.pet.root.rotation.z = wheel.th; const a = w.c; w.pet.root.position.set(Math.cos(a) * 2.2 + Math.sin(wheel.th) * -.35 * w.ps, Math.sin(a) * 2.2 - Math.cos(wheel.th) * .35 * w.ps, .34); if (mode === 'wheel' || Math.hypot(P.x - s.x, P.z - s.z) < 14) w.pet.update(dt, 0); }); });
}
function buildCaps() {
  const s = at(-45, 11), g = new THREE.Group(); g.position.set(s.x, 0, s.z); g.rotation.y = s.a; scene.add(g); solids.push({ x: s.x, z: s.z, r: 1.9 });
  const body = new THREE.ExtrudeGeometry(rrect(2.6, 2.5, .4), { depth: 2.1, bevelEnabled: true, bevelSize: .1, bevelThickness: .1, bevelSegments: 2 }); add(body, mat('#d4143a', { roughness: .35 }), 0, .1, -1.05, g); add(new THREE.CylinderGeometry(1.15, 1.35, .35, 32), mat('#17171a'), 0, 2.85, 0, g);
  const balls = new THREE.InstancedMesh(new THREE.SphereGeometry(.28, 14, 10), mat('#fff', { roughness: .3 }), 34), c = new THREE.Color(), B = []; for (let i = 0; i < 34; i++) { let x, y, z; do { x = (Math.random() - .5) * 2.4; y = (Math.random() - .5) * 2.4; z = (Math.random() - .5) * 2.4; } while (Math.hypot(x, y, z) > 1.15 || y > .55); B.push([x, y, z]); balls.setColorAt(i, c.set(BRIGHT[i % 8])); } balls.position.y = 4.3; g.add(balls);
  add(new THREE.SphereGeometry(1.5, 32, 24), new THREE.MeshStandardMaterial({ color: '#dff3ff', transparent: true, opacity: .22, roughness: .05, depthWrite: false }), 0, 4.3, 0, g, false); add(new THREE.CylinderGeometry(.5, .7, .3, 24), mat('#17171a'), 0, 5.85, 0, g);
  const crank = new THREE.Group(); crank.position.set(0, 1.75, 1.2); g.add(crank); add(new THREE.CylinderGeometry(.46, .46, .16, 28), mat('#fff'), 0, 0, 0, crank).rotation.x = Math.PI / 2; add(new THREE.BoxGeometry(.86, .2, .2), mat('#17171a'), 0, 0, .14, crank); add(new THREE.BoxGeometry(.9, .7, .2), mat('#17171a'), 0, .7, 1.18, g);
  const days = Array.from({ length: 7 }, (_, i) => add(new THREE.SphereGeometry(.12, 12, 10), mat('#7d0c22'), -.93 + i * .31, 2.4, 1.16, g, false)); const al = alertOn(g, 7.2);
  const top = add(new THREE.SphereGeometry(.45, 20, 12, 0, TAU, 0, Math.PI / 2), mat('#ffd400', { roughness: .3 }), 0, 0, 0, g), bot = add(new THREE.SphereGeometry(.45, 20, 12, 0, TAU, Math.PI / 2, Math.PI / 2), mat('#fff', { roughness: .3 }), 0, 0, 0, g); top.visible = bot.visible = false;
  caps = { g, s, crank, days, al, top, bot, jig: 0 }; spots.push({ id: 'caps', x: s.x + Math.sin(Math.PI / 4) * 1, z: s.z + Math.cos(Math.PI / 4) * 1, r: 4.4, text: 'Daily capsule' });
  ticks.push((t, dt) => { caps.jig = Math.max(0, caps.jig - dt); B.forEach((b, i) => { const j = caps.jig > 0 ? .3 : .012; _o.position.set(b[0] + Math.sin(t * 21 + i * 3) * j, b[1] + Math.abs(Math.sin(t * 17 + i * 5)) * j, b[2] + Math.cos(t * 19 + i) * j); _o.rotation.set(0, 0, 0); _o.scale.setScalar(1); _o.updateMatrix(); balls.setMatrixAt(i, _o.matrix); }); balls.instanceMatrix.needsUpdate = true; });
}
function buildStand() {
  const s = at(150, 11), g = new THREE.Group(); g.position.set(s.x, 0, s.z); g.rotation.y = s.a; scene.add(g);
  const disc = add(new THREE.CylinderGeometry(1.5, 1.7, .22, 40), mat('#17171a'), 0, .08, 0, g); add(new THREE.CylinderGeometry(1.3, 1.3, .06, 40), mat('#fff'), 0, .22, 0, g); const rail = add(new THREE.CylinderGeometry(.07, .07, 5, 10), mat('#17171a'), 0, 3.1, -1.8, g); rail.rotation.z = Math.PI / 2; for (const k of [-1, 1]) add(new THREE.CylinderGeometry(.07, .12, 3.2, 10), mat('#17171a'), k * 2.4, 1.5, -1.8, g);
  const coats = Array.from({ length: 11 }, (_, i) => { const p = new THREE.Group(); p.position.set(-2 + i * .4, 3.05, -1.8); g.add(p); add(new THREE.BoxGeometry(.12, 1.3 + (i % 3) * .25, .8), mat(BRIGHT[i % BRIGHT.length], { roughness: .9 }), 0, -.95 - (i % 3) * .1, 0, p); add(new THREE.BoxGeometry(.1, .16, 1), mat(BRIGHT[i % BRIGHT.length], { roughness: .9 }), 0, -.32, 0, p); return p; });
  stand = { g, s }; spots.push({ id: 'wear', x: s.x, z: s.z, r: 3.2, text: 'Change clothes' }); ticks.push(t => coats.forEach((c, i) => { c.rotation.x = Math.sin(t * 1.4 + i * .5) * .08; }));
}

/* --- coins */
const COINS = 70; let coinMesh; const coinP = Array.from({ length: COINS }, () => ({ l: 0, p: new THREE.Vector3(0, -50, 0), v: new THREE.Vector3(), r: Math.random() * 6 })); let coinI = 0;
function buildCoins() { const m = [mat('#17171a'), new THREE.MeshStandardMaterial({ map: ATLAS_K }), new THREE.MeshStandardMaterial({ map: ATLAS_K })], g = new THREE.CylinderGeometry(.22, .22, .07, 18), [x, y] = cell('J'), uv = g.attributes.uv; for (const gr of g.groups.slice(1)) for (let i = gr.start; i < gr.start + gr.count; i++) { const k = g.index.getX(i); if (!g.userData[k]) { g.userData[k] = 1; uv.setXY(k, (uv.getX(k) + x) / GRID, (uv.getY(k) + y) / GRID); } } coinMesh = new THREE.InstancedMesh(g, m, COINS); coinMesh.frustumCulled = false; scene.add(coinMesh); }
function coinBurst(x, y, z, n) { for (let i = 0; i < n; i++) { const c = coinP[coinI++ % COINS]; c.l = 2.4; c.p.set(x, y, z); c.v.set((Math.random() - .5) * 6, 5 + Math.random() * 6, (Math.random() - .5) * 6); } for (let i = 0; i < 4; i++) Snd.coin(i * .09); }
function coinFrame(dt) { coinP.forEach((c, i) => { if (c.l > 0) { c.l -= dt; c.v.y -= 17 * dt; c.p.addScaledVector(c.v, dt); if (c.p.y < .1) { c.p.y = .1; c.v.y *= -.5; c.v.x *= .7; c.v.z *= .7; } c.r += dt * 9; if (c.l <= 0) c.p.y = -50; } _o.position.copy(c.p); _o.rotation.set(c.r, c.r * .7, 0); _o.scale.setScalar(Math.min(1, c.l * 2) || .001); _o.updateMatrix(); coinMesh.setMatrixAt(i, _o.matrix); }); coinMesh.instanceMatrix.needsUpdate = true; }

/* --- trails */
const TR = {}; function trailTex(k, v) { const key = k + v; if (TR[key]) return TR[key]; const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.textAlign = 'center'; g.textBaseline = 'middle';
  if (k === 'bubbles') { g.strokeStyle = '#12b5cb'; g.lineWidth = 4; g.beginPath(); g.arc(32, 32, 24, 0, 7); g.stroke(); g.fillStyle = '#fff'; g.beginPath(); g.arc(23, 23, 5, 0, 7); g.fill(); } if (k === 'hearts') { g.font = '58px Georgia'; g.fillStyle = ['#ff4d6d', '#ff8fb0'][v % 2]; g.fillText('♥', 32, 34); } if (k === 'cards') { g.fillStyle = '#fff'; g.beginPath(); g.roundRect(14, 6, 36, 52, 7); g.fill(); g.strokeStyle = '#17171a'; g.lineWidth = 2; g.stroke(); g.font = '34px Georgia'; g.fillStyle = v % 2 ? '#d4143a' : '#17171a'; g.fillText('♠♥♣♦'[v % 4], 32, 34); } if (k === 'sparks') { g.fillStyle = ['#ffd400', '#ff9f1c'][v % 2]; g.beginPath(); for (let i = 0; i < 8; i++) { const r = i % 2 ? 9 : 30, a = i / 8 * TAU; g.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r); } g.fill(); } if (k === 'rainbow') { g.fillStyle = `hsl(${v * 45},90%,58%)`; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return TR[key] = new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }); }
const bits = Array.from({ length: 80 }, () => { const s = new THREE.Sprite(); s.visible = false; s.userData.l = 0; return s; }); let bitI = 0;
function dropTrail(kind, x, y, z) { const s = bits[bitI++ % 80]; s.material = trailTex(kind, bitI % 8); s.position.set(x + (Math.random() - .5) * .4, y + .25 + Math.random() * .4, z + (Math.random() - .5) * .4); s.userData.l = 1.3; s.visible = true; }

/* ================================================= people */
const P = { x: 0, z: 6, y: 0, vy: 0, face: 0, speed: 0, emote: 0, et: 0, steps: 0, tile: 0, trail: 0 }; let av = null, pet = null, mode = 'walk'; const C = { yaw: 0, pitch: .26, dist: 6.6, drag: 0, pos: new THREE.Vector3(0, 30, 40), look: new THREE.Vector3(), ov: null, k: 1 };
const look = () => ({ ...randomLook(JK.name), ...(ME.look || {}) });
function setPet(spec) { if (pet) { scene.remove(pet.root); pet.dispose(); pet = null; } if (spec) { pet = makePet(spec); pet.root.position.set(P.x + 1, 0, P.z + 1); scene.add(pet.root); } }

/* ================================================= other players */
const others = new Map(), MAXO = 14; let SB = null, ch = null, netReady = false, lastSend = 0, lastPk = '';
const nid = Math.random().toString(36).slice(2, 10);
const safeLook = l => { const o = randomLook('x'); if (l && typeof l === 'object') for (const k of ['outfit', 'hat', 'face', 'back', 'trail', 'suit', 'skin', 'hair']) if (typeof l[k] === 'string' && /^[#a-z0-9]{1,12}$/i.test(l[k]) && (!/suit|skin|hair/.test(k) || /^#[0-9a-f]{6}$/i.test(l[k]))) o[k] = l[k]; return o; };
const safePet = p => p && SPECIES[p.sp] && [p.h, p.p, p.e, p.x].every(Number.isInteger) && p.p >= 0 && p.p < 5 && p.e >= 0 && p.e < 5 && p.x >= 0 && p.x < 6 ? p : null;
const meta = () => ({ i: nid, n: JK.name, l: look(), p: ME.pet && { sp: ME.pet.sp, h: ME.pet.h, p: ME.pet.p, e: ME.pet.e, x: ME.pet.x }, a: !!ME.admin });
function connect(tries = 0) {
  if (!window.supabase) { if (tries < 20) setTimeout(() => connect(tries + 1), 800); return; }
  const sb = SB = window.supabase.createClient(JK.API, JK.PK, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { params: { eventsPerSecond: 12 } } }); ch = sb.channel('jk-lobby', { config: { broadcast: { self: false, ack: false }, presence: { key: nid } } });
  ch.on('broadcast', { event: 'p' }, ({ payload: p }) => { const o = p && others.get(p.i); if (!o || ![p.x, p.z, p.y, p.r].every(Number.isFinite)) return; if (!o.placed) { o.x = p.x; o.z = p.z; o.placed = true; } o.tx = p.x; o.tz = p.z; o.ty = p.y; o.tr = p.r; o.em = p.e | 0; });
  ch.on('presence', { event: 'sync' }, () => { const st = ch.presenceState(), seen = new Set(); for (const k in st) { const m = st[k][0]; if (!m || !m.i || m.i === nid) continue; seen.add(m.i); const key = JSON.stringify([m.n, m.l, m.p, !!m.a]); let o = others.get(m.i); if (o && o.key !== key) { gone(m.i); o = null; } if (!o && others.size < MAXO) { const a = makeAvatar(safeLook(m.l), { name: String(m.n || 'Player').slice(0, 16), admin: !!m.a }); a.root.position.set(0, 0, 6); scene.add(a.root); const pt = safePet(m.p); o = { key, n: String(m.n || ''), av: a, l: safeLook(m.l), pet: pt && makePet(pt), x: 0, z: 6, y: 0, tx: 0, tz: 6, ty: 0, r: 0, tr: 0, em: 0, trail: 0 }; if (o.pet) scene.add(o.pet.root); others.set(m.i, o); } } for (const k of [...others.keys()]) if (!seen.has(k)) gone(k); });
  ch.subscribe(s => { netReady = s === 'SUBSCRIBED'; if (netReady) { ch.track(meta()).catch(() => {}); lastPk = ''; } });
  addEventListener('pagehide', () => { try { ch.untrack(); } catch (e) {} });
}
function gone(k) { const o = others.get(k); if (!o) return; scene.remove(o.av.root); o.av.dispose(); if (o.pet) { scene.remove(o.pet.root); o.pet.dispose(); } others.delete(k); }
const reMeta = () => { if (netReady) ch.track(meta()).catch(() => {}); };
function netFrame(now) { if (!netReady || now - lastSend < 130) return; const r = v => Math.round(v * 100) / 100, pk = { i: nid, x: r(P.x), z: r(P.z), y: r(P.y), r: r(P.face), e: P.emote }, s = JSON.stringify(pk); if (s === lastPk && now - lastSend < 3000) return; lastPk = s; lastSend = now; ch.send({ type: 'broadcast', event: 'p', payload: pk }).catch(() => {}); }

/* ================================================= input */
const keys = {}, joy = { id: null, x: 0, y: 0, cx: 0, cy: 0 }, dr = { id: null, x: 0, y: 0, vy: 0 };
addEventListener('keydown', e => { if (stage !== 'lobby' || e.target.matches('input')) return; keys[e.code] = true; if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault(); if (e.repeat) return;
  if (e.code === 'Escape' && mode !== 'walk') leave(); else if (mode === 'wear') { if (e.code === 'ArrowLeft' || e.code === 'KeyA') railTo(rail.i - 1); if (e.code === 'ArrowRight' || e.code === 'KeyD') railTo(rail.i + 1); if (e.code === 'Enter' || e.code === 'KeyE' || e.code === 'Space') takeTag(); }
  else if (e.code === 'KeyE' || e.code === 'Enter') { if (e.target.tagName !== 'BUTTON') doAct(); } else if (e.code === 'Space') { if (mode === 'walk') jump(); else doAct(); } else if (/^Digit[1-8]$/.test(e.code)) emote(+e.code[5]); });
addEventListener('keyup', e => { keys[e.code] = false; }); addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
const jump = () => { if (P.y <= 0 && mode === 'walk') { P.vy = 6.6; P.y = .01; Snd.jump(); } }; function emote(i) { if (mode !== 'walk') return; P.emote = i; P.et = EMOTES[i - 1][0] === 'dance' ? 10 : 2.6; $('#moves').hidden = true; }
canvas.addEventListener('pointerdown', e => { if (stage !== 'lobby') { if (gf.hidden === false && !gf.classList.contains('auto')) (gstep === 'pass' ? gp : gu).focus(); return; } canvas.setPointerCapture(e.pointerId); $('#fan').hidden = true; $('#tile').setAttribute('aria-expanded', false);
  if (mode === 'walk' && e.pointerType === 'touch' && e.clientX < innerWidth * .45 && joy.id === null) { joy.id = e.pointerId; joy.cx = e.clientX; joy.cy = e.clientY; const j = $('#joy'); j.hidden = false; j.style.left = e.clientX - 66 + 'px'; j.style.top = e.clientY - 66 + 'px'; j.style.bottom = 'auto'; return; } if (dr.id === null) { dr.id = e.pointerId; dr.x = e.clientX; dr.y = e.clientY; dr.vy = 0; if (mode === 'wheel' && !wheel.spin) wheel.hold = true; } });
canvas.addEventListener('pointermove', e => { if (e.pointerId === joy.id) { let x = (e.clientX - joy.cx) / 52, y = (e.clientY - joy.cy) / 52; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } joy.x = x; joy.y = y; $('#joy i').style.transform = `translate(${x * 40}px,${y * 40}px)`; } else if (e.pointerId === dr.id) { const dx = e.clientX - dr.x, dy = e.clientY - dr.y; dr.x = e.clientX; dr.y = e.clientY; if (mode === 'walk') { C.yaw -= dx * .0055; C.pitch = clamp(C.pitch + dy * .004, -.05, 1.1); C.drag = 1.4; } else if (mode === 'wheel' && wheel.hold) { const side = e.clientX > innerWidth / 2 ? -1 : 1, d = (dy * side - dx * (e.clientY < innerHeight / 2 ? 1 : -1) * .6) * .006; wheel.th += d; wheelTick(); dr.vy = lerp(dr.vy, d, .5); } else if (mode === 'wear') P.face += dx * .012; } });
const up = e => { if (e.pointerId === joy.id) { joy.id = null; joy.x = joy.y = 0; $('#joy').hidden = true; $('#joy i').style.transform = ''; } if (e.pointerId === dr.id) { dr.id = null; if (wheel) { if (wheel.hold && Math.abs(dr.vy) > .012) spin(Math.sign(dr.vy)); wheel.hold = false; } } }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', e => { C.dist = clamp(C.dist + e.deltaY * .005, 3.5, 13); }, { passive: true });

/* ================================================= walking around */
let entering = false, nearSpot = null;
function walk(dt, t) {
  let ix = 0, iz = 0; if (mode === 'walk' && !entering) { ix = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + joy.x; iz = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0) + joy.y; const tr = (keys.ArrowLeft ? 1 : 0) - (keys.ArrowRight ? 1 : 0); if (tr) { C.yaw += tr * 2.2 * dt; C.drag = .3; } }
  const l = Math.hypot(ix, iz), want = Math.min(1, l) * (keys.ShiftLeft || joy.id !== null && l > .85 ? 7.4 : 5); P.speed += (want - P.speed) * Math.min(1, dt * 10);
  if (l > .08) { const s = Math.sin(C.yaw), c = Math.cos(C.yaw), dx = (ix * c + iz * s) / l, dz = (-ix * s + iz * c) / l, f = Math.atan2(-dx, -dz); let a = f - P.face; a = Math.atan2(Math.sin(a), Math.cos(a)); P.face += a * Math.min(1, dt * 11); P.x += dx * P.speed * dt; P.z += dz * P.speed * dt; P.emote = 0; C.drag -= dt; if (C.drag <= 0) { let q = f - C.yaw; q = Math.atan2(Math.sin(q), Math.cos(q)); if (Math.abs(q) < 2.4) C.yaw += q * dt * .9; } }
  for (const o of solids) { const dx = P.x - o.x, dz = P.z - o.z, d = Math.hypot(dx, dz), m = o.r + .4; if (d < m && d > 0) { P.x = o.x + dx / d * m; P.z = o.z + dz / d * m; } }
  const r = Math.hypot(P.x, P.z); let door = null; for (const p of portals) { const lx = (P.x - p.x) * Math.cos(p.a) + (P.z - p.z) * Math.sin(p.a); if (Math.abs(lx) < 2.5 && Math.hypot(P.x - p.x, P.z - p.z) < 6) { door = p; break; } } const lim = door ? 20.9 : 19.6; if (r > lim && mode !== 'wear') { P.x *= lim / r; P.z *= lim / r; } if (door && r > 20.2 && mode === 'walk' && !entering) { if (door.w.id === 'custom') { P.x *= .9; P.z *= .9; showCustom(); } else enterGame(door); }
  if (P.y > 0 || P.vy > 0) { P.vy -= 18 * dt; P.y += P.vy * dt; if (P.y <= 0) { P.y = 0; P.vy = 0; step(1.4); } }
  const ti = Math.round(P.x / TILE) * 31 + Math.round(P.z / TILE); if (ti !== P.tile && P.y <= 0) { P.tile = ti; if (P.speed > .5) step(1); }
  if (P.et > 0 && (P.et -= dt) <= 0) P.emote = 0; P.trail -= dt * P.speed; const tk = ME.look && ME.look.trail; if (tk && tk !== 'none' && P.speed > 1 && P.trail <= 0) { P.trail = .55; dropTrail(tk, P.x, P.y, P.z); }
  av.root.position.set(P.x, mode === 'wear' ? .25 : 0, P.z); av.root.rotation.y = P.face; av.update(dt, { speed: P.speed > .2 ? P.speed : 0, emote: P.emote ? EMOTES[P.emote - 1][0] : null, air: P.y > 0 ? P.y : 0 }); if (pet) { if (mode !== 'pick') follow(pet, P.x, P.z, P.face, dt, P.y); else pet.update(dt, 0); }
  // signs + prompts
  let spot = null; if (mode === 'walk' && !entering) for (const s of spots) if (Math.hypot(P.x - s.x, P.z - s.z) < s.r) spot = s; if (spot !== nearSpot) { nearSpot = spot; if (mode === 'walk') setAct(spot && spot.text); }
  const pd = mode === 'walk' && portals.reduce((b, p) => { const d = Math.hypot(P.x - p.x, P.z - p.z); return d < 8 && d < b.d ? { d, p } : b; }, { d: 99 }).p; const sg = $('#sign'); if (pd !== walk.pd) { walk.pd = pd; sg.classList.toggle('show', !!pd); if (pd) { sg.querySelector('b').textContent = pd.w.name.length > 4 ? pd.w.name[0] + pd.w.name.slice(1).toLowerCase().replace(/^k |(?<= )./g, x => x.toUpperCase()) : pd.w.name; sg.querySelector('span').textContent = pd.w.id === 'custom' ? pd.w.line + '. Walk in to ask.' : pd.w.line + (pd.w.id === 'adam' ? '. Inspired by Adam' : '') + '. ' + (pd.n > 0 ? `${pd.n} playing right now. ` : '') + 'Walk in to play.'; } }
}
let stepI = 0; function step(v) { const k = 8 + stepI++ % 7; uF.value[k].set(P.x, P.z, v * .9); uC.value[k].set(look().suit); Snd.step(Math.round(P.x / TILE) + Math.round(P.z / TILE) * 3 + 40, v); }
function feet(dt) { uF.value[0].set(P.x, P.z, P.y > .05 ? 0 : 1); uC.value[0].set(look().suit); let i = 1; for (const o of others.values()) { if (i > 7) break; uF.value[i].set(o.x, o.z, 1); uC.value[i].set(o.l.suit); i++; } for (; i < 8; i++) uF.value[i].z = 0; for (let k = 8; k < FEET; k++) uF.value[k].z = Math.max(0, uF.value[k].z - dt * .8); }
function othersFrame(dt) { for (const o of others.values()) { const dx = o.tx - o.x, dz = o.tz - o.z, d = Math.hypot(dx, dz), k = Math.min(1, dt * 7); if (d > 8) { o.x = o.tx; o.z = o.tz; } o.x += dx * k; o.z += dz * k; o.y += (o.ty - o.y) * k; let a = o.tr - o.r; o.r += Math.atan2(Math.sin(a), Math.cos(a)) * k; const sp = d > .06 ? Math.min(7, d * 7) : 0; o.av.root.position.set(o.x, 0, o.z); o.av.root.rotation.y = o.r; o.av.update(dt, { speed: sp, emote: o.em >= 1 && o.em <= 8 ? EMOTES[o.em - 1][0] : null, air: o.y > .05 ? o.y : 0 }); if (o.pet) follow(o.pet, o.x, o.z, o.r, dt, o.y); if (o.l.trail && o.l.trail !== 'none' && (o.trail -= sp * dt) <= 0 && sp > 1) { o.trail = .6; dropTrail(o.l.trail, o.x, o.y, o.z); } } }
function camera(dt) {
  if (C.free) return; const cp = Math.cos(C.pitch), tgt = _v.set(P.x, 1.75 + P.y * .5, P.z); let want, lookAt;
  if (C.ov) { want = C.ov.pos; lookAt = C.ov.look; } else { want = new THREE.Vector3(tgt.x + Math.sin(C.yaw) * cp * C.dist, tgt.y + Math.sin(C.pitch) * C.dist, tgt.z + Math.cos(C.yaw) * cp * C.dist); lookAt = tgt.clone(); lookAt.y += .4; const r = Math.hypot(want.x, want.z); if (r > 20.2) { want.x *= 20.2 / r; want.z *= 20.2 / r; } want.y = Math.max(.6, want.y); }
  const k = 1 - Math.exp(-dt * (C.ov ? 4 : 9)); C.pos.lerp(want, k); C.look.lerp(lookAt, 1 - Math.exp(-dt * (C.ov ? 5 : 12))); cam.position.copy(C.pos); cam.lookAt(C.look);
}
function setAct(text, off) { const a = $('#act'); if (!text) { a.hidden = true; a.dataset.t = ''; return; } a.hidden = false; a.disabled = !!off; if (a.dataset.t === text) return; a.dataset.t = text; a.innerHTML = (TOUCH || off ? '' : blocks('E', 'k')) + blocks(text); }
function doAct() { if ($('#act').hidden || $('#act').disabled) return; if (mode === 'walk' && nearSpot) open(nearSpot.id); else if (mode === 'wheel') spin(1); else if (mode === 'caps') crank(); }
$('#act').onclick = e => { e.currentTarget.blur(); doAct(); };
const local = (o, x, y, z) => o.localToWorld(new THREE.Vector3(x, y, z));
function open(id) {
  mode = id; nearSpot = null; $('#done').hidden = false; $('#moves').hidden = $('#movesb').hidden = true; $('#jump').hidden = true; $('#tips').style.opacity = 0; $('#sign').classList.remove('show'); walk.pd = null; const tall = innerWidth < innerHeight;
  if (id === 'wheel') { C.ov = { pos: local(wheel.g, 0, 4.4, tall ? 15 : 10.5), look: local(wheel.g, 0, 4.3, 0) }; if (ME.egg) choose(); else wheelAct(); }
  if (id === 'caps') { C.ov = { pos: local(caps.g, tall ? 0 : 1.6, 3.6, tall ? 11 : 8), look: local(caps.g, 0, 3, 0) }; capsAct(); }
  if (id === 'wear') { P.x = stand.s.x; P.z = stand.s.z; P.face = stand.s.a + Math.PI; P.emote = 0; C.ov = { pos: local(stand.g, 0, 1.7, tall ? 6 : 4.8), look: local(stand.g, 0, tall ? 1.9 : 1.75, 0) }; setAct(''); openWear(); }
}
function leave() { if (mode === 'pick' || wheel.spin || mode === 'busy') return; if (mode === 'wear') closeWear(); mode = 'walk'; C.ov = null; $('#done').hidden = true; $('#movesb').hidden = false; $('#jump').hidden = !TOUCH; $('#pick').hidden = true; setAct(''); nearSpot = null; P.face = C.yaw = Math.atan2(P.x, P.z); }
$('#done').onclick = leave;

/* ================================================= jokers */
let shown = 0; function jokers(n, quiet) { const from = shown; ME.jokers = n; if (quiet) { shown = n; $('#jok').textContent = n; return; } const p = $('#purse'); p.classList.remove('pop'); void p.offsetWidth; p.classList.add('pop'); tween(800, k => { shown = Math.round(lerp(from, n, k)); $('#jok').textContent = shown; }); }
const oops = e => { Snd.no(); say(/fetch|network/i.test(e.message) ? 'No signal' : /Jokers/.test(e.message) ? 'Need more jokers' : /already/.test(e.message) ? 'Come back tomorrow' : 'Try again'); };

/* ================================================= the daily capsule */
function capsAct() { caps.al.visible = ME.daily; caps.days.forEach((d, i) => { const n = ((ME.streak - 1) % 7) + 1; d.material.color.set(ME.streak && i < n ? '#ffd400' : '#7d0c22'); }); setAct(ME.daily ? 'Turn the crank' : 'Back tomorrow', !ME.daily); }
async function crank() {
  if (!ME.daily || mode !== 'caps') return; mode = 'busy'; setAct(''); let r; const spinA = tween(1500, k => { caps.crank.rotation.z = -k * TAU * 2; }, ease.io); caps.jig = 1.6; for (let i = 0; i < 12; i++) setTimeout(() => Snd.tick(.5 + i * .06), i * 110);
  try { r = await JK.rpc('jk_daily'); } catch (e) { await spinA; mode = 'caps'; oops(e); if (/already/.test(e.message)) ME.daily = false; capsAct(); return; } await spinA;
  const { top, bot } = caps; top.visible = bot.visible = true; const put = (x, y, z, rx) => { top.position.set(x, y, z); bot.position.set(x, y, z); top.rotation.x = bot.rotation.x = rx; }; top.material.color.set(BRIGHT[r.streak % 8]);
  Snd.thud(1); await tween(500, k => put(0, .75, 1 + k * .9, 0)); await tween(900, (k, l) => { put(0, .55 + Math.abs(Math.sin(l * 9)) * (1 - l) * .9, 1.9 + k * 2, l * 9); if (Math.sin(l * 9) < .1) Snd.thud(1.4); }); await tween(420, k => put(0, .55 + k * 2, 3.9, 9), ease.out); for (let i = 0; i < 10; i++) { top.position.x = (i % 2 ? .08 : -.08); Snd.tick(1 + i * .1); await sleep(50); }
  const w = caps.g.localToWorld(new THREE.Vector3(0, 2.6, 3.9)); coinBurst(w.x, w.y, w.z, Math.min(60, 14 + r.won)); Snd.win(); ME.daily = false; ME.streak = r.streak; jokers(r.jokers); say(`+${r.won} Jokers`, 2400); await tween(700, k => { top.position.y = 2.55 + k * 4; top.rotation.x = 9 + k * 5; bot.position.y = 2.55 - k * 2; }); top.visible = bot.visible = false; mode = 'caps'; capsAct(); await sleep(1600); if (mode === 'caps') say(r.streak > 1 ? `${r.streak} days in a row` : 'Day one', 1500);
}

/* ================================================= the pet wheel */
function wheelAct() { wheel.al.visible = ME.freeSpin || !!ME.egg; const can = ME.freeSpin || ME.jokers >= ME.spinCost; setAct(ME.freeSpin ? 'Flick the wheel' : can ? `Spin for ${ME.spinCost} Jokers` : `${ME.spinCost} Jokers to spin`, !can); }
let lastPeg = 0; function wheelTick() { const p = Math.floor(wheel.th / (TAU / 24)); if (p !== lastPeg) { lastPeg = p; wheel.kick = 1; Snd.tick(.9 + Math.random() * .1); } }
async function spin(dir) {
  if (wheel.spin || mode !== 'wheel' || ME.egg || !(ME.freeSpin || ME.jokers >= ME.spinCost)) return; wheel.spin = true; setAct(''); const d = dir < 0 ? -1 : 1; let v = 9 * d, r = null, err = null, last = performance.now(); JK.rpc('jk_spin').then(x => { r = x; }, e => { err = e; });
  await new Promise(res => (function f(n) { const dt = Math.min(.05, (n - last) / 1000); last = n; wheel.th += v * dt; wheelTick(); r || err ? res() : requestAnimationFrame(f); })(last));
  if (err) { wheel.spin = false; oops(err); wheelAct(); return; }
  const w = wheel.W.find(x => x.sp === r.egg.sp), goal = Math.PI / 2 - w.c + (Math.random() - .5) * w.th * .7, from = wheel.th, base = d > 0 ? from + TAU * 4 : from - TAU * 4; let to = goal + Math.round((base - goal) / TAU) * TAU;
  await tween(RM ? 500 : 5600, k => { wheel.th = lerp(from, to, k); wheelTick(); }, ease.spin); wheel.v = 0; Snd.win(); ME.egg = r.egg; ME.freeSpin = false; jokers(r.jokers); say(SPECIES[r.egg.sp][0] + '!', 1500); await sleep(900); wheel.spin = false; choose();
}
let shelf = []; function choose() {
  mode = 'pick'; setAct(''); $('#done').hidden = true; const two = !!ME.pet, show = [...(two ? [[ME.pet, false]] : []), [ME.egg, true]], tall = innerWidth < innerHeight, gap = tall ? 1.5 : 2.6; C.ov = { pos: local(wheel.g, 0, 2.4, tall ? 9.2 : 8.4), look: local(wheel.g, 0, tall ? 1.2 : 1.35, 4) }; if (pet) pet.root.visible = false;
  shelf = show.map(([s], i) => { const p = makePet(s), w = local(wheel.g, two ? (i ? gap / 2 : -gap / 2) : 0, 1, 4.4); p.root.position.copy(w); p.root.rotation.y = wheel.s.a + Math.PI; p.root.scale.setScalar(.01); scene.add(p.root); const c = add(new THREE.CylinderGeometry(.7, .8, 1, 28), mat(i || !two ? '#17171a' : '#ffffff'), w.x, .5, w.z); tween(900, k => { p.root.scale.setScalar(1.35 * k + .01); p.root.rotation.y = wheel.s.a + Math.PI + (1 - k) * 9; }); return { p, c }; });
  const el = $('#pick'); el.hidden = false; el.innerHTML = show.map(([s, isNew], i) => { const [n, q] = SPECIES[s.sp]; return `<div style="--i:${i * 8}"><h3>${esc(s.n)}</h3><p><i style="--q:${RARITY[q]}">${q[0].toUpperCase() + q.slice(1)}</i> no. ${s.no}<br>${esc(describe(s))}</p><button class="cap ${isNew ? 'ink' : ''}" data-k="${isNew ? 1 : ''}">${!two ? 'Take ' + esc(s.n) + ' home' : 'Keep ' + esc(s.n)}</button></div>`; }).join('');
  el.querySelectorAll('button').forEach(b => b.onclick = async () => { el.querySelectorAll('button').forEach(x => x.disabled = true); try { const r = await JK.rpc('jk_pet', { keep_new: !!b.dataset.k }); ME.pet = r.pet; ME.egg = null; } catch (e) { oops(e); el.querySelectorAll('button').forEach(x => x.disabled = false); return; } Snd.win(); el.hidden = true; shelf.forEach(s => { scene.remove(s.p.root, s.c); s.p.dispose(); }); shelf = []; wheel.v = .12; setPet(ME.pet); reMeta(); mode = 'wheel'; say(`${ME.pet.n} is yours`, 1600); leave(); wheel.al.visible = ME.freeSpin; });
}
ticks.push((t, dt) => shelf.forEach(s => { s.p.update(dt, 0); s.p.root.rotation.y += dt * .5; }));

/* ================================================= the wardrobe */
const KINDS = [['outfit', 'Fit', OUTFITS], ['hat', 'Hat', HATS], ['face', 'Face', FACES], ['back', 'Back', BACKS], ['trail', 'Trail', TRAILS], ['suit', 'Dye', BRIGHT], ['skin', 'Skin', SKINS], ['hair', 'Hair', HAIRS]]; let PRICE = {};
const rail = { kind: 'outfit', i: 0, x: 0, v: 0, els: [], list: [], drag: false };
const GAP = () => innerWidth < 700 ? 118 : 150, isDye = k => /suit|skin|hair/.test(k), owns = (k, id) => isDye(k) || !PRICE[k + ':' + id] || (ME.owned || []).includes(k + ':' + id);
function openWear() { $('#wear').hidden = false; $('#kinds').innerHTML = KINDS.map(([k, n]) => `<button class="cap sm" data-k="${k}">${n}</button>`).join(''); $('#kinds').querySelectorAll('button').forEach(b => b.onclick = () => { b.blur(); Snd.thud(1.5); fillRail(b.dataset.k); }); fillRail('outfit'); }
function closeWear() { $('#wear').hidden = true; av.setLook(look()); }
function fillRail(k) {
  rail.kind = k; const src = KINDS.find(x => x[0] === k)[2]; rail.list = src.map(x => Array.isArray(x) ? x : [x, '']); $('#kinds').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === k)); const cur = look()[k] || 'none'; rail.i = Math.max(0, rail.list.findIndex(x => x[0] === cur)); rail.x = rail.i + 3; rail.v = 0;
  $('#tags').innerHTML = rail.list.map(([id, n]) => `<div class="tag ${isDye(k) ? 'dye' : ''}" style="--d:${isDye(k) ? id : ''}"><span class="p"><b>${esc(n)}</b><em></em></span></div>`).join(''); rail.els = [...$('#tags').children].map((e, i) => { e.sw = 0; e.sv = 0; return e; }); paintTags(); tryOn();
}
function paintTags() { const k = rail.kind, cur = look()[k] || 'none'; rail.els.forEach((e, i) => { const id = rail.list[i][0], own = owns(k, id); e.classList.toggle('mid', i === rail.i); e.classList.toggle('mine', own && !isDye(k)); e.querySelector('em').textContent = isDye(k) ? '' : id === cur ? 'Wearing' : own ? 'Yours' : PRICE[k + ':' + id] + ' Jokers'; });
  const id = rail.list[rail.i][0], own = owns(k, id), b = id === cur ? '' : own ? 'Wear it' : `Rip the tag for ${PRICE[k + ':' + id]}`, p = $('#pull'); if (p.dataset.t !== b) { p.dataset.t = b; p.innerHTML = b ? `<button>${blocks(b)}</button>` : ''; if (b) p.firstChild.onclick = takeTag; } }
function tryOn() { av.setLook({ ...look(), [rail.kind]: rail.list[rail.i][0] }); if (rail.kind === 'trail' && rail.list[rail.i][0] !== 'none') for (let i = 0; i < 8; i++) setTimeout(() => dropTrail(rail.list[rail.i][0], P.x + (Math.random() - .5) * 2, Math.random() * 2, P.z), i * 70); }
function railTo(i) { i = clamp(i, 0, rail.list.length - 1); if (i === rail.i) return; rail.i = i; Snd.tick(1.2); paintTags(); tryOn(); }
let taking = false; async function takeTag() {
  if (taking || mode !== 'wear') return; const k = rail.kind, id = rail.list[rail.i][0], key = k + ':' + id, e = rail.els[rail.i]; if ((look()[k] || 'none') === id) return; taking = true;
  try { if (!owns(k, id)) { if (ME.jokers < PRICE[key]) throw new Error('not enough Jokers'); const r = await JK.rpc('jk_buy', { item: key }); ME.owned = r.owned; jokers(r.jokers); e.classList.add('rip'); Snd.coin(); Snd.thud(2); coinBurst(P.x, 2.6, P.z, 16); say('Yours', 1200); setTimeout(() => e.classList.remove('rip'), 1300); }
    ME.look = await JK.rpc('jk_wear', { new_look: { ...look(), [k]: id } }); av.setLook(look()); P.face += TAU; Snd.win(); P.emote = 2; P.et = 1.2; paintTags(); reMeta(); } catch (err) { oops(err); } finally { taking = false; }
}
{ const r = $('#rail'); let id = null, x0 = 0, i0 = 0, y0 = 0, moved = 0; r.addEventListener('pointerdown', e => { id = e.pointerId; r.setPointerCapture(id); x0 = e.clientX; y0 = e.clientY; i0 = rail.x; moved = 0; rail.drag = true; }); r.addEventListener('pointermove', e => { if (e.pointerId !== id) return; moved = Math.max(moved, Math.abs(e.clientX - x0)); rail.x = i0 - (e.clientX - x0) / GAP(); railTo(Math.round(clamp(rail.x, 0, rail.list.length - 1))); });
  const end = e => { if (e.pointerId !== id) return; id = null; rail.drag = false; if (moved < 8) { const t = Math.round(rail.x + (e.clientX - innerWidth / 2) / GAP()); if (e.clientY - y0 > 60 || t === rail.i) takeTag(); else railTo(t); } else if (e.clientY - y0 > 90) takeTag(); }; r.addEventListener('pointerup', end); r.addEventListener('pointercancel', e => { id = null; rail.drag = false; }); r.addEventListener('wheel', e => { e.preventDefault(); if (Math.abs(e.deltaY + e.deltaX) > 4 && performance.now() - (rail.wt || 0) > 90) { rail.wt = performance.now(); railTo(rail.i + Math.sign(e.deltaY + e.deltaX)); } }, { passive: false }); }
function railFrame(dt) { if (mode !== 'wear') return; const px = rail.x; if (!rail.drag) rail.x += (rail.i - rail.x) * Math.min(1, dt * 9); const v = (rail.x - px) / Math.max(dt, .001); rail.els.forEach((e, i) => { e.sv += (-e.sw * 70 - e.sv * 5 + v * 26) * dt; e.sw += e.sv * dt; const d = i - rail.x; e.style.transform = `translateX(${(d * GAP()).toFixed(1)}px) rotate(${clamp(e.sw * 2.2, -38, 38).toFixed(2)}deg)`; e.style.zIndex = i === rail.i ? 2 : 1; }); }

/* ================================================= going into a game */
async function enterGame(p) {
  entering = true; setAct(''); $('#hud').hidden = true; Snd.whoosh(); say(p.w.name, 4000); C.free = true; const from = cam.position.clone(), q0 = cam.quaternion.clone(), mid = p.g.localToWorld(new THREE.Vector3(0, 3, 3)), inn = p.g.localToWorld(new THREE.Vector3(0, 3, -.6)), tgt = p.g.localToWorld(new THREE.Vector3(0, 3, -12)), f0 = cam.fov, w = $('#wash'); w.style.background = p.w.id === 'horror' || p.w.id === 'adam' || p.w.id === 'fps' || p.w.id === 'cops' ? '#000' : p.w.c; w.style.opacity = 0; cam.position.copy(mid); cam.lookAt(tgt); const q1 = cam.quaternion.clone(); cam.position.copy(from); cam.quaternion.copy(q0);
  for (let i = 0; i < 8; i++) setTimeout(() => { uF.value[8 + i % 8].set(p.x * .9, p.z * .9, 3); uC.value[8 + i % 8].set(p.w.c); }, i * 70);
  await tween(RM ? 300 : 1150, k => { const a = Math.min(1, k * 1.6), b = clamp((k - .45) / .55, 0, 1); cam.position.lerpVectors(from, mid, a).lerp(inn, b); cam.quaternion.slerpQuaternions(q0, q1, a); cam.fov = f0 + b * b * 50; cam.updateProjectionMatrix(); w.style.opacity = clamp((k - .8) / .18, 0, 1); }, ease.io);
  try { sessionStorage.setItem('jk-from', p.w.id); } catch (e) {} location.href = p.w.href;
}
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

/* ================================================= the custom-game doorway */
function showCustom() {
  if ($('#ask2')) return; Snd.whoosh(); const el = document.createElement('section'); el.id = 'ask2'; const MAIL = 'josh.koppanalil@gmail.com';
  el.innerHTML = `<div class="sheet"><div class="ttl">${blocks('YOUR GAME')}</div><p>Want a game made just for you? A racer with your friends in it, a quiz for your class, a horror game set in your house. Tell Josh what it should be and he might build it.</p>
    <a class="mail" href="mailto:${MAIL}?subject=${encodeURIComponent('Make me a game')}&body=${encodeURIComponent('Hi Josh,\n\nMy JK name is ' + JK.name + '. Here is the game I want:\n\n')}"><span class="env"><i></i><b></b></span><span><small>email</small>${MAIL}</span></a>
    <div class="row"><button class="cap sm" id="cmCopy">Copy address</button><button class="cap sm ink" id="cmX">Walk away</button></div></div>`;
  document.body.append(el); requestAnimationFrame(() => el.classList.add('on'));
  const close = () => { el.classList.remove('on'); setTimeout(() => el.remove(), 450); };
  el.querySelector('#cmX').onclick = close; el.onclick = e => { if (e.target === el) close(); };
  el.querySelector('#cmCopy').onclick = e => { const b = e.currentTarget; (navigator.clipboard ? navigator.clipboard.writeText(MAIL) : Promise.reject()).then(() => { b.textContent = 'Copied'; Snd.tick(1.4); }).catch(() => { b.textContent = MAIL; }); };
  el.querySelector('.mail').onclick = () => { el.querySelector('.env').classList.add('fly'); };
}

/* ================================================= menu + emotes */
$('#tile').innerHTML = JK.TILE.replace('fill="#fff" mask', 'fill="#0b0b0c" mask'); $('#tile').onclick = () => { const f = $('#fan'); f.hidden = !f.hidden; $('#tile').setAttribute('aria-expanded', !f.hidden); };
const paintSnd = () => { $('#snd').textContent = Snd.on ? 'Sound on' : 'Sound off'; }; paintSnd(); $('#snd').onclick = () => { Snd.toggle(); paintSnd(); }; $('#out').onclick = () => JK.signOut();
$('#moves').innerHTML = EMOTES.map(([k, , n], i) => `<button class="cap sm" data-e="${i + 1}">${n}</button>`).slice(0, 8).join(''); $('#moves').querySelectorAll('button').forEach(b => b.onclick = () => { b.blur(); emote(+b.dataset.e); }); $('#movesb').onclick = e => { e.currentTarget.blur(); $('#moves').hidden = !$('#moves').hidden; }; $('#jump').addEventListener('pointerdown', jump);

/* ================================================= start */
async function enterLobby() {
  stage = 'lobby'; document.body.className = 'lobby'; size(); $('meta[name=theme-color]').content = '#f3f2ee'; $('#wash').style.opacity = 1; av = makeAvatar(look(), { name: JK.name, admin: !!ME.admin }); scene.add(av.root); setPet(ME.pet); jokers(ME.jokers, true); caps.al.visible = ME.daily; wheel.al.visible = ME.freeSpin || !!ME.egg;
  let back = null; try { back = sessionStorage.getItem('jk-from'); sessionStorage.removeItem('jk-from'); } catch (e) {} const bp = portals.find(p => p.w.id === back); if (bp) { P.x = bp.x * .8; P.z = bp.z * .8; P.face = -bp.a + Math.PI; C.yaw = P.face; av.root.position.set(P.x, 0, P.z); }
  C.pos.set(P.x + Math.sin(C.yaw) * 26, 24, P.z + Math.cos(C.yaw) * 26); C.look.set(0, 2, 0); tween(900, k => { $('#wash').style.opacity = 1 - k; }); $('#hud').hidden = false; $('#jump').hidden = !TOUCH; $('#tips').innerHTML = TOUCH ? '' : '<b>W</b><b>A</b><b>S</b><b>D</b> walk, drag to look<br><b>Shift</b> run <b>Space</b> jump <b>1</b>–<b>8</b> moves'; setTimeout(() => $('#tips').style.opacity = 0, 14000);
  connect(); fetch(JK.API + '/rest/v1/jk_items?select=id,price', { headers: { apikey: JK.PK } }).then(r => r.json()).then(a => { PRICE = Object.fromEntries(a.map(x => [x.id, x.price])); }).catch(() => {});
  setTimeout(() => say(ME.daily ? `Hey ${JK.name}` : `Welcome back ${JK.name}`, 1700), 700);
  // the lobby counts as a place too, so the admin desk can see who is standing around in here
  const here = () => { if (!document.hidden) JK.rpc('jk_here', { g: 'lobby' }).catch(() => {}); }; here(); setInterval(here, 50000); document.addEventListener('visibilitychange', here);
  addEventListener('pagehide', () => { if (JK.S.at && JK.S.exp > Date.now()) JK.req('/rest/v1/rpc/jk_here', { method: 'POST', body: { g: '' }, tok: JK.S.at, beacon: true }).catch(() => {}); });
  if (ME.admin) makeAdmin({ JK, WORLDS, GKEY, snd: () => Snd.tick(1.2), say });
  pollCounts(); setInterval(() => { if (!document.hidden) pollCounts(); }, 30000);
  makeTalk({ JK, client: () => SB, admin: () => !!ME.admin, snd: () => Snd.tick(1.2), onSay(name, text) { if (name === JK.name) { av.say(text); return; } for (const o of others.values()) if (o.n === name) { o.av.say(text); break; } } });
}
async function buildLobby() { buildFloor(); await sleep(0); for (let i = 0; i < WORLDS.length; i++) { buildPortal(i); await sleep(0); } buildLetters(); buildStatue(); buildWheel(); await sleep(0); buildCaps(); buildStand(); buildCoins(); bits.forEach(b => scene.add(b)); }
let lastT = performance.now(), fAvg = 16, fT = 4;
function frame(now) {
  requestAnimationFrame(frame); const dt = Math.min(.05, (now - lastT) / 1000), t = now / 1000; fAvg = lerp(fAvg, now - lastT, .04); lastT = now;
  if (stage === 'gate') return gateFrame(dt); if (!av) return; uT.value = t;
  walk(dt, t); othersFrame(dt); feet(dt); camera(dt); portalFrame(t, dt); coinFrame(dt); railFrame(dt); ticks.forEach(f => f(t, dt)); bits.forEach(b => { if (b.userData.l > 0) { b.userData.l -= dt; b.position.y += dt * .7; b.scale.setScalar(.34 * Math.min(1, b.userData.l * 1.6)); if (b.userData.l <= 0) b.visible = false; } });
  sun.position.set(P.x + 9, 22, P.z + 12); sun.target.position.set(P.x, 0, P.z); netFrame(now); renderer.render(scene, cam);
  if ((fT -= dt) < 0) { fT = 3; if (fAvg > 24 && !document.hidden) { if (renderer.shadowMap.enabled && slow++ > 0) { renderer.shadowMap.enabled = false; sun.castShadow = false; } else if (PR > .7) { PR = Math.max(.7, PR * .85); size(); } } }
}
if (location.hash === '#dev') window.LB = { P, C, portals, open, spin, crank, scene, cam, leave, railTo, takeTag, fillRail, get mode() { return mode; }, get ME() { return ME; } };
let lobbyReady;
(async () => {
  try { await Promise.race([document.fonts.load('40px Tanker'), sleep(1800)]); } catch (e) {}
  buildGate(); size(); requestAnimationFrame(frame); gf.hidden = false; lobbyReady = buildLobby(); lobbyReady.catch(e => console.error(e));
  if (JK.id) login(); else { ask('What do we call you?'); setStep('name'); }
})();
