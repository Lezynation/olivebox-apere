'use strict';
(() => {
  OB.sessionScope = 'staff';
  const { esc, icon } = OB;
  const ROLES = { admin: 'Administrator', operations_manager: 'Operations manager', catalogue_manager: 'Catalogue manager', sourcing_operator: 'Sourcing operator', finance: 'Finance', customer_support: 'Customer support' };
  const STATUS = { submitted: ['New order', 'wait'], reviewing: ['Being reviewed', 'wait'], amended_pending_customer: ['Quote sent', 'info'], awaiting_payment: ['Awaiting payment', 'info'], confirmed: ['Paid', 'good'], sourcing: ['Sourcing', 'good'], picking: ['Picking', 'good'], packed: ['Packed', 'good'], out_for_delivery: ['Out for delivery', 'info'], delivered: ['Delivered', ''], cancelled: ['Cancelled', ''], cancellation_requested: ['Cancellation requested', 'bad'] };
  const PAY = { pending: ['Not paid', ''], initialised: ['Payment started', 'info'], paid: ['Paid', 'good'], failed: ['Payment failed', 'bad'], refund_pending: ['Refund due', 'bad'], refunded: ['Refunded', ''] };
  const tag = ([t, k]) => `<span class="tag ${k}">${esc(t)}</span>`;
  const ago = iso => { if (!iso) return ''; const m = Math.max(0, (Date.now() - new Date(iso)) / 60000); return m < 1 ? 'a moment' : m < 60 ? `${Math.floor(m)} min` : m < 1440 ? `${Math.floor(m / 60)} hr` : `${Math.floor(m / 1440)} day${m >= 2880 ? 's' : ''}`; };
  /** cols: [label, cell(row), className]. On phones each row becomes a card with these labels. */
  const table = (cols, rows, { empty = 'Nothing here yet.', go } = {}) => (rows.length ? `<div class="tw" tabindex="0" role="region" aria-label="List"><table><thead><tr>${cols.map(c => `<th class="${c[2] || ''}">${c[0]}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr ${go ? `data-go="${esc(go(r))}"` : ''}>${cols.map(c => `<td data-l="${c[0]}" class="${c[2] || ''}"><div>${c[1](r)}</div></td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<div class="box empty">${icon('list')}<p>${empty}</p></div>`);
  const title = (t, d = '', right = '') => `<div class="vh"><div><h1>${esc(t)}</h1>${d ? `<p>${esc(d)}</p>` : ''}</div>${right}</div>`;
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  let n = 0;
  const input = (name, label, value = '', { hint = '', cls = '', attrs = '' } = {}) => { const id = `f${++n}`; return `<div class="field ${cls}"><label for="${id}">${label}</label><input id="${id}" name="${name}" value="${esc(value ?? '')}" ${attrs}>${hint ? `<span class="hint">${hint}</span>` : ''}</div>`; };
  const number = (name, label, value, o = {}) => input(name, label, value, { ...o, attrs: `type="number" inputmode="decimal" step="any" min="0" ${o.attrs || ''}` });
  const area = (name, label, value = '', { hint = '', cls = 'full' } = {}) => { const id = `f${++n}`; return `<div class="field ${cls}"><label for="${id}">${label}</label><textarea id="${id}" name="${name}">${esc(value || '')}</textarea>${hint ? `<span class="hint">${hint}</span>` : ''}</div>`; };
  const select = (name, label, options, value, { hint = '', cls = '' } = {}) => { const id = `f${++n}`; return `<div class="field ${cls}"><label for="${id}">${label}</label><select id="${id}" name="${name}">${options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>${hint ? `<span class="hint">${hint}</span>` : ''}</div>`; };
  const check = (name, label, on, cls = 'full') => `<label class="check ${cls}"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><span>${label}</span></label>`;
  const api = (path, method, body) => OB.request(`/api/v2/admin/${path}`, method ? { method, body: body || {} } : undefined);
  const view = document.getElementById('view');
  OB.onSignedOut = () => location.replace('/ops');
  window.OPS = { count, ROLES, STATUS, PAY, tag, ago, table, title, input, number, area, select, check, api, view, pages: {}, me: null, can: (...r) => r.includes(OPS.me.role) };
})();
