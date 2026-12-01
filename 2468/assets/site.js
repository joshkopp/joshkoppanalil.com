(() => {
  const hd = document.getElementById('hd'), nav = document.getElementById('nav'), burger = document.getElementById('burger');
  const groups = [...document.querySelectorAll('.ng')];
  const fine = matchMedia('(hover:hover) and (min-width:961px)');

  const close = except => groups.forEach(g => { if (g !== except) { g.classList.remove('open'); g.querySelector('.nb').setAttribute('aria-expanded', 'false') } });
  groups.forEach(g => {
    const b = g.querySelector('.nb');
    b.addEventListener('click', () => { const o = !g.classList.contains('open'); close(g); g.classList.toggle('open', o); b.setAttribute('aria-expanded', o) });
    let t;
    g.addEventListener('mouseenter', () => { if (!fine.matches) return; clearTimeout(t); close(g); g.classList.add('open'); b.setAttribute('aria-expanded', 'true') });
    g.addEventListener('mouseleave', () => { if (!fine.matches) return; t = setTimeout(() => { g.classList.remove('open'); b.setAttribute('aria-expanded', 'false') }, 160) });
  });
  document.addEventListener('click', e => { if (!e.target.closest('.ng')) close() });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { close(); setMenu(false); lbClose() } });

  // phone menu sits right under the header wherever the header is
  const setMenu = o => {
    nav.style.top = hd.getBoundingClientRect().bottom + 'px';
    nav.classList.toggle('open', o); burger.setAttribute('aria-expanded', o);
    document.body.style.overflow = o ? 'hidden' : '';
  };
  burger.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  addEventListener('resize', () => { if (innerWidth > 960 && nav.classList.contains('open')) setMenu(false) });

  // open the current page's group on phones so you can see where you are
  const cur = document.querySelector('.dd a[aria-current]');
  if (cur && !fine.matches) { const g = cur.closest('.ng'); g.classList.add('open'); g.querySelector('.nb').setAttribute('aria-expanded', 'true') }

  // photo lightbox
  const lb = document.getElementById('lb'), lbi = lb.querySelector('img');
  function lbClose() { lb.hidden = true; lbi.removeAttribute('src'); document.body.style.overflow = '' }
  document.addEventListener('click', e => {
    const a = e.target.closest('a.zoom'); if (!a) return;
    e.preventDefault(); lbi.src = a.href; lbi.alt = (a.querySelector('img') || {}).alt || ''; lb.hidden = false; document.body.style.overflow = 'hidden'; lb.querySelector('button').focus();
  });
  lb.addEventListener('click', e => { if (e.target !== lbi) lbClose() });
})();
