'use strict';
// HTML pages. Views are small bodies wrapped in a shared layout and rendered once at start-up.
const fs = require('node:fs');
const path = require('node:path');
const { asyncRoute } = require('./core');
const { currentUser, isShopper, isStaff } = require('./auth');
const VERSION = require('../package.json').version;

const VIEWS = path.join(__dirname, '..', 'views');
const read = name => fs.readFileSync(path.join(VIEWS, name), 'utf8');
const asset = p => `${p}?v=${VERSION}`; // changes with each release, so browsers never mix old scripts with new pages
function layout({ title, body, scripts, css = 'shop', bodyClass = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0b3b2c">
<meta name="robots" content="noindex,nofollow">
<title>${title}</title>
<link rel="icon" href="${asset('/assets/mark.svg')}" type="image/svg+xml">
<link rel="preload" href="/fonts/jakarta-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('/css/base.css')}">
<link rel="stylesheet" href="${asset(`/css/${css}.css`)}">
</head>
<body class="${bodyClass}">
${body}
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<noscript><p class="noscript">Olive Box needs JavaScript to work. Turn it on in your browser settings and reload this page.</p></noscript>
${['api', ...scripts].map(s => `<script src="${asset(`/js/${s}.js`)}" defer></script>`).join('\n')}
</body>
</html>`;
}
const shopPage = (view, title, script, active) => layout({ title: `${title} | Olive Box`, scripts: ['icons', ...(['shop', 'builder'].includes(script) ? ['art', 'scene'] : []), 'shell', script], bodyClass: 'has-tabs', body: read('_header.html').replace(`data-nav="${active}"`, `data-nav="${active}" aria-current="page"`).replace(`data-tab="${active}"`, `data-tab="${active}" aria-current="page"`).replace('<!--main-->', read(view)) });

const PAGES = {
  auth: layout({ title: 'Sign in | Olive Box', body: read('auth.html'), scripts: ['icons', 'auth', 'art', 'scene'], css: 'auth' }),
  reset: layout({ title: 'Choose a new password | Olive Box', body: read('reset-password.html'), scripts: ['icons', 'reset-password', 'art', 'scene'], css: 'auth' }),
  legal: layout({ title: 'Terms and privacy | Olive Box', body: read('legal.html'), scripts: ['legal'], css: 'auth', bodyClass: 'plain' }),
  notFound: layout({ title: 'Page not found | Olive Box', body: read('not-found.html'), scripts: [], css: 'auth', bodyClass: 'plain' }),
  shop: shopPage('shop.html', 'Shop', 'shop', 'shop'),
  builder: shopPage('builder.html', 'Fill my box', 'builder', 'builder'),
  checkout: shopPage('checkout.html', 'Checkout', 'checkout', 'checkout'),
  orders: shopPage('orders.html', 'Orders', 'orders', 'orders'),
  account: shopPage('account.html', 'Account', 'account', 'account'),
  opsLogin: layout({ title: 'Apere operations sign-in', body: read('ops-login.html'), scripts: ['icons', 'ops-auth'], css: 'auth' }),
  ops: layout({ title: 'Apere operations', body: read('ops.html'), scripts: ['icons', 'ops-core', 'ops-orders', 'ops-catalogue', 'ops-admin', 'ops'], css: 'ops', bodyClass: 'ops' })
};
const send = (res, page, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(PAGES[page]);

function register(app) {
  app.get('/', asyncRoute(async (req, res) => (isShopper(await currentUser(req)) ? res.redirect('/shop') : send(res, 'auth'))));
  app.get('/auth', (_req, res) => res.redirect('/'));
  for (const [url, page] of Object.entries({ '/shop': 'shop', '/build': 'builder', '/checkout': 'checkout', '/orders': 'orders', '/account': 'account' })) {
    app.get(url, asyncRoute(async (req, res) => (isShopper(await currentUser(req)) ? send(res, page) : res.redirect(`/?next=${encodeURIComponent(req.originalUrl.slice(0, 300))}`))));
  }
  const opsLogin = asyncRoute(async (req, res) => (isStaff(await currentUser(req)) ? res.redirect('/ops/dashboard') : send(res, 'opsLogin')));
  app.get(['/ops', '/ops/login'], opsLogin);
  app.get('/ops/dashboard', asyncRoute(async (req, res) => (isStaff(await currentUser(req)) ? send(res, 'ops') : res.redirect('/ops'))));
  app.get('/reset-password', (_req, res) => send(res, 'reset'));
  app.get(['/terms', '/privacy'], (_req, res) => send(res, 'legal'));
  app.get('/backoffice.html', (_req, res) => res.redirect('/ops'));
  app.get('/account.html', (_req, res) => res.redirect('/account'));
  app.get('/payment/return', (_req, res) => res.redirect('/orders'));
}
module.exports = { register, notFound: res => send(res, 'notFound', 404), VERSION };
