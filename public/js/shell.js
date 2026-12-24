'use strict';
// Shared by every customer page: the basket, address form and small building blocks.
(() => {
  const $ = id => document.getElementById(id), { esc, money, qty, photo, icon } = OB;
  OB.onSignedOut = () => location.replace(`/?next=${encodeURIComponent(location.pathname + location.search)}`);
  const stepper = (id, name, value, max, min, small) => `<div class="step ${small ? 'sm' : ''}" role="group" aria-label="Quantity of ${esc(name)}"><button type="button" data-dec="${id}" aria-label="${value <= min ? 'Remove' : 'Less'} ${esc(name)}">${icon(value <= min ? 'bin' : 'minus')}</button><output>${qty(value)}</output><button type="button" data-inc="${id}" aria-label="More ${esc(name)}" ${value >= max ? 'disabled' : ''}>${icon('plus')}</button></div>`;
  const round = n => Math.round(n * 1000) / 1000;

  // ---- basket: shows changes immediately, saves in the background, and always ends on the server's version ----
  const cart = {
    items: [], ready: false, saving: null, dirty: false,
    get subtotal() { return this.items.reduce((s, i) => s + Math.round(i.unitPrice * i.quantity * 100) / 100, 0); },
    find(id) { return this.items.find(i => i.productId === id); },
    accept(d) { this.items = d.items || []; this.ready = true; if (d.notices && d.notices.length) OB.toast(d.notices.join(' ')); paint(); },
    async load() { this.accept(await OB.request('/api/v2/store/cart')); },
    set(product, quantity) {
      const id = product.productId || product.id, line = this.find(id), max = product.max ?? product.maximumQuantity, min = product.min ?? product.minimumQuantity;
      quantity = round(quantity);
      if (quantity < min) this.items = this.items.filter(i => i.productId !== id);
      else if (quantity > max) { OB.toast(`${qty(max)} ${product.unit} is the most you can order today.`); return; }
      else if (line) line.quantity = quantity;
      else this.items.push({ productId: id, name: product.name, imageUrl: product.imageUrl, unit: product.unit, category: product.category, unitPrice: product.price ?? product.unitPrice, quantity, step: product.step ?? product.quantityStep, min, max });
      paint(); this.save();
    },
    replace(items) { this.items = items; paint(); return this.save(); },
    save() {
      this.dirty = true;
      if (!this.saving) this.saving = (async () => {
        try {
          while (this.dirty) {
            await new Promise(r => setTimeout(r, 180)); this.dirty = false;
            const d = await OB.request('/api/v2/store/cart', { method: 'PUT', body: { items: this.items.map(i => ({ productId: i.productId, quantity: i.quantity })) } });
            if (!this.dirty) this.accept(d);
          }
        } catch (e) { this.dirty = false; OB.toast(`${e.message} Your last basket change was not saved.`); await this.load().catch(() => {}); } finally { this.saving = null; }
      })();
      return this.saving;
    }
  };
  const lineHtml = i => `<li class="line"><span class="thumb" data-tint="${esc(OB.tint(i.category))}">${photo(i.imageUrl, i.name, true)}</span><div class="what"><strong>${esc(i.name)}</strong><span>${money(i.unitPrice)} per ${esc(i.unit)}</span></div><span class="amt">${money(i.unitPrice * i.quantity)}</span><div class="ctl">${stepper(i.productId, i.name, i.quantity, i.max, i.min, true)}</div></li>`;
  function basketHtml(closable) {
    const n = cart.items.length;
    return `<div class="dlg"><div class="dlg-head"><h2>Your basket</h2>${`<button class="iconbtn" type="button" data-close aria-label="Close basket">${icon('close')}</button>`}</div><div class="dlg-body">${n ? `<ul>${cart.items.map(lineHtml).join('')}</ul><div class="row between"><button class="link" type="button" data-save-basket>Save for later</button><button class="link warn" type="button" data-empty>Empty basket</button></div>` : `<div class="empty"><img src="/art/box-empty.webp" alt=""><h2>Your box is waiting</h2><p>Add food from the shop, or let us fill your box from a budget.</p>${location.pathname === '/build' ? '' : '<a class="btn sm" href="/build">Fill my box</a>'}</div>`}</div>${n ? `<div class="dlg-foot"><div class="sums"><div class="total"><span>Food total</span><span class="price">${money(cart.subtotal)}</span></div><p class="small quiet">Delivery is added at checkout. You approve the final price before you pay.</p><a class="btn lime wide" href="/checkout">Go to checkout</a></div></div>` : ''}</div>`;
  }
  const still = matchMedia('(prefers-reduced-motion:reduce)');
  /** Counts a price up or down to its new value. */
  function roll(el, to) {
    const from = Number(el.dataset.v || 0); el.dataset.v = to; if (still.matches || from === to || !el.isConnected) { el.textContent = money(to); return; }
    const t0 = performance.now(), id = el.dataset.r = String(t0); (function step(t) { if (el.dataset.r !== id) return; const k = Math.min(1, (t - t0) / 520), e = 1 - (1 - k) ** 4; el.textContent = money(Math.round(from + (to - from) * e)); if (k < 1) requestAnimationFrame(step); else el.textContent = money(to); })(t0);
  }
  /** Sends a copy of the photo flying into the basket. */
  function fly(from) {
    if (still.matches || !from || !from.animate) return; const a = from.getBoundingClientRect(), dock = $('basketBar'), goal = dock && !dock.hidden ? $('basketPile') : $('openBasket'), b = goal.getBoundingClientRect(), s = Math.min(a.width, 150), f = document.createElement('div'); f.className = 'flyer'; const img = from.querySelector('img'); if (img) f.append(img.cloneNode());
    Object.assign(f.style, { left: `${a.left + a.width / 2 - s / 2}px`, top: `${a.top + a.height / 2 - s / 2}px`, width: `${s}px`, height: `${s}px` }); document.body.append(f); const dx = b.left + b.width / 2 - a.left - a.width / 2, dy = b.top + b.height / 2 - a.top - a.height / 2;
    f.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${dx * .45}px,${Math.min(dy * .45, 0) - 90}px) scale(.72)`, opacity: 1, offset: .5 }, { transform: `translate(${dx}px,${dy}px) scale(.2)`, opacity: .5 }], { duration: 620, easing: 'cubic-bezier(.4,.1,.4,1)' }).onfinish = () => { f.remove(); const c = $('basketCount'); c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); };
  }
  const watchers = [];
  function paint() {
    const n = cart.items.length, drawer = $('basketDrawer'), bar = $('basketBar');
    $('basketCount').textContent = n; $('basketCount').setAttribute('aria-label', `${n} item${n === 1 ? '' : 's'}`);
    if (bar) { bar.hidden = !n || location.pathname !== '/shop'; $('basketBarText').textContent = `${n} item${n === 1 ? '' : 's'} in your box`; roll($('basketBarTotal'), cart.subtotal); $('basketPile').innerHTML = cart.items.slice(-3).map(i => `<span data-tint="${esc(OB.tint(i.category))}">${i.imageUrl ? photo(i.imageUrl, i.name, true) : esc(i.name[0])}</span>`).join(''); }
    for (const [el, closable] of [[drawer.open ? drawer : null, true]]) if (el) {
      const active = el.contains(document.activeElement) ? document.activeElement : null, key = active && ['data-inc', 'data-dec'].find(k => active.hasAttribute(k)), id = key && active.getAttribute(key), scroll = el.querySelector('.dlg-body')?.scrollTop;
      el.innerHTML = basketHtml(closable); if (scroll) el.querySelector('.dlg-body').scrollTop = scroll;
      if (key) el.querySelector(`[${key}="${id}"]`)?.focus();
    }
    watchers.forEach(w => w());
  }
  function openBasket() { const d = $('basketDrawer'); OB.dialog(d, basketHtml(true)); }
  $('openBasket').addEventListener('click', openBasket); if ($('basketBar')) $('basketBar').addEventListener('click', openBasket);
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-inc],[data-dec],[data-empty],[data-save-basket]'); if (!b || b.closest('[data-own-steps]')) return;
    if (b.hasAttribute('data-empty')) { if (await OB.ask({ title: 'Empty your basket?', text: 'This takes everything out.', confirm: 'Empty basket', cancel: 'Keep it', danger: true })) cart.replace([]); return; }
    if (b.hasAttribute('data-save-basket')) { const v = await OB.ask({ title: 'Save this basket', text: 'Find it later in your account and order it again in one tap.', fields: '<div class="field"><label for="bn">Name</label><input id="bn" name="name" maxlength="80" value="My usual shop"></div>', confirm: 'Save basket', submit: v => OB.request('/api/v2/customer/saved-baskets', { method: 'POST', body: { name: v.name, items: cart.items } }) }); if (v) OB.toast('Basket saved to your account.'); return; }
    const id = b.dataset.inc || b.dataset.dec, line = cart.find(id); if (!line) return;
    cart.set(line, b.dataset.inc ? line.quantity + line.step : line.quantity - line.step);
  });
  window.addEventListener('pageshow', e => { if (e.persisted) cart.load().catch(() => {}); });

  // ---- search works from every page ----
  $('searchForm').addEventListener('submit', e => { e.preventDefault(); if (location.pathname !== '/shop') location.href = `/shop?q=${encodeURIComponent($('search').value.trim())}`; else $('search').blur(); });

  // ---- address form: areas come from our delivery zones, so an address we cannot reach is never saved ----
  let zones;
  OB.zones = async () => { zones = zones || (await OB.request('/api/v2/store/delivery-zones')).zones; return zones; };
  OB.editAddress = async (a = null) => {
    const list = await OB.zones(), areas = list.flatMap(z => (z.areas && z.areas.length ? z.areas : [null]).map(area => ({ zone: z, area }))).sort((x, y) => (x.area || x.zone.name).localeCompare(y.area || y.zone.name));
    if (!list.length) { OB.toast('Delivery areas are not set up yet. Please check back soon.'); return null; }
    const chosen = areas.findIndex(x => a && x.zone.id === a.zone_id && (x.area === null || x.area.toLowerCase() === a.area.toLowerCase())), f = (name, label, value, extra = '', cls = '') => `<div class="field ${cls}"><label for="ad-${name}">${label}</label><input id="ad-${name}" name="${name}" value="${esc(value || '')}" ${extra}></div>`;
    return OB.ask({ title: a ? 'Edit address' : 'Add a delivery address', wide: true, confirm: 'Save address', cancel: 'Cancel',
      fields: `<div class="grid2"><div class="field full"><label for="ad-area">Delivery area</label><select id="ad-area" name="areaIndex"><option value="">Choose your area</option>${areas.map((x, i) => `<option value="${i}" ${i === chosen ? 'selected' : ''}>${esc(x.area || `${x.zone.name} (all areas)`)}, ${money(x.zone.fee)} delivery</option>`).join('')}</select><span class="hint">Not listed? We don't deliver there yet.</span></div><div class="field full" id="ad-freeWrap" hidden><label for="ad-free">Your area or neighbourhood</label><input id="ad-free" name="freeArea" value="${esc(a ? a.area : '')}"></div>${f('addressLine', 'House number and street', a?.address_line, 'autocomplete="street-address"', 'full')}${f('landmark', 'Nearest landmark (optional)', a?.landmark, '', 'full')}${f('recipientName', 'Who will receive it?', a?.recipient_name || OB.me?.name, 'autocomplete="name"')}${f('phone', 'Their phone number', a?.phone || OB.me?.phone, 'type="tel" inputmode="tel" autocomplete="tel"')}${f('label', 'Name this address', a?.label || 'Home', 'maxlength="40"')}${f('instructions', 'Delivery instructions (optional)', a?.delivery_instructions, 'placeholder="Gate code, estate rules"')}<label class="check full"><input type="checkbox" name="isDefault" ${!a || a.is_default ? 'checked' : ''}><span>Use this address by default</span></label></div>`,
      submit: async v => {
        const pick = areas[v.areaIndex]; if (!pick || v.areaIndex === '') throw new Error('Choose your delivery area.');
        const body = { ...v, zoneId: pick.zone.id, area: pick.area || v.freeArea, city: a?.city || 'Lagos', state: pick.zone.state };
        return (await OB.request(a ? `/api/v2/customer/addresses/${a.id}` : '/api/v2/customer/addresses', { method: a ? 'PATCH' : 'POST', body })).address;
      } });
  };
  document.addEventListener('change', async e => { if (e.target.id !== 'ad-area') return; const o = e.target.selectedOptions[0]; document.getElementById('ad-freeWrap').hidden = !/\(all areas\)/.test(o.textContent); });
  const DAY = { one_time: 'Just once', weekly: 'Every week', fortnightly: 'Every two weeks', monthly: 'Every month' };
  Object.assign(OB, { roll, fly, cart, stepper, onBasket: w => watchers.push(w), openBasket, basketLoaded: cart.load().catch(e => OB.toast(e.message)), frequency: DAY,
    ready: OB.request('/api/v2/auth/me').then(d => { if (!d.user) OB.onSignedOut(); OB.me = d.user; return d.user; }),
    addressText: a => [a.addressLine || a.address_line, a.area, a.city].filter(Boolean).join(', ') });
  paint();
})();
