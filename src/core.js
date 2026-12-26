'use strict';
// Shared building blocks: configuration, database pool, validation helpers, auditing and email.
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const nodemailer = require('nodemailer');
const { sendResendEmail } = require('./resend');
const cloudinary = require('cloudinary').v2;
const { Pool, types } = require('pg');
const { roundMoney } = require('./basket-engine');

// Keep DATE columns as 'YYYY-MM-DD'. Converting them to JS dates shifts the day on servers east of UTC.
types.setTypeParser(1082, value => value);

const env = process.env;
const clamp = (value, min, max, fallback) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.max(min, Math.min(max, n)) : fallback; };
const PORT = Number(env.PORT || 10000);
const config = {
  PORT,
  IS_PROD: (env.NODE_ENV || 'development') === 'production',
  SESSION_SECRET: env.SESSION_SECRET || '',
  COOKIE_DOMAIN: (env.COOKIE_DOMAIN || '').trim(),
  APP_BASE_URL: (env.APP_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, ''),
  EMAIL_VERIFICATION_REQUIRED: String(env.EMAIL_VERIFICATION_REQUIRED || 'false').toLowerCase() === 'true',
  SUPPLIER_TTL_HOURS: clamp(env.SUPPLIER_AVAILABILITY_TTL_HOURS, 1, 168, 24),
  PAYMENT_WINDOW_MINUTES: clamp(env.ORDER_PAYMENT_WINDOW_MINUTES, 15, 1440, 120),
  QUOTE_WINDOW_HOURS: clamp(env.ORDER_QUOTE_WINDOW_HOURS, 1, 168, 24),
  PAYSTACK_SECRET_KEY: (env.PAYSTACK_SECRET_KEY || '').trim(),
  PAYSTACK_CURRENCY: (env.PAYSTACK_CURRENCY || 'NGN').trim().toUpperCase() || 'NGN',
  CLOUDINARY_READY: !!(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET),
  RESEND_API_KEY: (env.RESEND_API_KEY || '').trim(),
  BREVO_API_KEY: (env.BREVO_API_KEY || '').trim(), // Legacy fallback; Resend takes priority.
  MAIL_FROM: (env.MAIL_FROM || 'Olive Box <no-reply@mail.olivebox.ng>').trim()
};
config.PAYSTACK_CALLBACK_URL = (env.PAYSTACK_CALLBACK_URL || `${config.APP_BASE_URL}/payment/callback`).trim();
if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
if (config.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');
if (config.CLOUDINARY_READY) cloudinary.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET, secure: true });

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  ssl: config.IS_PROD ? { rejectUnauthorized: false } : undefined,
  max: Number(env.DB_POOL_MAX || 8), idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
});
pool.on('error', error => console.error('Unexpected PostgreSQL pool error:', error.message));

if (config.IS_PROD && /localhost/.test(config.APP_BASE_URL)) console.warn('APP_BASE_URL is not set, so links in emails and the payment return page will not work.');

// ---- transactions: always commit or roll back, and run "after commit" work (emails) only once data is safe ----
const txStore = new AsyncLocalStorage();
async function tx(work) {
  const client = await pool.connect();
  const after = [];
  let result;
  try {
    await client.query('BEGIN');
    result = await txStore.run(after, () => work(client));
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* connection already gone */ }
    throw error;
  } finally { client.release(); }
  for (const job of after) Promise.resolve().then(job).catch(e => console.error('After-commit job failed:', e.message));
  return result;
}
function afterCommit(job) {
  const queue = txStore.getStore();
  if (queue) queue.push(job); else Promise.resolve().then(job).catch(e => console.error('Background job failed:', e.message));
}

// ---- errors and validation ----
function httpError(status, message, code, details) { const e = new Error(message); e.status = status; e.expose = true; if (code) e.code = code; if (details) e.details = details; return e; }
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// Strips control characters PostgreSQL cannot store, then trims and caps the length.
const text = (v, max = 500) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const emailValue = v => text(v, 254).toLowerCase();
const validEmail = v => v.length <= 254 && /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]+$/.test(v);
// bcrypt only reads the first 72 bytes, so longer new passwords are refused rather than silently shortened.
const validNewPassword = v => typeof v === 'string' && v.length >= 12 && Buffer.byteLength(v, 'utf8') <= 72;
const PASSWORD_RULE = 'Use a password of 12 to 72 characters.';
const money = v => roundMoney(Number(v || 0));
const naira = v => `₦${Number(v || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
const isUUID = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
function idParam(req, label = 'record', key = 'id') { if (!isUUID(req.params[key])) throw httpError(404, `That ${label} was not found.`); return req.params[key]; }
const normalisePhone = v => text(v, 40).replace(/[\s()-]/g, '');
const validPhone = v => /^\+?\d{7,15}$/.test(v);
const isFiniteIn = (n, min, max) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
// Strict number reader: '' / null use the fallback; anything non-numeric, infinite or out of range is refused.
function num(value, { min = 0, max = 1e9, fallback, label = 'value' } = {}) {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!isFiniteIn(n, min, max) || (typeof value === 'string' && !value.trim())) throw httpError(400, `Enter a valid ${label}.`);
  return n;
}
const round3 = n => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const followsStep = (qty, step) => Math.abs(qty / step - Math.round(qty / step)) < 1e-4;
const sha256 = v => crypto.createHash('sha256').update(v).digest('hex');
const makeToken = () => crypto.randomBytes(32).toString('base64url');
const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = s => text(s, 180).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || crypto.randomUUID();

// ---- settings and audit ----
function parseJson(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') { try { return JSON.parse(value); } catch { return value; } }
  return value;
}
async function setting(key, fallback = null, db = pool) {
  const { rows } = await db.query('SELECT value FROM ob_settings WHERE key=$1', [key]);
  return rows.length ? parseJson(rows[0].value, fallback) : fallback;
}
const storeOpen = async (db = pool) => (await setting('store_open', false, db)) === true;
async function audit(actorId, action, entityType, entityId, before, after, req, db = pool) {
  await db.query(`INSERT INTO ob_audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data,ip_address) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::inet)`,
    [actorId || null, action, entityType, String(entityId || '').slice(0, 120), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, req?.ip || null]);
}

// ---- email ----
// Brevo's HTTPS API works on Render Free; SMTP remains available as a fallback on local/paid deployments.
let mailer = null;
if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD) {
  mailer = nodemailer.createTransport({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), secure: String(env.SMTP_SECURE || 'false') === 'true', auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }, connectionTimeout: 15000, socketTimeout: 20000 });
}
function parseMailSender(value) {
  const input = String(value || config.MAIL_FROM).trim();
  const match = input.match(/^(.*?)\s*<([^<>]+)>$/);
  return match
    ? { name: match[1].replace(/^\"|\"$/g, '').trim() || 'Olive Box', email: match[2].trim() }
    : { name: 'Olive Box', email: input };
}
async function sendMail(to, subject, paragraphs, action) {
  const body = paragraphs.map(p => `<p style="margin:0 0 14px">${escapeHtml(p)}</p>`).join('');
  const button = action ? `<p style="margin:22px 0"><a href="${escapeHtml(action.url)}" style="background:#0b3b2c;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">${escapeHtml(action.label)}</a></p><p style="margin:0 0 14px;font-size:13px;color:#5c6f66">Or open this link: ${escapeHtml(action.url)}</p>` : '';
  const html = `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#0c1f18;max-width:560px">${body}${button}<p style="margin:24px 0 0;font-size:13px;color:#5c6f66">Olive Box, delivered by Apere</p></div>`;
  const textContent = [...paragraphs, action ? action.url : ''].filter(Boolean).join('\n\n');

  // Prefer Resend's HTTPS API. This works on Render Free without SMTP ports.
  if (config.RESEND_API_KEY) {
    await sendResendEmail({ apiKey: config.RESEND_API_KEY, from: config.MAIL_FROM, to, subject, html, text: textContent });
    return true;
  }

  // Keep Brevo as a temporary fallback for deployments that have not moved to Resend yet.
  if (config.BREVO_API_KEY) {
    const sender = parseMailSender(config.MAIL_FROM);
    if (!validEmail(sender.email)) throw new Error('MAIL_FROM must contain a valid, verified sender email address.');
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': config.BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ sender, to: [{ email: to }], subject, htmlContent: html, textContent }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      let detail = '';
      try { const data = await response.json(); detail = [data.code, data.message].filter(Boolean).join(': ').slice(0, 240); } catch { /* provider returned no JSON detail */ }
      console.error(`Brevo transactional email failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
      throw new Error(`Brevo rejected the email (HTTP ${response.status}). Check the API key and verified sender in Brevo.`);
    }
    return true;
  }

  if (!mailer) return false;
  await mailer.sendMail({ from: config.MAIL_FROM, to, subject, html, text: textContent });
  return true;
}
// Fire-and-forget: email trouble must never fail or slow down the customer's action, or reveal whether an account exists.
const queueMail = (...args) => afterCommit(() => sendMail(...args));

module.exports = { config, pool, tx, afterCommit, httpError, asyncRoute, text, emailValue, validEmail, validNewPassword, PASSWORD_RULE, money, naira, isUUID, idParam, normalisePhone, validPhone, num, round3, followsStep, sha256, makeToken, escapeHtml, slugify, parseJson, setting, storeOpen, audit, hasMailer: () => !!(config.RESEND_API_KEY || config.BREVO_API_KEY || mailer), sendMail, queueMail, cloudinary };
