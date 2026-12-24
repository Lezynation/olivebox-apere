'use strict';
// Catalogue, suppliers, delivery zones, basket rules, team and settings.
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { config, pool, tx, httpError, asyncRoute, text, isUUID, idParam, num, money, round3, followsStep, emailValue, validEmail, validNewPassword, PASSWORD_RULE, normalisePhone, validPhone, slugify, parseJson, audit, cloudinary } = require('./core');
const { requireStaff, revokeSessions, STAFF_ROLES, ROLE_NAMES } = require('./auth');
const { PRODUCT_SELECT, freeQuantity } = require('./store');
const { movement, refreshSourceAvailability, STATUS_FROM_STOCK } = require('./stock');
const { validateZoneSchedule } = require('./delivery');

const CATALOGUE = requireStaff(['admin', 'catalogue_manager']);
const SUPPLY = requireStaff(['admin', 'catalogue_manager', 'sourcing_operator']);
const ADMIN = requireStaff(['admin']);
const SUPPLIER_TYPES = ['farm', 'greenhouse', 'bulk_vendor', 'distributor', 'processor', 'other'];
const VERIFICATION = ['not_contacted', 'contacted', 'visit_scheduled', 'verified', 'suspended', 'do_not_use'];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5, parts: 7 }, fileFilter: (_req, file, cb) => (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype) ? cb(null, true) : cb(httpError(400, 'Upload a JPG, PNG or WEBP photo.'))) });
function isImage(b, type) {
  if (type === 'image/jpeg') return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (type === 'image/png') return b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return type === 'image/webp' && b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
}
function productView(p) {
  return { id: p.id, sku: p.sku, name: p.name, slug: p.slug, description: p.description, categoryId: p.category_id, category: p.category_name, categorySlug: p.category_slug, unit: p.unit_label, quantityStep: Number(p.quantity_step), minimumQuantity: Number(p.minimum_quantity), sourceMinimumQuantity: Number(p.source_minimum_quantity), maximumQuantity: Number(p.maximum_quantity), price: Number(p.selling_price), internalCostPrice: p.internal_cost_price === null ? null : Number(p.internal_cost_price), imageUrl: p.image_url || '', availabilityMode: p.availability_mode, availabilityStatus: p.availability_status, availableQuantity: freeQuantity(p), reservedQuantity: Number(p.reserved_quantity), lowStockThreshold: Number(p.low_stock_threshold), basketEligible: p.basket_eligible, basketPriority: Number(p.basket_priority), basketMaxQuantity: Number(p.basket_max_quantity), featured: p.featured, active: p.active, displayOrder: p.display_order, updatedAt: p.updated_at };
}
const oneProduct = async (id, db = pool) => productView((await db.query(`${PRODUCT_SELECT} WHERE p.id=$1`, [id])).rows[0]);
function readProduct(b) {
  const qty = (v, label, fallback, min = 0.001) => round3(num(v, { min, max: 1e6, fallback, label }));
  const p = {
    sku: text(b.sku, 60) || null, name: text(b.name, 180), description: text(b.description, 2500), categoryId: isUUID(b.categoryId) ? b.categoryId : null, unit: text(b.unit, 50),
    step: qty(b.quantityStep, 'quantity step', 1), min: qty(b.minimumQuantity, 'minimum quantity', 1), max: qty(b.maximumQuantity, 'maximum quantity', 20), price: money(num(b.price, { min: 0.01, max: 1e8, label: 'selling price' })),
    cost: b.internalCostPrice === '' || b.internalCostPrice === null || b.internalCostPrice === undefined ? null : money(num(b.internalCostPrice, { max: 1e8, label: 'cost price' })), imageUrl: text(b.imageUrl, 2000),
    mode: b.availabilityMode === 'stocked' ? 'stocked' : 'source_to_order', status: ['available', 'limited', 'unavailable'].includes(b.availabilityStatus) ? b.availabilityStatus : 'unavailable', available: qty(b.availableQuantity, 'stock quantity', 0, 0), low: qty(b.lowStockThreshold, 'low stock level', 0, 0),
    basketEligible: b.basketEligible !== false, priority: Math.round(num(b.basketPriority, { min: 1, max: 5, fallback: 3, label: 'basket priority' })), basketMax: qty(b.basketMaxQuantity, 'suggested maximum', 2), featured: b.featured === true, active: b.active !== false, order: Math.round(num(b.displayOrder, { min: -10000, max: 10000, fallback: 0, label: 'display order' }))
  };
  if (p.name.length < 2) throw httpError(400, 'Enter the product name.');
  if (!p.categoryId) throw httpError(400, 'Choose a category.');
  if (!p.unit) throw httpError(400, 'Enter the selling unit, such as kg, bunch or crate.');
  if (p.max < p.min) throw httpError(400, 'The maximum quantity must be at least the minimum.');
  if (!followsStep(p.min, p.step) || !followsStep(p.max, p.step)) throw httpError(400, 'The minimum and maximum must be multiples of the quantity step.');
  if (p.imageUrl) { let url; try { url = new URL(p.imageUrl); } catch { throw httpError(400, 'The photo link must be a full https:// address.'); } if (url.protocol !== 'https:') throw httpError(400, 'The photo link must start with https://.'); }
  return p;
}
async function assertCategory(id, db) { if (!(await db.query('SELECT 1 FROM ob_categories WHERE id=$1 AND active=TRUE', [id])).rowCount) throw httpError(400, 'Choose an active category.'); }
const duplicateSku = e => { if (e.code === '23505' && /sku/.test(e.constraint || '')) throw httpError(409, 'Another product already uses that SKU.'); throw e; };

function readSupplier(b) {
  const s = [text(b.name, 180), text(b.supplierType, 32), text(b.contactName, 140), emailValue(b.email), normalisePhone(b.phone), text(b.state, 100), text(b.city, 100), text(b.address, 700), b.verificationStatus === undefined ? 'not_contacted' : text(b.verificationStatus, 24), text(b.paymentTerms, 160), Math.round(num(b.leadTimeDays, { max: 365, fallback: 1, label: 'lead time' })), text(b.notes, 3000), b.active !== false];
  if (s[0].length < 2) throw httpError(400, 'Enter the supplier name.');
  if (!SUPPLIER_TYPES.includes(s[1])) throw httpError(400, 'Choose a supplier type.');
  if (!VERIFICATION.includes(s[8])) throw httpError(400, 'Choose a verification status.');
  if (s[3] && !validEmail(s[3])) throw httpError(400, 'Enter a valid supplier email, or leave it blank.');
  return s;
}
const supplierView = s => ({ id: s.id, name: s.name, supplierType: s.supplier_type, contactName: s.contact_name, email: s.email, phone: s.phone, state: s.state, city: s.city, address: s.address, verificationStatus: s.verification_status, paymentTerms: s.payment_terms, leadTimeDays: s.lead_time_days, notes: s.notes, active: s.active });
const offerView = o => ({ id: o.id, supplierId: o.supplier_id, supplierName: o.supplier_name, productId: o.product_id, productName: o.product_name, unit: o.unit_label, supplierSku: o.supplier_sku, costPrice: Number(o.cost_price), sellingPrice: Number(o.selling_price), availableQuantity: Number(o.available_quantity), minimumOrderQuantity: Number(o.minimum_order_quantity), leadTimeDays: o.lead_time_days, availabilityConfirmedAt: o.availability_confirmed_at, fresh: !!o.availability_confirmed_at && Date.now() - new Date(o.availability_confirmed_at) < config.SUPPLIER_TTL_HOURS * 3600000, status: o.status });

const SETTINGS = {
  store_open: v => typeof v === 'boolean', refunds_need_finance_role: v => typeof v === 'boolean', subscription_autobilling_enabled: v => v === false,
  delivery_default_fee: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e6, minimum_order_value: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e7,
  complaint_window_hours: v => Number.isInteger(v) && v >= 0 && v <= 720, support_phone: v => v === '' || (typeof v === 'string' && validPhone(normalisePhone(v))), support_email: v => v === '' || (typeof v === 'string' && validEmail(v)),
  terms_text: v => typeof v === 'string' && v.length <= 60000, privacy_text: v => typeof v === 'string' && v.length <= 60000
};

function register(app) {
  // ---- products ----
  app.get('/api/v2/admin/products', SUPPLY, asyncRoute(async (_req, res) => { const { rows } = await pool.query(`${PRODUCT_SELECT} ORDER BY p.active DESC,c.sort_order,p.display_order,p.name`); res.json({ products: rows.map(productView) }); }));
  app.post('/api/v2/admin/products', CATALOGUE, asyncRoute(async (req, res) => {
    const p = readProduct(req.body), id = crypto.randomUUID();
    if (p.mode === 'source_to_order') { p.available = 0; p.status = 'unavailable'; } else if (p.available <= 0) p.status = 'unavailable';
    const similar = await tx(async db => {
      await assertCategory(p.categoryId, db);
      const near = (await db.query('SELECT name,unit_label FROM ob_products WHERE active=TRUE AND lower(name)=lower($1) LIMIT 3', [p.name])).rows;
      if (near.length && req.body.allowSimilar !== true) throw httpError(409, `You already sell "${near[0].name}" (per ${near[0].unit_label}). If this is a different size or grade, say so in the name, or save again to add it anyway.`, 'SIMILAR_NAME');
      await db.query(`INSERT INTO ob_products(id,sku,name,slug,description,category_id,unit_label,quantity_step,minimum_quantity,maximum_quantity,selling_price,internal_cost_price,image_url,availability_mode,availability_status,available_quantity,low_stock_threshold,basket_eligible,basket_priority,basket_max_quantity,featured,active,display_order)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`, [id, p.sku, p.name, `${slugify(p.name)}-${id.slice(0, 6)}`, p.description, p.categoryId, p.unit, p.step, p.min, p.max, p.price, p.cost, p.imageUrl, p.mode, p.status, p.available, p.low, p.basketEligible, p.priority, p.basketMax, p.featured, p.active, p.order]).catch(duplicateSku);
      if (p.available > 0) await movement(db, id, 'stock_received', p.available, 'product_setup', id, 'Opening stock.', req.user.id);
      await audit(req.user.id, 'product.created', 'product', id, null, { name: p.name, price: p.price, unit: p.unit, availabilityMode: p.mode, openingStock: p.available }, req, db);
      return near.length > 0;
    });
    res.status(201).json({ product: await oneProduct(id), similar });
  }));
  app.patch('/api/v2/admin/products/:id', CATALOGUE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'product'), p = readProduct(req.body);
    await tx(async db => {
      const old = (await db.query('SELECT * FROM ob_products WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw httpError(404, 'That product was not found.');
      if (req.body.expectedUpdatedAt && new Date(req.body.expectedUpdatedAt).getTime() !== new Date(old.updated_at).getTime()) throw httpError(409, 'This product changed while you were editing it, either by a colleague or by a new order. Close and reopen it to see the latest details, then make your change again.', 'STALE_EDIT');
      const reserved = Number(old.reserved_quantity);
      if (reserved > 0 && old.availability_mode !== p.mode) throw httpError(409, 'You can\'t change how this product is supplied while stock is reserved for open orders.');
      await assertCategory(p.categoryId, db);
      const stocked = p.mode === 'stocked', was = old.availability_mode === 'stocked' ? freeQuantity(old) : 0;
      if (!stocked || p.available <= 0) p.status = 'unavailable';
      await db.query(`UPDATE ob_products SET sku=$1,name=$2,description=$3,category_id=$4,unit_label=$5,quantity_step=$6,minimum_quantity=$7,maximum_quantity=$8,selling_price=$9,internal_cost_price=$10,image_url=$11,availability_mode=$12,availability_status=$13,available_quantity=$14,low_stock_threshold=$15,basket_eligible=$16,basket_priority=$17,basket_max_quantity=$18,featured=$19,active=$20,display_order=$21,source_minimum_quantity=0,archived_at=CASE WHEN $20::boolean THEN NULL ELSE archived_at END,updated_at=NOW() WHERE id=$22`,
        [p.sku, p.name, p.description, p.categoryId, p.unit, p.step, p.min, p.max, p.price, p.cost, p.imageUrl, p.mode, p.status, stocked ? p.available + reserved : 0, p.low, p.basketEligible, p.priority, p.basketMax, p.featured, p.active, p.order, id]).catch(duplicateSku);
      if (!stocked) await refreshSourceAvailability(id, db);
      else if (Math.abs(p.available - was) > 0.0001) await movement(db, id, p.available > was ? 'stock_received' : 'adjustment', round3(Math.abs(p.available - was)), 'product_edit', id, `Stock ${p.available > was ? 'increased' : 'reduced'} from the product editor.`, req.user.id);
      const pick = x => ({ name: x.name, sku: x.sku, price: Number(x.selling_price), cost: x.internal_cost_price === null ? null : Number(x.internal_cost_price), unit: x.unit_label, active: x.active, status: x.availability_status, stock: freeQuantity(x), imageUrl: x.image_url });
      await audit(req.user.id, 'product.updated', 'product', id, pick(old), pick((await db.query('SELECT * FROM ob_products WHERE id=$1', [id])).rows[0]), req, db);
    });
    res.json({ product: await oneProduct(id) });
  }));
  app.delete('/api/v2/admin/products/:id', CATALOGUE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'product');
    const { rowCount } = await pool.query("UPDATE ob_products SET active=FALSE,archived_at=NOW(),availability_status='unavailable',updated_at=NOW() WHERE id=$1", [id]);
    if (!rowCount) throw httpError(404, 'That product was not found.');
    await audit(req.user.id, 'product.archived', 'product', id, null, null, req); res.json({ ok: true });
  }));
  app.post('/api/v2/admin/products/:id/image', CATALOGUE, upload.single('image'), asyncRoute(async (req, res) => {
    const id = idParam(req, 'product');
    if (!config.CLOUDINARY_READY) throw httpError(503, 'Photo uploads are not set up yet. Add the Cloudinary details in Render, or paste an https:// photo link instead.');
    if (!req.file) throw httpError(400, 'Choose a photo to upload.');
    if (!isImage(req.file.buffer, req.file.mimetype)) throw httpError(400, 'That file is not a real JPG, PNG or WEBP photo.');
    const old = (await pool.query('SELECT image_url FROM ob_products WHERE id=$1', [id])).rows[0];
    if (!old) throw httpError(404, 'Save the product before adding its photo.');
    // Each upload gets its own name so past orders keep showing the photo the customer saw.
    const saved = await new Promise((resolve, reject) => cloudinary.uploader.upload_stream({ resource_type: 'image', folder: 'olive-box/products', public_id: `product-${id}-${Date.now()}`, overwrite: false, transformation: [{ width: 1400, height: 1400, crop: 'limit' }, { quality: 'auto' }] }, (e, r) => (e ? reject(e) : resolve(r))).end(req.file.buffer));
    await pool.query('UPDATE ob_products SET image_url=$1,image_public_id=$2,updated_at=NOW() WHERE id=$3', [saved.secure_url, saved.public_id, id]);
    await audit(req.user.id, 'product.image_uploaded', 'product', id, { imageUrl: old.image_url }, { imageUrl: saved.secure_url }, req);
    res.json({ imageUrl: saved.secure_url });
  }));
  app.post('/api/v2/admin/products/:id/inventory', SUPPLY, asyncRoute(async (req, res) => {
    const id = idParam(req, 'product'), quantity = round3(num(req.body.quantity, { min: 0.001, max: 1e6, label: 'quantity' })), type = text(req.body.type, 24), note = text(req.body.note, 500);
    if (!['stock_received', 'adjustment'].includes(type)) throw httpError(400, 'Choose whether stock came in or needs correcting.');
    await tx(async db => {
      const p = (await db.query('SELECT * FROM ob_products WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!p) throw httpError(404, 'That product was not found.');
      if (p.availability_mode !== 'stocked') throw httpError(409, 'This product is bought to order. Update its supplier offer instead.');
      const down = type === 'adjustment' && req.body.direction === 'decrease', next = round3(Number(p.available_quantity) + (down ? -quantity : quantity));
      if (next < Number(p.reserved_quantity)) throw httpError(409, `${Number(p.reserved_quantity)} ${p.unit_label} are already promised to open orders. Stock can't go below that.`);
      await db.query(`UPDATE ob_products SET available_quantity=$1::numeric,availability_status=${STATUS_FROM_STOCK('($1::numeric-reserved_quantity)')},updated_at=NOW() WHERE id=$2`, [next, id]);
      await movement(db, id, type, quantity, 'manual_adjustment', id, `${down ? 'Reduced. ' : ''}${note}`, req.user.id);
      await audit(req.user.id, 'inventory.adjusted', 'product', id, { stock: Number(p.available_quantity) }, { stock: next, note }, req, db);
    });
    res.json({ product: await oneProduct(id) });
  }));

  // ---- categories ----
  app.get('/api/v2/admin/categories', SUPPLY, asyncRoute(async (_req, res) => res.json({ categories: (await pool.query('SELECT * FROM ob_categories ORDER BY sort_order,name')).rows })));
  app.post('/api/v2/admin/categories', ADMIN, asyncRoute(async (req, res) => {
    const name = text(req.body.name, 80);
    if (name.length < 2) throw httpError(400, 'Enter a category name.');
    const { rows } = await pool.query('INSERT INTO ob_categories(name,slug,description,sort_order) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *', [name, slugify(name).slice(0, 100), text(req.body.description, 500), Math.round(num(req.body.sortOrder, { max: 9999, fallback: 99, label: 'position' }))]);
    if (!rows.length) throw httpError(409, 'There is already a category with that name.');
    await audit(req.user.id, 'category.created', 'category', rows[0].id, null, { name }, req); res.status(201).json({ category: rows[0] });
  }));

  // ---- suppliers and offers ----
  app.get('/api/v2/admin/suppliers', SUPPLY, asyncRoute(async (_req, res) => res.json({ suppliers: (await pool.query('SELECT * FROM ob_suppliers ORDER BY active DESC,name')).rows.map(supplierView) })));
  app.post('/api/v2/admin/suppliers', SUPPLY, asyncRoute(async (req, res) => {
    const s = readSupplier(req.body);
    const { rows } = await pool.query('INSERT INTO ob_suppliers(name,supplier_type,contact_name,email,phone,state,city,address,verification_status,payment_terms,lead_time_days,notes,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *', s);
    await audit(req.user.id, 'supplier.created', 'supplier', rows[0].id, null, { name: s[0], verificationStatus: s[8] }, req); res.status(201).json({ supplier: supplierView(rows[0]) });
  }));
  app.patch('/api/v2/admin/suppliers/:id', SUPPLY, asyncRoute(async (req, res) => {
    const id = idParam(req, 'supplier'), s = readSupplier(req.body);
    const row = await tx(async db => {
      const old = (await db.query('SELECT * FROM ob_suppliers WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw httpError(404, 'That supplier was not found.');
      const { rows } = await db.query('UPDATE ob_suppliers SET name=$1,supplier_type=$2,contact_name=$3,email=$4,phone=$5,state=$6,city=$7,address=$8,verification_status=$9,payment_terms=$10,lead_time_days=$11,notes=$12,active=$13,updated_at=NOW() WHERE id=$14 RETURNING *', [...s, id]);
      // Only recalculate the shop when the supplier's right to supply has changed.
      if (old.active !== rows[0].active || old.verification_status !== rows[0].verification_status) for (const x of (await db.query('SELECT DISTINCT product_id FROM ob_supplier_products WHERE supplier_id=$1 ORDER BY product_id', [id])).rows) await refreshSourceAvailability(x.product_id, db);
      await audit(req.user.id, 'supplier.updated', 'supplier', id, { name: old.name, verificationStatus: old.verification_status, active: old.active }, { name: s[0], verificationStatus: s[8], active: s[12] }, req, db);
      return rows[0];
    });
    res.json({ supplier: supplierView(row) });
  }));
  const OFFER_SQL = 'SELECT sp.*,s.name supplier_name,p.name product_name,p.unit_label,p.selling_price FROM ob_supplier_products sp JOIN ob_suppliers s ON s.id=sp.supplier_id JOIN ob_products p ON p.id=sp.product_id';
  app.get('/api/v2/admin/supplier-offers', SUPPLY, asyncRoute(async (_req, res) => res.json({ offers: (await pool.query(`${OFFER_SQL} ORDER BY p.name,sp.cost_price`)).rows.map(offerView), freshnessHours: config.SUPPLIER_TTL_HOURS })));
  app.post('/api/v2/admin/supplier-offers', SUPPLY, asyncRoute(async (req, res) => {
    const { supplierId, productId } = req.body;
    if (!isUUID(supplierId) || !isUUID(productId)) throw httpError(400, 'Choose a supplier and a product.');
    const cost = money(num(req.body.costPrice, { max: 1e8, label: 'supplier cost' })), qty = round3(num(req.body.availableQuantity, { max: 1e6, label: 'available quantity' })), min = round3(num(req.body.minimumOrderQuantity, { min: 0.001, max: 1e6, fallback: 1, label: 'minimum order' })), lead = Math.round(num(req.body.leadTimeDays, { max: 365, fallback: 1, label: 'lead time' }));
    const id = await tx(async db => {
      if (!(await db.query("SELECT 1 FROM ob_suppliers WHERE id=$1 AND active=TRUE AND verification_status='verified'", [supplierId])).rowCount) throw httpError(409, 'Only an active, verified supplier can have an offer.');
      const product = (await db.query('SELECT availability_mode FROM ob_products WHERE id=$1 AND active=TRUE FOR UPDATE', [productId])).rows[0];
      if (!product) throw httpError(404, 'That product was not found, or is hidden.');
      if (product.availability_mode !== 'source_to_order') throw httpError(409, 'This product is sold from stock, so it does not use supplier offers.');
      const old = (await db.query('SELECT cost_price,available_quantity FROM ob_supplier_products WHERE supplier_id=$1 AND product_id=$2 FOR UPDATE', [supplierId, productId])).rows[0];
      const { rows } = await db.query(`INSERT INTO ob_supplier_products(supplier_id,product_id,supplier_sku,cost_price,available_quantity,minimum_order_quantity,lead_time_days,availability_confirmed_at,status) VALUES($1,$2,$3,$4,$5,$6,$7,NOW(),'active')
        ON CONFLICT(supplier_id,product_id) DO UPDATE SET supplier_sku=EXCLUDED.supplier_sku,cost_price=EXCLUDED.cost_price,available_quantity=EXCLUDED.available_quantity,minimum_order_quantity=EXCLUDED.minimum_order_quantity,lead_time_days=EXCLUDED.lead_time_days,availability_confirmed_at=NOW(),status='active',updated_at=NOW() RETURNING id`, [supplierId, productId, text(req.body.supplierSku, 80), cost, qty, min, lead]);
      await refreshSourceAvailability(productId, db);
      await audit(req.user.id, 'supplier_offer.updated', 'supplier_product', rows[0].id, old ? { cost: Number(old.cost_price), quantity: Number(old.available_quantity) } : null, { supplierId, productId, cost, quantity: qty }, req, db);
      return rows[0].id;
    });
    res.status(201).json({ offer: offerView((await pool.query(`${OFFER_SQL} WHERE sp.id=$1`, [id])).rows[0]) });
  }));

  // ---- delivery zones ----
  app.get('/api/v2/admin/zones', requireStaff(['admin', 'operations_manager', 'customer_support', 'finance', 'sourcing_operator']), asyncRoute(async (_req, res) => res.json({ zones: (await pool.query('SELECT * FROM ob_delivery_zones ORDER BY active DESC,state,name')).rows })));
  const saveZone = async (req, id) => {
    const b = req.body, name = text(b.name, 120), areas = [...new Map((Array.isArray(b.areas) ? b.areas : []).map(x => text(x, 120)).filter(Boolean).map(a => [a.toLowerCase(), a])).values()], s = validateZoneSchedule(b);
    if (name.length < 2) throw httpError(400, 'Enter a zone name.');
    if (areas.length > 300) throw httpError(400, 'Use up to 300 areas in one zone.');
    const values = [name, text(b.state || 'Lagos', 100), areas, money(num(b.fee, { max: 1e6, label: 'delivery fee' })), money(num(b.minimumOrderValue, { max: 1e7, fallback: 0, label: 'minimum order' })), s.days, JSON.stringify(s.windows), b.active !== false, s.cutoff];
    return tx(async db => {
      const old = id ? (await db.query('SELECT * FROM ob_delivery_zones WHERE id=$1 FOR UPDATE', [id])).rows[0] : null;
      if (id && !old) throw httpError(404, 'That delivery zone was not found.');
      const { rows } = id
        ? await db.query('UPDATE ob_delivery_zones SET name=$1,state=$2,areas=$3,fee=$4,minimum_order_value=$5,delivery_days=$6,delivery_windows=$7::jsonb,active=$8,order_cutoff=$9::time,updated_at=NOW() WHERE id=$10 RETURNING *', [...values, id])
        : await db.query('INSERT INTO ob_delivery_zones(name,state,areas,fee,minimum_order_value,delivery_days,delivery_windows,active,order_cutoff) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::time) RETURNING *', values);
      const pick = z => z && { name: z.name, areas: z.areas, fee: Number(z.fee), minimum: Number(z.minimum_order_value), days: z.delivery_days, windows: z.delivery_windows, cutoff: z.order_cutoff, active: z.active };
      await audit(req.user.id, id ? 'zone.updated' : 'zone.created', 'delivery_zone', rows[0].id, pick(old), pick(rows[0]), req, db);
      return rows[0];
    });
  };
  app.post('/api/v2/admin/zones', ADMIN, asyncRoute(async (req, res) => res.status(201).json({ zone: await saveZone(req, null) })));
  app.patch('/api/v2/admin/zones/:id', ADMIN, asyncRoute(async (req, res) => res.json({ zone: await saveZone(req, idParam(req, 'delivery zone')) })));

  // ---- basket rules ----
  app.get('/api/v2/admin/basket-profiles', CATALOGUE, asyncRoute(async (_req, res) => res.json({ profiles: (await pool.query('SELECT * FROM ob_basket_profiles ORDER BY is_default DESC,name')).rows })));
  app.patch('/api/v2/admin/basket-profiles/:id', CATALOGUE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'basket profile'), given = req.body.allocationRules;
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw httpError(400, 'Enter a percentage for each category.');
    const { rows: cats } = await pool.query('SELECT slug FROM ob_categories'), known = new Set(cats.map(c => c.slug)), rules = {};
    for (const [slug, v] of Object.entries(given)) { if (!known.has(slug)) throw httpError(400, 'One of those categories does not exist.'); rules[slug] = num(v, { max: 100, label: `percentage for ${slug}` }); }
    if (Math.abs(Object.values(rules).reduce((a, b) => a + b, 0) - 100) > 0.01) throw httpError(400, 'The percentages must add up to exactly 100.');
    const whole = (v, min, max, fallback, label) => Math.round(num(v, { min, max, fallback, label }));
    const values = [JSON.stringify(rules), whole(req.body.minimumCategories, 1, 10, 3, 'minimum number of categories'), whole(req.body.maxProductsPerCategory, 1, 6, 3, 'number of products per category'), num(req.body.categoryOveragePercent, { max: 40, fallback: 12, label: 'allowance' })];
    const row = await tx(async db => {
      const old = (await db.query('SELECT * FROM ob_basket_profiles WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw httpError(404, 'That basket profile was not found.');
      const { rows } = await db.query('UPDATE ob_basket_profiles SET allocation_rules=$1::jsonb,minimum_categories=$2,max_products_per_category=$3,category_overage_percent=$4,updated_at=NOW() WHERE id=$5 RETURNING *', [...values, id]);
      const pick = x => ({ rules: x.allocation_rules, minimumCategories: x.minimum_categories, perCategory: x.max_products_per_category, overage: Number(x.category_overage_percent) });
      await audit(req.user.id, 'basket_profile.updated', 'basket_profile', id, pick(old), pick(rows[0]), req, db);
      return rows[0];
    });
    res.json({ profile: row });
  }));

  // ---- team ----
  app.get('/api/v2/admin/staff', ADMIN, asyncRoute(async (_req, res) => res.json({ staff: (await pool.query("SELECT id,full_name,email,phone,role,account_status,last_login_at,created_at FROM ob_users WHERE role<>'customer' ORDER BY (account_status='active') DESC,full_name")).rows, roles: ROLE_NAMES })));
  app.post('/api/v2/admin/staff', ADMIN, asyncRoute(async (req, res) => {
    const name = text(req.body.name, 140), email = emailValue(req.body.email), role = text(req.body.role, 32);
    if (name.length < 2) throw httpError(400, 'Enter their full name.');
    if (!validEmail(email)) throw httpError(400, 'Enter a valid work email.');
    if (!STAFF_ROLES.includes(role)) throw httpError(400, 'Choose a role.');
    if (!validNewPassword(req.body.password)) throw httpError(400, PASSWORD_RULE);
    const { rows } = await pool.query('INSERT INTO ob_users(full_name,email,password_hash,role,email_verified_at) VALUES($1,$2,$3,$4,NOW()) ON CONFLICT(email) DO NOTHING RETURNING id,full_name,email,role,account_status', [name, email, await bcrypt.hash(req.body.password, 12), role]);
    if (!rows.length) throw httpError(409, 'That email already has an account. Staff need a separate work email.');
    await audit(req.user.id, 'staff.created', 'user', rows[0].id, null, { email, role }, req); res.status(201).json({ staff: rows[0] });
  }));
  const changeStaff = (req, label, apply) => tx(async db => {
    const id = idParam(req, 'team member');
    if (id === req.user.id) throw httpError(400, `You can't change your own ${label}. Ask another administrator.`);
    // Lock every administrator so two people cannot remove each other at the same moment and leave nobody in charge.
    const admins = (await db.query("SELECT id FROM ob_users WHERE role='admin' AND account_status='active' ORDER BY id FOR UPDATE")).rows;
    if (!admins.some(a => a.id === req.user.id)) throw httpError(403, 'Your administrator access has just been removed.', 'ROLE_FORBIDDEN');
    const old = (await db.query("SELECT id,role,account_status FROM ob_users WHERE id=$1 AND role<>'customer' FOR UPDATE", [id])).rows[0];
    if (!old) throw httpError(404, 'That team member was not found.');
    const row = await apply(db, id, old);
    await revokeSessions(id, db);
    return row;
  });
  app.patch('/api/v2/admin/staff/:id/status', ADMIN, asyncRoute(async (req, res) => {
    const status = text(req.body.status, 20);
    if (!['active', 'suspended', 'locked'].includes(status)) throw httpError(400, 'Choose active or suspended.');
    res.json({ staff: await changeStaff(req, 'access', async (db, id, old) => {
      const { rows } = await db.query('UPDATE ob_users SET account_status=$1,updated_at=NOW() WHERE id=$2 RETURNING id,full_name,email,role,account_status', [status, id]);
      await audit(req.user.id, 'staff.status_changed', 'user', id, { status: old.account_status }, { status }, req, db); return rows[0];
    }) });
  }));
  app.patch('/api/v2/admin/staff/:id/role', ADMIN, asyncRoute(async (req, res) => {
    const role = text(req.body.role, 32);
    if (!STAFF_ROLES.includes(role)) throw httpError(400, 'Choose a role.');
    res.json({ staff: await changeStaff(req, 'role', async (db, id, old) => {
      const { rows } = await db.query('UPDATE ob_users SET role=$1,updated_at=NOW() WHERE id=$2 RETURNING id,full_name,email,role,account_status', [role, id]);
      await audit(req.user.id, 'staff.role_changed', 'user', id, { role: old.role }, { role }, req, db); return rows[0];
    }) });
  }));

  // ---- settings and audit ----
  app.get('/api/v2/admin/settings', ADMIN, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query('SELECT key,value FROM ob_settings ORDER BY key');
    const [zones, products, offers] = await Promise.all([pool.query('SELECT COUNT(*)::int n FROM ob_delivery_zones WHERE active'), pool.query("SELECT COUNT(*)::int n,COUNT(*) FILTER(WHERE image_url='')::int nophoto FROM ob_products WHERE active AND availability_status<>'unavailable'"), pool.query("SELECT COUNT(*)::int n FROM ob_suppliers WHERE active AND verification_status='verified'")]);
    res.json({ settings: Object.fromEntries(rows.map(r => [r.key, parseJson(r.value)])), readiness: { zones: zones.rows[0].n, products: products.rows[0].n, productsWithoutPhoto: products.rows[0].nophoto, suppliers: offers.rows[0].n, onlinePayment: !!config.PAYSTACK_SECRET_KEY, email: require('./core').hasMailer(), photoUploads: config.CLOUDINARY_READY } });
  }));
  app.patch('/api/v2/admin/settings', ADMIN, asyncRoute(async (req, res) => {
    const changes = Object.entries(req.body).filter(([k]) => Object.hasOwn(SETTINGS, k));
    if (!changes.length) throw httpError(400, 'Nothing to change.');
    for (const [k, v] of changes) if (!SETTINGS[k](v)) throw httpError(400, k === 'subscription_autobilling_enabled' ? 'Automatic card charging is not part of this release.' : `Check the value for "${k.replaceAll('_', ' ')}".`);
    await tx(async db => {
      const before = Object.fromEntries((await db.query('SELECT key,value FROM ob_settings WHERE key=ANY($1::text[]) FOR UPDATE', [changes.map(c => c[0])])).rows.map(r => [r.key, r.value]));
      for (const [k, v] of changes) await db.query('INSERT INTO ob_settings(key,value,updated_by) VALUES($1,$2::jsonb,$3) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=NOW()', [k, JSON.stringify(v), req.user.id]);
      await audit(req.user.id, 'settings.updated', 'settings', 'store', before, Object.fromEntries(changes), req, db);
    });
    res.json({ ok: true });
  }));
  app.get('/api/v2/admin/audit-logs', ADMIN, asyncRoute(async (req, res) => {
    const q = text(req.query.q, 100);
    const { rows } = await pool.query("SELECT a.*,u.full_name actor_name FROM ob_audit_logs a LEFT JOIN ob_users u ON u.id=a.actor_id WHERE ($1='' OR a.action ILIKE '%'||$1||'%' OR u.full_name ILIKE '%'||$1||'%' OR a.entity_id ILIKE '%'||$1||'%') ORDER BY a.created_at DESC LIMIT 300", [q]);
    res.json({ logs: rows });
  }));
}
module.exports = { register };
