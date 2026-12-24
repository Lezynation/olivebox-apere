'use strict';
(() => {
  const $ = id => document.getElementById(id), { esc, money, qty, photo, icon, cart } = OB, HUES = { staples: '#d9a441', vegetables: '#2fa65e', fruits: '#ffab1a', protein: '#ff7a5c', essentials: '#a57be0' }, SPARE = ['#54a8dc', '#3bb8a3', '#e88ab8'], whole = v => money(Math.round(v));
  let people = 4, result = null, edited = false, original = null, reduced = false;
  const budgetOf = () => Number($('budget').value.replace(/[^\d]/g, '')), left = () => Math.round((result.budget - spent()) * 100) / 100, spent = () => result.items.reduce((s, i) => s + Math.round(i.unitPrice * i.quantity * 100) / 100, 0);
  const format = () => { const d = String(budgetOf() || '').slice(0, 7); $('budget').value = d ? Number(d).toLocaleString('en-NG') : ''; };
  const start = new URLSearchParams(location.search).get('budget'); if (/^\d{1,7}$/.test(start || '')) { $('budget').value = start; format(); } $('budget').addEventListener('input', () => { format(); slide(); });
  const slider = $('slide'), slide = () => { slider.value = budgetOf(); paintSlide(); }, paintSlide = () => slider.style.setProperty('--p', `${(slider.value - slider.min) / (slider.max - slider.min) * 100}%`); slider.addEventListener('input', () => { $('budget').value = Number(slider.value).toLocaleString('en-NG'); paintSlide(); }); slide();
  const box = OB.scene($('buildScene')); box.mix(0);
  const setPeople = n => { people = Math.max(1, Math.min(20, n)); $('people').textContent = people; $('fewer').disabled = people === 1; $('more').disabled = people === 20; };
  $('fewer').addEventListener('click', () => setPeople(people - 1)); $('more').addEventListener('click', () => setPeople(people + 1)); setPeople(people);
  let names = {}, order = []; const name = slug => names[slug] || slug.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
  function paint(redraw) {
    if (result) box.from(result.items);
    const host = $('result'); if (!result.items.length) { host.innerHTML = `<div class="empty"><img src="/art/box-empty.webp" alt=""><h2>You took everything out</h2><p>Fill the box again, or change the budget.</p></div>`; return; }
    const total = spent(), over = total > result.budget, groups = result.allocations.map((a, i) => ({ ...a, colour: HUES[a.category] || SPARE[i % SPARE.length], items: result.items.filter(x => x.categoryKey === a.category) })).filter(g => g.items.length || g.target).sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
    for (const g of groups) g.spent = g.items.reduce((s, x) => s + x.unitPrice * x.quantity, 0);
    const missing = result.unfilledCategories.filter(x => x !== 'other').map(name);
    host.innerHTML = `<div class="sheet"><h2 class="quiet">Your suggested box</h2><p class="price big" id="boxTotal">${money(total)}</p><div class="meter" role="img" aria-label="${money(total)} of ${money(result.budget)} used">${groups.filter(g => g.spent).map(g => `<i data-c="${g.colour}" data-w="${g.spent / Math.max(result.budget, total) * 100}"></i>`).join('')}${!over && left() > 0 ? `<i class="left" data-w="${left() / result.budget * 100}"></i>` : ''}</div>
    ${over ? `<div class="note bad">${icon('alert')}<div>You are ${money(total - result.budget)} over your ${money(result.budget)} budget.</div></div>` : `<p>${left() > 0 ? `<strong>${money(left())}</strong> of your ${money(result.budget)} is left over. We only add food you are likely to use.` : 'This uses your whole budget.'}</p>`}
    ${missing.length ? `<div class="note">${icon('info')}<div>We have no ${esc(missing.join(' or ').toLowerCase())} in supply today, so we shared that part of your budget across the rest.</div></div>` : ''}${reduced ? `<div class="note warn">${icon('info')}<div>This box covers fewer food groups than we would like. A slightly bigger budget gives you more variety.</div></div>` : ''}
    <ul class="shares">${groups.map(g => `<li data-tint="${esc(g.category)}"><small>${esc(name(g.category))}</small><strong>${money(g.spent)}</strong><small>of about ${whole(g.target)}</small></li>`).join('')}</ul>
    <ul data-own-steps>${result.items.map(i => `<li class="line"><span class="thumb" data-tint="${esc(i.categoryKey)}">${photo(i.imageUrl, i.name, true)}</span><div class="what"><strong>${esc(i.name)}</strong><span>${money(i.unitPrice)} per ${esc(i.unit)}</span></div><span class="amt">${money(i.unitPrice * i.quantity)}</span><div class="ctl">${OB.stepper(i.productId, i.name, i.quantity, i.max, i.min, true)}</div></li>`).join('')}</ul>
    <button class="btn main wide" type="button" id="use">Put this in my basket</button><details><summary>How we chose this</summary><ul class="stack small quiet">${result.explanation.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details></div>`;
    host.querySelectorAll('[data-c]').forEach(e => e.style.setProperty('--c', e.dataset.c)); host.querySelectorAll('[data-w]').forEach(e => { e.style.width = `${e.dataset.w}%`; if (redraw) e.style.animation = 'none'; });
  }
  $('result').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.inc || b.dataset.dec) {
      const id = b.dataset.inc || b.dataset.dec, i = result.items.find(x => x.productId === id), n = Math.round((i.quantity + (b.dataset.inc ? i.step : -i.step)) * 1000) / 1000;
      if (n < i.min) result.items = result.items.filter(x => x !== i); else if (n <= i.max) i.quantity = n; edited = true; paint(true); $('result').querySelector(`[data-${b.dataset.inc ? 'inc' : 'dec'}="${id}"]`)?.focus(); return;
    }
    if (b.id === 'accept') return build(true);
    if (b.id === 'use') {
      let mode = 'replace';
      if (cart.items.length) { const v = await OB.ask({ title: 'You already have a basket', fields: `<div class="opt"><label><input type="radio" name="mode" value="add" checked><span><strong>Add to it</strong><br><span class="quiet">Keep the ${cart.items.length} item${cart.items.length === 1 ? '' : 's'} already there</span></span></label><label><input type="radio" name="mode" value="replace"><span><strong>Start fresh</strong><br><span class="quiet">Replace what is there with this box</span></span></label></div>`, confirm: 'Continue' }); if (!v) return; mode = v.mode; }
      const items = result.items.map(i => ({ ...i }));
      if (mode === 'add') for (const c of cart.items) { const same = items.find(i => i.productId === c.productId); if (same) same.quantity = Math.min(same.max, same.quantity + c.quantity); else items.push(c); }
      await OB.busy(b, async () => { await cart.replace(items); edited = false; OB.openBasket(); });
    }
  });
  async function build(accept = false) {
    const amount = budgetOf(); if (!amount || amount < 1000) { OB.toast('Enter a budget of at least ₦1,000.'); $('budget').focus(); return; }
    if (edited && !(await OB.ask({ title: 'Replace your changes?', text: 'You changed this box by hand. Filling it again starts from scratch.', confirm: 'Fill it again', cancel: 'Keep my changes' }))) return;
    await OB.busy($('fill'), async () => {
      const excluded = [...$('leaveOut').querySelectorAll('input:checked')].map(i => i.value);
      try { result = await OB.request('/api/v2/store/basket-suggest', { method: 'POST', body: { budget: amount, householdSize: people, excludedCategories: excluded, profileId: $('profile').value || undefined, acceptReducedCoverage: accept } }); reduced = result.reducedCoverage; edited = false; paint(); if (matchMedia('(max-width:899px)').matches) $('result').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      catch (e) {
        if (e.code !== 'REDUCED_COVERAGE') throw e;
        $('result').innerHTML = `<div class="panel hot"><h2>That budget is a little tight</h2><p>${esc(e.message)}</p><p>We can fill it with ${esc(e.details.categories.map(name).join(', ').toLowerCase())}, or you can raise the budget for more variety.</p><div class="row"><button class="btn main" type="button" id="accept">Fill it anyway</button></div></div>`; $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, { onError: e => { result = null; $('result').innerHTML = `<div class="empty">${icon('alert')}<h2>We couldn't fill that box</h2><p>${esc(e.message)}</p></div>`; $('result').scrollIntoView({ block: 'nearest' }); } });
  }
  $('buildForm').addEventListener('submit', e => { e.preventDefault(); build(); });
  window.addEventListener('beforeunload', e => { if (edited) e.preventDefault(); });
  (async () => {
    const [c, p] = await Promise.all([OB.request('/api/v2/store/catalog'), OB.request('/api/v2/store/basket-profiles')]); names = Object.fromEntries(c.categories.map(x => [x.slug, x.name])); order = c.categories.map(x => x.slug); const stocked = new Set(c.products.map(x => x.categorySlug));
    $('leaveOut').innerHTML = c.categories.filter(x => stocked.has(x.slug)).map(x => `<label><input type="checkbox" value="${esc(x.slug)}"><span>${esc(x.name)}</span></label>`).join('');
    if (p.profiles.length > 1) { $('profileField').hidden = false; } $('profile').innerHTML = p.profiles.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    if (start) build();
  })().catch(e => OB.toast(e.message));
})();
