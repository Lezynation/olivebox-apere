'use strict';
require('dotenv').config({ quiet: true });

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const connectPgSimple = require('connect-pg-simple');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const multer = require('multer');
const { config, pool, text, emailValue, validEmail, asyncRoute } = require('./src/core');
const auth = require('./src/auth');
const { isStaffSessionRequest } = require('./src/session-scope');
const pages = require('./src/pages');
const { maybeSweep } = require('./src/sweep');
const { buildBalancedBasket } = require('./src/basket-engine');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.set('query parser', 'simple');
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'https:', 'data:', 'blob:'], connectSrc: ["'self'"], fontSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
    upgradeInsecureRequests: config.IS_PROD ? [] : null
  } },
  crossOriginEmbedderPolicy: false
}));

// Files and the health check are served before sessions so they never touch session storage.
app.use(express.static(path.join(__dirname, 'public'), { index: false, dotfiles: 'ignore', maxAge: config.IS_PROD ? '1h' : 0, etag: true }));
app.get('/api/health', asyncRoute(async (_req, res) => { await pool.query('SELECT 1'); res.json({ status: 'ok', database: 'connected', version: pages.VERSION }); }));

app.use('/api/v2/webhooks/paystack', express.raw({ type: () => true, limit: '200kb' }));
app.use(express.json({ limit: '300kb' }));
app.use((req, _res, next) => { if (!Buffer.isBuffer(req.body) && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) req.body = {}; next(); });

const PgSession = connectPgSimple(session);
const sessionStore = new PgSession({ pool, tableName: 'ob_sessions', createTableIfMissing: false, pruneSessionInterval: 900 });
const makeSessionMiddleware = name => session({
  name,
  store: sessionStore,
  secret: config.SESSION_SECRET, resave: false, saveUninitialized: false, rolling: true,
  cookie: { httpOnly: true, secure: config.IS_PROD, sameSite: 'lax', path: '/', domain: config.COOKIE_DOMAIN || undefined, maxAge: 8 * 60 * 60 * 1000 }
});
// The portals share one origin but must not share one login cookie/session.
const customerSessions = makeSessionMiddleware(auth.CUSTOMER_COOKIE);
const staffSessions = makeSessionMiddleware(auth.STAFF_COOKIE);
app.use((req, res, next) => {
  if (req.path === '/api/v2/webhooks/paystack') return next();
  const middleware = isStaffSessionRequest(req.path) ? staffSessions : customerSessions;
  middleware(req, res, next);
});

app.use('/api/v2', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  maybeSweep(); // runs in the background at most once a minute; never delays the request
  if (req.path === '/webhooks/paystack') return next();
  auth.limits.general(req, res, err => (err ? next(err) : auth.sameOriginOnly(req, res, () => auth.csrfGuard(req, res, next))));
});

auth.register(app);
require('./src/store').register(app);
require('./src/orders').register(app);
require('./src/payments').register(app);
require('./src/support').register(app);
require('./src/admin-orders').register(app);
require('./src/admin-catalogue').register(app);
pages.register(app);

app.use((req, res) => (req.path.startsWith('/api/') ? res.status(404).json({ error: 'That address does not exist.' }) : pages.notFound(res)));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = Number(error.status || error.statusCode) || 500, message = error.message, code = typeof error.code === 'string' && error.expose && !/^\d/.test(error.code) ? error.code : undefined;
  if (error instanceof multer.MulterError) { status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400; message = status === 413 ? 'Photos must be 5 MB or smaller.' : 'That photo could not be uploaded.'; code = undefined; }
  else if (error.type === 'entity.too.large') { status = 413; message = 'That is too much to send at once.'; }
  else if (error.type && String(error.type).startsWith('entity.') || error.type === 'encoding.unsupported' || error.type === 'charset.unsupported') { status = 400; message = 'That request could not be read.'; }
  else if (error instanceof URIError) { status = 400; message = 'That address could not be read.'; }
  else if (error.code === '23505') { status = 409; message = 'Something with these details already exists.'; }
  else if (error.code === '23503') { status = 409; message = 'This is linked to another record, so it can\'t be changed that way.'; }
  else if (['23514', '22P02', '22003', '22021', '22P05', '22007', '22008', '22001', '23502'].includes(error.code)) { status = 400; message = 'Some of those details are not valid. Check them and try again.'; }
  else if (['40P01', '40001', '55P03'].includes(error.code)) { status = 409; message = 'Someone else was changing this at the same moment. Please try again.'; }
  if (status >= 500) console.error('Request error:', { message: error.message, code: error.code, path: req.path, status });
  if (status >= 500 && !error.expose) message = 'Something went wrong on our side. Nothing was lost; please try again.';
  if (!req.path.startsWith('/api/') && status === 404) return pages.notFound(res);
  res.status(status).json({ error: message, code, details: error.expose ? error.details : undefined });
});

async function bootstrapAdmin(db) {
  const email = emailValue(process.env.BOOTSTRAP_ADMIN_EMAIL), password = process.env.BOOTSTRAP_ADMIN_PASSWORD, name = text(process.env.BOOTSTRAP_ADMIN_NAME || 'Olive Box Administrator', 140);
  if (!email && !password) return;
  // Same rule as v2 (12 to 128 characters) so an existing deployment always starts with the credentials it already has.
  if (!validEmail(email) || typeof password !== 'string' || password.length < 12 || password.length > 128) throw new Error('Set a valid BOOTSTRAP_ADMIN_EMAIL and a unique BOOTSTRAP_ADMIN_PASSWORD with at least 12 characters.');
  const { rows } = await db.query('SELECT id,role FROM ob_users WHERE email=$1', [email]);
  if (rows.length) {
    if (rows[0].role === 'customer') throw new Error('The bootstrap administrator email already belongs to a customer account. Use a separate email for the first administrator.');
    return console.log('Administrator account already exists; its password was left unchanged.');
  }
  await db.query("INSERT INTO ob_users(full_name,email,password_hash,role,email_verified_at) VALUES($1,$2,$3,'admin',NOW())", [name, email, await bcrypt.hash(password, 12)]);
  console.log('Initial administrator created.');
}
async function initialiseDatabase() {
  const client = await pool.connect();
  try {
    // One instance at a time applies the schema, so overlapping deploys cannot trip over each other.
    await client.query('SELECT pg_advisory_lock(728401)');
    await client.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    await bootstrapAdmin(client);
  } finally { await client.query('SELECT pg_advisory_unlock(728401)').catch(() => {}); client.release(); }
}
async function main() {
  await initialiseDatabase();
  const server = app.listen(config.PORT, '0.0.0.0', () => console.log(`Olive Box x Apere v${pages.VERSION} listening on ${config.PORT}`));
  const timer = setInterval(maybeSweep, 60000); timer.unref();
  const stop = () => { clearInterval(timer); server.close(() => pool.end().finally(() => process.exit(0))); setTimeout(() => process.exit(0), 10000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
if (require.main === module) main().catch(e => { console.error('Startup failed:', e.message); process.exit(1); });
module.exports = { app, pool, initialiseDatabase, buildBalancedBasket };
