require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const connectPgSimple = require('connect-pg-simple');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');

const app = express();
const PORT = Number(process.env.PORT || 10000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_SECRET = process.env.SESSION_SECRET;
const SHOP_HOST = (process.env.SHOP_HOST || '').trim().toLowerCase();
const OPS_HOST = (process.env.OPS_HOST || '').trim().toLowerCase();

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
if (!SESSION_SECRET || SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be set to a random value of at least 32 characters.');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

app.disable('x-powered-by');
app.set('trust proxy', 1);
// The inherited UI uses inline event handlers. A stricter CSP requires a UI refactor to event delegation/nonces.
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '250kb' }));
app.use(express.urlencoded({ extended: false, limit: '30kb' }));

const PgSession = connectPgSimple(session);
app.use(session({
  name: 'olivebox.sid',
  store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true, pruneSessionInterval: 900 }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

function originGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  const expected = `${req.protocol}://${req.get('host')}`;
  if (origin !== expected) return res.status(403).json({ error: 'Request origin not allowed.' });
  next();
}
app.use('/api', originGuard);

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-in attempts. Please try again later.' } });
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many account creation attempts. Please try again later.' } });

const text = (value, max = 500) => String(value ?? '').trim().slice(0, max);
const validEmail = value => /^\S+@\S+\.\S+$/.test(value) && value.length <= 254;
const validPassword = value => typeof value === 'string' && value.length >= 10 && value.length <= 128;
const money = value => Number(Number(value || 0).toFixed(2));
const customerSafe = row => ({ id: row.id, name: row.name, email: row.email, phone: row.phone || '', role: row.role });

function productView(row) {
  return { id: row.id, name: row.name, category: row.category, unit: row.unit, price: Number(row.price), stock: row.stock, source: row.source, active: row.active };
}
function supplierView(row) {
  return { id: row.id, name: row.name, type: row.type, location: row.location || '', contact: row.contact || '', verification: row.verification, notes: row.notes || '' };
}
function orderView(row) {
  return {
    id: row.id, customerId: row.customer_id, customer: row.customer, customerEmail: row.email, email: row.email,
    phone: row.phone, address: row.address, frequency: row.frequency, deliveryDay: row.delivery_day,
    customerNote: row.customer_note, internalNote: row.internal_note, budget: Number(row.budget),
    subtotal: Number(row.subtotal), deliveryFee: Number(row.delivery_fee), total: Number(row.total),
    items: row.items || [], paymentStatus: row.payment_status, status: row.status,
    created: row.created_at, source: row.source
  };
}

async function currentUser(req) {
  if (!req.session.userId) return null;
  const { rows } = await pool.query('SELECT id, name, email, phone, role FROM users WHERE id = $1', [req.session.userId]);
  return rows[0] || null;
}
async function requireCustomer(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user || user.role !== 'customer') return res.status(401).json({ error: 'Please sign in to continue.' });
    req.user = user; next();
  } catch (error) { next(error); }
}
async function requireStaff(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user || !['staff', 'admin'].includes(user.role)) return res.status(401).json({ error: 'Staff sign-in required.' });
    req.user = user; next();
  } catch (error) { next(error); }
}
async function requireAdmin(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Administrator access required.' });
    req.user = user; next();
  } catch (error) { next(error); }
}
function establishSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(error => {
      if (error) return reject(error);
      req.session.userId = user.id;
      req.session.role = user.role;
      req.session.save(saveError => saveError ? reject(saveError) : resolve());
    });
  });
}
async function getDeliveryFee(db = pool) {
  const { rows } = await db.query("SELECT value FROM app_settings WHERE key = 'delivery_fee'");
  return rows.length ? Number(rows[0].value) : null;
}

app.get('/api/health', async (req, res, next) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok', database: 'connected' }); }
  catch (error) { next(error); }
});

app.get('/api/auth/me', async (req, res, next) => {
  try { const user = await currentUser(req); res.json({ user: user ? customerSafe(user) : null }); }
  catch (error) { next(error); }
});

app.post('/api/auth/customer/register', registerLimiter, async (req, res, next) => {
  try {
    const name = text(req.body.name, 120), email = text(req.body.email, 254).toLowerCase();
    const phone = text(req.body.phone, 40), password = req.body.password;
    if (name.length < 2) return res.status(400).json({ error: 'Enter your full name.' });
    if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (phone.replace(/\D/g, '').length < 7) return res.status(400).json({ error: 'Enter a valid phone number.' });
    if (!validPassword(password)) return res.status(400).json({ error: 'Password must be at least 10 characters.' });
    const hash = await bcrypt.hash(password, 12);
    const id = crypto.randomUUID();
    const { rows } = await pool.query(
      'INSERT INTO users (id,name,email,phone,password_hash,role) VALUES ($1,$2,$3,$4,$5,\'customer\') RETURNING id,name,email,phone,role',
      [id, name, email, phone, hash]
    );
    await establishSession(req, rows[0]);
    res.status(201).json({ user: customerSafe(rows[0]) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    next(error);
  }
});

app.post('/api/auth/customer/login', loginLimiter, async (req, res, next) => {
  try {
    const email = text(req.body.email, 254).toLowerCase(), password = String(req.body.password || '');
    if (!validEmail(email) || !password) return res.status(400).json({ error: 'Enter your email and password.' });
    const { rows } = await pool.query('SELECT id,name,email,phone,password_hash,role FROM users WHERE email=$1 AND role=\'customer\'', [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
    await establishSession(req, user);
    res.json({ user: customerSafe(user) });
  } catch (error) { next(error); }
});

app.post('/api/auth/staff/login', loginLimiter, async (req, res, next) => {
  try {
    const email = text(req.body.email, 254).toLowerCase(), password = String(req.body.password || '');
    if (!validEmail(email) || !password) return res.status(400).json({ error: 'Enter your work email and password.' });
    const { rows } = await pool.query("SELECT id,name,email,phone,password_hash,role FROM users WHERE email=$1 AND role IN ('staff','admin')", [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
    await establishSession(req, user);
    res.json({ user: customerSafe(user) });
  } catch (error) { next(error); }
});

app.post('/api/auth/logout', async (req, res, next) => {
  req.session.destroy(error => {
    if (error) return next(error);
    res.clearCookie('olivebox.sid', { httpOnly: true, secure: NODE_ENV === 'production', sameSite: 'lax' });
    res.json({ ok: true });
  });
});

app.get('/api/public/catalog', async (req, res, next) => {
  try {
    const { rows } = await pool.query("SELECT id,name,category,unit,price,stock,source,active FROM products WHERE active=TRUE AND stock <> 'Unavailable' ORDER BY category,name");
    const deliveryFee = await getDeliveryFee();
    res.json({ products: rows.map(productView), deliveryFee, deliveryFeeConfigured: deliveryFee !== null });
  } catch (error) { next(error); }
});

app.get('/api/orders/mine', requireCustomer, async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100', [req.user.id]);
    res.json({ orders: rows.map(orderView) });
  } catch (error) { next(error); }
});

app.post('/api/orders', requireCustomer, async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    const address = text(req.body.address, 800), phone = text(req.body.phone, 40);
    const frequency = text(req.body.frequency, 50) || 'One-time order';
    const deliveryDay = text(req.body.deliveryDay, 40) || 'Next available';
    const note = text(req.body.note, 1000);
    const budgetInput = Number(req.body.budget ?? 0);
    const budget = Number.isFinite(budgetInput) ? Math.max(0, money(budgetInput)) : 0;
    if (!items.length || items.length > 60) return res.status(400).json({ error: 'Your basket is empty or contains too many different products.' });
    if (address.length < 8) return res.status(400).json({ error: 'Enter a complete delivery address.' });
    if (phone.replace(/\D/g, '').length < 7) return res.status(400).json({ error: 'Enter a valid phone number.' });
    const quantities = new Map();
    for (const item of items) {
      const productId = text(item.productId, 80);
      const quantity = Number(item.quantity);
      if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) return res.status(400).json({ error: 'One or more basket quantities are invalid.' });
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }
    await client.query('BEGIN');
    const fee = await getDeliveryFee(client);
    if (fee === null) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Orders are not open yet. Delivery settings are being configured.' }); }
    const ids = [...quantities.keys()];
    const { rows: products } = await client.query(
      "SELECT id,name,unit,price,stock,active FROM products WHERE id=ANY($1::text[]) AND active=TRUE AND stock <> 'Unavailable' FOR SHARE", [ids]
    );
    if (products.length !== ids.length) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Some items in your basket are no longer available. Please refresh your basket.' }); }
    const orderItems = products.map(product => {
      const qty = quantities.get(product.id), price = Number(product.price);
      return { id: product.id, name: product.name, unit: product.unit, qty, price, subtotal: money(qty * price) };
    });
    const subtotal = money(orderItems.reduce((sum, item) => sum + item.subtotal, 0));
    const deliveryFee = money(fee), total = money(subtotal + deliveryFee);
    const orderId = `OB-${Date.now().toString().slice(-7)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const name = text(req.body.customerName, 120) || req.user.name;
    const customerEmail = req.user.email;
    const { rows } = await client.query(
      `INSERT INTO orders (id,customer_id,customer,email,phone,address,frequency,delivery_day,customer_note,budget,subtotal,delivery_fee,total,items,payment_status,status,source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,'Payment pending','Received','Customer storefront') RETURNING *`,
      [orderId, req.user.id, name, customerEmail, phone, address, frequency, deliveryDay, note, budget, subtotal, deliveryFee, total, JSON.stringify(orderItems)]
    );
    await client.query('UPDATE users SET phone=$1,updated_at=NOW() WHERE id=$2', [phone, req.user.id]);
    await client.query('COMMIT');
    res.status(201).json({ order: orderView(rows[0]) });
  } catch (error) {
    if (client) { try { await client.query('ROLLBACK'); } catch (_) {} }
    next(error);
  } finally { if (client) client.release(); }
});

app.get('/api/admin/state', requireStaff, async (req, res, next) => {
  try {
    const [products, suppliers, orders, deliveryFee] = await Promise.all([
      pool.query('SELECT * FROM products ORDER BY category,name'),
      pool.query('SELECT * FROM suppliers ORDER BY name'),
      pool.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 1000'),
      getDeliveryFee()
    ]);
    res.json({ products: products.rows.map(productView), suppliers: suppliers.rows.map(supplierView), orders: orders.rows.map(orderView), deliveryFee: deliveryFee === null ? 0 : deliveryFee, deliveryFeeConfigured: deliveryFee !== null });
  } catch (error) { next(error); }
});

app.put('/api/admin/state', requireStaff, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const products = Array.isArray(req.body.products) ? req.body.products : [];
    const suppliers = Array.isArray(req.body.suppliers) ? req.body.suppliers : [];
    const orders = Array.isArray(req.body.orders) ? req.body.orders : [];
    const updateDeliveryFee = req.body.updateDeliveryFee === true;
    const deliveryFee = Number(req.body.deliveryFee);
    if (updateDeliveryFee && (!Number.isFinite(deliveryFee) || deliveryFee < 0 || deliveryFee > 10000000)) return res.status(400).json({ error: 'Enter a valid delivery fee.' });
    if (products.length > 1000 || suppliers.length > 1000 || orders.length > 10000) return res.status(413).json({ error: 'The submitted operations update is too large.' });
    await client.query('BEGIN');
    for (const p of products) {
      const id = text(p.id, 80), name = text(p.name, 120), category = text(p.category, 60), unit = text(p.unit, 40), price = Number(p.price);
      if (!id || !name || !category || !unit || !Number.isFinite(price) || price < 0) continue;
      const stock = ['Available','Limited','Unavailable'].includes(p.stock) ? p.stock : 'Unavailable';
      await client.query(
        `INSERT INTO products (id,name,category,unit,price,stock,source,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,category=EXCLUDED.category,unit=EXCLUDED.unit,price=EXCLUDED.price,stock=EXCLUDED.stock,source=EXCLUDED.source,active=EXCLUDED.active,updated_at=NOW()`,
        [id,name,category,unit,price,stock,text(p.source,160)||'To be assigned',p.active!==false]
      );
    }
    for (const s of suppliers) {
      const id = text(s.id, 80), name = text(s.name, 160), type = text(s.type, 80);
      if (!id || !name || !type) continue;
      const verification = ['Not contacted','Contacted','Visited','Verified','Do not use'].includes(s.verification) ? s.verification : 'Not contacted';
      await client.query(
        `INSERT INTO suppliers (id,name,type,location,contact,verification,notes) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,type=EXCLUDED.type,location=EXCLUDED.location,contact=EXCLUDED.contact,verification=EXCLUDED.verification,notes=EXCLUDED.notes,updated_at=NOW()`,
        [id,name,type,text(s.location,160),text(s.contact,120),verification,text(s.notes,3000)]
      );
    }
    for (const o of orders) {
      if (!o.id) continue;
      const payment = ['Payment pending','Paid','Refunded'].includes(o.paymentStatus) ? o.paymentStatus : 'Payment pending';
      const status = ['Received','Confirmed','Sourcing','Packed','Out for delivery','Delivered','Cancelled'].includes(o.status) ? o.status : 'Received';
      await client.query('UPDATE orders SET payment_status=$1,status=$2,internal_note=$3,updated_at=NOW() WHERE id=$4', [payment,status,text(o.internalNote,2000),String(o.id)]);
    }
    if (updateDeliveryFee) await client.query("INSERT INTO app_settings (key,value) VALUES ('delivery_fee',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [JSON.stringify(deliveryFee)]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (error) {
    if (client) { try { await client.query('ROLLBACK'); } catch (_) {} }
    next(error);
  } finally { if (client) client.release(); }
});

app.post('/api/admin/staff', requireAdmin, async (req, res, next) => {
  try {
    const name=text(req.body.name,120),email=text(req.body.email,254).toLowerCase(),password=req.body.password;
    if(name.length<2||!validEmail(email)||!validPassword(password))return res.status(400).json({error:'Provide a name, valid email and password of at least 10 characters.'});
    const hash=await bcrypt.hash(password,12),id=crypto.randomUUID();
    const {rows}=await pool.query("INSERT INTO users (id,name,email,password_hash,role) VALUES ($1,$2,$3,$4,'staff') RETURNING id,name,email,phone,role",[id,name,email,hash]);
    res.status(201).json({user:customerSafe(rows[0])});
  } catch(error){if(error.code==='23505')return res.status(409).json({error:'An account with this email already exists.'});next(error);}
});

// Host-based separation: attach shop and operations hostnames to this same Render service.
function isOpsHost(req) { return !!OPS_HOST && req.hostname.toLowerCase() === OPS_HOST; }
function isShopHost(req) { return !!SHOP_HOST && req.hostname.toLowerCase() === SHOP_HOST; }
app.get('/', (req,res) => res.sendFile(path.join(PUBLIC_DIR, isOpsHost(req) ? 'backoffice.html' : 'index.html')));
app.get('/account.html', (req,res) => isOpsHost(req) ? res.sendStatus(404) : res.sendFile(path.join(PUBLIC_DIR,'account.html')));
app.get('/backoffice.html', (req,res) => isShopHost(req) ? res.sendStatus(404) : res.sendFile(path.join(PUBLIC_DIR,'backoffice.html')));
app.use((req,res,next)=>{
  if (isShopHost(req) && ['/backoffice.html','/backoffice.js'].includes(req.path)) return res.sendStatus(404);
  if (isOpsHost(req) && ['/index.html','/customer.js','/customer-auth.js','/account.html'].includes(req.path)) return res.sendStatus(404);
  next();
});
app.use(express.static(PUBLIC_DIR, { index: false, fallthrough: true, maxAge: NODE_ENV === 'production' ? '1h' : 0 }));
app.use((req,res)=>{
  if(req.path.startsWith('/api/'))return res.status(404).json({error:'API route not found.'});
  res.status(404).send('Not found');
});
app.use((error,req,res,next)=>{
  console.error('Request error:', { message:error.message, code:error.code, path:req.path });
  if(res.headersSent)return next(error);
  res.status(500).json({error:'Something went wrong. Please try again.'});
});

async function initialiseDatabase() {
  const schema=fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8');
  await pool.query(schema);
  const adminEmail=text(process.env.BOOTSTRAP_ADMIN_EMAIL,254).toLowerCase();
  const adminPassword=process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const adminName=text(process.env.BOOTSTRAP_ADMIN_NAME||'Olive Box Administrator',120);
  if(adminEmail && adminPassword){
    if(!validEmail(adminEmail)||!validPassword(adminPassword))throw new Error('Bootstrap admin email/password is invalid. Use a valid email and at least 10-character password.');
    const existing=await pool.query('SELECT id,role FROM users WHERE email=$1',[adminEmail]);
    if(!existing.rowCount){
      const hash=await bcrypt.hash(adminPassword,12);
      await pool.query("INSERT INTO users (id,name,email,password_hash,role) VALUES ($1,$2,$3,$4,'admin') ON CONFLICT (email) DO NOTHING",[crypto.randomUUID(),adminName,adminEmail,hash]);
    }
    const confirmed=await pool.query('SELECT role FROM users WHERE email=$1',[adminEmail]);
    if(!confirmed.rowCount || confirmed.rows[0].role==='customer') throw new Error('Bootstrap admin email is already registered as a customer. Choose a separate staff email.');
    console.log(`Bootstrap administrator is ready: ${adminEmail}`);
  }
}

async function main(){
  await initialiseDatabase();
  app.listen(PORT,'0.0.0.0',()=>console.log(`Olive Box × Apere server listening on port ${PORT}`));
}
main().catch(error=>{console.error('Startup failed:',error);process.exit(1);});
