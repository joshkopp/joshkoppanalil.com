// Circuits: spline centerline → samples, racing line, speed profile, DRS zones, and all the trackside scenery.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TEAMS } from './car.js';
import { CIRCUITS } from './circuits.js';
import { P, vCorner, maxBrake, maxAccel } from './physics.js';

export const TRACKS = CIRCUITS;
export const TIMES = {
  day: { sky: ['#2f6fcf', '#9cc4ee', '#dde9f3'], fog: '#bcd2e6', sun: '#fff4e2', sunI: 3, hemi: ['#d6e8ff', '#5d6b45', 1.1], dir: [-.4, .75, -.5], exp: 1, lamps: 0, grass: '#4f7d36' },
  sunset: { sky: ['#2b3a78', '#e57b5a', '#ffc27a'], fog: '#e7a982', sun: '#ffb56b', sunI: 2.6, hemi: ['#ffc79a', '#4d4636', .75], dir: [-.85, .28, -.35], exp: 1.05, lamps: .4, grass: '#8a7a45' },
  night: { sky: ['#02040b', '#08142c', '#1b2d52'], fog: '#0e1830', sun: '#a8bdf0', sunI: .7, hemi: ['#5470b0', '#141414', .55], dir: [.3, .8, .4], exp: 1.15, lamps: 1, grass: '#2f4a2a' },
};
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function lumHex(h) { const c = new THREE.Color(h); return .3 * c.r + .59 * c.g + .11 * c.b; }
function canvasTex(w, h, draw, rep, aniso = 8) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...rep); } return t; }

export function skyMesh(T, isNight) {
  return new THREE.Mesh(new THREE.SphereGeometry(5000, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { a: { value: new THREE.Color(T.sky[0]) }, b: { value: new THREE.Color(T.sky[1]) }, c: { value: new THREE.Color(T.sky[2]) }, sun: { value: new THREE.Vector3(...T.dir).normalize() }, night: { value: isNight ? 1 : 0 } },
      vertexShader: 'varying vec3 vP; void main(){ vP=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `uniform vec3 a,b,c,sun; uniform float night; varying vec3 vP; float h(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,45.164)))*43758.5453);}
        void main(){ float y=max(vP.y,0.); vec3 col=mix(c,b,smoothstep(0.,.25,y)); col=mix(col,a,smoothstep(.2,.9,y)); float s=max(dot(vP,sun),0.); col+=vec3(1.,.85,.6)*(pow(s,700.)*3.+pow(s,10.)*.3)*(1.-night*.8);
          if(night>.5){ vec3 q=floor(vP*400.); col+=vec3(step(.997,h(q)))*smoothstep(.05,.3,y); } gl_FragColor=vec4(col,1.); }` }));
}
export class Track {
  constructor(id) {
    const D = TRACKS[id]; this.id = id; this.def = D; this.W = D.width;
    const curve = new THREE.CatmullRomCurve3(D.pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal', .5);
    const L = curve.getLength(), N = Math.round(L / 2); this.L = L; this.N = N; this.ds = L / N;
    const X = new Float32Array(N), Z = new Float32Array(N), TX = new Float32Array(N), TZ = new Float32Array(N);
    const pts = curve.getSpacedPoints(N); for (let i = 0; i < N; i++) { X[i] = pts[i].x; Z[i] = pts[i].z; }
    // the traced outlines have sharp corners at their vertices; round them off a touch so apexes are real radii
    for (let pass = 0; pass < 6; pass++) { const x0 = X.slice(), z0 = Z.slice(); for (let i = 0; i < N; i++) { const a = (i - 1 + N) % N, b = (i + 1) % N; X[i] = (x0[a] + 2 * x0[i] + x0[b]) / 4; Z[i] = (z0[a] + 2 * z0[i] + z0[b]) / 4; } }
    for (let i = 0; i < N; i++) { const a = (i - 1 + N) % N, b = (i + 1) % N; let tx = X[b] - X[a], tz = Z[b] - Z[a]; const l = Math.hypot(tx, tz); TX[i] = tx / l; TZ[i] = tz / l; }
    const K = new Float32Array(N); for (let i = 0; i < N; i++) { const a = (i - 4 + N) % N, b = (i + 4) % N; const cross = TX[a] * TZ[b] - TZ[a] * TX[b], dot = TX[a] * TX[b] + TZ[a] * TZ[b]; K[i] = Math.atan2(cross, dot) / (8 * this.ds); }
    Object.assign(this, { X, Z, TX, TZ, K }); // normal (left) = (TZ, -TX)
    this.elevation(); this.zones(); this.racingLine(); this.speedProfile(); this.straight();
  }
  nx(i) { return this.TZ[i]; } nz(i) { return -this.TX[i]; }
  idx(s) { const N = this.N; return ((Math.floor(s / this.ds) % N) + N) % N; }
  pos(s, lat, out) { const N = this.N, f = s / this.ds, i0 = ((Math.floor(f) % N) + N) % N, i1 = (i0 + 1) % N, t = f - Math.floor(f);
    const x = this.X[i0] + (this.X[i1] - this.X[i0]) * t, z = this.Z[i0] + (this.Z[i1] - this.Z[i0]) * t, tx = this.TX[i0] + (this.TX[i1] - this.TX[i0]) * t, tz = this.TZ[i0] + (this.TZ[i1] - this.TZ[i0]) * t, l = Math.hypot(tx, tz);
    out.x = x + (tz / l) * lat; out.z = z + (-tx / l) * lat; out.tx = tx / l; out.tz = tz / l; out.y = this.Y[i0] + (this.Y[i1] - this.Y[i0]) * t; return out; }
  /* Suzuka goes over itself: find where the circuit crosses and lift the later pass onto a bridge */
  elevation() {
    const N = this.N, Y = this.Y = new Float32Array(N), far = Math.round(300 / this.ds); this.cross = [];
    for (let i = 0; i < N; i += 2) for (let j = i + far; j < N - (i < far ? far - i : 0); j += 2) {
      const ax = this.X[i], az = this.Z[i], bx = this.X[(i + 2) % N], bz = this.Z[(i + 2) % N], cx = this.X[j], cz = this.Z[j], dx = this.X[(j + 2) % N], dz = this.Z[(j + 2) % N];
      const o = (px, pz, qx, qz, rx, rz) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
      if (o(ax, az, bx, bz, cx, cz) * o(ax, az, bx, bz, dx, dz) < 0 && o(cx, cz, dx, dz, ax, az) * o(cx, cz, dx, dz, bx, bz) < 0) this.cross.push([i, j]); }
    const half = Math.round(240 / this.ds), H = 8.5;
    for (const [, j] of this.cross) for (let k = -half; k <= half; k++) { const t = k / half, v = H * Math.cos(t * Math.PI / 2) ** 2; const q = (j + k + N) % N; Y[q] = Math.max(Y[q], v); }
  }
  /* the main straight either side of the line: where the pits, garages and grandstands go */
  straight() {
    const N = this.N, lim = .0032; let b = 0, f = 0;
    while (b < Math.round(900 / this.ds) && Math.abs(this.K[(N - b) % N]) < lim) b++;
    while (f < Math.round(700 / this.ds) && Math.abs(this.K[f % N]) < lim) f++;
    this.sA = -b * this.ds; this.sB = f * this.ds;
  }
  onStraight(s, pad = 0) { s = ((s % this.L) + this.L) % this.L; if (s > this.L / 2) s -= this.L; return s > this.sA + pad && s < this.sB - pad; }
  locate(x, z, hint = -1) {
    const N = this.N; let best = 0, bd = 1e18;
    if (hint < 0) { for (let i = 0; i < N; i += 3) { const d = (x - this.X[i]) ** 2 + (z - this.Z[i]) ** 2; if (d < bd) { bd = d; best = i; } } hint = best; }
    for (let k = -40; k <= 40; k++) { const i = (hint + k + N) % N, d = (x - this.X[i]) ** 2 + (z - this.Z[i]) ** 2; if (d < bd) { bd = d; best = i; } }
    const dx = x - this.X[best], dz = z - this.Z[best], along = dx * this.TX[best] + dz * this.TZ[best], lat = dx * this.nx(best) + dz * this.nz(best);
    return { i: best, s: ((best * this.ds + along) % this.L + this.L) % this.L, lat };
  }
  racingLine() {
    const N = this.N, lim = this.W / 2 - 1.6, o = new Float32Array(N), px = new Float32Array(N), pz = new Float32Array(N);
    for (let it = 0; it < 260; it++) {
      for (let i = 0; i < N; i++) { px[i] = this.X[i] + this.nx(i) * o[i]; pz[i] = this.Z[i] + this.nz(i) * o[i]; }
      const k = it < 120 ? 14 : 6;
      for (let i = 0; i < N; i++) { const a = (i - k + N) % N, b = (i + k) % N, mx = (px[a] + px[b]) / 2, mz = (pz[a] + pz[b]) / 2; const want = (mx - this.X[i]) * this.nx(i) + (mz - this.Z[i]) * this.nz(i); o[i] = Math.max(-lim, Math.min(lim, o[i] + (want - o[i]) * .5)); }
    }
    this.RL = o;
  }
  speedProfile() {
    const N = this.N, v = new Float32Array(N), ds = this.ds, rx = i => this.X[i] + this.nx(i) * this.RL[i], rz = i => this.Z[i] + this.nz(i) * this.RL[i], mu = P.mu * .97;
    for (let i = 0; i < N; i++) { const a = (i - 12 + N) % N, b = (i + 12) % N, ax = rx(a), az = rz(a), bx = rx(i), bz = rz(i), cx = rx(b), cz = rz(b);
      const A = Math.hypot(bx - ax, bz - az), B = Math.hypot(cx - bx, cz - bz), C = Math.hypot(cx - ax, cz - az), area = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) / 2;
      const R = area < 1e-3 ? 1e5 : (A * B * C) / (4 * area); v[i] = Math.min(98, vCorner(R, mu)); }
    // brake into every corner as late as the tyres allow, and accelerate out as hard as the engine and rear tyres allow
    for (let pass = 0; pass < 2; pass++) for (let k = 0; k < N; k++) { const i = (N - 1 - k), j = (i + 1) % N; v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * maxBrake(v[j], mu) * .92 * ds)); }
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < N; i++) { const j = (i + 1) % N; v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * Math.max(.3, maxAccel(v[i], mu)) * ds)); }
    this.VP = v; let t = 0; for (let i = 0; i < N; i++) t += ds / v[i]; this.ideal = t;
  }
  zones() {
    const N = this.N, K = this.K; this.kerb = new Uint8Array(N); this.runoff = new Float32Array(N); this.drs = new Uint8Array(N);
    for (let i = 0; i < N; i++) { const k = Math.abs(K[i]); if (k > .0055) for (let j = -14; j <= 14; j++) this.kerb[(i + j + N) % N] = 1; }
    this.clear = new Float32Array(N); const kind = this.def.kind; for (let i = 0; i < N; i++) { let m = 0; for (let j = -40; j <= 40; j += 4) m = Math.max(m, Math.abs(K[(i + j + N) % N])); const c = ss(.003, .014, m);
      this.runoff[i] = kind === 'street' ? 2.2 + c * 3.5 : kind === 'semi' ? 4 + c * 9 : 9 + c * 16; }
    // where another part of the circuit runs close by, pull the walls in so the two never overlap
    const cell = 40, grid = new Map(), key = (x, z) => Math.floor(x / cell) + ',' + Math.floor(z / cell); for (let i = 0; i < N; i += 2) { const k = key(this.X[i], this.Z[i]); (grid.get(k) || grid.set(k, []).get(k)).push(i); }
    const far = 160 / this.ds, Wd = this.W;
    for (let i = 0; i < N; i++) { const gx = Math.floor(this.X[i] / cell), gz = Math.floor(this.Z[i] / cell); let d = 1e9;
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (const j of grid.get((gx + a) + ',' + (gz + b)) || []) { const dd = Math.min(Math.abs(i - j), N - Math.abs(i - j)); if (dd < far || Math.abs(this.Y[i] - this.Y[j]) > 3) continue; d = Math.min(d, Math.hypot(this.X[i] - this.X[j], this.Z[i] - this.Z[j])); }
      this.clear[i] = d; if (d < 1e9) this.runoff[i] = Math.max(1.2, Math.min(this.runoff[i], d / 2 - Wd / 2 - 1.5)); }
    let start = -1, run = 0; const seg = [];
    for (let k = 0; k < N * 2; k++) { const i = k % N; if (Math.abs(K[i]) < .0022) { if (start < 0) start = k; run++; } else { if (run * this.ds > 380) seg.push([start, k]); start = -1; run = 0; } if (k > N && start < 0) break; }
    seg.forEach(([a, b]) => { for (let k = a + 25; k < b - 45; k++) this.drs[k % N] = 1; });
  }
  wall(i) { return this.W / 2 + this.runoff[i]; }

  /* ---------------------------------------------------------------- meshes */
  build(renderer) {
    const T = TIMES[this.def.time], g = new THREE.Group(), N = this.N, W = this.W, R = rng(this.id.length * 99 + 7);
    const ribbon = (inner, outer, y, mat, vScale = 10, uvAcross = 1, every = 1, cond) => {
      const pos = [], uv = [], idx = []; let vi = 0, open = false, vlen = 0;
      for (let k = 0; k <= N; k += every) { const i = k % N, ok = !cond || cond(i);
        if (!ok) { open = false; continue; }
        const a = typeof inner === 'function' ? inner(i) : inner, b = typeof outer === 'function' ? outer(i) : outer;
        const yy = y + this.Y[i]; pos.push(this.X[i] + this.nx(i) * a, yy, this.Z[i] + this.nz(i) * a, this.X[i] + this.nx(i) * b, yy, this.Z[i] + this.nz(i) * b); vlen = k * this.ds / vScale; uv.push(0, vlen, uvAcross, vlen);
        if (open) idx.push(vi - 2, vi, vi - 1, vi - 1, vi, vi + 1); vi += 2; open = true; }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; g.add(m); return m;
    };
    // ground, sized to the circuit
    let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9; for (let i = 0; i < N; i++) { bx0 = Math.min(bx0, this.X[i]); bx1 = Math.max(bx1, this.X[i]); bz0 = Math.min(bz0, this.Z[i]); bz1 = Math.max(bz1, this.Z[i]); }
    const cx = (bx0 + bx1) / 2, cz = (bz0 + bz1) / 2, ext = Math.max(bx1 - bx0, bz1 - bz0), street = this.def.kind === 'street';
    const grassT = canvasTex(256, 256, (c, w, h) => { c.fillStyle = T.grass; c.fillRect(0, 0, w, h); for (let k = 0; k < 3000; k++) { c.fillStyle = `rgba(${R() < .5 ? '255,255,220' : '0,20,0'},${.04 + R() * .05})`; c.fillRect(R() * w, R() * h, 2, 2 + R() * 3); } for (let k = 0; k < 6; k++) { c.fillStyle = 'rgba(0,0,0,.05)'; c.fillRect(0, k * 42, w, 21); } }, [(ext + 7000) / 20, (ext + 7000) / 20]);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(ext + 7000, ext + 7000), new THREE.MeshStandardMaterial({ map: grassT, roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.position.set(cx, -.15, cz); ground.receiveShadow = true; g.add(ground);
    // asphalt with a darker rubbered racing line
    const asphaltT = canvasTex(512, 512, (c, w, h) => { c.fillStyle = '#3b3d42'; c.fillRect(0, 0, w, h); for (let k = 0; k < 26000; k++) { const v = R(); c.fillStyle = v < .5 ? `rgba(255,255,255,${.03 + R() * .05})` : `rgba(0,0,0,${.06 + R() * .1})`; c.fillRect(R() * w, R() * h, 1 + R() * 2, 1 + R() * 2); } }, [3, 1]);
    asphaltT.repeat.set(2, 1);
    const across = 10, pos = [], uv = [], col = [], idx = [];
    for (let k = 0; k <= N; k++) { const i = k % N; for (let a = 0; a <= across; a++) { const lat = -W / 2 + W * a / across, x = this.X[i] + this.nx(i) * lat, z = this.Z[i] + this.nz(i) * lat; pos.push(x, .02 + this.Y[i], z); uv.push(a / across * 2, k * this.ds / 12);
      const d = Math.abs(lat - this.RL[i]), rub = Math.max(0, 1 - d / 2.4) * .35, c = 1 - rub; col.push(c, c, c); }
      if (k < N) for (let a = 0; a < across; a++) { const p = k * (across + 1) + a, q = p + across + 1; idx.push(p, q, p + 1, q, q + 1, p + 1); } }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); rg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); rg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); rg.setIndex(idx); rg.computeVertexNormals();
    const road = g.userData.road = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ map: asphaltT, vertexColors: true, roughness: .82, metalness: 0 })); road.receiveShadow = true; g.add(road);
    const white = new THREE.MeshStandardMaterial({ color: '#cfd0cc', roughness: .85 });
    ribbon(W / 2 - .45, W / 2 - .2, .05, white); ribbon(-W / 2 + .2, -W / 2 + .45, .05, white);
    // kerbs
    const kerbT = canvasTex(64, 256, (c, w, h) => { for (let k = 0; k < 8; k++) { c.fillStyle = k % 2 ? '#f4f4f0' : '#d4141f'; c.fillRect(0, k * 32, w, 32); } c.fillStyle = 'rgba(0,0,0,.15)'; c.fillRect(0, 0, 6, h); }, [1, 1]);
    const kerbM = new THREE.MeshStandardMaterial({ map: kerbT, roughness: .55 });
    ribbon(W / 2 - .2, W / 2 + 1.5, .075, kerbM, 8, 1, 1, i => this.kerb[i]); ribbon(-W / 2 - 1.5, -W / 2 + .2, .075, kerbM, 8, 1, 1, i => this.kerb[i]);
    // run-off: gravel traps at corners, painted asphalt elsewhere
    const gravT = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#c9b48a'; c.fillRect(0, 0, w, h); for (let k = 0; k < 9000; k++) { c.fillStyle = `rgba(${R() < .5 ? '255,250,230' : '90,70,40'},${.15 + R() * .2})`; c.fillRect(R() * w, R() * h, 2, 2); } }, [1, 1]);
    const gravM = new THREE.MeshStandardMaterial({ map: gravT, roughness: 1 }), runM = new THREE.MeshStandardMaterial({ color: '#4f6f8f', roughness: .85 });
    ribbon(W / 2 + 1.5, i => this.wall(i) - .5, .012, gravM, 10, 2, 1, i => this.runoff[i] > 13); ribbon(i => -this.wall(i) + .5, -W / 2 - 1.5, .012, gravM, 10, 2, 1, i => this.runoff[i] > 13);
    ribbon(W / 2 + 1.5, W / 2 + 4, .015, runM, 10, 1, 1, i => this.runoff[i] <= 13); ribbon(-W / 2 - 4, -W / 2 - 1.5, .015, runM, 10, 1, 1, i => this.runoff[i] <= 13);
    // barriers with sponsor boards
    const ads = ['JK RACING', 'KOPPA ENERGY', 'NOVA TYRES', 'APEX OIL', 'LIME TELECOM', 'ORBIT WATCHES', 'VELOCITY', 'SUMMIT AIR'];
    const adT = canvasTex(1024, 64, (c, w, h) => { ads.forEach((a, k) => { const x = k * w / ads.length; c.fillStyle = ['#111', '#b8f36b', '#14378a', '#d4141f', '#f4f4f0', '#ff8000', '#202020', '#00a0de'][k]; c.fillRect(x, 0, w / ads.length, h); c.fillStyle = ['#b8f36b', '#111', '#fff', '#fff', '#111', '#fff', '#ffd21f', '#fff'][k]; c.font = '900 30px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(a, x + w / ads.length / 2, h / 2 + 2); }); }, [1, 1]);
    adT.wrapS = THREE.RepeatWrapping;
    const wallM = new THREE.MeshStandardMaterial({ map: adT, roughness: .6, side: THREE.DoubleSide });
    const wallGeo = side => { const p = [], u = [], ix = []; let vi = 0; for (let k = 0; k <= N; k++) { const i = k % N, d = side * this.wall(i), x = this.X[i] + this.nx(i) * d, z = this.Z[i] + this.nz(i) * d, y = this.Y[i]; p.push(x, y, z, x, y + 1.25, z); const v = side * k * this.ds / 64; u.push(v, 0, v, 1); if (k) ix.push(vi - 2, vi, vi - 1, vi - 1, vi, vi + 1); vi += 2; }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); geo.setIndex(ix); geo.computeVertexNormals(); return geo; };
    [1, -1].forEach(s => { const m = new THREE.Mesh(wallGeo(s), wallM); m.castShadow = m.receiveShadow = true; g.add(m); });
    // tyre stacks on the outside of big corners
    const tyreG = [], tg = new THREE.TorusGeometry(.38, .2, 6, 10).rotateX(Math.PI / 2);
    for (let i = 0; i < N; i += 3) { if (this.runoff[i] < 18) continue; const side = this.K[i] > 0 ? 1 : -1, d = side * (this.wall(i) - .45); for (let h = 0; h < 3; h++) tyreG.push(tg.clone().translate(this.X[i] + this.nx(i) * d, .2 + h * .38 + this.Y[i], this.Z[i] + this.nz(i) * d)); }
    if (tyreG.length) { const t = new THREE.Mesh(mergeGeometries(tyreG), new THREE.MeshStandardMaterial({ color: '#1b1c1e', roughness: .9 })); t.castShadow = true; g.add(t); }
    // start/finish line + grid boxes
    const sf = canvasTex(256, 32, (c, w, h) => { for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) { c.fillStyle = (x + y) % 2 ? '#111' : '#f2f2f2'; c.fillRect(x * 8, y * 8, 8, 8); } });
    const sfm = new THREE.Mesh(new THREE.PlaneGeometry(W, 2), new THREE.MeshStandardMaterial({ map: sf, roughness: .7 })); sfm.rotation.x = -Math.PI / 2; sfm.rotation.z = Math.atan2(-this.TZ[0], this.TX[0]) + Math.PI / 2; sfm.position.set(this.X[0], .06, this.Z[0]); g.add(sfm);
    const grid = []; for (let k = 0; k < 10; k++) { const s = this.L - 12 - k * 9, lat = k % 2 ? -3 : 3, o = this.pos(s, lat, {}); const b = new THREE.PlaneGeometry(2.4, .25).rotateX(-Math.PI / 2).rotateY(Math.atan2(-o.tz, o.tx) + Math.PI / 2); b.translate(o.x + o.tx * 2.5, .06, o.z + o.tz * 2.5); grid.push(b); }
    g.add(new THREE.Mesh(mergeGeometries(grid), white));
    // gantry with start lights
    const o0 = this.pos(6, 0, {}), ang = Math.atan2(o0.tx, o0.tz), gant = new THREE.Group(); gant.position.set(o0.x, 0, o0.z); gant.rotation.y = ang;
    const steel = new THREE.MeshStandardMaterial({ color: '#2a2d33', roughness: .4, metalness: .7 });
    [-1, 1].forEach(s => { const p = new THREE.Mesh(new THREE.BoxGeometry(.6, 8, .6), steel); p.position.set(s * (W / 2 + 2), 4, 0); p.castShadow = true; gant.add(p); });
    const beam = new THREE.Mesh(new THREE.BoxGeometry(W + 5, 1.6, .8), steel); beam.position.y = 7.4; gant.add(beam);
    const lights = []; for (let k = 0; k < 5; k++) { const box = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, .3), new THREE.MeshStandardMaterial({ color: '#111' })); box.position.set((k - 2) * 1.5, 7.4, -.5); gant.add(box);
      const lm = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff1a1a', emissiveIntensity: 0 }); [-.25, .25].forEach(y => { const l = new THREE.Mesh(new THREE.CircleGeometry(.22, 16), lm); l.position.set((k - 2) * 1.5, 7.4 + y, -.66); l.rotation.y = Math.PI; gant.add(l); }); lights.push(lm); }
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(W + 4, 1.5), new THREE.MeshStandardMaterial({ map: canvasTex(512, 48, (c, w, h) => { c.fillStyle = '#b8f36b'; c.fillRect(0, 0, w, h); c.fillStyle = '#0c0d0c'; c.font = '900 34px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('JK GRAND PRIX', w / 2, h / 2 + 2); }), side: THREE.DoubleSide }));
    banner.position.set(0, 9.2, 0); gant.add(banner); g.add(gant); this.lights = lights;
    // pit building + grandstands along the main straight
    const crowdT = canvasTex(512, 128, (c, w, h) => { c.fillStyle = '#2a2c30'; c.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) { c.fillStyle = 'rgba(255,255,255,.06)'; c.fillRect(0, y, w, 1); for (let x = 0; x < w; x += 5) { c.fillStyle = `hsl(${R() * 360},${50 + R() * 40}%,${40 + R() * 40}%)`; c.fillRect(x + R() * 2, y + 2 + R() * 2, 3, 4); } } }, [6, 1]);
    const standM = new THREE.MeshStandardMaterial({ map: crowdT, roughness: .9 }), roofM = new THREE.MeshStandardMaterial({ color: '#d8dade', roughness: .5, metalness: .4 });
    const stand = (s0, s1, side, dist) => { const a = this.pos(s0, side * dist, {}), b = this.pos(s1, side * dist, {}), len = Math.hypot(b.x - a.x, b.z - a.z), mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, rot = Math.atan2(b.x - a.x, b.z - a.z);
      const grp = new THREE.Group(); grp.position.set(mx, 0, mz); grp.rotation.y = rot;
      for (let r = 0; r < 6; r++) { const step = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1, len), standM); step.position.set(side * (r * 2.2), r * 1.1 + .5, 0); step.castShadow = step.receiveShadow = true; grp.add(step); }
      const roof = new THREE.Mesh(new THREE.BoxGeometry(15, .4, len + 2), roofM); roof.position.set(side * 5.5, 10, 0); roof.rotation.z = side * .08; roof.castShadow = true; grp.add(roof);
      for (let k = -1; k <= 1; k++) { const col = new THREE.Mesh(new THREE.CylinderGeometry(.25, .25, 10, 8), roofM); col.position.set(side * 12, 5, k * len * .4); grp.add(col); }
      g.add(grp); };
    // the main straight: grandstands opposite the pits, only where nothing else of the circuit is in the way
    const sA = this.sA, sB = this.sB, roomy = (s0, s1, need) => { for (let s = s0; s <= s1; s += 10) if (this.clear[this.idx(s)] < need) return false; return true; };
    if (sB - sA > 360 && roomy(sA + 30, sA + 280, W / 2 + 30)) stand(sA + 30, sA + 280, -1, W / 2 + 13);
    if (sB - sA > 700 && roomy(sA + 330, Math.min(sB - 30, sA + 600), W / 2 + 30)) stand(sA + 330, Math.min(sB - 30, sA + 600), -1, W / 2 + 13);
    const pitOk = sB - sA > 300 && roomy(sA + 40, sB - 20, W / 2 + 40), p0 = sA + 40, p1 = Math.min(sB - 20, sA + 620);
    const pitM = new THREE.MeshStandardMaterial({ color: '#e8e9ec', roughness: .5, metalness: .2 }), pa = this.pos(p0, W / 2 + 26, {}), pb = this.pos(p1, W / 2 + 26, {});
    if (pitOk) { const pit = new THREE.Mesh(new THREE.BoxGeometry(14, 9, Math.hypot(pb.x - pa.x, pb.z - pa.z)), pitM); pit.position.set((pa.x + pb.x) / 2, 4.5, (pa.z + pb.z) / 2); pit.rotation.y = Math.atan2(pb.x - pa.x, pb.z - pa.z); pit.castShadow = pit.receiveShadow = true; g.add(pit);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(14.2, 2.2, pit.geometry.parameters.depth + .2), new THREE.MeshStandardMaterial({ color: '#203040', roughness: .1, metalness: .8, emissive: T.lamps ? '#4a6a90' : '#000', emissiveIntensity: .6 })); glass.position.copy(pit.position).setY(7); glass.rotation.copy(pit.rotation); g.add(glass); }
    /* ---- F1 dressing: debris fences, pit lane + garages, brake boards, DRS boards, sponsor bridge, corner stands */
    const extraKeep = [], face = (o, back) => Math.atan2(back ? -o.tx : o.tx, back ? -o.tz : o.tz);
    const fenceT = canvasTex(64, 64, (c, w, h) => { c.clearRect(0, 0, w, h); c.strokeStyle = 'rgba(205,210,215,1)'; c.lineWidth = 2.2; c.beginPath(); c.moveTo(0, 0); c.lineTo(w, h); c.moveTo(w, 0); c.lineTo(0, h); c.stroke(); }, [1, 1]);
    const fenceM = new THREE.MeshStandardMaterial({ map: fenceT, alphaTest: .4, side: THREE.DoubleSide, roughness: .5, metalness: .6 });
    const fenceGeo = side => { const p = [], u = [], ix = []; let vi = 0; for (let k = 0; k <= N; k++) { const i = k % N, d = side * (this.wall(i) + .05), x = this.X[i] + this.nx(i) * d, z = this.Z[i] + this.nz(i) * d, y = this.Y[i]; p.push(x, y + 1.25, z, x, y + 4.6, z); const v = k * this.ds / .9; u.push(v, 0, v, 3.6); if (k) ix.push(vi - 2, vi, vi - 1, vi - 1, vi, vi + 1); vi += 2; }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); geo.setIndex(ix); geo.computeVertexNormals(); return geo; };
    [1, -1].forEach(sd => g.add(new THREE.Mesh(fenceGeo(sd), fenceM)));
    const posts = []; for (let i = 0; i < N; i += 4) [1, -1].forEach(sd => { const d = sd * (this.wall(i) + .12); posts.push(new THREE.BoxGeometry(.1, 4.7, .1).translate(this.X[i] + this.nx(i) * d, 2.35 + this.Y[i], this.Z[i] + this.nz(i) * d)); });
    const steelM = new THREE.MeshStandardMaterial({ color: '#7d8288', roughness: .45, metalness: .8 }); g.add(new THREE.Mesh(mergeGeometries(posts), steelM));
    // pit lane, pit wall stands and team garages along the main straight
    const pitLaneM = new THREE.MeshStandardMaterial({ color: '#33353a', roughness: .85 });
    ribbon(W / 2 + 9.4, W / 2 + 18.9, .03, pitLaneM, 10, 1, 1, i => pitOk && this.onStraight(i * this.ds, 40) && this.runoff[i] < 10.5);
    ribbon(W / 2 + 13.9, W / 2 + 14.1, .045, white, 10, 1, 1, i => pitOk && this.onStraight(i * this.ds, 40) && this.runoff[i] < 10.5);
    const garT = canvasTex(256, 128, (c, w, h) => { const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#2a2d33'); gr.addColorStop(1, '#14161a'); c.fillStyle = gr; c.fillRect(0, 0, w, h);
      c.fillStyle = '#e9eef5'; for (let k = 0; k < 6; k++) c.fillRect(14 + k * 40, 8, 26, 4); c.fillStyle = '#3a3e46'; for (let k = 0; k < 5; k++) c.fillRect(10 + k * 50, 40, 36, 60); c.fillStyle = '#5c616b'; c.fillRect(0, 108, w, 20); });
    const garM = new THREE.MeshStandardMaterial({ map: garT, emissiveMap: garT, emissive: '#ffffff', emissiveIntensity: .55, roughness: .8 });
    const gap = Math.min(22, (p1 - p0 - 40) / TEAMS.length); if (pitOk) TEAMS.forEach((t, k) => { const s0 = p0 + 30 + k * gap, o = this.pos(s0, W / 2 + 18.95, {}), rot = Math.atan2(-o.tz, o.tx) + 0, ry = Math.atan2(-this.TZ[this.idx(s0)], this.TX[this.idx(s0)]);
      const yaw = Math.atan2(-this.nx(this.idx(s0)), -this.nz(this.idx(s0)));
      const op = new THREE.Mesh(new THREE.PlaneGeometry(18, 5.6), garM); op.position.set(o.x, 2.8, o.z); op.rotation.y = yaw; g.add(op);
      const hT = canvasTex(512, 64, (c, w, h) => { c.fillStyle = t.paint; c.fillRect(0, 0, w, h); c.fillStyle = t.accent; c.fillRect(0, h - 8, w, 8); c.font = '900 italic 34px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = lumHex(t.paint) > .5 ? '#111' : '#fff'; c.fillText(t.name.toUpperCase(), w / 2, h / 2 - 2); });
      const hd = new THREE.Mesh(new THREE.PlaneGeometry(18, 1.6), new THREE.MeshStandardMaterial({ map: hT, roughness: .5, emissiveMap: hT, emissive: '#fff', emissiveIntensity: T.lamps ? .5 : .1 })); hd.position.set(o.x, 6.6, o.z); hd.rotation.y = yaw; g.add(hd);
      const wsp = this.pos(s0, W / 2 + this.wall(this.idx(s0)) - W / 2 + 1.3, {}), st = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.6, 1.8), new THREE.MeshStandardMaterial({ color: t.paint, roughness: .4, metalness: .3 })); st.position.set(wsp.x, 1.3, wsp.z); st.rotation.y = Math.atan2(wsp.tx, wsp.tz) + Math.PI / 2; st.castShadow = true; g.add(st); });
    // brake marker boards before every big stop, DRS boards at each zone
    const boardTex = txt => canvasTex(128, 104, (c, w, h) => { c.fillStyle = '#f4f4f2'; c.fillRect(0, 0, w, h); c.strokeStyle = '#111'; c.lineWidth = 6; c.strokeRect(3, 3, w - 6, h - 6); c.fillStyle = '#111'; c.font = '900 56px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(txt, w / 2, h / 2 + 3); });
    const bGeo = { 150: [], 100: [], 50: [] }, bPosts = [], apexes = []; let lastApex = -1e9;
    for (let i = 0; i < N; i++) { const v = this.VP[i]; if (!(v < this.VP[(i - 1 + N) % N] && v <= this.VP[(i + 1) % N])) continue;
      let mx = 0; for (let k = 1; k < 220; k++) mx = Math.max(mx, this.VP[(i - k + N) % N]); if (mx - v < 16) continue;
      const sA = i * this.ds; if (sA - lastApex < 140) continue; lastApex = sA; apexes.push([sA, mx - v, this.K[i] > 0 ? 1 : -1]);
      const side = this.K[i] > 0 ? 1 : -1;
      [150, 100, 50].forEach(d => { const o = this.pos(sA - 35 - d, side * (W / 2 + 3.2), {}), a = face(o, true); bGeo[d].push(new THREE.PlaneGeometry(1.15, .95).rotateY(a).translate(o.x, 1.5 + o.y, o.z)); bPosts.push(new THREE.BoxGeometry(.08, 1.1, .08).translate(o.x - o.tx * .05, .55 + o.y, o.z - o.tz * .05)); }); }
    Object.entries(bGeo).forEach(([d, arr]) => { if (arr.length) g.add(new THREE.Mesh(mergeGeometries(arr), new THREE.MeshStandardMaterial({ map: boardTex(d), roughness: .6 }))); });
    const drsB = []; for (let i = 0; i < N; i++) if (this.drs[i] && !this.drs[(i - 1 + N) % N]) { const o = this.pos(i * this.ds - 4, -(W / 2 + 3.4), {}); drsB.push(new THREE.PlaneGeometry(2.4, 1).rotateY(face(o, true)).translate(o.x, 2.1 + o.y, o.z)); bPosts.push(new THREE.BoxGeometry(.1, 1.7, .1).translate(o.x, .85 + o.y, o.z));
      const l = this.pos(i * this.ds, 0, {}); g.add(Object.assign(new THREE.Mesh(new THREE.PlaneGeometry(W, .3).rotateX(-Math.PI / 2).rotateY(Math.atan2(l.tx, l.tz) + Math.PI / 2).translate(l.x, .05 + l.y, l.z), white))); }
    if (drsB.length) g.add(new THREE.Mesh(mergeGeometries(drsB), new THREE.MeshStandardMaterial({ map: canvasTex(256, 104, (c, w, h) => { c.fillStyle = '#0c0d0c'; c.fillRect(0, 0, w, h); c.fillStyle = '#2ee66b'; c.font = '900 italic 64px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('DRS', w / 2, h / 2 + 3); c.fillRect(0, h - 10, w, 10); }), emissive: '#2ee66b', emissiveIntensity: T.lamps ? .25 : 0, roughness: .5 })));
    if (bPosts.length) g.add(new THREE.Mesh(mergeGeometries(bPosts), steelM));
    // sponsor bridge over the run to the line
    { const sB = this.L - 135, i = this.idx(sB), dl = this.wall(i) + 2, dr = this.wall(i) + 2, o = this.pos(sB, (dl - dr) / 2, {}), br = new THREE.Group(); br.position.set(o.x, 0, o.z); br.rotation.y = Math.atan2(o.tx, o.tz);
      const bT = canvasTex(1024, 128, (c, w, h) => { c.fillStyle = '#0d2b1e'; c.fillRect(0, 0, w, h); c.fillStyle = '#d8b23a'; c.fillRect(0, 0, w, 6); c.fillRect(0, h - 6, w, 6); c.font = '900 64px Georgia'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#f2e6c4'; c.fillText('ORBIT', w * .3, h / 2 + 2); c.fillText('ORBIT', w * .78, h / 2 + 2);
        c.beginPath(); c.arc(w * .54, h / 2, 46, 0, 7); c.fillStyle = '#f7f3e8'; c.fill(); c.strokeStyle = '#d8b23a'; c.lineWidth = 5; c.stroke(); c.strokeStyle = '#111'; c.lineWidth = 4; c.beginPath(); c.moveTo(w * .54, h / 2); c.lineTo(w * .54 + 20, h / 2 - 22); c.moveTo(w * .54, h / 2); c.lineTo(w * .54 - 30, h / 2 + 4); c.stroke(); });
      const side = new THREE.MeshStandardMaterial({ color: '#0d2b1e', roughness: .5 }), faceM = new THREE.MeshStandardMaterial({ map: bT, roughness: .5, emissiveMap: bT, emissive: '#fff', emissiveIntensity: T.lamps ? .45 : .05 });
      const beam = new THREE.Mesh(new THREE.BoxGeometry(dl + dr + 2, 2.4, 1.4), [side, side, side, side, faceM, faceM]); beam.position.y = 8.2; beam.castShadow = true; br.add(beam);
      [-1, 1].forEach(sd => { const p = new THREE.Mesh(new THREE.BoxGeometry(1, 9.4, 1), steelM); p.position.set(sd * ((dl + dr) / 2 + .5), 4.7, 0); p.castShadow = true; br.add(p); }); g.add(br); }
    // grandstands on the outside of the two biggest stops
    apexes.sort((a, b) => b[1] - a[1]).filter(a => a[0] > 800 && a[0] < this.L - 300).slice(0, 2).forEach(([sA, , side]) => { const i = this.idx(sA), d = this.wall(i) + 16;
      stand(sA - 30, sA + 30, side, d); for (let k = -40; k <= 40; k += 10) { const o = this.pos(sA + k, side * (d + 6), {}); extraKeep.push([o.x, o.z]); } });
    // trees (instanced) away from the circuit
    const trunkG = new THREE.CylinderGeometry(.25, .35, 3, 6).translate(0, 1.5, 0), crownG = this.def.time === 'day' ? new THREE.ConeGeometry(2.4, 7, 7).translate(0, 6, 0) : new THREE.IcosahedronGeometry(2.8, 0).translate(0, 4.5, 0);
    const keep = extraKeep; for (let s = sA; s < sB; s += 20) [-1, 1].forEach(side => { const o = this.pos(s, side * (W / 2 + 30), {}); keep.push([o.x, o.z]); });
    const spots = [], nT = Math.min(1400, 500 + ext * .35); for (let t = 0; t < nT * 3 && spots.length < nT; t++) { const x = bx0 - 500 + R() * (bx1 - bx0 + 1000), z = bz0 - 500 + R() * (bz1 - bz0 + 1000); let ok = !keep.some(([a, b]) => (x - a) ** 2 + (z - b) ** 2 < 40 * 40); for (let i = 0; ok && i < N; i += 6) { if ((x - this.X[i]) ** 2 + (z - this.Z[i]) ** 2 < (this.wall(i) + 14) ** 2) { ok = false; break; } } if (ok) spots.push([x, z, .7 + R() * .7]); }
    const inst = (geo, mat) => { const im = new THREE.InstancedMesh(geo, mat, spots.length), o = new THREE.Object3D(); spots.forEach(([x, z, s], k) => { o.position.set(x, 0, z); o.scale.setScalar(s); o.rotation.y = s * 9; o.updateMatrix(); im.setMatrixAt(k, o.matrix); }); im.castShadow = true; g.add(im); };
    if (street) { const bs = spots.splice(0, Math.floor(spots.length * .75)); this.city(g, bs, R, T); }
    inst(trunkG, new THREE.MeshStandardMaterial({ color: '#5b4330', roughness: .95 })); inst(crownG, new THREE.MeshStandardMaterial({ color: this.def.time === 'sunset' ? '#5e6b2c' : '#2f5d2c', roughness: .9, flatShading: true }));
    // distant hills
    const hills = []; for (let k = 0; k < 40; k++) { const a = k / 40 * Math.PI * 2, r = ext / 2 + 2200 + R() * 600, h = 120 + R() * 380; hills.push(new THREE.ConeGeometry(300 + R() * 300, h, 6).translate(cx + Math.cos(a) * r, h / 2 - 20, cz + Math.sin(a) * r)); }
    g.add(new THREE.Mesh(mergeGeometries(hills), new THREE.MeshStandardMaterial({ color: this.def.time === 'sunset' ? '#9a6a4c' : this.def.time === 'night' ? '#141c2c' : '#5f7a8a', roughness: 1, flatShading: true, fog: true })));
    // floodlights / street lamps
    if (T.lamps) {
      const lampSpots = []; for (let i = 0; i < N; i += 24) { const side = (i / 24) % 2 ? 1 : -1, d = side * (this.wall(i) + 1.2); lampSpots.push([this.X[i] + this.nx(i) * d, this.Z[i] + this.nz(i) * d, Math.atan2(-this.nx(i) * side, -this.nz(i) * side), this.Y[i]]); }
      const poleG = new THREE.CylinderGeometry(.12, .16, 12, 6).translate(0, 6, 0), headG = new THREE.BoxGeometry(.6, .3, 2.6).translate(0, 12, 1.1);
      const mk = (geo, mat) => { const im = new THREE.InstancedMesh(geo, mat, lampSpots.length), o = new THREE.Object3D(); lampSpots.forEach(([x, z, a, y], k) => { o.position.set(x, y, z); o.rotation.y = a; o.updateMatrix(); im.setMatrixAt(k, o.matrix); }); g.add(im); };
      mk(poleG, steel); mk(headG, new THREE.MeshStandardMaterial({ color: '#fff', emissive: '#fff4d8', emissiveIntensity: 3 * T.lamps }));
      const poolT = canvasTex(128, 128, (c, w) => { const gr = c.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.5, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = gr; c.fillRect(0, 0, w, w); });
      const pool = new THREE.InstancedMesh(new THREE.PlaneGeometry(26, 26).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: poolT, color: '#ffe6b8', transparent: true, opacity: .32 * T.lamps, blending: THREE.AdditiveBlending, depthWrite: false }), lampSpots.length), o = new THREE.Object3D();
      lampSpots.forEach(([x, z, a, y], k) => { o.position.set(x + Math.sin(a) * 4, .1 + y, z + Math.cos(a) * 4); o.updateMatrix(); pool.setMatrixAt(k, o.matrix); }); g.add(pool);
    }
    if (this.cross.length) this.bridge(g);
    // sky
    const sky = skyMesh(T, this.def.time === 'night');
    sky.renderOrder = -1; g.add(sky); g.userData.sky = sky;
    return g;
  }
  /* concrete sides and an underside for the raised stretch, with a gap where the lower road runs through */
  bridge(g) {
    const N = this.N, conc = new THREE.MeshStandardMaterial({ color: '#b9b4aa', roughness: .9, side: THREE.DoubleSide }), under = new THREE.MeshStandardMaterial({ color: '#7d7a73', roughness: 1, side: THREE.DoubleSide });
    const low = this.cross.map(([i]) => i), gapAt = i => low.some(j => { for (let k = -40; k <= 40; k += 2) { const q = (j + k + N) % N; if (Math.hypot(this.X[i] - this.X[q], this.Z[i] - this.Z[q]) < this.wall(q) + 4) return true; } return false; });
    const side = [], bottom = [], deck = [];
    for (let i = 0; i < N; i++) { const y = this.Y[i], y2 = this.Y[(i + 1) % N]; if (y < .05 && y2 < .05) continue; const i2 = (i + 1) % N, open = gapAt(i) || gapAt(i2);
      [1, -1].forEach(sd => { const d = sd * (this.wall(i) + .02), d2 = sd * (this.wall(i2) + .02), ax = this.X[i] + this.nx(i) * d, az = this.Z[i] + this.nz(i) * d, bx = this.X[i2] + this.nx(i2) * d2, bz = this.Z[i2] + this.nz(i2) * d2, lo = open ? y - 1.4 : 0, lo2 = open ? y2 - 1.4 : 0;
        side.push(ax, lo, az, bx, lo2, bz, bx, y2, bz, ax, lo, az, bx, y2, bz, ax, y, az); });
      if (open) { const a = this.wall(i), b = this.wall(i2), p = (j, d) => [this.X[j] + this.nx(j) * d, this.Z[j] + this.nz(j) * d], [x1, z1] = p(i, -a), [x2, z2] = p(i, a), [x3, z3] = p(i2, -b), [x4, z4] = p(i2, b), yb = y - 1.4, yb2 = y2 - 1.4;
        bottom.push(x1, yb, z1, x3, yb2, z3, x4, yb2, z4, x1, yb, z1, x4, yb2, z4, x2, yb, z2); } }
    const mk = (arr, mat) => { if (!arr.length) return; const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); geo.computeVertexNormals(); const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; g.add(m); };
    mk(side, conc); mk(bottom, under);
    // piers either side of the lower road
    const piers = []; for (const [i, j] of this.cross) [1, -1].forEach(sd => { const d = sd * (this.wall(i) + 2.5); for (let k = -6; k <= 6; k += 6) { const q = (j + k + N) % N, hx = this.X[i] + this.nx(i) * d + this.TX[i] * k * 1.2, hz = this.Z[i] + this.nz(i) * d + this.TZ[i] * k * 1.2; piers.push(new THREE.BoxGeometry(1.4, 7.4, 1.4).translate(hx, 3.7, hz)); } });
    if (piers.length) mk(mergeGeometries(piers).toNonIndexed().attributes.position.array, conc);
  }
  /* street circuits: blocks of buildings instead of forest, windows lit at night */
  city(g, spots, R, T) {
    spots = spots.filter(([x, z]) => { for (let i = 0; i < this.N; i += 4) if ((x - this.X[i]) ** 2 + (z - this.Z[i]) ** 2 < (this.wall(i) + 28) ** 2) return false; return true; });
    if (!spots.length) return; const night = T.lamps >= 1;
    const winT = canvasTex(64, 128, (c, w, h) => { c.fillStyle = night ? '#1a2030' : '#c9c4b8'; c.fillRect(0, 0, w, h); for (let y = 6; y < h; y += 12) for (let x = 5; x < w; x += 12) { const lit = R() < (night ? .55 : 0); c.fillStyle = lit ? `hsl(${40 + R() * 20},80%,${60 + R() * 20}%)` : night ? '#0d121c' : `rgba(40,60,80,${.55 + R() * .3})`; c.fillRect(x, y, 7, 8); } }, [1, 1]);
    const mat = new THREE.MeshStandardMaterial({ map: winT, emissiveMap: night ? winT : null, emissive: night ? '#ffffff' : '#000000', emissiveIntensity: night ? .9 : 0, roughness: .7 });
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, .5, 0), im = new THREE.InstancedMesh(geo, mat, spots.length), o = new THREE.Object3D();
    spots.forEach(([x, z, s], k) => { const h = 14 + R() * R() * 70; o.position.set(x, 0, z); o.scale.set(14 + R() * 18, h, 14 + R() * 18); o.rotation.y = R() * Math.PI; o.updateMatrix(); im.setMatrixAt(k, o.matrix); });
    im.castShadow = true; im.receiveShadow = true; g.add(im);
  }
  minimap(size = 220) {
    const c = document.createElement('canvas'); c.width = c.height = size; const gx = c.getContext('2d');
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let i = 0; i < this.N; i++) { x0 = Math.min(x0, this.X[i]); x1 = Math.max(x1, this.X[i]); z0 = Math.min(z0, this.Z[i]); z1 = Math.max(z1, this.Z[i]); }
    const sc = (size - 30) / Math.max(x1 - x0, z1 - z0), ox = (size - (x1 - x0) * sc) / 2, oz = (size - (z1 - z0) * sc) / 2; this.mm = { sc, ox, oz, x0, z0 };
    const P = i => [ox + (this.X[i] - x0) * sc, oz + (this.Z[i] - z0) * sc];
    gx.lineJoin = 'round'; gx.lineCap = 'round';
    [[10, 'rgba(0,0,0,.6)'], [6, '#e8e8e8']].forEach(([w, col]) => { gx.strokeStyle = col; gx.lineWidth = w; gx.beginPath(); for (let i = 0; i <= this.N; i += 2) { const [x, y] = P(i % this.N); i ? gx.lineTo(x, y) : gx.moveTo(x, y); } gx.closePath(); gx.stroke(); });
    gx.strokeStyle = '#2ee66b'; gx.lineWidth = 6; for (let i = 0; i < this.N; i += 2) { if (!this.drs[i]) continue; const [x, y] = P(i), [x2, y2] = P((i + 2) % this.N); gx.beginPath(); gx.moveTo(x, y); gx.lineTo(x2, y2); gx.stroke(); }
    const [sx, sy] = P(0); gx.fillStyle = '#fff'; gx.fillRect(sx - 2, sy - 7, 4, 14);
    return c;
  }
  toMap(x, z) { const m = this.mm; return [m.ox + (x - m.x0) * m.sc, m.oz + (z - m.z0) * m.sc]; }
}
