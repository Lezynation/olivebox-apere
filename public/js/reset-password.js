'use strict';
(() => {
  const token = new URLSearchParams(location.search).get('token'), alert = document.getElementById('alert'), form = document.getElementById('resetForm'), say = (t, k = 'bad') => { alert.textContent = t; alert.className = `note ${k}`; alert.hidden = false; };
  history.replaceState(null, '', '/reset-password'); // keep the link out of browser history
  if (!token) { form.hidden = true; say('This link is incomplete. Open the full link from your email, or ask for a new one from the sign-in page.'); }
  form.addEventListener('submit', e => { e.preventDefault(); OB.busy(form.querySelector('[type=submit]'), async () => { const password = form.elements.password.value; if (password.length < 12) throw new Error('Use at least 12 characters.'); const d = await OB.request('/api/v2/auth/reset-password', { method: 'POST', body: { token, password } }); form.hidden = true; alert.innerHTML = `<div><strong>Password updated</strong><a href="${d.staff ? '/ops' : '/'}">Sign in with your new password</a></div>`; alert.className = 'note done'; alert.hidden = false; }, { onError: x => say(x.message) }); });
})();
