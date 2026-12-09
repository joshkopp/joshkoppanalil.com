// The admin desk for the lobby: every JK player, where they are right now, and the buttons to deal with them.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = d => { if (!d) return 'never'; const s = (Date.now() - new Date(d)) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? Math.round(s / 3600) + 'h ago' : Math.round(s / 86400) + 'd ago'; };
const big = n => { n = Number(n) || 0; return n >= 1e12 ? (n / 1e12).toFixed(1) + 'T' : n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'K' : Math.round(n).toLocaleString(); };
const hue = n => [...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function makeAdmin({ JK, WORLDS, GKEY, snd, say }) {
  const $ = s => document.querySelector(s);
  const NAME = { lobby: 'Lobby', casino: 'Casino' }; for (const w of WORLDS) NAME[GKEY[w.id] || w.id] = w.name.split(' ').map(x => x === 'JK' ? x : x[0] + x.slice(1).toLowerCase()).join(' ');
  const COL = { lobby: '#0b0b0c' }; for (const w of WORLDS) COL[GKEY[w.id] || w.id] = w.c;
  const where = g => NAME[g] || g;

  const btn = document.createElement('button'); btn.id = 'admb'; btn.className = 'cap sm'; btn.setAttribute('aria-label', 'Admin desk'); btn.innerHTML = '<i>♛</i><span>Admin</span><b id="admn">0</b>';
  const el = document.createElement('section'); el.id = 'admp'; el.hidden = true; el.setAttribute('aria-label', 'Admin desk');
  el.innerHTML = `<div class="sheet">
    <header><h2>${[...'ADMIN'].map((c, i) => `<i style="--i:${i}">${c}</i>`).join('')}</h2><p><span class="dot live"></span><span id="admst">loading</span></p><button class="x" id="admx" aria-label="Close">×</button></header>
    <div class="stats" id="admstats"></div>
    <div class="map" id="admmap"></div>
    <div class="bar"><div class="seg" role="tablist"><button data-f="all" class="on">Everyone</button><button data-f="on">Online</button><button data-f="flag">Flagged</button></div><input id="admq" placeholder="Find a player" aria-label="Find a player" autocomplete="off"></div>
    <ol class="list" id="adml"><li class="sys">Loading players…</li></ol>
    <div class="toast" id="admt" hidden></div>
    <footer><span>Updates every 10 seconds while this is open</span><button class="danger" data-a="clear">Clear all chat</button></footer></div>`;
  $('#hud').append(btn, el);
  const list = $('#adml'); let open = false, rows = [], filt = 'all', q = '', expanded = null, timer = 0, sure = null;

  function place() { const t = $('#talkb'); if (!t) return; const r = t.getBoundingClientRect(); if (r.width) btn.style.left = Math.round(r.right + 12) + 'px'; }
  addEventListener('resize', place); setTimeout(place, 50); setTimeout(place, 1200); document.fonts && document.fonts.ready.then(place);

  function setOpen(v) {
    open = v; el.hidden = !v; btn.classList.toggle('on', v); clearInterval(timer);
    if (v) { el.classList.remove('in'); void el.offsetWidth; el.classList.add('in'); load(); timer = setInterval(() => { if (!document.hidden) load(); }, 10000); }
  }
  btn.onclick = e => { e.currentTarget.blur(); setOpen(!open); snd && snd(); };
  $('#admx').onclick = () => setOpen(false); el.addEventListener('pointerdown', e => { if (e.target === el) setOpen(false); });
  addEventListener('keydown', e => { if (open && e.key === 'Escape') setOpen(false); });
  for (const ev of ['keydown', 'keyup']) $('#admq').addEventListener(ev, e => { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Escape') setOpen(false); });
  $('#admq').oninput = e => { q = e.target.value.trim().toLowerCase(); paint(); };
  el.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; filt = b.dataset.f; el.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x === b)); paint(); };

  let tT = 0; function toast(t, ok) { const n = $('#admt'); n.textContent = t; n.className = 'toast ' + (ok ? 'ok' : 'bad'); n.hidden = false; void n.offsetWidth; n.classList.add('show'); clearTimeout(tT); tT = setTimeout(() => { n.classList.remove('show'); }, 2600); }
  async function load() {
    try { rows = await JK.rpc('jk_admin_players') || []; $('#admst').textContent = 'live · ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); paint(); }
    catch (e) { $('#admst').textContent = 'couldn’t load: ' + (e.message || 'offline'); }
  }
  // the little badge on the button keeps counting even while the desk is shut
  async function ping() { try { const c = await JK.rpc('jk_online_counts'); const n = Object.values(c || {}).reduce((a, b) => a + b, 0); $('#admn').textContent = n; } catch (e) {} }
  ping(); setInterval(() => { if (!document.hidden && !open) ping(); }, 15000);

  function paint() {
    const on = rows.filter(r => r.on_), here = {}; on.forEach(r => { here[r.game] = (here[r.game] || 0) + 1; });
    $('#admn').textContent = on.length;
    const today = rows.filter(r => r.joined && Date.now() - new Date(r.joined) < 864e5).length;
    $('#admstats').innerHTML = [['Players', rows.length], ['Online now', on.length, 'g'], ['New today', today], ['Jokers out', big(rows.reduce((a, r) => a + (r.jokers || 0), 0))], ['Messages', rows.reduce((a, r) => a + (r.msgs || 0), 0)]]
      .map(([k, v, c], i) => `<div class="st ${c || ''}" style="--i:${i}"><b>${v}</b><span>${k}</span></div>`).join('');
    const games = Object.entries(here).sort((a, b) => b[1] - a[1]);
    $('#admmap').innerHTML = games.length ? games.map(([g, n]) => `<span class="spot" style="--c:${COL[g] || '#0b0b0c'}"><i></i>${esc(where(g))}<b>${n}</b></span>`).join('') : '<span class="none">Nobody is playing right now</span>';
    let show = rows.filter(r => filt === 'all' || (filt === 'on' ? r.on_ : (r.muted || r.suspended || r.flagged > 0)));
    if (q) show = show.filter(r => String(r.name).toLowerCase().includes(q));
    if (!show.length) { list.innerHTML = `<li class="sys">${q ? 'Nobody by that name' : filt === 'on' ? 'Nobody is online' : filt === 'flag' ? 'Nobody is muted, suspended or flagged' : 'No players yet'}</li>`; return; }
    list.innerHTML = show.map(r => {
      const tags = [r.admin && '<em class="gold">♛ admin</em>', r.muted && '<em class="red">muted</em>', r.suspended && '<em class="red">suspended</em>', r.flagged > 0 && `<em class="amb">flagged ×${r.flagged}</em>`].filter(Boolean).join('');
      const saves = (r.saves || []).map(g => `<span style="--c:${COL[g] || '#76746d'}">${esc(where(g))}</span>`).join('') || '<span class="no">no saves yet</span>';
      const nm = esc(r.name), x = expanded === r.name;
      return `<li class="p ${r.on_ ? 'on' : ''} ${x ? 'open' : ''}" data-n="${nm}" style="--h:${hue(r.name)}">
        <button class="row" data-open="${nm}"><span class="av">${esc(String(r.name)[0] || '?').toUpperCase()}</span>
          <span class="who"><b>${nm}</b>${tags}<small>${r.on_ ? `<i class="dot live"></i>In ${esc(where(r.game))}` : `<i class="dot"></i>${r.seen ? 'Seen ' + ago(r.seen) : 'Not seen yet'}`}</small></span>
          <span class="num"><b>${big(r.jokers)}</b><small>Jokers</small></span><span class="num"><b>$${big(r.balance)}</b><small>Chips</small></span><span class="chev">›</span></button>
        <div class="more"><div class="facts"><span><small>Joined</small>${r.joined ? new Date(r.joined).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</span><span><small>Best chips</small>$${big(r.best)}</span><span><small>Pet</small>${esc(r.pet || 'none')}</span><span><small>Streak</small>${r.streak || 0} days</span><span><small>Messages</small>${r.msgs || 0}</span></div>
          <div class="saves"><small>Games played</small>${saves}</div>
          <div class="acts">
            <button data-a="j+" data-t="${nm}">+10 Jokers</button><button data-a="j++" data-t="${nm}">+100 Jokers</button><button data-a="j-" data-t="${nm}">−10 Jokers</button>
            ${r.admin ? '' : `<button data-a="${r.muted ? 'unmute' : 'mute'}" data-t="${nm}">${r.muted ? 'Unmute' : 'Mute'}</button><button data-a="${r.suspended ? 'unsuspend' : 'suspend'}" data-t="${nm}" class="${r.suspended ? '' : 'warn'}">${r.suspended ? 'Unsuspend' : 'Suspend'}</button>`}
            <button data-a="purge" data-t="${nm}" class="warn">Delete their chat</button><button data-a="reset" data-t="${nm}" class="danger">Reset chips</button></div></div></li>`;
    }).join('');
  }

  list.addEventListener('click', async e => {
    const o = e.target.closest('[data-open]'); if (o) { expanded = expanded === o.dataset.open ? null : o.dataset.open; snd && snd(); paint(); return; }
  });
  el.addEventListener('click', async e => {
    const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; const a = b.dataset.a, t = b.dataset.t;
    // anything you can't undo needs a second tap
    if (['purge', 'reset', 'suspend', 'clear'].includes(a) && sure !== b) { sure = b; const was = b.textContent; b.textContent = 'Tap again'; b.classList.add('sure'); setTimeout(() => { if (sure === b) { sure = null; b.textContent = was; b.classList.remove('sure'); } }, 2600); return; }
    sure = null; b.disabled = true;
    try {
      let msg;
      if (a[0] === 'j') { const n = a === 'j+' ? 10 : a === 'j++' ? 100 : -10; const left = await JK.rpc('jk_admin_jokers', { target: t, amount: n }); msg = `${t} has ${left} Jokers`; }
      else msg = await JK.rpc('admin_action', a === 'clear' ? { action: 'clear' } : { action: a, target: t });
      toast(String(msg), true); if (a === 'clear' || a === 'purge') window.TalkPing && TalkPing('gone'); snd && snd(); await load();
    } catch (err) { toast(err.message || 'That didn’t work', false); b.disabled = false; }
  });
  return { open: () => setOpen(true) };
}
