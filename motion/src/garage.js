// JK Grand Prix: the factory (spend research points on your car), the championship and the weather.
// Saved as jkgp-factory / jkgp-season, synced by the JK account.
import * as THREE from 'three';
const load = (k, d) => { try { return Object.assign(d, JSON.parse(localStorage.getItem(k) || '{}')); } catch (e) { return d; } }, put = (k, v) => { try { v ? localStorage.setItem(k, JSON.stringify(v)) : localStorage.removeItem(k); } catch (e) {} };
export const F = load('jkgp-factory', { rp: 0, eng: 0, aero: 0, brk: 0, ers: 0, tyre: 0, titles: 0 });
export const PARTS = { eng: ['Engine', 'More pull and top speed'], aero: ['Wings', 'Faster through fast corners'], tyre: ['Suspension', 'Grips better everywhere, and in the wet'], brk: ['Brakes', 'Stop later'], ers: ['Battery', 'ERS lasts longer'] };
export const MAX = 5, cost = l => 20 + l * 25, rating = () => Object.keys(PARTS).reduce((n, k) => n + F[k], 0);
export const saveF = () => put('jkgp-factory', F);
export const buy = k => { if (F[k] >= MAX || F.rp < cost(F[k])) return false; F.rp -= cost(F[k]); F[k]++; saveF(); return true; };

/* ---- championship */
export const ROUNDS = [['imola', 'dry'], ['monaco', 'dry'], ['montreal', 'wet'], ['silverstone', 'dry'], ['spa', 'wet'], ['monza', 'dry'], ['singapore', 'dry'], ['suzuka', 'dry'], ['cota', 'dry'], ['interlagos', 'wet']];
export let season = (() => { try { const v = JSON.parse(localStorage.getItem('jkgp-season') || 'null'); return v && v.v === 2 ? v : null; } catch (e) { return null; } })(); // seasons from the old made-up calendar don't carry over
export function newSeason(team) { season = { v: 2, team, round: 0, pts: {}, wins: 0 }; put('jkgp-season', season); }
export function endSeason() { season = null; put('jkgp-season', null); }
export function scoreRound(list, points) { list.forEach(([id, dnf], k) => { season.pts[id] = (season.pts[id] || 0) + (dnf ? 0 : points[k] || 0); }); if (list[0][0] === season.team) season.wins++; season.round++; put('jkgp-season', season); return season.round >= ROUNDS.length; }
export const table = teams => teams.map(t => ({ t, p: season && season.pts[t.id] || 0 })).sort((a, b) => b.p - a.p);

/* ---- rain */
const N = 900; let rain = null;
export function buildRain(scene) { const p = new Float32Array(N * 6), s = []; for (let i = 0; i < N; i++) s.push([(Math.random() - .5) * 46, Math.random() * 18, (Math.random() - .5) * 46]); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#cfe0ee', transparent: true, opacity: .34, depthWrite: false, fog: false })); rain.frustumCulled = false; rain.visible = false; rain.userData.s = s; scene.add(rain); }
export function rainOn(v) { rain.visible = v; }
export function rainStep(dt, cam, v, yaw) { if (!rain.visible) return; const a = rain.geometry.attributes.position.array, s = rain.userData.s, wx = -Math.sin(yaw) * v * .035, wz = -Math.cos(yaw) * v * .035; for (let i = 0; i < N; i++) { const q = s[i]; q[1] -= 22 * dt; q[0] += wx * dt * 30; q[2] += wz * dt * 30; if (q[1] < 0) q[1] += 18; for (const k of [0, 2]) { if (q[k] > 23) q[k] -= 46; if (q[k] < -23) q[k] += 46; } const x = cam.x + q[0], y = q[1], z = cam.z + q[2], k = i * 6; a[k] = x; a[k + 1] = y; a[k + 2] = z; a[k + 3] = x - wx * .9; a[k + 4] = y + .75; a[k + 5] = z - wz * .9; } rain.geometry.attributes.position.needsUpdate = true; }

/* ---- the factory floor: a blueprint of the car, tap a part to build the next one */
const BP = '<path class="ln" d="M200 18c9 0 13 40 15 92l9 62c16 10 24 30 24 62v96c0 34-10 60-22 78l-4 92h-44l-4-92c-12-18-22-44-22-78v-96c0-32 8-52 24-62l9-62c2-52 6-92 15-92Z"/><path class="ln" d="M185 190h30l10 46h-50ZM200 190v46"/>';
const SPOT = { aero: '<path d="M96 20h208v22l-74 10h-60l-74-10ZM118 506h164v34H118Z"/>', tyre: '<rect x="76" y="92" width="44" height="92" rx="14"/><rect x="280" y="92" width="44" height="92" rx="14"/><rect x="66" y="398" width="54" height="100" rx="16"/><rect x="280" y="398" width="54" height="100" rx="16"/>', eng: '<rect x="172" y="300" width="56" height="92" rx="10"/><path d="M182 392h36l-5 76h-26Z"/>', ers: '<rect x="158" y="246" width="84" height="42" rx="8"/>', brk: '<circle cx="136" cy="138" r="17"/><circle cx="264" cy="138" r="17"/><circle cx="138" cy="448" r="17"/><circle cx="262" cy="448" r="17"/>' };
export function openFactory(onBuy, click) {
  let el = document.getElementById('fac'); if (!el) { el = document.createElement('div'); el.id = 'fac'; document.body.append(el); } let sel = 'eng';
  const draw = fx => { el.innerHTML = `<button class="fx">Leave the factory</button><svg viewBox="40 0 320 560" class="${fx || ''}">${BP}${Object.entries(SPOT).map(([k, p]) => `<g data-p="${k}" class="sp ${k === sel ? 'on' : ''}" style="--l:${F[k] / MAX}" tabindex="0" role="button" aria-label="${PARTS[k][0]}">${p}</g>`).join('')}</svg>
    <div class="fi"><div class="frp">${F.rp}<small>research points</small></div><h2>${PARTS[sel][0]}</h2><p>${PARTS[sel][1]}</p><div class="fl">${Array.from({ length: MAX }, (_, i) => `<i class="${i < F[sel] ? 'on' : ''}"></i>`).join('')}</div><button class="fb" ${F[sel] >= MAX || F.rp < cost(F[sel]) ? 'disabled' : ''}>${F[sel] >= MAX ? 'Fully developed' : F.rp < cost(F[sel]) ? `Needs ${cost(F[sel])} points` : `Build it for ${cost(F[sel])}`}</button><p class="fh">Finish races to earn points. Tougher rivals, more laps and rain pay better.</p></div>`;
    el.querySelector('.fx').onclick = () => { click(); el.classList.remove('on'); }; el.querySelectorAll('.sp').forEach(g => { const f = () => { sel = g.dataset.p; click(); draw(); }; g.onclick = f; g.onkeydown = e => { if (e.key === 'Enter') f(); }; }); el.querySelector('.fb').onclick = () => { if (buy(sel)) { onBuy(); draw('built'); } }; };
  draw(); el.classList.add('on');
}
