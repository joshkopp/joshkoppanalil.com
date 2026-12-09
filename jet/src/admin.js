// JK Strike admin desk: only shows up for the JK admin account. Solo flights only, so nobody else's match gets bent.
export const ADM = { god: false, ammo: false, oneshot: false, turbo: false };
export function makeAdmin(X) { // { get P, get G, get MP, enemies(), addEnemy, ringPos, spawnPickup, POWERS, kill, banner, paintMsl, Career, RANKS, MEDALS, renderMenu, pause, sound }
  const el = document.createElement('div'); el.id = 'adm'; el.innerHTML = `<div class="admc"><header><i>♛</i><div><b>Admin desk</b><span id="admSub">Solo flights only</span></div><button class="admx" data-a="close" aria-label="Close">×</button></header>
    <div class="admsec">Cheats</div><div class="admtg">${[['god', 'God mode', 'Nothing hurts you'], ['ammo', 'Bottomless', 'Missiles, flares, no overheat'], ['oneshot', 'One-shot', 'Every hit is a kill'], ['turbo', 'Turbo', 'Double speed']].map(([k, n, d]) => `<button class="tg" data-t="${k}"><i></i><b>${n}</b><small>${d}</small></button>`).join('')}</div>
    <div class="admsec">Battle</div><div class="admbt"><button data-a="clear">💥 Clear the sky</button><button data-a="skip">⏭ Jump 5 waves</button><button data-a="boss">☠ Spawn gunship</button><button data-a="aces">✈ Send 3 aces</button><button data-a="heal">💚 Full repair</button><button data-a="score">➕ 10,000 score</button></div>
    <div class="admsec">Power-ups</div><div class="admpw" id="admPw"></div>
    <div class="admsec">Career</div><div class="admbt"><button data-a="rank">⭐ Rank up</button><button data-a="legend">👑 Make me a Legend</button><button data-a="medals">🎖 All medals</button></div>
    <p class="admk"><b>\`</b> opens this desk</p></div>`;
  document.body.append(el);
  const btn = document.createElement('button'); btn.className = 'ib admb'; btn.title = 'Admin desk (`)'; btn.textContent = '♛'; btn.hidden = true;
  const top = document.querySelector('.top'), sp = top && top.querySelector('.sp'); if (sp) sp.after(btn); else document.body.append(btn);
  const $ = s => el.querySelector(s); let on = false, was = null;
  $('#admPw').innerHTML = Object.entries(X.POWERS).map(([k, p]) => `<button data-p="${k}" style="--c:${p.col}" title="${p.name}"><i>${p.icon}</i><small>${p.name.split(' ')[0]}</small></button>`).join('');
  const flying = () => X.G.mode === 'play' || X.G.mode === 'paused' || X.G.mode === 'perk';
  function paint() { el.querySelectorAll('.tg').forEach(b => b.classList.toggle('on', ADM[b.dataset.t])); const mp = X.MP.on; el.classList.toggle('mp', mp); $('#admSub').textContent = mp ? 'Cheats are off in multiplayer' : flying() ? 'Solo flight · wave ' + X.G.wave : 'In the hangar'; el.querySelectorAll('.admbt button,.admpw button').forEach(b => { const battle = !b.closest('.admbt') || !['rank', 'legend', 'medals'].includes(b.dataset.a); b.disabled = mp || (battle && !flying()); }); }
  function open(v) { on = v; el.classList.toggle('on', v); if (v) { if (document.pointerLockElement) document.exitPointerLock(); if (X.G.mode === 'play' && !X.MP.on) { was = 'play'; X.G.mode = 'paused'; X.hold(); } paint(); } else if (was) { was = null; if (X.G.mode === 'paused') { X.G.mode = 'play'; X.resume(); } } X.sound(); }
  btn.onclick = () => open(!on);
  addEventListener('keydown', e => { if (btn.hidden || e.target.tagName === 'INPUT') return; if (e.code === 'Backquote') { e.preventDefault(); e.stopImmediatePropagation(); open(!on); } else if (on && e.code === 'Escape') { e.stopImmediatePropagation(); open(false); } }, true);
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled) { if (e.target === el) open(false); return; }
    const P = X.P, G = X.G, t = b.dataset.t, a = b.dataset.a, p = b.dataset.p;
    if (t) { ADM[t] = !ADM[t]; if (t === 'turbo' && P && flying()) P.m.speed *= ADM.turbo ? 2 : .5; X.kill((ADM[t] ? '' : 'NO ') + b.querySelector('b').textContent.toUpperCase()); }
    if (a === 'close') return open(false);
    if (p) { if (!P || !P.alive) return; const f = P.vel.clone().normalize(); X.spawnPickup(p, P.pos.clone().addScaledVector(f, 90)); X.kill(X.POWERS[p].name + ' INBOUND'); open(false); return; }
    if (a === 'clear' || a === 'skip') { if (a === 'skip') G.wave += 4; X.enemies().forEach(en => { if (!en.dead) X.enemyHit(en, 1e9, true); }); X.kill(a === 'skip' ? 'WAVE SKIPPED' : 'SKY CLEARED'); open(false); return; }
    if (a === 'boss' || a === 'aces') { const c = P.pos; if (a === 'boss') X.addEnemy('boss', X.ringPos(c, 2400, 3000, 900, 1400), c); else for (let i = 0; i < 3; i++) X.addEnemy('ace', X.ringPos(c, 1800, 2600, 700, 1300), c); X.banner(a === 'boss' ? 'GUNSHIP INBOUND' : 'ACES INBOUND', 'Sent by the admin desk'); open(false); return; }
    if (a === 'heal') { P.hp = P.maxHp; P.msl = P.mslMax; P.flares = P.flareMax; P.heat = 0; P.over = false; X.paintMsl(); X.kill('FULL REPAIR'); }
    if (a === 'score') { G.score += 10000; X.kill('+10,000'); }
    if (a === 'rank' || a === 'legend') { const d = X.Career.d, r = X.Career.rank, nx = X.RANKS[a === 'legend' ? X.RANKS.length - 1 : Math.min(X.RANKS.length - 1, r + 1)]; d.xp = Math.max(d.xp, nx[1]); localStorage.setItem('jkstrike-career', JSON.stringify(d)); X.kill('RANK: ' + nx[0].toUpperCase()); if (!flying()) X.renderMenu(); }
    if (a === 'medals') { const d = X.Career.d; for (const k in X.MEDALS) if (!d.medals[k]) d.medals[k] = Date.now(); localStorage.setItem('jkstrike-career', JSON.stringify(d)); X.kill('ALL MEDALS'); if (!flying()) X.renderMenu(); }
    paint();
  });
  if (window.JK && JK.isAdmin) JK.isAdmin().then(y => { btn.hidden = !y; if (y) document.body.classList.add('admin'); });
  return { open, get on() { return on; }, paint };
}
