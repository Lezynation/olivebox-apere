'use strict';
(() => {
  const $ = id => document.getElementById(id), params = new URLSearchParams(location.search), alert = $('alert');
  const say = (text, kind = 'bad') => { alert.textContent = text; alert.className = `note ${kind}`; alert.hidden = !text; };
  const next = () => { const v = params.get('next') || ''; return /^\/(shop|build|checkout|orders|account)(\?[\w=&%-]*)?$/.test(v) ? v : '/shop'; };
  const views = { login: ['Welcome back', 'Sign in to shop and follow your orders.'], register: ['Create your account', 'It takes about a minute.'], forgot: ['Reset your password', 'We will email you a link that works for one hour.'] };
  function show(view) {
    say(''); for (const v of Object.keys(views)) $(`${v}Form`).hidden = v !== view;
    document.querySelector('.seg').hidden = view === 'forgot'; $('tabLogin').setAttribute('aria-selected', view === 'login'); $('tabRegister').setAttribute('aria-selected', view === 'register'); [$('heading').textContent, $('intro').textContent] = views[view];
  }
  $('tabLogin').addEventListener('click', () => show('login')); $('tabRegister').addEventListener('click', () => show('register')); $('backToLogin').addEventListener('click', () => show('login'));
  $('forgot').addEventListener('click', () => { $('forgotEmail').value = $('loginEmail').value; show('forgot'); $('forgotEmail').focus(); });
  const wire = (id, work) => $(id).addEventListener('submit', e => { e.preventDefault(); say(''); const f = Object.fromEntries(new FormData(e.target)); OB.busy(e.target.querySelector('[type=submit]'), () => work(f), { onError: x => say(x.message) }); });
  const need = (ok, message) => { if (!ok) throw new Error(message); };
  wire('loginForm', async f => { need(f.email && f.password, 'Enter your email and password.'); await OB.request('/api/v2/auth/customer/login', { method: 'POST', body: f }); location.replace(next()); });
  wire('registerForm', async f => {
    need(f.name.trim(), 'Enter your full name.'); need(f.email.trim(), 'Enter your email address.'); need(f.phone.trim(), 'Enter your phone number.'); need(f.password.length >= 12, `Your password needs at least 12 characters. It has ${f.password.length}.`); need(f.terms, 'Please agree to the terms and privacy notice to continue.');
    const d = await OB.request('/api/v2/auth/customer/register', { method: 'POST', body: { name: f.name, email: f.email, phone: f.phone, password: f.password } });
    if (d.user) location.replace(next()); else { show('login'); say(d.message, 'done'); }
  });
  wire('forgotForm', async f => { need(f.email.trim(), 'Enter your email address.'); const d = await OB.request('/api/v2/auth/forgot-password', { method: 'POST', body: { email: f.email } }); say(d.message, 'done'); });
  if (params.get('verified') === '1') say('Your email is verified. You can sign in now.', 'done');
  if (params.get('verified') === '0') say('That link has expired or was already used. Sign in and we will send a new one.');
  if (params.get('next')) say('Please sign in to continue.', '');
  if (location.hash === '#register') show('register');
  OB.request('/api/v2/public/info').then(i => { const parts = []; if (i.supportPhone) parts.push(`<a href="tel:${OB.esc(i.supportPhone)}">Call ${OB.esc(i.supportPhone)}</a>`); if (i.supportEmail) parts.push(`<a href="mailto:${OB.esc(i.supportEmail)}">${OB.esc(i.supportEmail)}</a>`); if (parts.length) $('contact').innerHTML = `Need help? ${parts.join(' or ')}`; }).catch(() => {});
})();
