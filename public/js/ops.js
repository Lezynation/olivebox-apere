'use strict';
(() => {
  const { esc, icon, ask, toast } = OB, { pages, view, ROLES, input } = OPS, $ = id => document.getElementById(id), ORDER = ['home', 'orders', 'help', 'repeat', 'products', 'sourcing', 'suppliers', 'basket', 'customers', 'delivery', 'team', 'settings', 'log'];
  let ticket = 0; const mine = () => ORDER.filter(k => !pages[k].roles || pages[k].roles.includes(OPS.me.role));
  const parse = () => { const [path, query = ''] = location.hash.slice(1).split('?'), [page, arg] = path.split('/'); return { page: mine().includes(page) ? page : 'home', arg: arg && /^[\w-]{36}$/.test(arg) ? arg : null, params: new URLSearchParams(query) }; };
  OPS.go = to => { if (location.hash === `#${to}`) show(); else location.hash = to; };
  const items = (keys, short) => keys.map(k => `<button type="button" data-to="${k}" ${OPS.page === k ? 'aria-current="page"' : ''}>${icon(pages[k].icon)}${short && pages[k].short || pages[k].title}</button>`).join('');
  function chrome() { $('menu').innerHTML = items(mine()); const main = mine().slice(0, 4); $('foot').innerHTML = `${items(main, true)}<button type="button" data-more ${main.includes(OPS.page) ? '' : 'aria-current="page"'}>${icon('menu')}More</button>`; $('barTitle').textContent = pages[OPS.page].title; document.title = `${pages[OPS.page].title} | Apere operations`; }
  async function show({ quiet = false } = {}) {
    if (!OPS.me) return; // still signing in; the first page is shown once we know who this is
    const { page, arg, params } = parse(), me = ++ticket, moved = OPS.page !== page || OPS.arg !== arg; OPS.page = page; OPS.arg = arg; chrome(); if (moved && !quiet) { view.innerHTML = '<div class="skel"></div>'; scrollTo(0, 0); }
    try { const d = await pages[page].load(arg, params); if (me !== ticket) return; view.innerHTML = pages[page].render(d, arg, params); if (pages[page].after) pages[page].after(); }
    catch (e) { if (me !== ticket) return; view.innerHTML = `<div class="box empty">${icon('alert')}<h2>This page didn't load</h2><p>${esc(e.message)}</p><button class="btn" type="button" data-retry>Try again</button></div>`; }
  }
  OPS.refresh = () => show({ quiet: true });
  function openMenu() { OB.dialog($('menuDialog'), `<div class="dlg"><div class="dlg-head"><h2>Menu</h2><button class="iconbtn" type="button" data-close aria-label="Close">${icon('close')}</button></div><div class="dlg-body"><nav class="menu">${items(mine())}</nav><hr class="sep"><p class="quiet small">${esc(OPS.me.name)}, ${ROLES[OPS.me.role]}</p><button class="link" type="button" data-me>Change password</button><br><button class="link" type="button" data-out>Sign out</button></div></div>`); }
  $('openMenu').addEventListener('click', openMenu);
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-to],[data-go],[data-more],[data-retry],[data-out],[data-me]'); if (!b || (b.dataset.go && e.target.closest('a,button,details'))) return;
    if (b.dataset.to || b.dataset.go) { $('menuDialog').close(); OPS.go(b.dataset.to || b.dataset.go); } else if ('more' in b.dataset) openMenu(); else if ('retry' in b.dataset) show(); else if ('out' in b.dataset) OB.signOut('/ops');
    else { $('menuDialog').close(); const v = await ask({ title: 'Change your password', fields: `${input('currentPassword', 'Current password', '', { attrs: 'type="password" autocomplete="current-password"' })}${input('newPassword', 'New password', '', { attrs: 'type="password" autocomplete="new-password"', hint: 'At least 12 characters. Other devices are signed out.' })}`, confirm: 'Change password', submit: x => OPS.api('password', 'POST', x) }); if (v) toast(v.message); }
  });
  // Order and queue rows open with the keyboard too.
  view.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('tr[data-go]')) OPS.go(e.target.dataset.go); });
  new MutationObserver(() => view.querySelectorAll('tr[data-go]:not([tabindex])').forEach(r => { r.tabIndex = 0; })).observe(view, { childList: true, subtree: true });
  window.addEventListener('hashchange', () => show());
  setInterval(() => { if (document.visibilityState === 'visible' && !document.querySelector('dialog[open]') && !OPS.arg && ['home', 'orders', 'help'].includes(OPS.page) && !view.contains(document.activeElement)) OPS.refresh(); }, 45000);
  OB.request('/api/v2/auth/staff/me').then(d => { if (!d.user || !ROLES[d.user.role]) return location.replace('/ops'); OPS.me = d.user; $('me').textContent = `${d.user.name}, ${ROLES[d.user.role]}`; return show(); }).catch(e => { view.innerHTML = `<div class="box empty"><p>${esc(e.message)}</p></div>`; });
})();
