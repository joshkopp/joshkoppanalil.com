// Lap records: one best lap per player per circuit, kept in Supabase through the JK account.
const JK = () => window.JK;
export const LB = { rec: {}, loaded: false };
const fmt = ms => { if (!ms) return '–:––.–––'; const t = ms / 1000, m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(3); };
export const fmtMs = fmt;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// world record + my best for every circuit (one small call, used by the circuit cards)
export async function loadRecords() { try { LB.rec = await JK().rpc('gp_records') || {}; LB.loaded = true; } catch (e) {} return LB.rec; }

// only send laps that beat what's already on the board for me
export async function submitLap(track, sec, team, wet) {
  const ms = Math.round(sec * 1000), mine = LB.rec[track] && LB.rec[track].mine; if (mine && ms >= mine) return null;
  try { const r = await JK().rpc('gp_submit_lap', { t: track, ms, team, wet: !!wet });
    if (r && r.best) { const cur = LB.rec[track] || {}; LB.rec[track] = { ...cur, mine: r.best }; if (!cur.ms || r.best < cur.ms) LB.rec[track] = { ...LB.rec[track], ms: r.best, name: JK().name }; } return r; }
  catch (e) { return { error: e.message }; }
}

// the leaderboard sheet
export function openBoard(tracks, start, click) {
  let el = document.getElementById('lbv'); if (!el) { el = document.createElement('div'); el.id = 'lbv'; el.className = 'ov'; document.body.append(el); }
  let cur = start;
  const paint = async () => {
    el.innerHTML = `<div class="card lbc"><div class="lbh"><h3>Lap records</h3><button class="lbx" aria-label="Close">✕</button></div>
      <div class="lbt">${Object.entries(tracks).map(([id, d]) => `<button data-t="${id}" class="${id === cur ? 'on' : ''}">${esc(d.name)}</button>`).join('')}</div>
      <div class="lbl2">${esc(tracks[cur].name)} · fastest valid lap per driver</div><ol class="lbr"><li class="lbs">Loading…</li></ol><div class="lbme"></div>
      <p class="lbn">Every valid lap counts, in any mode. Cut a corner and the lap is deleted.</p></div>`;
    el.classList.add('on');
    el.querySelector('.lbx').onclick = () => { click && click(); el.classList.remove('on'); };
    el.onclick = e => { if (e.target === el) el.classList.remove('on'); };
    el.querySelectorAll('.lbt button').forEach(b => b.onclick = () => { click && click(); cur = b.dataset.t; paint(); });
    el.querySelector('.lbt .on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    try { const r = await JK().rpc('gp_board', { t: cur, n: 20 }); if (cur !== el.querySelector('.lbt .on')?.dataset.t) return;
      const top = r.top || [], lead = top[0] && top[0].ms;
      el.querySelector('.lbr').innerHTML = top.length ? top.map((x, k) => `<li class="${x.me ? 'me' : ''}" style="animation-delay:${k * 35}ms"><b>${x.rank}</b><span>${esc(x.name)}${x.wet ? ' <i title="Set in the rain">🌧</i>' : ''}</span><em>${fmt(x.ms)}</em><small>${k ? '+' + ((x.ms - lead) / 1000).toFixed(3) : ''}</small></li>`).join('')
        : '<li class="lbs">No laps yet. Be the first on the board.</li>';
      el.querySelector('.lbme').innerHTML = r.me ? `Your best <b>${fmt(r.me.ms)}</b> · <b>#${r.me.rank}</b> of ${r.total}` : `${r.total ? r.total + ' driver' + (r.total > 1 ? 's' : '') + ' on the board · ' : ''}you haven't set a lap here yet`; }
    catch (e) { el.querySelector('.lbr').innerHTML = '<li class="lbs">Couldn’t load the board. Sign in to the JK lobby and try again.</li>'; }
  };
  paint();
}
