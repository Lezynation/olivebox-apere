'use strict';
(() => {
  OB.sessionScope = 'staff';
  const alert = document.getElementById('alert'), form = document.getElementById('opsLogin'), say = (t, k = 'bad') => { alert.textContent = t; alert.className = `note ${k}`; alert.hidden = !t; };
  form.addEventListener('submit', e => { e.preventDefault(); say(''); const f = Object.fromEntries(new FormData(form)); OB.busy(form.querySelector('[type=submit]'), async () => { if (!f.email || !f.password) throw new Error('Enter your work email and password.'); await OB.request('/api/v2/auth/staff/login', { method: 'POST', body: f }); location.replace('/ops/dashboard'); }, { onError: x => say(x.message) }); });
  document.getElementById('forgot').addEventListener('click', e => { const email = form.elements.email.value.trim(); if (!email) return say('Type your work email above first, then choose "Forgot your password?" again.'); OB.busy(e.target, async () => say((await OB.request('/api/v2/auth/staff/forgot-password', { method: 'POST', body: { email } })).message, 'done'), { onError: x => say(x.message) }); });
})();
