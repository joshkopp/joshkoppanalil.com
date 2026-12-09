// Lobby talk: the same chat as the casino's Table Talk. Messages are letter-block bubbles; people standing in the plaza say them out loud.
const API_SEL = 'id,username,body,kind,admin,created_at', MAX = 60;
const BAD = ['fuck', 'shit', 'bitch', 'cunt', 'nigger', 'nigga', 'faggot', 'retard', 'whore', 'slut', 'dick', 'pussy', 'asshole'];
const badRe = new RegExp('(' + BAD.map(w => w.split('').join('[^a-z0-9]?')).join('|') + ')', 'gi');
const clean = t => String(t).replace(badRe, m => m[0] + '*'.repeat(m.length - 1));
const hue = n => [...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const ago = d => { const s = (Date.now() - new Date(d)) / 1000; return s < 50 ? 'now' : s < 3600 ? Math.round(s / 60) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd'; };

export function makeTalk({ JK, client, admin, onSay, snd }) {
  const $ = s => document.querySelector(s);
  const btn = document.createElement('button'); btn.id = 'talkb'; btn.className = 'cap sm'; btn.setAttribute('aria-label', 'Chat'); btn.innerHTML = '<span class="tw">Talk</span><b id="talkn" hidden>0</b>';
  const pn = document.createElement('section'); pn.id = 'talk'; pn.hidden = true; pn.setAttribute('aria-label', 'Chat with the lobby and the casino');
  pn.innerHTML = `<header><h2><i>T</i><i>A</i><i>L</i><i>K</i></h2><p><span class="dot" id="tdot"></span><span id="tst">connecting</span> · lobby + casino</p><button class="x" id="tx" aria-label="Close chat">×</button></header>
    <ol id="tl"><li class="sys">Loading…</li></ol><button id="tnew" hidden>new ↓</button>
    <form id="tf" autocomplete="off"><input id="ti" maxlength="200" placeholder="Say something nice" aria-label="Message" enterkeyhint="send"><button class="cap sm ink" id="ts" type="submit">Say</button></form>`;
  document.querySelector('#hud').append(btn, pn);
  const list = $('#tl'), inp = $('#ti'); let open = false, unread = 0, msgs = [], seen = new Set(), last = 0, live = false;
  const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 40, toBottom = () => { list.scrollTop = list.scrollHeight; $('#tnew').hidden = true; };
  const badge = () => { const b = $('#talkn'); b.hidden = !unread; b.textContent = unread > 9 ? '9+' : unread; };
  function setOpen(v) { open = v; pn.hidden = !v; btn.classList.toggle('on', v); if (v) { unread = 0; badge(); pn.classList.remove('in'); void pn.offsetWidth; pn.classList.add('in'); setTimeout(toBottom, 20); setTimeout(() => inp.focus(), 280); } else inp.blur(); }
  btn.onclick = e => { e.currentTarget.blur(); setOpen(!open); snd && snd(); }; $('#tx').onclick = () => setOpen(false); $('#tnew').onclick = toBottom;
  list.addEventListener('scroll', () => { if (atBottom()) $('#tnew').hidden = true; });
  // typing must not walk you around the plaza
  for (const ev of ['keydown', 'keyup']) inp.addEventListener(ev, e => { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Escape') setOpen(false); });
  addEventListener('keydown', e => { if (e.key === 'Enter' && !open && !pn.closest('[hidden]') && document.activeElement === document.body) { e.preventDefault(); setOpen(true); } });

  function row(m) {
    const li = document.createElement('li'), me = m.username === JK.name; li.className = 'm' + (me ? ' me' : '') + (m.kind === 'win' ? ' win' : '') + (m.admin ? ' adm' : ''); li.style.setProperty('--h', hue(m.username));
    const who = document.createElement('b'); who.textContent = m.username; if (m.admin) { const c = document.createElement('i'); c.textContent = '♛'; who.prepend(c); }
    const p = document.createElement('p'); p.textContent = (m.kind === 'win' ? '🏆 ' : '') + clean(m.body);
    const t = document.createElement('time'); t.textContent = ago(m.created_at); t.dateTime = m.created_at;
    li.append(who, p, t);
    if (admin()) { const x = document.createElement('button'); x.className = 'del'; x.title = 'Delete'; x.textContent = '×'; x.onclick = () => del(m.id); li.append(x); }
    return li;
  }
  const paint = () => { if (!msgs.length) { list.innerHTML = '<li class="sys">Nobody has said anything yet. Go first.</li>'; return; } list.replaceChildren(...msgs.map(row)); };
  function add(m, fresh) {
    if (!m || m.kind === 'win' || seen.has(m.id)) return; seen.add(m.id); last = Math.max(last, m.id); const stick = atBottom();
    msgs.push(m); msgs.sort((a, b) => a.id - b.id); if (msgs.length > MAX) msgs.splice(0, msgs.length - MAX);
    if (list.querySelector('.sys') || msgs[msgs.length - 1] !== m) paint(); else { const r = row(m); if (fresh) r.classList.add('pop'); list.append(r); while (list.children.length > MAX) list.firstChild.remove(); }
    if (stick || m.username === JK.name) toBottom(); else if (fresh && open) $('#tnew').hidden = false;
    if (fresh) { if (m.kind !== 'win') onSay(m.username, clean(m.body)); if (!open && m.username !== JK.name) { unread++; badge(); btn.classList.remove('ping'); void btn.offsetWidth; btn.classList.add('ping'); } }
  }
  function drop(id) { const i = msgs.findIndex(m => m.id === id); if (i < 0) return; msgs.splice(i, 1); seen.delete(id); paint(); }
  const H = { apikey: JK.PK };
  // full refresh, so deleted messages disappear too
  async function resync() { try { const r = await fetch(JK.API + `/rest/v1/messages?select=${API_SEL}&kind=neq.win&order=id.desc&limit=${MAX}`, { headers: H }); if (!r.ok) return; const rows = (await r.json()).reverse(), ids = new Set(rows.map(m => m.id));
    const before = msgs.length; for (let i = msgs.length - 1; i >= 0; i--) if (!ids.has(msgs[i].id)) { seen.delete(msgs[i].id); msgs.splice(i, 1); } if (msgs.length !== before) paint(); rows.forEach(m => add(m, true)); } catch (e) {} }
  async function load(since) {
    const u = since ? `/rest/v1/messages?select=${API_SEL}&kind=neq.win&id=gt.${since}&order=id.asc&limit=${MAX}` : `/rest/v1/messages?select=${API_SEL}&kind=neq.win&order=id.desc&limit=${MAX}`;
    try { const r = await fetch(JK.API + u, { headers: H }); if (!r.ok) throw 0; const rows = await r.json(); if (!since) rows.reverse(); rows.forEach(m => add(m, !!since)); if (!since && !rows.length) paint(); }
    catch (e) { if (!since) list.innerHTML = '<li class="sys">Chat is offline right now.</li>'; }
  }
  function status(s) { live = s === 'live'; $('#tdot').className = 'dot ' + s; $('#tst').textContent = s === 'live' ? 'live' : s === 'poll' ? 'online' : 'connecting'; }
  let tries = 0; (function rt() { const sb = client(); if (!sb) { if (tries++ < 30) setTimeout(rt, 800); else status('poll'); return; }
    // same ping channel as the casino chat: a ping means "go look", the messages themselves always come from the database
    const ch = sb.channel('jk-chat', { config: { broadcast: { self: false } } }); let pend = 0;
    const nudge = full => { if (pend) return; pend = setTimeout(() => { pend = 0; full ? resync() : load(last); }, 200 + Math.random() * 600); };
    window.TalkPing = ev => { try { ch.send({ type: 'broadcast', event: ev, payload: {} }); } catch (e) {} };
    ch.on('broadcast', { event: 'new' }, () => nudge(false)).on('broadcast', { event: 'gone' }, () => nudge(true))
      .subscribe(s => { if (s === 'SUBSCRIBED') { status('live'); load(last); } else if (s !== 'JOINING') status('poll'); }); })();
  let tk = 0; setInterval(() => { tk++; if (!document.hidden && (!live || tk % 15 === 0)) (tk % 15 === 0 ? resync() : load(last)); list.querySelectorAll('time').forEach(t => { t.textContent = ago(t.dateTime); }); }, 6000);
  async function del(id) { try { const t = await JK.token(); const r = await fetch(JK.API + '/rest/v1/rpc/admin_action', { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delmsg', target: String(id) }) }); if (r.ok) { drop(id); window.TalkPing && TalkPing('gone'); } } catch (e) {} }
  $('#tf').onsubmit = async e => {
    e.preventDefault(); const v = inp.value.trim().slice(0, 200); if (!v) return; $('#ts').disabled = true;
    try { const t = await JK.token(); const r = await fetch(JK.API + '/rest/v1/messages?select=' + API_SEL, { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify({ body: v }) });
      let j = null; try { j = await r.json(); } catch (er) {}
      if (!r.ok) { const m = (j && j.message) || ''; throw new Error(/slow down/.test(m) ? 'Slow down a little' : /muted/.test(m) ? 'You are muted' : /frozen/.test(m) ? 'Chat is frozen' : 'Could not send'); }
      inp.value = ''; if (j && j[0]) { add(j[0], true); window.TalkPing && TalkPing('new'); }
    } catch (err) { pn.classList.remove('no'); void pn.offsetWidth; pn.classList.add('no'); inp.placeholder = err.message; setTimeout(() => { inp.placeholder = 'Say something nice'; }, 2500); }
    finally { $('#ts').disabled = false; inp.focus(); }
  };
  load(0);
  return { setOpen, get open() { return open; } };
}
