'use strict';
// Customer side of the shop: profile, addresses, catalogue, basket and the budget basket builder.
const { config, pool, tx, httpError, asyncRoute, text, isUUID, idParam, normalisePhone, validPhone, num, round3, followsStep, money, setting, storeOpen } = require('./core');
const { requireCustomer, limits, safeUser } = require('./auth');
const { buildBalancedBasket } = require('./basket-engine');
const { availableSlots } = require('./delivery');
const { FRESH, LIVE_OFFER } = require('./stock');

const PRODUCT_SELECT = 'SELECT p.*,c.name category_name,c.slug category_slug,c.active category_active FROM ob_products p JOIN ob_categories c ON c.id=p.category_id';
const freeQuantity = p => Math.max(0, round3(Number(p.available_quantity) - Number(p.reserved_quantity)));
/** The real order limits for a product: the seller's and the supplier's minimum combined, and never more than is available. */
function limitsFor(p) {
  const step = Number(p.quantity_step), raw = Math.max(Number(p.minimum_quantity), Number(p.source_minimum_quantity || 0));
  return { step, min: round3(Math.ceil(raw / step - 1e-6) * step), max: round3(Math.floor(Math.min(Number(p.maximum_quantity), freeQuantity(p)) / step + 1e-6) * step) };
}
const isSellable = p => p.active && p.category_active !== false && p.availability_status !== 'unavailable' && limitsFor(p).max >= limitsFor(p).min;
function shopProduct(p) {
  const l = limitsFor(p);
  return { id: p.id, name: p.name, description: p.description, categoryId: p.category_id, category: p.category_name, categorySlug: p.category_slug, unit: p.unit_label, price: Number(p.selling_price), imageUrl: p.image_url || '', availabilityStatus: p.availability_status, quantityStep: l.step, minimumQuantity: l.min, maximumQuantity: l.max, availableQuantity: l.max, featured: p.featured, needsConfirmation: p.offer_fresh === false };
}
const CATALOG_SQL = `SELECT p.*,c.name category_name,c.slug category_slug,c.active category_active,
  (p.availability_mode='stocked' OR EXISTS(SELECT 1 FROM ob_supplier_products sp JOIN ob_suppliers s ON s.id=sp.supplier_id WHERE sp.product_id=p.id AND ${LIVE_OFFER} AND ${FRESH})) offer_fresh
  FROM ob_products p JOIN ob_categories c ON c.id=p.category_id WHERE p.active=TRUE AND c.active=TRUE AND p.availability_status<>'unavailable' ORDER BY c.sort_order,p.featured DESC,p.display_order,p.name`;
async function getProducts(ids, db = pool, lock = false) {
  if (!ids.length) return new Map();
  const { rows } = await db.query(`${PRODUCT_SELECT} WHERE p.id=ANY($1::uuid[]) ORDER BY p.id${lock ? ' FOR UPDATE OF p' : ''}`, [ids]);
  return new Map(rows.map(p => [p.id, p]));
}
function readLines(input, max = 50) {
  if (!Array.isArray(input) || input.length > max) throw httpError(400, `A basket can hold up to ${max} different products.`);
  const lines = new Map();
  for (const x of input) {
    if (!x || !isUUID(x.productId) || typeof x.quantity === 'boolean' || !Number.isFinite(Number(x.quantity)) || Number(x.quantity) <= 0 || Number(x.quantity) > 1e6) throw httpError(400, 'Something in your basket is not valid. Refresh the page and try again.');
    const id = x.productId.toLowerCase();
    lines.set(id, round3((lines.get(id) || 0) + Number(x.quantity)));
  }
  return lines;
}
/** Matches a saved basket to today's catalogue. Never fails because one product changed: it adjusts and says what changed. */
async function priceBasket(raw, db = pool) {
  const wanted = (Array.isArray(raw) ? raw : []).filter(x => x && isUUID(x.productId));
  const products = await getProducts([...new Set(wanted.map(x => x.productId))], db), items = [], notices = [];
  for (const x of wanted) {
    const p = products.get(x.productId);
    if (!p || !isSellable(p)) { notices.push(`${p ? p.name : 'A product'} is not available right now, so we took it out of your basket.`); continue; }
    const l = limitsFor(p);
    let qty = Number(x.quantity);
    if (!followsStep(qty, l.step)) qty = Math.round(qty / l.step) * l.step;
    qty = round3(Math.min(l.max, Math.max(l.min, qty)));
    if (qty !== Number(x.quantity)) notices.push(`${p.name} is now set to ${qty} ${p.unit_label}, which is what we can sell today.`);
    items.push({ productId: p.id, name: p.name, imageUrl: p.image_url || '', category: p.category_name, unit: p.unit_label, unitPrice: Number(p.selling_price), quantity: qty, step: l.step, min: l.min, max: l.max, subtotal: money(Number(p.selling_price) * qty) });
  }
  return { items, notices, subtotal: money(items.reduce((s, i) => s + i.subtotal, 0)) };
}
const slim = items => JSON.stringify(items.map(i => ({ productId: i.productId, quantity: i.quantity })));

function readAddress(body) {
  const a = {
    label: text(body.label || 'Home', 40), recipientName: text(body.recipientName || body.name, 140), phone: normalisePhone(body.phone), addressLine: text(body.addressLine || body.address, 700), area: text(body.area, 120),
    city: text(body.city || 'Lagos', 100), state: text(body.state || 'Lagos', 100), landmark: text(body.landmark, 240), instructions: text(body.instructions || body.deliveryInstructions, 1000), zoneId: isUUID(body.zoneId) ? body.zoneId : null, isDefault: body.isDefault === true
  };
  if (!a.recipientName) throw httpError(400, 'Enter the name of the person receiving the delivery.');
  if (!validPhone(a.phone)) throw httpError(400, 'Enter a valid phone number for the delivery, for example 0803 123 4567.');
  if (a.addressLine.length < 8) throw httpError(400, 'Enter the full street address, including the house number.');
  if (!a.zoneId || !a.area) throw httpError(400, 'Choose your delivery area. If it is not listed, we do not deliver there yet.');
  return a;
}
const covers = (zone, area) => !(zone.areas || []).length || zone.areas.some(x => String(x).trim().toLowerCase() === String(area).trim().toLowerCase());
async function assertZoneCovers(zoneId, area, db = pool) {
  const { rows } = await db.query('SELECT * FROM ob_delivery_zones WHERE id=$1', [zoneId]);
  if (!rows.length || !rows[0].active) throw httpError(400, 'We are not delivering to this area at the moment.', 'OUT_OF_ZONE');
  if (!covers(rows[0], area)) throw httpError(400, `Our ${rows[0].name} deliveries do not cover ${area}. Choose your area from the list.`, 'OUT_OF_ZONE');
  return rows[0];
}
async function saveAddress(customerId, a, id = null) {
  await assertZoneCovers(a.zoneId, a.area);
  return tx(async db => {
    // Serialises address changes per customer so there is always exactly one default.
    await db.query('SELECT id FROM ob_users WHERE id=$1 FOR UPDATE', [customerId]);
    const { rows: mine } = await db.query('SELECT id,is_default FROM ob_addresses WHERE customer_id=$1', [customerId]);
    if (id && !mine.some(x => x.id === id)) throw httpError(404, 'That address was not found.');
    if (!id && mine.length >= 20) throw httpError(400, 'You can save up to 20 addresses. Delete one you no longer use.');
    const isDefault = a.isDefault || !mine.some(x => x.is_default && x.id !== id);
    if (isDefault) await db.query('UPDATE ob_addresses SET is_default=FALSE WHERE customer_id=$1', [customerId]);
    const values = [a.label, a.recipientName, a.phone, a.addressLine, a.area, a.city, a.state, a.landmark, a.instructions, a.zoneId, isDefault];
    const { rows } = id
      ? await db.query('UPDATE ob_addresses SET label=$1,recipient_name=$2,phone=$3,address_line=$4,area=$5,city=$6,state=$7,landmark=$8,delivery_instructions=$9,zone_id=$10,is_default=$11,updated_at=NOW() WHERE id=$12 RETURNING *', [...values, id])
      : await db.query('INSERT INTO ob_addresses(label,recipient_name,phone,address_line,area,city,state,landmark,delivery_instructions,zone_id,is_default,customer_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *', [...values, customerId]);
    return rows[0];
  });
}

function register(app) {
  app.get('/api/v2/public/info', asyncRoute(async (_req, res) => {
    const { rows } = await pool.query("SELECT key,value FROM ob_settings WHERE key IN ('support_phone','support_email','terms_text','privacy_text')");
    const s = Object.fromEntries(rows.map(r => [r.key, String(r.value || '')]));
    res.json({ supportPhone: s.support_phone || '', supportEmail: s.support_email || '', termsText: s.terms_text || '', privacyText: s.privacy_text || '' });
  }));
  app.get('/api/v2/customer/profile', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query('SELECT id,full_name,email,phone,email_verified_at,created_at FROM ob_users WHERE id=$1', [req.user.id]);
    res.json({ profile: { id: rows[0].id, name: rows[0].full_name, email: rows[0].email, phone: rows[0].phone, emailVerified: !!rows[0].email_verified_at, createdAt: rows[0].created_at } });
  }));
  app.patch('/api/v2/customer/profile', requireCustomer, asyncRoute(async (req, res) => {
    const name = text(req.body.name, 140), phone = normalisePhone(req.body.phone);
    if (name.length < 2) throw httpError(400, 'Enter your full name.');
    if (!validPhone(phone)) throw httpError(400, 'Enter a valid phone number, for example 0803 123 4567.');
    const { rows } = await pool.query('UPDATE ob_users SET full_name=$1,phone=$2,updated_at=NOW() WHERE id=$3 RETURNING *', [name, phone, req.user.id]);
    res.json({ user: safeUser(rows[0]) });
  }));
  app.get('/api/v2/customer/addresses', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query('SELECT a.*,z.name zone_name,z.active zone_active,z.areas zone_areas FROM ob_addresses a LEFT JOIN ob_delivery_zones z ON z.id=a.zone_id WHERE a.customer_id=$1 ORDER BY a.is_default DESC,a.created_at DESC', [req.user.id]);
    res.json({ addresses: rows.map(({ zone_active, zone_areas, ...a }) => ({ ...a, deliverable: !!(a.zone_id && zone_active && covers({ areas: zone_areas }, a.area)) })) });
  }));
  app.post('/api/v2/customer/addresses', requireCustomer, asyncRoute(async (req, res) => res.status(201).json({ address: await saveAddress(req.user.id, readAddress(req.body)) })));
  app.patch('/api/v2/customer/addresses/:id', requireCustomer, asyncRoute(async (req, res) => res.json({ address: await saveAddress(req.user.id, readAddress(req.body), idParam(req, 'address')) })));
  app.delete('/api/v2/customer/addresses/:id', requireCustomer, asyncRoute(async (req, res) => {
    const id = idParam(req, 'address');
    await tx(async db => {
      const { rows } = await db.query('SELECT * FROM ob_addresses WHERE id=$1 AND customer_id=$2 FOR UPDATE', [id, req.user.id]);
      if (!rows.length) throw httpError(404, 'That address was not found.');
      const live = await db.query("SELECT 1 FROM ob_subscriptions WHERE address_id=$1 AND status<>'cancelled' LIMIT 1", [id]);
      if (live.rowCount) throw httpError(409, 'A repeat order delivers to this address. Change that repeat order first, then delete the address.');
      await db.query('UPDATE ob_subscriptions SET address_id=NULL WHERE address_id=$1', [id]);
      await db.query('DELETE FROM ob_addresses WHERE id=$1', [id]);
      if (rows[0].is_default) await db.query('UPDATE ob_addresses SET is_default=TRUE WHERE id=(SELECT id FROM ob_addresses WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1)', [req.user.id]);
    });
    res.json({ ok: true });
  }));

  app.get('/api/v2/store/catalog', requireCustomer, asyncRoute(async (_req, res) => {
    const [{ rows }, categories, open] = await Promise.all([pool.query(CATALOG_SQL), pool.query('SELECT id,name,slug,description FROM ob_categories WHERE active=TRUE ORDER BY sort_order,name'), storeOpen()]);
    res.json({ products: rows.filter(isSellable).map(shopProduct), categories: categories.rows, storeOpen: open });
  }));
  app.get('/api/v2/store/delivery-zones', requireCustomer, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query('SELECT id,name,state,areas,fee,minimum_order_value,delivery_days,delivery_windows FROM ob_delivery_zones WHERE active=TRUE ORDER BY name');
    res.json({ zones: rows.map(z => ({ ...z, fee: Number(z.fee), minimum_order_value: Number(z.minimum_order_value), delivery_windows: (Array.isArray(z.delivery_windows) ? z.delivery_windows : []).map(({ label, start, end }) => ({ label, start, end })) })) });
  }));
  app.get('/api/v2/store/checkout-options', requireCustomer, asyncRoute(async (req, res) => {
    const id = String(req.query.addressId || '');
    if (!isUUID(id)) throw httpError(400, 'Choose a delivery address.');
    const { rows } = await pool.query('SELECT a.area,z.* FROM ob_addresses a JOIN ob_delivery_zones z ON z.id=a.zone_id WHERE a.id=$1 AND a.customer_id=$2', [id, req.user.id]);
    if (!rows.length || !rows[0].active || !covers(rows[0], rows[0].area)) throw httpError(409, 'We are not delivering to this address at the moment. Edit it or choose another.', 'OUT_OF_ZONE');
    const z = rows[0], minimum = Math.max(Number(z.minimum_order_value), Number(await setting('minimum_order_value', 0)) || 0);
    res.json({ zone: z.name, fee: Number(z.fee), minimumOrder: minimum, slots: await availableSlots(z), storeOpen: await storeOpen(), quoteHours: config.QUOTE_WINDOW_HOURS });
  }));
  app.get('/api/v2/store/basket-profiles', requireCustomer, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query('SELECT id,name,slug,description,is_default FROM ob_basket_profiles WHERE active=TRUE ORDER BY is_default DESC,name');
    res.json({ profiles: rows });
  }));
  app.post('/api/v2/store/basket-suggest', requireCustomer, limits.basket, asyncRoute(async (req, res) => {
    const budget = money(num(req.body.budget, { min: 1000, max: 5000000, label: 'food budget between ₦1,000 and ₦5,000,000' })), householdSize = num(req.body.householdSize, { min: 1, max: 20, fallback: 2, label: 'household size from 1 to 20' });
    if (!Number.isInteger(householdSize)) throw httpError(400, 'Enter a household size from 1 to 20.');
    const list = v => (Array.isArray(v) ? v.slice(0, 50).map(x => text(x, 100)).filter(Boolean) : []);
    const inputs = { budget, householdSize, excludedCategories: list(req.body.excludedCategories), excludedProductIds: list(req.body.excludedProductIds), preferredProductIds: list(req.body.preferredProductIds) };
    const profile = (await pool.query('SELECT * FROM ob_basket_profiles WHERE active=TRUE AND ($1::uuid IS NULL OR id=$1::uuid) ORDER BY is_default DESC LIMIT 1', [isUUID(req.body.profileId) ? req.body.profileId : null])).rows[0];
    if (!profile) throw httpError(409, 'The basket builder is not ready yet. You can still shop item by item.');
    const { rows } = await pool.query(CATALOG_SQL);
    const products = rows.filter(p => p.basket_eligible && isSellable(p) && !inputs.excludedProductIds.includes(p.id)).map(p => ({ ...shopProduct(p), active: true, basketEligible: true, basketPriority: Number(p.basket_priority), basketMaxQuantity: Number(p.basket_max_quantity) }));
    let result;
    try { result = buildBalancedBasket({ ...inputs, products, allocationRules: profile.allocation_rules, minimumCategories: profile.minimum_categories, maxProductsPerCategory: profile.max_products_per_category, categoryOveragePercent: Number(profile.category_overage_percent), allowReducedCoverage: req.body.acceptReducedCoverage === true }); }
    catch (e) {
      if (e.code === 'REDUCED_COVERAGE') throw httpError(409, `With this budget and today's supply we can only cover ${e.available.length} of the ${e.needed} food categories we aim for.`, 'REDUCED_COVERAGE', { categories: e.available, needed: e.needed });
      throw httpError(409, e.message, e.code);
    }
    const rules = { allocation: profile.allocation_rules, minimumCategories: profile.minimum_categories, maxProductsPerCategory: profile.max_products_per_category, overage: Number(profile.category_overage_percent), updatedAt: profile.updated_at };
    await pool.query('INSERT INTO ob_basket_suggestions(customer_id,profile_id,rules,inputs,result) VALUES($1,$2,$3::jsonb,$4::jsonb,$5::jsonb)', [req.user.id, profile.id, JSON.stringify(rules), JSON.stringify(inputs), JSON.stringify({ subtotal: result.subtotal, items: result.items.map(i => ({ productId: i.productId, quantity: i.quantity, unitPrice: i.unitPrice })), allocations: result.allocations })]);
    const byId = new Map(products.map(p => [p.id, p]));
    res.json({ profile: { id: profile.id, name: profile.name }, ...result, items: result.items.map(i => ({ ...i, step: byId.get(i.productId).quantityStep, min: byId.get(i.productId).minimumQuantity, max: byId.get(i.productId).maximumQuantity })) });
  }));

  app.get('/api/v2/store/cart', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query('SELECT items FROM ob_carts WHERE customer_id=$1', [req.user.id]);
    const cart = await priceBasket(rows[0]?.items);
    // Save the corrected basket so the same notice is not repeated on every page.
    if (cart.notices.length) await pool.query('UPDATE ob_carts SET items=$2::jsonb,updated_at=NOW() WHERE customer_id=$1', [req.user.id, slim(cart.items)]);
    res.json(cart);
  }));
  app.put('/api/v2/store/cart', requireCustomer, asyncRoute(async (req, res) => {
    const lines = readLines(req.body.items ?? []);
    const cart = await priceBasket([...lines].map(([productId, quantity]) => ({ productId, quantity })));
    await pool.query('INSERT INTO ob_carts(customer_id,items,updated_at) VALUES($1,$2::jsonb,NOW()) ON CONFLICT(customer_id) DO UPDATE SET items=EXCLUDED.items,updated_at=NOW()', [req.user.id, slim(cart.items)]);
    res.json({ ok: true, ...cart });
  }));

  app.get('/api/v2/customer/saved-baskets', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query('SELECT id,name,items,updated_at FROM ob_saved_baskets WHERE customer_id=$1 ORDER BY updated_at DESC', [req.user.id]);
    const baskets = await Promise.all(rows.map(async b => { const priced = await priceBasket(b.items); return { id: b.id, name: b.name, items: priced.items, subtotal: priced.subtotal, unavailable: b.items.length - priced.items.length }; }));
    res.json({ baskets });
  }));
  app.post('/api/v2/customer/saved-baskets', requireCustomer, asyncRoute(async (req, res) => {
    const name = text(req.body.name, 80), lines = readLines(req.body.items ?? []);
    if (name.length < 2) throw httpError(400, 'Give this basket a name.');
    const { items } = await priceBasket([...lines].map(([productId, quantity]) => ({ productId, quantity })));
    if (!items.length) throw httpError(400, 'Add something to your basket before saving it.');
    const saved = await tx(async db => {
      await db.query('SELECT id FROM ob_users WHERE id=$1 FOR UPDATE', [req.user.id]);
      if ((await db.query('SELECT COUNT(*)::int n FROM ob_saved_baskets WHERE customer_id=$1', [req.user.id])).rows[0].n >= 12) throw httpError(409, 'You can keep up to 12 saved baskets. Delete one first.');
      return (await db.query('INSERT INTO ob_saved_baskets(customer_id,name,items) VALUES($1,$2,$3::jsonb) RETURNING id,name', [req.user.id, name, slim(items)])).rows[0];
    });
    res.status(201).json({ basket: saved });
  }));
  app.delete('/api/v2/customer/saved-baskets/:id', requireCustomer, asyncRoute(async (req, res) => {
    const { rowCount } = await pool.query('DELETE FROM ob_saved_baskets WHERE id=$1 AND customer_id=$2', [idParam(req, 'basket'), req.user.id]);
    if (!rowCount) throw httpError(404, 'That basket was not found.');
    res.json({ ok: true });
  }));
}
module.exports = { register, PRODUCT_SELECT, getProducts, readLines, priceBasket, isSellable, limitsFor, freeQuantity, covers, assertZoneCovers };
