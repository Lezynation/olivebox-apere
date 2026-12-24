'use strict';
(() => {
  const $ = id => document.getElementById(id), { esc, money, qty, icon, day } = OB; let addresses = [], plans = [], saved = [];
  $('signOut').addEventListener('click', e => OB.busy(e.target, () => OB.signOut('/')));
  const onSubmit = (id, work) => $(id).addEventListener('submit', e => { e.preventDefault(); OB.busy(e.target.querySelector('[type=submit]'), () => work(Object.fromEntries(new FormData(e.target)), e.target)); });
  onSubmit('profileForm', async f => { await OB.request('/api/v2/customer/profile', { method: 'PATCH', body: { name: f.name, phone: f.phone } }); $('hello').textContent = f.name; OB.toast('Details saved.'); });
  onSubmit('passwordForm', async (f, form) => { if (f.newPassword.length < 12) throw new Error('Your new password needs at least 12 characters.'); const d = await OB.request('/api/v2/customer/password', { method: 'POST', body: f }); form.reset(); OB.toast(d.message); });
  async function loadAddresses() {
    addresses = (await OB.request('/api/v2/customer/addresses')).addresses;
    $('addressList').innerHTML = addresses.length ? addresses.map(a => `<div class="card stack"><div class="row"><strong>${esc(a.label)}</strong>${a.is_default ? '<span class="tag good">Default</span>' : ''}${a.deliverable ? '' : '<span class="tag bad">Outside our delivery areas</span>'}</div><p>${esc(OB.addressText(a))}<br><span class="quiet">${esc(a.recipient_name)}, ${esc(a.phone)}</span></p><div class="row"><button class="link" type="button" data-edit="${a.id}">Edit</button><button class="link warn" type="button" data-del="${a.id}">Delete</button></div></div>`).join('') : '<p class="quiet">No addresses yet. Add one to see delivery times and fees.</p>';
  }
  const STATE = { pending: ['wait', 'Starts after first payment'], active: ['good', 'Running'], paused: ['', 'Paused'], cancelled: ['', 'Stopped'] };
  async function loadPlans() {
    plans = (await OB.request('/api/v2/customer/subscriptions')).subscriptions;
    $('planList').innerHTML = plans.length ? plans.map(p => `<div class="card stack"><div class="row between"><h3>${OB.frequency[p.frequency]}, about ${money(p.estimate)}</h3><span class="tag ${STATE[p.status][0]}">${STATE[p.status][1]}</span></div><p>${esc(p.items.map(i => `${i.name} (${qty(i.quantity)} ${i.unit})`).join(', '))}</p>${p.status === 'cancelled' ? '' : `<p class="quiet">Next delivery ${esc(day(p.nextDeliveryDate, { weekday: 'long', month: 'long' }))}${p.addressLabel ? ` to ${esc(p.addressLabel)}` : ''}. We send a quote before each one.</p><div class="row">${p.status === 'active' ? `<button class="btn sm" type="button" data-plan="${p.id}" data-act="skip">Skip next</button><button class="btn sm" type="button" data-plan="${p.id}" data-act="paused">Pause</button>` : ''}${p.status === 'paused' ? `<button class="btn sm" type="button" data-plan="${p.id}" data-act="active">Resume</button>` : ''}<button class="btn sm" type="button" data-plan="${p.id}" data-act="address">Change address</button><button class="btn sm" type="button" data-plan="${p.id}" data-act="items">Use my current basket</button><button class="link warn" type="button" data-plan="${p.id}" data-act="cancelled">Stop</button></div>`}</div>`).join('') : '<p class="quiet">Choose "Every week" or "Every month" at checkout and we will prepare the same basket each time.</p>';
  }
  async function loadSaved() {
    saved = (await OB.request('/api/v2/customer/saved-baskets')).baskets;
    $('savedList').innerHTML = saved.length ? saved.map(b => `<div class="card stack"><div class="row between"><strong>${esc(b.name)}</strong><span class="price">${money(b.subtotal)}</span></div><p class="quiet">${esc(b.items.map(i => i.name).join(', ')) || 'Nothing here is available today.'}${b.unavailable ? ` ${b.unavailable} item${b.unavailable === 1 ? ' is' : 's are'} not available today.` : ''}</p><div class="row"><button class="btn sm" type="button" data-use="${b.id}" ${b.items.length ? '' : 'disabled'}>Put in my basket</button><button class="link warn" type="button" data-drop="${b.id}">Delete</button></div></div>`).join('') : '<p class="quiet">Save a basket from the shop to order it again in one tap.</p>';
  }
  $('addAddress').addEventListener('click', async () => { const a = await OB.editAddress().catch(e => OB.toast(e.message)); if (a) { await loadAddresses(); OB.toast('Address saved.'); } });
  async function plan(id, act) {
    const p = plans.find(x => x.id === id), patch = body => OB.request(`/api/v2/customer/subscriptions/${id}`, { method: 'PATCH', body });
    if (act === 'skip') { const d = await OB.request(`/api/v2/customer/subscriptions/${id}/skip`, { method: 'POST', body: {} }); OB.toast(`Skipped. Your next delivery is ${day(d.nextDeliveryDate)}.`); }
    else if (act === 'cancelled') { if (!(await OB.ask({ title: 'Stop this repeat order?', text: 'We will not prepare it again. Orders already placed still go ahead.', confirm: 'Stop repeat order', cancel: 'Keep it', danger: true }))) return; await patch({ status: act }); }
    else if (act === 'address') { const ok = addresses.filter(a => a.deliverable); const v = await OB.ask({ title: 'Where should it go?', fields: `<div class="opt">${ok.map(a => `<label><input type="radio" name="addressId" value="${a.id}" ${a.id === p.addressId ? 'checked' : ''}><span><strong>${esc(a.label)}</strong><br>${esc(OB.addressText(a))}</span></label>`).join('') || 'Add an address first.'}</div>`, confirm: 'Save', submit: f => patch({ addressId: f.addressId }) }); if (!v) return; }
    else if (act === 'items') { if (!OB.cart.items.length) throw new Error('Your basket is empty. Fill it in the shop first, then come back.'); if (!(await OB.ask({ title: 'Replace what is in this repeat order?', text: `From the next delivery it will contain: ${OB.cart.items.map(i => `${i.name} (${qty(i.quantity)} ${i.unit})`).join(', ')}.`, confirm: 'Replace', submit: () => patch({ items: OB.cart.items.map(i => ({ productId: i.productId, quantity: i.quantity })) }) }))) return; OB.toast('Repeat order updated.'); }
    else await patch({ status: act });
    await loadPlans();
  }
  document.querySelector('.acct').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const s = b.dataset;
    if (s.edit) { const a = await OB.editAddress(addresses.find(x => x.id === s.edit)).catch(x => OB.toast(x.message)); if (a) { await loadAddresses(); OB.toast('Address saved.'); } }
    else if (s.del) { const v = await OB.ask({ title: 'Delete this address?', confirm: 'Delete', cancel: 'Keep it', danger: true, submit: () => OB.request(`/api/v2/customer/addresses/${s.del}`, { method: 'DELETE', body: {} }) }); if (v) loadAddresses(); }
    else if (s.plan) OB.busy(b, () => plan(s.plan, s.act));
    else if (s.use) OB.busy(b, async () => { const x = saved.find(y => y.id === s.use), rest = OB.cart.items.filter(c => !x.items.some(i => i.productId === c.productId)); await OB.cart.replace([...rest, ...x.items]); OB.openBasket(); });
    else if (s.drop) { const v = await OB.ask({ title: 'Delete this saved basket?', confirm: 'Delete', cancel: 'Keep it', danger: true, submit: () => OB.request(`/api/v2/customer/saved-baskets/${s.drop}`, { method: 'DELETE', body: {} }) }); if (v) loadSaved(); }
  });
  OB.ready.then(async u => {
    $('hello').textContent = u.name; $('face').textContent = u.name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase(); $('mail').textContent = u.email; const f = $('profileForm').elements; f.name.value = u.name; f.phone.value = u.phone; f.email.value = u.email;
    const fail = id => e => { $(id).innerHTML = `<p class="quiet">${esc(e.message)}</p>`; }; await Promise.all([loadAddresses().catch(fail('addressList')), loadPlans().catch(fail('planList')), loadSaved().catch(fail('savedList'))]); if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
    const i = await OB.request('/api/v2/public/info'), c = [i.supportPhone && `<a href="tel:${esc(i.supportPhone)}">${esc(i.supportPhone)}</a>`, i.supportEmail && `<a href="mailto:${esc(i.supportEmail)}">${esc(i.supportEmail)}</a>`].filter(Boolean); $('contact').innerHTML = `${c.length ? `Contact us: ${c.join(' or ')}. ` : ''}<a href="/terms">Terms</a> and <a href="/privacy">privacy</a>.`;
  }).catch(e => OB.toast(e.message));
})();
