'use strict';
(() => {
  let csrf = null;
  // A page change that overtakes a running transition is normal, not an error.
  for (const e of ['pageswap', 'pagereveal']) addEventListener(e, ({ viewTransition: v }) => { if (v) for (const p of [v.ready, v.finished, v.updateCallbackDone]) p?.catch(() => {}); });
  const OB = window.OB = window.OB || {};
  // Set to 'staff' by the operations entry scripts before the first API call; customer is the default.
  OB.sessionScope = OB.sessionScope || 'customer';
  const fail = (message, extra) => Object.assign(new Error(message), extra);
  async function call(url, options) {
    try { return await fetch(url, { credentials: 'same-origin', ...options }); }
    catch { throw fail(navigator.onLine === false ? 'You are offline. Check your connection and try again.' : 'We could not reach Olive Box. Check your connection and try again.', { code: 'NETWORK' }); }
  }
  async function token() {
    if (csrf) return csrf;
    const csrfPath = OB.sessionScope === 'staff' ? '/api/v2/auth/staff/csrf' : '/api/v2/security/csrf';
    const r = await call(csrfPath, { headers: { Accept: 'application/json' } });
    csrf = (await r.json().catch(() => ({}))).csrfToken;
    if (!csrf) throw fail('We could not start a secure session. Reload the page and try again.');
    return csrf;
  }
  async function request(url, { method = 'GET', body } = {}, retried = false) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    if (method !== 'GET') headers['X-CSRF-Token'] = await token();
    const r = await call(url, { method, headers, body }), data = await r.json().catch(() => ({ error: 'Something went wrong. Please try again.' }));
    if (data.csrfToken) csrf = data.csrfToken;
    if (r.ok) return data;
    // A new session was issued in another tab: fetch its token and repeat once. The server did not act on the first try.
    if (data.code === 'CSRF' && !retried) { csrf = null; return request(url, { method, body: typeof body === 'string' ? JSON.parse(body) : body }, true); }
    if (r.status === 401 && OB.onSignedOut && data.code !== 'BAD_CREDENTIALS') OB.onSignedOut();
    throw fail(data.error || 'Something went wrong. Please try again.', { status: r.status, code: data.code, details: data.details });
  }
  const nf = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 });
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const day = (iso, opts) => { if (!iso) return ''; const d = /^\d{4}-\d\d-\d\d$/.test(iso) ? new Date(`${iso}T12:00:00Z`) : new Date(iso); return d.toLocaleDateString('en-NG', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', ...opts }); };
  const time = iso => (iso ? new Date(iso).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
  let timer;
  function toast(message) {
    const el = document.getElementById('toast'); el.textContent = message;
    // Shown in the top layer so it is visible above open dialogs.
    const open = [...document.querySelectorAll('dialog[open]')].pop(); (open || document.body).append(el);
    el.classList.add('show'); clearTimeout(timer); timer = setTimeout(() => el.classList.remove('show'), Math.max(3200, message.length * 60));
  }
  /** Runs an action from a button: blocks double taps, shows progress and reports errors. */
  async function busy(button, work, { onError } = {}) {
    if (button && button.getAttribute('aria-busy') === 'true') return undefined;
    if (button) { button.setAttribute('aria-busy', 'true'); button.disabled = true; }
    try { return await work(); } catch (e) { if (onError) onError(e); else toast(e.message); return undefined; } finally { if (button) { button.removeAttribute('aria-busy'); button.disabled = false; } }
  }
  function dialog(el, html) {
    el.innerHTML = html; if (OB.paintIcons) OB.paintIcons(el);
    if (!el.dataset.wired) { el.dataset.wired = '1'; el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-close]')) el.close(); }); }
    if (!el.open) el.showModal();
    return el;
  }
  const head = title => `<div class="dlg-head"><h2>${esc(title)}</h2><button class="iconbtn" type="button" data-close aria-label="Close"><span data-icon="close"></span></button></div>`;
  /** Asks a question in a dialog. Resolves to null if dismissed, otherwise to the values typed in. */
  function ask({ title, text = '', fields = '', confirm = 'Continue', cancel = 'Go back', danger = false, wide = false, submit }) {
    return new Promise(resolve => {
      const el = document.createElement('dialog'); if (wide) el.className = 'big'; el.setAttribute('aria-label', title); document.body.append(el); let result = null;
      dialog(el, `<form class="dlg" novalidate>${head(title)}<div class="dlg-body stack">${text ? `<p>${esc(text)}</p>` : ''}${fields}<div class="note bad" role="alert" hidden></div></div><div class="dlg-foot"><button class="btn" type="button" data-close>${esc(cancel)}</button><button class="btn main ${danger ? 'warn' : ''}" type="submit">${esc(confirm)}</button></div></form>`);
      el.querySelector('form').addEventListener('submit', e => {
        e.preventDefault(); const form = e.target, f = new FormData(form), v = Object.fromEntries(f.entries()); form.querySelectorAll('input[type=checkbox]').forEach(c => { v[c.name] = c.checked; });
        const alert = form.querySelector('[role=alert]'); alert.hidden = true;
        busy(form.querySelector('[type=submit]'), async () => { result = submit ? (await submit(v, form)) ?? v : v; el.close(); }, { onError: x => { alert.textContent = x.message; alert.hidden = false; alert.scrollIntoView({ block: 'nearest' }); } });
      });
      el.addEventListener('close', () => { const t = document.getElementById('toast'); if (el.contains(t)) document.body.append(t); el.remove(); resolve(result); });
    });
  }
  document.addEventListener('close', e => { const t = document.getElementById('toast'); if (e.target.contains && e.target.contains(t)) document.body.append(t); }, true);
  // Product photos that fail to load fall back to the neutral "no photo" picture.
  const initials = n => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const noPhoto = (small, name) => `<span class="nophoto"><b aria-hidden="true">${esc(initials(name))}</b>${small ? '' : 'Photo coming soon'}</span>`;
  const photo = (url, name, small) => (url ? `<img src="${esc(url)}" alt="${small ? '' : esc(name)}" loading="lazy" decoding="async" ${small ? 'data-small' : ''} data-n="${esc(name)}">` : noPhoto(small, name));
  document.addEventListener('error', e => { if (e.target.tagName === 'IMG' && e.target.dataset.n !== undefined) { const s = document.createElement('span'); s.innerHTML = noPhoto('small' in e.target.dataset, e.target.dataset.n); e.target.replaceWith(s.firstElementChild); } }, true);
  document.querySelectorAll('.pass').forEach(p => { const b = document.createElement('button'), i = p.querySelector('input'); b.type = 'button'; b.textContent = 'Show'; b.setAttribute('aria-label', 'Show password'); b.addEventListener('click', () => { const on = i.type === 'password'; i.type = on ? 'text' : 'password'; b.textContent = on ? 'Hide' : 'Show'; b.setAttribute('aria-label', on ? 'Hide password' : 'Show password'); }); p.append(b); });
  const signOut = to => {
    const path = OB.sessionScope === 'staff' ? '/api/v2/auth/staff/logout' : '/api/v2/auth/logout';
    return request(path, { method: 'POST', body: {} }).catch(() => {}).finally(() => location.replace(to));
  };
  const tint = c => String(c || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-');
  Object.assign(OB, { tint, request, esc, money: v => `₦${nf.format(Number(v || 0))}`, qty: v => nf.format(Number(v)), day, time, toast, busy, dialog, head, ask, photo, signOut });
})();
