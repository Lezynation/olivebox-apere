'use strict';
(() => {
  const $ = id => document.getElementById(id), { esc, money, qty, photo, icon, cart } = OB, BATCH = 25, FACE = { all: 'box-empty', staples: 'yam', vegetables: 'tomato', fruits: 'pineapple', protein: 'eggs', essentials: 'oil', other: 'carrot' };
  const params = new URLSearchParams(location.search), S = { products: [], categories: [], category: params.get('category') || 'all', q: params.get('q') || '', shown: BATCH };
  $('search').value = S.q;
  const words = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const matches = p => words(S.q).split(/\s+/).filter(Boolean).every(w => words(`${p.name} ${p.category} ${p.description}`).includes(w));
  const act = (p, big) => { const line = cart.find(p.id); return line ? OB.stepper(p.id, p.name, line.quantity, p.maximumQuantity, p.minimumQuantity) : big ? `<button class="btn main wide" type="button" data-add="${p.id}">Add ${qty(p.minimumQuantity)} ${esc(p.unit)} to basket</button>` : `<button class="plus" type="button" data-add="${p.id}" aria-label="Add ${esc(p.name)} to basket">${icon('plus')}</button>`; };
  const supply = p => (p.availabilityStatus === 'limited' ? '<span class="few">Only a little left</span>' : p.needsConfirmation ? 'Supply confirmed after you order' : '');
  const card = p => `<li class="good" data-tint="${esc(p.categorySlug)}"><button class="pic" type="button" data-open="${p.id}" aria-label="See ${esc(p.name)}, ${money(p.price)} per ${esc(p.unit)}">${photo(p.imageUrl, p.name)}</button><button class="name" type="button" data-open="${p.id}" tabindex="-1">${esc(p.name)}</button>${supply(p) ? `<p class="meta">${supply(p)}</p>` : ''}<p class="price">${money(p.price)}<small>per ${esc(p.unit)}</small></p><div class="act" data-act="${p.id}">${act(p)}</div></li>`;
  function paintCats() {
    const count = slug => S.products.filter(p => slug === 'all' || p.categorySlug === slug).length, cats = [{ slug: 'all', name: 'All food' }, ...S.categories.filter(c => count(c.slug))];
    $('cats').innerHTML = cats.map(c => `<li><button type="button" class="${c.slug === 'all' ? 'all' : ''}" data-tint="${esc(c.slug)}" data-cat="${esc(c.slug)}" aria-pressed="${S.category === c.slug}">${esc(c.name)}<small>${count(c.slug)} item${count(c.slug) === 1 ? '' : 's'}</small><img src="/art/${FACE[c.slug] || 'carrot'}.webp" alt=""></button></li>`).join('');
  }
  function paintGoods() {
    const found = S.products.filter(p => (S.category === 'all' || p.categorySlug === S.category) && matches(p)), host = $('goods'); host.removeAttribute('aria-busy');
    if (!S.products.length) { host.innerHTML = `<div class="empty"><img src="/art/box-empty.webp" alt=""><h2>The shelves are being stocked</h2><p>There is nothing on sale right now. Please check back soon.</p></div>`; return; }
    if (!found.length) { host.innerHTML = `<div class="empty">${icon('search')}<h2>No match for "${esc(S.q)}"</h2><p>Check the spelling or try a shorter word.</p><button class="btn sm" type="button" id="clearSearch">Show all food</button></div>`; return; }
    const list = found.slice(0, S.shown); let html = '';
    if (S.category === 'all' && !S.q) for (const c of S.categories) { const g = list.filter(p => p.categorySlug === c.slug); if (g.length) html += `<section class="aisle"><h2>${esc(c.name)}</h2><ul class="goods">${g.map(card).join('')}</ul></section>`; }
    else html = `<section class="aisle"><h2>${S.q ? `${found.length} result${found.length === 1 ? '' : 's'} for "${esc(S.q)}"` : esc(S.categories.find(c => c.slug === S.category)?.name || '')}</h2><ul class="goods">${list.map(card).join('')}</ul></section>`;
    if (found.length > S.shown) html += `<div class="empty"><button class="btn" type="button" id="showMore">Show ${Math.min(BATCH, found.length - S.shown)} more</button></div>`;
    host.innerHTML = html;
  }
  function openProduct(id) {
    const p = S.products.find(x => x.id === id); if (!p) return;
    const d = OB.dialog($('productDialog'), `<div class="dlg"><div class="dlg-head"><h2>${esc(p.name)}</h2><button class="iconbtn" type="button" data-close aria-label="Close">${icon('close')}</button></div><div class="dlg-body"><div class="pdp" data-tint="${esc(p.categorySlug)}"><div class="pic">${photo(p.imageUrl, p.name)}</div><div class="stack"><p class="price">${money(p.price)}<small>per ${esc(p.unit)}</small></p><p>${esc(p.description) || `Sold per ${esc(p.unit)}.`}</p><p class="quiet small">Order from ${qty(p.minimumQuantity)} to ${qty(p.maximumQuantity)} ${esc(p.unit)}${p.quantityStep !== 1 ? `, in steps of ${qty(p.quantityStep)}` : ''}. ${p.needsConfirmation ? 'We will confirm supply with the farm or seller after you order.' : ''}</p><div data-act="${p.id}" data-big>${act(p, true)}</div></div></div></div></div>`);
    d.setAttribute('aria-label', p.name);
  }
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-add],[data-open],[data-cat],#clearSearch,#showMore'); if (!t) return;
    if (t.dataset.add) { const p = S.products.find(x => x.id === t.dataset.add), host = t.parentElement; OB.fly(host.closest('.good,.pdp')?.querySelector('.pic')); cart.set(p, p.minimumQuantity); host.querySelector('[data-inc]')?.focus({ preventScroll: true }); }
    else if (t.dataset.open) openProduct(t.dataset.open);
    else if (t.dataset.cat) { S.category = t.dataset.cat; S.shown = BATCH; paintCats(); paintGoods(); sync(); const top = document.querySelector('.cats').getBoundingClientRect().top + scrollY - 100; if (scrollY > top) scrollTo({ top }); }
    else if (t.id === 'clearSearch') { S.q = $('search').value = ''; S.category = 'all'; paintCats(); paintGoods(); sync(); }
    else { S.shown += BATCH; paintGoods(); }
  });
  function sync() { const u = new URLSearchParams(); if (S.category !== 'all') u.set('category', S.category); if (S.q) u.set('q', S.q); history.replaceState(null, '', `/shop${u.size ? `?${u}` : ''}`); }
  let typing; $('search').addEventListener('input', e => { clearTimeout(typing); typing = setTimeout(() => { S.q = e.target.value.trim(); S.category = 'all'; S.shown = BATCH; paintCats(); paintGoods(); sync(); }, 150); });
  OB.onBasket(() => document.querySelectorAll('[data-act]').forEach(h => { const p = S.products.find(x => x.id === h.dataset.act); if (!p) return; const focus = h.contains(document.activeElement) && (document.activeElement.hasAttribute('data-inc') ? '[data-inc]' : '[data-dec]'); const html = act(p, 'big' in h.dataset); if (h.dataset.h === html) return; const same = h.querySelector('.step') && cart.find(p.id); h.dataset.h = html; h.innerHTML = html; if (same) h.querySelector('.step').style.animation = 'none'; if (focus) (h.querySelector(focus) || h.querySelector('button')).focus({ preventScroll: true }); }));
  $('budgetForm').addEventListener('submit', e => { e.preventDefault(); location.href = `/build?budget=${$('budgetInput').value}`; });
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: 'numeric', hour12: false }).format(new Date())); OB.ready.then(u => { if (u) $('hi').textContent = `Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${u.name.split(' ')[0]}`; });
  const slider = $('budgetInput'), box = OB.scene($('heroScene')), level = () => { const v = Number(slider.value); slider.style.setProperty('--p', `${(v - slider.min) / (slider.max - slider.min) * 100}%`); OB.roll($('budgetOut'), v); }; let shown = 0;
  const pour = () => { const n = Math.round(3 + 13 * ((slider.value - slider.min) / (slider.max - slider.min)) ** .7); if (n !== shown) { shown = n; box.mix(n); } }; slider.addEventListener('input', () => { level(); pour(); }); level(); pour();
  (async () => {
    try {
      const d = await OB.request('/api/v2/store/catalog'); S.products = d.products; S.categories = d.categories; if (S.category !== 'all' && !S.products.some(p => p.categorySlug === S.category)) S.category = 'all'; await OB.basketLoaded; paintCats(); paintGoods();
      const notes = []; if (!d.storeOpen) notes.push(`<div class="note warn">${icon('info')}<div><strong>We are not taking orders right now</strong>You can still fill your basket. It will be saved for when we open.</div></div>`);
      $('notices').innerHTML = notes.join('');
      const { orders } = await OB.request('/api/v2/customer/orders'), wait = orders.find(o => o.status === 'amended_pending_customer' || (o.status === 'awaiting_payment' && o.paymentStatus !== 'paid'));
      if (wait) $('notices').insertAdjacentHTML('beforeend', `<div class="note done">${icon('truck')}<div><strong>${wait.status === 'awaiting_payment' ? 'Your order is ready to pay for' : wait.quoteExpired ? 'Your quote has expired' : 'Your quote is ready'}</strong>${money(wait.total)} for ${wait.items.length} item${wait.items.length === 1 ? '' : 's'}. <a href="/orders?order=${wait.id}">${wait.status === 'awaiting_payment' ? 'Pay now' : 'Take a look'}</a></div></div>`);
    } catch (e) { if (!S.products.length) { $('goods').innerHTML = `<div class="empty">${icon('alert')}<h2>The shop didn't load</h2><p>${esc(e.message)}</p><button class="btn" type="button" id="reload">Try again</button></div>`; $('reload').addEventListener('click', () => location.reload()); } }
  })();
})();
