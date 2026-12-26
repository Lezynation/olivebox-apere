'use strict';
// Sessions, request protection, sign-in, registration and password management for customers and staff.
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { config, pool, tx, httpError, asyncRoute, text, emailValue, validEmail, validNewPassword, PASSWORD_RULE, normalisePhone, validPhone, sha256, makeToken, audit, hasMailer, queueMail } = require('./core');

const CUSTOMER_COOKIE = 'olivebox.customer.sid';
const STAFF_COOKIE = 'olivebox.staff.sid';
// Backwards-compatible export for any local tooling that still imports COOKIE.
const COOKIE = CUSTOMER_COOKIE;
const STAFF_ROLES = ['admin', 'operations_manager', 'catalogue_manager', 'sourcing_operator', 'finance', 'customer_support'];
const ROLE_NAMES = { admin: 'Administrator', operations_manager: 'Operations manager', catalogue_manager: 'Catalogue manager', sourcing_operator: 'Sourcing operator', finance: 'Finance', customer_support: 'Customer support' };
// Compared against when an email is unknown, so response time does not reveal whether an account exists.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);
const LOCK_AFTER = 8;

const safeUser = u => ({ id: u.id, name: u.full_name, email: u.email, phone: u.phone || '', role: u.role, emailVerified: !!u.email_verified_at });
// Many Nigerian mobile customers share one public IP, so limits are keyed to the account being tried, with a higher ceiling per IP.
const limiter = (minutes, limit, key, message, extra = {}) => rateLimit({ windowMs: minutes * 60000, limit, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: key, message: { error: message, code: 'RATE_LIMITED' }, ...extra });
const ipKey = req => req.ip || 'unknown';
const accountKey = req => `${ipKey(req)}|${emailValue(req.body?.email)}`;
const userKey = req => req.session?.userId || ipKey(req);
const WAIT = 'Too many attempts. Wait 15 minutes and try again.';
const limits = {
  loginIp: limiter(15, 80, ipKey, WAIT, { skipSuccessfulRequests: true }),
  loginAccount: limiter(15, 10, accountKey, WAIT, { skipSuccessfulRequests: true }),
  forgotIp: limiter(60, 40, ipKey, 'Too many reset requests. Try again in an hour.'),
  forgotAccount: limiter(60, 5, accountKey, 'Too many reset requests. Try again in an hour.'),
  reset: limiter(15, 20, ipKey, WAIT),
  register: limiter(60, 30, ipKey, 'Too many new accounts from this connection. Try again in an hour.'),
  password: limiter(15, 8, userKey, WAIT, { skipSuccessfulRequests: true }),
  general: limiter(1, 300, userKey, 'You are going a little fast. Wait a minute and try again.'),
  basket: limiter(1, 30, userKey, 'Give it a minute before building another basket.'),
  orders: limiter(10, 30, userKey, 'Too many order attempts. Wait a few minutes and try again.'),
  payments: limiter(10, 20, userKey, 'Too many payment attempts. Wait a few minutes and try again.'),
  support: limiter(60, 30, userKey, 'Too many messages. Try again in an hour.'),
  callback: limiter(5, 60, ipKey, 'Too many requests. Try again shortly.')
};

function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('origin') !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'This request must come from the Olive Box application.' });
  next();
}
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const expected = Buffer.from(req.session.csrfToken || ''), actual = Buffer.from(req.get('x-csrf-token') || '');
  if (!expected.length || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return res.status(403).json({ error: 'Your session has expired. Refresh the page and try again.', code: 'CSRF' });
  next();
}

async function currentUser(req) {
  if (!req.session?.userId) return null;
  const { rows } = await pool.query('SELECT id,full_name,email,phone,role,account_status,email_verified_at FROM ob_users WHERE id=$1', [req.session.userId]);
  if (rows[0] && rows[0].account_status !== 'active') { await new Promise(done => req.session.destroy(() => done())); return null; }
  return rows[0] || null;
}
const isShopper = u => !!u && u.role === 'customer' && (!config.EMAIL_VERIFICATION_REQUIRED || !!u.email_verified_at);
const isStaff = u => !!u && STAFF_ROLES.includes(u.role);
async function requireCustomer(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user || user.role !== 'customer') return res.status(401).json({ error: 'Please sign in to continue.', code: 'AUTH_REQUIRED' });
    if (!isShopper(user)) return res.status(403).json({ error: 'Verify your email address before shopping.', code: 'EMAIL_NOT_VERIFIED' });
    req.user = user; next();
  } catch (e) { next(e); }
}
function requireStaff(roles = STAFF_ROLES) {
  return async (req, res, next) => {
    try {
      const user = await currentUser(req);
      if (!isStaff(user)) return res.status(401).json({ error: 'Staff sign-in required.', code: 'STAFF_AUTH_REQUIRED' });
      if (!roles.includes(user.role)) return res.status(403).json({ error: `Your role (${ROLE_NAMES[user.role]}) can't do this. It needs: ${roles.map(r => ROLE_NAMES[r]).join(' or ')}.`, code: 'ROLE_FORBIDDEN' });
      req.user = user; next();
    } catch (e) { next(e); }
  };
}
function establishSession(req, user) {
  return new Promise((resolve, reject) => req.session.regenerate(err => {
    if (err) return reject(err);
    req.session.userId = user.id; req.session.role = user.role; req.session.csrfToken = crypto.randomBytes(32).toString('hex');
    req.session.save(e => (e ? reject(e) : resolve(req.session.csrfToken)));
  }));
}
/** Signs a user out everywhere, optionally keeping the session making the request. */
async function revokeSessions(userId, db = pool, keepSid = null) {
  await db.query("DELETE FROM ob_sessions WHERE sess->>'userId'=$1::text AND ($2::text IS NULL OR sid<>$2::text)", [userId, keepSid]);
}

async function createEmailToken(userId, purpose, hours) {
  const token = makeToken();
  await tx(async db => {
    await db.query('UPDATE ob_email_tokens SET consumed_at=NOW() WHERE user_id=$1 AND purpose=$2 AND consumed_at IS NULL', [userId, purpose]);
    await db.query('INSERT INTO ob_email_tokens(user_id,token_hash,purpose,expires_at) VALUES($1,$2,$3,NOW()+make_interval(hours=>$4::int))', [userId, sha256(token), purpose, hours]);
  });
  return token;
}
async function consumeEmailToken(token, purpose, db) {
  const { rows } = await db.query('UPDATE ob_email_tokens SET consumed_at=NOW() WHERE token_hash=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at>NOW() RETURNING user_id', [sha256(text(token, 200)), purpose]);
  return rows[0]?.user_id || null;
}
async function sendVerification(user) {
  const token = await createEmailToken(user.id, 'verify_email', 24);
  queueMail(user.email, 'Verify your Olive Box account', [`Hello ${user.full_name},`, 'Confirm your email address to start shopping. This link works for 24 hours.'], { url: `${config.APP_BASE_URL}/verify-email?token=${encodeURIComponent(token)}`, label: 'Verify email address' });
}

async function signIn(req, staff) {
  const email = emailValue(req.body.email), password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!validEmail(email) || !password) throw httpError(400, staff ? 'Enter your work email and password.' : 'Enter your email and password.');
  const { rows } = await pool.query(`SELECT *,(locked_until IS NOT NULL AND locked_until>NOW()) AS is_locked FROM ob_users WHERE email=$1 AND role${staff ? '<>' : '='}'customer'`, [email]);
  const user = rows[0];
  const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || user.account_status !== 'active' || user.is_locked || !passwordOk) {
    // Attempts made while already locked do not extend the lock, so nobody can keep a customer locked out for good.
    if (user && user.account_status === 'active' && !user.is_locked) {
      const { rows: after } = await pool.query(`UPDATE ob_users SET failed_login_count=CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_login_count+1 END,
        locked_until=CASE WHEN locked_until IS NULL AND failed_login_count+1>=$2::int THEN NOW()+INTERVAL '15 minutes' ELSE NULL END WHERE id=$1 RETURNING locked_until`, [user.id, LOCK_AFTER]);
      if (after[0]?.locked_until) await audit(null, staff ? 'staff.locked_out' : 'customer.locked_out', 'user', user.id, null, null, req);
    }
    if (user && staff) await audit(null, 'staff.sign_in_failed', 'user', user.id, null, { locked: user.is_locked, status: user.account_status }, req);
    throw httpError(401, 'Email or password is incorrect.', 'BAD_CREDENTIALS');
  }
  await pool.query('UPDATE ob_users SET failed_login_count=0,locked_until=NULL,last_login_at=NOW(),updated_at=NOW() WHERE id=$1', [user.id]);
  if (staff) await audit(user.id, 'staff.signed_in', 'user', user.id, null, null, req);
  return user;
}
async function changePassword(req, user) {
  const current = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : '', next = req.body.newPassword;
  if (!validNewPassword(next)) throw httpError(400, PASSWORD_RULE);
  const { rows } = await pool.query('SELECT password_hash FROM ob_users WHERE id=$1', [user.id]);
  if (!(await bcrypt.compare(current, rows[0].password_hash))) throw httpError(400, 'Your current password is incorrect.');
  if (current === next) throw httpError(400, 'Choose a password you are not already using.');
  const hash = await bcrypt.hash(next, 12);
  await tx(async db => {
    await db.query('UPDATE ob_users SET password_hash=$1,updated_at=NOW() WHERE id=$2', [hash, user.id]);
    await revokeSessions(user.id, db, req.sessionID);
    await audit(user.id, 'account.password_changed', 'user', user.id, null, null, req, db);
  });
  queueMail(user.email, 'Your Olive Box password was changed', [`Hello ${user.full_name},`, 'Your password has just been changed and other devices have been signed out.', 'If this was not you, reset your password straight away and contact us.']);
}

function register(app) {
  const issueCsrf = asyncRoute(async (req, res) => {
    if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
    await new Promise((resolve, reject) => req.session.save(e => (e ? reject(e) : resolve())));
    res.json({ csrfToken: req.session.csrfToken });
  });
  app.get('/api/v2/security/csrf', issueCsrf); // customer session
  app.get('/api/v2/auth/staff/csrf', issueCsrf); // staff session
  app.get('/api/v2/auth/me', asyncRoute(async (req, res) => {
    const user = await currentUser(req);
    res.json({ user: user ? safeUser(user) : null, csrfToken: req.session?.csrfToken || null, emailVerificationRequired: config.EMAIL_VERIFICATION_REQUIRED });
  }));
  app.get('/api/v2/auth/staff/me', asyncRoute(async (req, res) => {
    const user = await currentUser(req);
    res.json({ user: isStaff(user) ? safeUser(user) : null, csrfToken: req.session?.csrfToken || null, emailVerificationRequired: false });
  }));
  app.post('/api/v2/auth/customer/register', limits.register, asyncRoute(async (req, res) => {
    const name = text(req.body.name, 140), email = emailValue(req.body.email), phone = normalisePhone(req.body.phone), password = req.body.password;
    if (name.length < 2) throw httpError(400, 'Enter your full name.');
    if (!validEmail(email)) throw httpError(400, 'Enter a valid email address.');
    if (!validPhone(phone)) throw httpError(400, 'Enter a valid phone number, for example 0803 123 4567.');
    if (!validNewPassword(password)) throw httpError(400, PASSWORD_RULE);
    const verify = config.EMAIL_VERIFICATION_REQUIRED;
    if (verify && !hasMailer()) throw httpError(503, 'New accounts are paused while we set up email. Please try again later.');
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await pool.query("INSERT INTO ob_users(full_name,email,phone,password_hash,role) VALUES($1,$2,$3,$4,'customer') ON CONFLICT(email) DO NOTHING RETURNING *", [name, email, phone, hash]);
    const user = rows[0];
    if (verify) {
      // Same answer whether or not the address is taken; the inbox owner is told which it was.
      if (user) await sendVerification(user);
      else queueMail(email, 'You already have an Olive Box account', ['Someone, probably you, tried to create an Olive Box account with this email address.', 'You already have one. Sign in, or reset your password if you have forgotten it.'], { url: config.APP_BASE_URL, label: 'Go to Olive Box' });
      return res.status(201).json({ user: null, verificationSent: true, message: 'Check your email for a link to finish setting up your account.' });
    }
    if (!user) throw httpError(409, "We couldn't create an account with these details. If you have shopped with us before, sign in or reset your password.");
    const csrfToken = await establishSession(req, user);
    res.status(201).json({ user: safeUser(user), csrfToken, verificationSent: false, message: 'Your account is ready.' });
  }));
  app.post('/api/v2/auth/customer/login', limits.loginIp, limits.loginAccount, asyncRoute(async (req, res) => {
    const user = await signIn(req, false);
    if (!isShopper(user)) { await sendVerification(user); throw httpError(403, 'Verify your email first. We have just sent you a new link.', 'EMAIL_NOT_VERIFIED'); }
    res.json({ user: safeUser(user), csrfToken: await establishSession(req, user), message: 'Signed in.' });
  }));
  app.post('/api/v2/auth/staff/login', limits.loginIp, limits.loginAccount, asyncRoute(async (req, res) => {
    const user = await signIn(req, true);
    res.json({ user: safeUser(user), csrfToken: await establishSession(req, user), message: 'Signed in.' });
  }));
  const logout = cookieName => asyncRoute(async (req, res) => {
    await new Promise((resolve, reject) => req.session.destroy(e => (e ? reject(e) : resolve())));
    res.clearCookie(cookieName, { httpOnly: true, secure: config.IS_PROD, sameSite: 'lax', path: '/', domain: config.COOKIE_DOMAIN || undefined });
    res.json({ ok: true });
  });
  app.post('/api/v2/auth/logout', logout(CUSTOMER_COOKIE));
  app.post('/api/v2/auth/staff/logout', logout(STAFF_COOKIE));

  const forgotPassword = asyncRoute(async (req, res) => {
    const email = emailValue(req.body.email);
    if (!validEmail(email)) throw httpError(400, 'Enter a valid email address.');
    res.json({ message: hasMailer() ? 'If that address has an account, a reset link is on its way. It works for one hour.' : 'Password reset by email is not available yet. Please contact Olive Box for help.' });
    if (!hasMailer()) return;
    // Runs after the response so timing does not reveal whether the account exists.
    try {
      const { rows } = await pool.query("SELECT id,full_name,email FROM ob_users WHERE email=$1 AND account_status='active'", [email]);
      if (!rows.length) return;
      const token = await createEmailToken(rows[0].id, 'reset_password', 1);
      queueMail(email, 'Reset your Olive Box password', [`Hello ${rows[0].full_name},`, 'Use this link to choose a new password. It works once, for one hour.', 'If you did not ask for this, you can ignore this email.'], { url: `${config.APP_BASE_URL}/reset-password?token=${encodeURIComponent(token)}`, label: 'Choose a new password' });
    } catch (e) { console.error('Password reset could not be prepared:', e.message); }
  });
  app.post('/api/v2/auth/forgot-password', limits.forgotIp, limits.forgotAccount, forgotPassword);
  app.post('/api/v2/auth/staff/forgot-password', limits.forgotIp, limits.forgotAccount, forgotPassword);
  app.post('/api/v2/auth/reset-password', limits.reset, asyncRoute(async (req, res) => {
    if (!validNewPassword(req.body.password)) throw httpError(400, PASSWORD_RULE);
    const hash = await bcrypt.hash(req.body.password, 12);
    const user = await tx(async db => {
      const userId = await consumeEmailToken(req.body.token, 'reset_password', db);
      if (!userId) throw httpError(400, 'This reset link has expired or has already been used. Ask for a new one.', 'TOKEN_INVALID');
      // Reaching the inbox also proves the address, so a pending verification is completed here.
      const { rows } = await db.query('UPDATE ob_users SET password_hash=$1,failed_login_count=0,locked_until=NULL,email_verified_at=COALESCE(email_verified_at,NOW()),updated_at=NOW() WHERE id=$2 RETURNING *', [hash, userId]);
      await revokeSessions(userId, db);
      await audit(userId, 'account.password_reset', 'user', userId, null, null, req, db);
      return rows[0];
    });
    queueMail(user.email, 'Your Olive Box password was changed', [`Hello ${user.full_name},`, 'Your password has just been changed and all devices have been signed out.', 'If this was not you, contact us straight away.']);
    res.json({ message: 'Password updated. You can now sign in.', staff: isStaff(user) });
  }));
  app.get('/verify-email', limits.callback, asyncRoute(async (req, res) => {
    const userId = await tx(async db => {
      const id = await consumeEmailToken(req.query.token, 'verify_email', db);
      if (id) await db.query('UPDATE ob_users SET email_verified_at=NOW(),updated_at=NOW() WHERE id=$1', [id]);
      return id;
    });
    res.redirect(userId ? '/?verified=1' : '/?verified=0');
  }));
  app.post('/api/v2/customer/password', requireCustomer, limits.password, asyncRoute(async (req, res) => { await changePassword(req, req.user); res.json({ message: 'Password changed. Other devices have been signed out.' }); }));
  app.post('/api/v2/admin/password', requireStaff(), limits.password, asyncRoute(async (req, res) => { await changePassword(req, req.user); res.json({ message: 'Password changed. Other devices have been signed out.' }); }));
}
module.exports = { COOKIE, CUSTOMER_COOKIE, STAFF_COOKIE, STAFF_ROLES, ROLE_NAMES, limits, sameOriginOnly, csrfGuard, currentUser, isShopper, isStaff, requireCustomer, requireStaff, revokeSessions, register, safeUser };
