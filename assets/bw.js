/* JK shutter: the logo pops on black, then the black splits into slats that slide away. Once per page per visit. */
(()=>{if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const k='jk-in:'+location.pathname;try{if(sessionStorage.getItem(k))return;sessionStorage.setItem(k,'1')}catch(_){}
  const n=7,el=document.createElement('div');el.className='jk-in';el.setAttribute('aria-hidden','true');
  let s='';for(let i=0;i<n;i++)s+=`<i style="top:${(i*100/n).toFixed(3)}%;height:${(100/n+.2).toFixed(3)}%;transition-delay:${(i*.035).toFixed(3)}s"></i>`;
  el.innerHTML=s+'<svg viewBox="32 32 136 136"><defs><mask id="jk-in-m" maskUnits="userSpaceOnUse" x="0" y="0" width="200" height="200"><rect width="200" height="200" fill="#fff"/><g fill="none" stroke="#000" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"><path d="M68 64 H96 V118 Q96 140 76 140 Q64 140 60 130"/><path d="M96 108 L138 64"/><path d="M114 89 L140 140"/></g></mask></defs><rect x="32" y="32" width="136" height="136" rx="34" fill="#fff" mask="url(#jk-in-m)"/></svg>';
  const add=()=>{(document.body||document.documentElement).append(el);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{el.classList.add('a');setTimeout(()=>el.classList.add('b'),480);setTimeout(()=>el.classList.add('done'),1200)}))};
  document.body?add():addEventListener('DOMContentLoaded',add);
  setTimeout(()=>el.classList.add('done'),3000);
})();
