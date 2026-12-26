'use strict';
// Starts the real server against a throwaway database, with Paystack and email replaced by local fakes.
// Refuses to run unless TEST_DATABASE_URL points at a local database whose name contains "test".
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const { isStaffSessionRequest } = require('../../src/session-scope');
const url = process.env.TEST_DATABASE_URL || '';
let safe = false; try { const u = new URL(url); safe = ['localhost', '127.0.0.1'].includes(u.hostname) && /test/.test(u.pathname); } catch { /* not set */ }
const PORT = 4600 + Math.floor(Math.random() * 300), BASE = `http://localhost:${PORT}`, FAKE = `http://127.0.0.1:${PORT + 1000}`, SECRET = 'sk_test_fake', MAIL = path.join(os.tmpdir(), `ob-mail-${PORT}.log`);
class Client {
  constructor(ip) {
    this.sessions = {
      customer: { jar: {}, csrf: null },
      staff: { jar: {}, csrf: null }
    };
    this.ip = ip;
  }
  get csrf() {
    return this.sessions.customer.csrf;
  }
  scope(u) {
    return isStaffSessionRequest(u) ? 'staff' : 'customer';
  }

  async raw(method, u, body, headers = {}) {
    const session = this.sessions[this.scope(u)];
    const h = {
      accept: 'application/json',
      cookie: Object.entries(session.jar)
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
      ...(this.ip ? { 'x-forwarded-for': this.ip } : {}),
      ...headers
    };

    if (
      body !== undefined &&
      typeof body !== 'string' &&
      !(body instanceof FormData) &&
      !Buffer.isBuffer(body)
    ) {
      h['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }

    const r = await fetch(BASE + u, {
      method,
      headers: h,
      body,
      redirect: 'manual'
    });

    for (const c of r.headers.getSetCookie()) {
      const [k, ...v] = c.split(';')[0].split('=');
      session.jar[k] = v.join('=');
    }

    const t = await r.text();
    let data;
    try {
      data = JSON.parse(t);
    } catch {
      data = t;
    }

    if (data?.csrfToken) session.csrf = data.csrfToken;
    else if (r.status === 401) session.csrf = null;

    return { status: r.status, data, headers: r.headers };
  }

  async send(method, u, body) {
    const scope = this.scope(u);
    const session = this.sessions[scope];

    const csrfUrl = scope === 'staff'
      ? '/api/v2/auth/staff/csrf'
      : '/api/v2/security/csrf';

    if (!session.csrf) {
      await this.raw('GET', csrfUrl);
    }

    return this.raw(method, u, body, {
      origin: BASE,
      'x-csrf-token': session.csrf
    });
  }

  get(u) {
    return this.raw('GET', u);
  }

  post(u, b = {}) {
    return this.send('POST', u, b);
  }

  patch(u, b = {}) {
    return this.send('PATCH', u, b);
  }

  put(u, b = {}) {
    return this.send('PUT', u, b);
  }

  del(u) {
    return this.send('DELETE', u, {});
  }
}
const db = safe ? new Pool({ connectionString: url, max: 3 }) : null;
let child;
async function start(env = {}, { reset = true } = {}) {
  if (reset) await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  fs.writeFileSync(MAIL, '');
  child = spawn(process.execPath, ['-r', path.join(__dirname, 'fake-providers.js'), path.join(__dirname, '..', '..', 'server.js')], { env: { PATH: process.env.PATH, NODE_ENV: 'development', PORT: String(PORT), DATABASE_URL: url, SESSION_SECRET: 'x'.repeat(40), BOOTSTRAP_ADMIN_EMAIL: 'admin@test.ng', BOOTSTRAP_ADMIN_PASSWORD: 'AdminPassword123', APP_BASE_URL: BASE, PAYSTACK_SECRET_KEY: SECRET, SMTP_HOST: 'x', SMTP_USER: 'x', SMTP_PASSWORD: 'x', FAKE_PORT: String(PORT + 1000), NM_PATH: require.resolve('nodemailer'), MAIL_LOG: MAIL, DOTENV_CONFIG_PATH: '/dev/null', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) return { log: () => log }; } catch { /* starting */ } if (child.exitCode !== null) break; await new Promise(r => setTimeout(r, 100)); }
  throw new Error(`Server did not start:\n${log}`);
}
async function stop() { if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(r => child.on('exit', r)); } }
const provider = body => fetch(FAKE, { method: 'POST', body: JSON.stringify(body || {}) }).then(r => r.json());
async function mail(to, match) { for (let i = 0; i < 30; i++) { const m = fs.readFileSync(MAIL, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.to === to && (!match || match.test(x.subject))).pop(); if (m) return m; await new Promise(r => setTimeout(r, 50)); } return null; }
const webhook = (event, { sign = true, secret = SECRET } = {}) => { const body = JSON.stringify(event); return fetch(`${BASE}/api/v2/webhooks/paystack`, { method: 'POST', headers: { 'content-type': 'application/json', ...(sign ? { 'x-paystack-signature': crypto.createHmac('sha512', secret).update(body).digest('hex') } : {}) }, body }); };
module.exports = { safe, db, Client, BASE, start, stop, provider, mail, webhook };
