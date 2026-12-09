// Desert terrain: dunes, layered mesas, mountain rim. Height samples are shared by the mesh, collisions and AI.
import * as THREE from 'three';

export const SIZE = 14000, SEG = 340, HALF = SIZE / 2, ARENA = 4600, BASE_H = 55;
function hash(x, y) { let h = x * 374761393 + y * 668265263; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
function vnoise(x, y) { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1); return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; }
export function fbm(x, y, o = 4) { let s = 0, a = .5, f = 1, n = 0; for (let k = 0; k < o; k++) { s += vnoise(x * f, y * f) * a; n += a; a *= .5; f *= 2.03; } return s / n; }
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function rawH(x, z) {
  const d = fbm(x * .0011 + 3, z * .0011 - 7, 4), r = Math.hypot(x, z);
  let h = d * 110 + Math.sin(x * .0042 + d * 6) * Math.cos(z * .0017) * 14;
  const m = fbm(x * .00042 + 40, z * .00042 + 11, 3);
  h += ss(.6, .625, m) * 230 + ss(.68, .7, m) * 150 + ss(.75, .765, m) * 110; // stepped mesas
  h += ss(4300, 6400, r) * (700 + fbm(x * .0009, z * .0009, 3) * 900); // mountain rim
  const dx = Math.max(0, Math.abs(x) - 1450), db = Math.hypot(dx, z), w = ss(560, 280, db); // flatten for the airbase
  return h * (1 - w) + BASE_H * w;
}
export class Terrain {
  constructor() {
    const n = SEG + 1; this.h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) this.h[j * n + i] = rawH(-HALF + i * SIZE / SEG, -HALF + j * SIZE / SEG);
  }
  height(x, z) {
    const n = SEG + 1, fx = (x + HALF) / SIZE * SEG, fz = (z + HALF) / SIZE * SEG;
    if (fx < 0 || fz < 0 || fx >= SEG || fz >= SEG) return 800;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, H = this.h;
    const a = H[j * n + i], b = H[j * n + i + 1], c = H[(j + 1) * n + i], d = H[(j + 1) * n + i + 1];
    return u + v < 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
  }
  mesh(renderer) {
    const g = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG); g.rotateX(-Math.PI / 2);
    const p = g.attributes.position, n = SEG + 1;
    for (let k = 0; k < p.count; k++) { const i = k % n, j = Math.floor(k / n); p.setY(k, this.h[j * n + i]); }
    g.computeVertexNormals();
    // cheap ambient occlusion: darken hollows, brighten ridges
    const H = this.h, ao = k => { const i = k % n, j = Math.floor(k / n); let s = 0, c = 0; for (const [a, b] of [[-4, 0], [4, 0], [0, -4], [0, 4], [-3, -3], [3, 3], [-3, 3], [3, -3]]) { const ii = i + a, jj = j + b; if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue; s += H[jj * n + ii]; c++; } return Math.min(1.1, Math.max(.62, 1 - (s / c - H[k]) / 110)); };
    const nor = g.attributes.normal, col = new Float32Array(p.count * 3), c = new THREE.Color();
    const sand = new THREE.Color('#e3b97f'), sand2 = new THREE.Color('#d39c62'), rock = new THREE.Color('#a4583a'), rock2 = new THREE.Color('#7a3f2c'), top = new THREE.Color('#c98a58'), snow = new THREE.Color('#b7896b');
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k), ny = nor.getY(k), v = fbm(x * .004, z * .004, 2);
      c.copy(sand).lerp(sand2, v * .9);
      const steep = ss(.93, .72, ny); c.lerp(y > 120 ? rock : rock2, steep);
      if (y > 180 && ny > .95) c.lerp(top, .55);
      if (y > 500) c.lerp(snow, ss(500, 900, y) * .6);
      const band = Math.sin(y * .12) * .5 + .5; if (steep > .4) c.multiplyScalar(.88 + band * .2);
      c.multiplyScalar(ao(k)); col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const cv = document.createElement('canvas'); cv.width = cv.height = 256; const gg = cv.getContext('2d'); gg.fillStyle = '#808080'; gg.fillRect(0, 0, 256, 256);
    for (let k = 0; k < 9000; k++) { const s = Math.random(); gg.fillStyle = `rgba(${s < .5 ? 255 : 40},${s < .5 ? 240 : 30},${s < .5 ? 220 : 20},${.05 + Math.random() * .08})`; gg.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 1 + Math.random() * 2); }
    for (let k = 0; k < 40; k++) { gg.strokeStyle = 'rgba(90,60,30,.08)'; gg.lineWidth = 2; gg.beginPath(); const y = Math.random() * 256; gg.moveTo(0, y); for (let x = 0; x <= 256; x += 16) gg.lineTo(x, y + Math.sin(x * .05 + k) * 4); gg.stroke(); }
    const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(420, 420); tex.anisotropy = renderer.capabilities.getMaxAnisotropy(); tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, map: tex, roughness: .95, metalness: 0 });
    const mesh = new THREE.Mesh(g, m); mesh.receiveShadow = true; return mesh;
  }
  rocks() {
    const geo = new THREE.DodecahedronGeometry(1, 0), mat = new THREE.MeshStandardMaterial({ color: '#8d5a3e', roughness: 1, flatShading: true });
    const N = 700, im = new THREE.InstancedMesh(geo, mat, N), o = new THREE.Object3D();
    for (let k = 0; k < N; k++) { const r = Math.sqrt(Math.random()) * 4200, a = Math.random() * 7, x = Math.cos(a) * r, z = Math.sin(a) * r, s = 4 + Math.random() ** 3 * 30;
      o.position.set(x, this.height(x, z) + s * .2, z); o.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3); o.scale.set(s, s * (.5 + Math.random() * .5), s); o.updateMatrix(); im.setMatrixAt(k, o.matrix); }
    im.castShadow = false; im.receiveShadow = true; return im;
  }
}
export function sky(sunDir) {
  const m = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { sun: { value: sunDir.clone().normalize() }, hor: { value: new THREE.Vector3(.93, .82, .66) }, mid: { value: new THREE.Vector3(.62, .74, .86) }, top: { value: new THREE.Vector3(.2, .42, .74) }, sc: { value: new THREE.Vector3(1, .85, .6) }, stars: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main(){ vP=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform vec3 sun, hor, mid, top, sc; uniform float stars; varying vec3 vP; float h(vec3 p){ return fract(sin(dot(p,vec3(12.9,78.2,37.7)))*43758.5); }
      void main(){ float y=vP.y;
        vec3 c=mix(hor,mid,smoothstep(-.02,.18,y)); c=mix(c,top,smoothstep(.15,.85,y)); if(y<0.) c=mix(hor,hor*.88,smoothstep(0.,-.2,y));
        float s=max(dot(vP,sun),0.); if(stars>0.&&y>0.){ vec3 q=floor(vP*430.); float st=h(q); c+=vec3(.9,.95,1.)*step(.9982,st)*stars*smoothstep(0.,.3,y)*(.4+.6*h(q+1.)); } c+=sc*(pow(s,900.)*4.+pow(s,24.)*.35+pow(s,4.)*.08);
        gl_FragColor=vec4(c,1.); }` });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(20000, 32, 16), m); mesh.renderOrder = -2; return mesh;
}
export function clouds() {
  // one draw call: soft billboards with per-cloud size and opacity
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  for (let k = 0; k < 30; k++) { const x = 28 + Math.random() * 72, y = 40 + Math.random() * 46, r = 12 + Math.random() * 24; const gr = g.createRadialGradient(x, y - r * .3, 0, x, y, r); gr.addColorStop(0, 'rgba(255,255,255,.6)'); gr.addColorStop(.6, 'rgba(244,240,232,.35)'); gr.addColorStop(1, 'rgba(230,224,214,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }
  const tex = new THREE.CanvasTexture(cv), N = 170, pos = new Float32Array(N * 3), size = new Float32Array(N), alpha = new Float32Array(N);
  for (let c = 0, k = 0; c < 34; c++) { const r = 600 + Math.random() * 5600, a = Math.random() * 7, cx = Math.cos(a) * r, cz = Math.sin(a) * r, cy = 2700 + Math.random() * 1500, big = 450 + Math.random() * 650;
    for (let q = 0; q < 5 && k < N; q++, k++) { pos.set([cx + (Math.random() - .5) * big * 1.4, cy + (Math.random() - .5) * big * .18, cz + (Math.random() - .5) * big * .8], k * 3); size[k] = big * (.6 + Math.random() * .6); alpha[k] = .45 + Math.random() * .35; } }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('size', new THREE.BufferAttribute(size, 1)); geo.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));
  const mat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { map: { value: tex }, scale: { value: 800 }, fogColor: { value: new THREE.Color('#dcc8a6') }, tint: { value: new THREE.Vector3(1, 1, 1) } },
    vertexShader: 'attribute float size; attribute float alpha; varying float vA; varying float vD; uniform float scale; void main(){ vA=alpha; vec4 mv=modelViewMatrix*vec4(position,1.); vD=-mv.z; gl_PointSize=min(900.,size*scale/max(1.,-mv.z)); gl_Position=projectionMatrix*mv; }',
    fragmentShader: 'uniform sampler2D map; uniform vec3 fogColor; uniform vec3 tint; varying float vA; varying float vD; void main(){ vec4 t=texture2D(map,gl_PointCoord); float f=smoothstep(3000.,14000.,vD); float near=smoothstep(60.,420.,vD); gl_FragColor=vec4(mix(vec3(1.,.985,.96)*tint,fogColor,f*.7),t.a*vA*near); }' });
  const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 1; return pts;
}
