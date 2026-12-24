'use strict';
// Garbage in every route, then random actions from many people at once. Afterwards the books must still balance.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
let seed = Number(process.env.CHAOS_SEED || 20261224); const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); }, pick = a => a[rnd(a.length)];

test('chaos', { skip: h.safe ? false : 'Set TEST_DATABASE_URL to a local test database to run this suite', timeout: 280000 }, async t => {
  const server = await h.start(); t.after(async () => { await h.stop(); await h.db.end(); }); const { db, Client } = h;
  const admin = new Client('10.0.0.1'); await admin.post('/api/v2/auth/staff/login', { email: 'admin@test.ng', password: 'AdminPassword123' }); await admin.patch('/api/v2/admin/settings', { store_open: true });
  const zone = (await admin.post('/api/v2/admin/zones', { name: 'Zone', areas: ['Lekki'], fee: 1000, deliveryDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] })).data.zone, cat = (await admin.get('/api/v2/admin/categories')).data.categories[0].id, products = [];
  for (let i = 0; i < 4; i++) products.push((await admin.post('/api/v2/admin/products', { name: `Item ${i}`, categoryId: cat, unit: 'kg', price: 1000 * (i + 1), internalCostPrice: 500, availabilityMode: i === 3 ? 'source_to_order' : 'stocked', availabilityStatus: 'available', availableQuantity: 60 })).data.product);
  const farm = (await admin.post('/api/v2/admin/suppliers', { name: 'Farm', supplierType: 'farm', verificationStatus: 'verified' })).data.supplier; await admin.post('/api/v2/admin/supplier-offers', { supplierId: farm.id, productId: products[3].id, costPrice: 700, availableQuantity: 30 });
  const customers = []; for (let i = 0; i < 4; i++) { const c = new Client(`10.0.1.${i}`); await c.post('/api/v2/auth/customer/register', { name: `C ${i}`, email: `c${i}@test.ng`, phone: '08031234567', password: 'CustomerPass123' }); c.address = (await c.post('/api/v2/customer/addresses', { recipientName: 'C', phone: '08031234567', addressLine: '12 Long Street', area: 'Lekki', zoneId: zone.id })).data.address.id; customers.push(c); }

  await t.test('random simultaneous actions keep stock and money straight', async t => {
    const orders = [], seen = {}; const act = async () => {
      const c = pick(customers), o = orders.length ? pick(orders) : null; let kind = pick(['order', 'order', 'quote', 'accept', 'pay', 'confirm', 'move', 'cancel', 'staffcancel', 'refund', 'webhook', 'transfer', 'resume', 'stock', 'offer']);
      // Usually do something that makes sense for the order, so many reach payment, delivery and refunds; sometimes do something that does not.
      if (o && rnd(100) < 65) { const st = (await db.query('SELECT status FROM ob_orders WHERE id=$1', [o.id])).rows[0].status; kind = pick({ submitted: ['quote'], reviewing: ['quote'], amended_pending_customer: ['accept', 'accept', 'quote'], awaiting_payment: ['pay', 'pay', 'confirm', 'confirm', 'transfer', 'cancel'], confirmed: ['move', 'move', 'cancel', 'confirm', 'refund'], delivered: ['refund', 'webhook', 'order'], cancelled: ['order', 'confirm', 'stock'], cancellation_requested: ['refund', 'webhook', 'resume'] }[st] || ['move', 'move', 'refund', 'webhook']); }; let r;
      if (kind === 'order' || !o) { r = await c.post('/api/v2/orders', { addressId: c.address, items: [{ productId: pick(products).id, quantity: 1 + rnd(4) }], frequency: pick(['one_time', 'one_time', 'weekly']) }); if (r.data.order) orders.push({ id: r.data.order.id, c, refs: [] }); }
      else if (kind === 'quote') { const d = (await admin.get(`/api/v2/admin/orders/${o.id}`)).data.order; r = await admin.post(`/api/v2/admin/orders/${o.id}/review`, { items: d.items.map(i => ({ id: i.id, quantity: Math.max(1, i.requestedQuantity - rnd(2)), unitPrice: i.unitPrice })), deliveryFee: 1000 }); }
      else if (kind === 'accept') { const d = (await o.c.get(`/api/v2/customer/orders/${o.id}`)).data.order; r = await o.c.post(`/api/v2/customer/orders/${o.id}/approve-amendment`, { quoteVersion: d.quoteVersion }); }
      else if (kind === 'pay') { r = await o.c.post(`/api/v2/customer/orders/${o.id}/pay`); if (r.data.reference && !o.refs.includes(r.data.reference)) o.refs.push(r.data.reference); }
      else if (kind === 'confirm' && o.refs.length) { const ref = pick(o.refs); await h.provider({ set: ref, v: { status: pick(['success', 'success', 'failed', 'ongoing']) } }); r = await h.webhook({ event: 'charge.success', data: { reference: ref } }); }
      else if (kind === 'move') { const d = (await admin.get(`/api/v2/admin/orders/${o.id}`)).data.order, to = pick(d.nextMoves.length ? d.nextMoves : ['delivered']); r = await admin.patch(`/api/v2/admin/orders/${o.id}/status`, { status: to, message: 'chaos', packageCount: 1, qualityChecked: true, driverName: 'Driver', receivedBy: 'Someone', failureReason: 'Nobody in' }); }
      else if (kind === 'cancel') r = await o.c.post(`/api/v2/customer/orders/${o.id}/cancel-request`, {}); else if (kind === 'staffcancel') r = await admin.post(`/api/v2/admin/orders/${o.id}/cancel`, { reason: 'chaos' });
      else if (kind === 'refund') r = await admin.post(`/api/v2/admin/orders/${o.id}/${pick(['refund', 'record-refund'])}`, { amount: 100 * (1 + rnd(20)), reason: 'chaos', reference: `BACK${rnd(1e6)}` });
      else if (kind === 'webhook' && o.refs.length) r = await h.webhook({ event: pick(['refund.processed', 'refund.failed']), data: { transaction_reference: pick(o.refs), amount: String(10000 * (1 + rnd(20))) } });
      else if (kind === 'transfer') r = await admin.post(`/api/v2/admin/orders/${o.id}/record-transfer`, { reference: `TRF${rnd(1e6)}` }); else if (kind === 'resume') r = await admin.patch(`/api/v2/admin/orders/${o.id}/status`, { status: 'confirmed' });
      else if (kind === 'stock') r = await admin.post(`/api/v2/admin/products/${products[rnd(3)].id}/inventory`, { type: 'stock_received', quantity: 5 + rnd(20) }); else if (kind === 'offer') r = await admin.post('/api/v2/admin/supplier-offers', { supplierId: farm.id, productId: products[3].id, costPrice: 700, availableQuantity: 10 + rnd(30) });
      if (r) { seen[`${kind}:${r.status}`] = (seen[`${kind}:${r.status}`] || 0) + 1; assert.notEqual(r.status, 500, `${kind}: ${JSON.stringify(r.data)}\n${server.log().slice(-600)}`); }
    };
    for (let round = 0; round < 220; round++) await Promise.all(Array.from({ length: 8 }, act));
    for (const k of ['order:201', 'quote:200', 'accept:200', 'pay:200', 'confirm:200', 'move:200', 'refund:200']) assert.ok(seen[k] >= 12, `${k} hardly ran: ${JSON.stringify(seen)}`);
    t.diagnostic(JSON.stringify(seen)); t.diagnostic(JSON.stringify((await db.query('SELECT status,payment_status,COUNT(*)::int n FROM ob_orders GROUP BY 1,2 ORDER BY 1')).rows.map(r => `${r.status}/${r.payment_status}:${r.n}`)));
    const q = async sql => (await db.query(sql)).rows;
    assert.deepEqual(await q("SELECT p.name,p.reserved_quantity::float held,COALESCE((SELECT SUM(i.confirmed_quantity) FROM ob_order_items i JOIN ob_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND i.fulfilment_status='supplier_confirmed' AND i.source_supplier_id IS NULL AND o.status NOT IN ('delivered','cancelled')),0)::float owed FROM ob_products p WHERE p.availability_mode='stocked' AND p.reserved_quantity<>COALESCE((SELECT SUM(i.confirmed_quantity) FROM ob_order_items i JOIN ob_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND i.fulfilment_status='supplier_confirmed' AND i.source_supplier_id IS NULL AND o.status NOT IN ('delivered','cancelled')),0)"), [], 'reserved stock equals open commitments');
    assert.deepEqual(await q("SELECT p.name FROM ob_products p WHERE p.availability_mode='stocked' AND p.available_quantity<>(SELECT COALESCE(SUM(CASE m.movement_type WHEN 'stock_received' THEN m.quantity WHEN 'sold' THEN -m.quantity ELSE 0 END),0) FROM ob_inventory_movements m WHERE m.product_id=p.id)"), [], 'stock equals received minus sold');
    assert.deepEqual(await q("SELECT id FROM ob_products WHERE reserved_quantity>available_quantity OR available_quantity<0"), [], 'never oversold');
    assert.deepEqual(await q("SELECT o.id,o.status FROM ob_orders o WHERE o.status IN ('confirmed','sourcing','picking','packed','out_for_delivery','delivered') AND NOT EXISTS(SELECT 1 FROM ob_payments p WHERE p.order_id=o.id AND p.status IN ('success','refunded'))"), [], 'nothing fulfilled without money');
    assert.deepEqual(await q("SELECT o.id FROM ob_orders o WHERE o.quote_version>0 AND o.status IN ('awaiting_payment','confirmed','sourcing','picking','packed','out_for_delivery','delivered') AND NOT EXISTS(SELECT 1 FROM ob_order_quotes k WHERE k.order_id=o.id AND k.version=o.quote_version AND k.decision='accepted' AND k.total=o.total)"), [], 'every active order matches a quote the customer accepted');
    assert.deepEqual(await q("SELECT r.payment_id FROM ob_refunds r JOIN ob_payments p ON p.id=r.payment_id WHERE r.status IN ('initiated','pending','processed') GROUP BY r.payment_id,p.amount_kobo HAVING SUM(r.amount_kobo)>p.amount_kobo"), [], 'never refund more than was paid');
    assert.deepEqual(await q("SELECT order_id FROM ob_payments WHERE status='success' AND review_reason='' GROUP BY order_id HAVING COUNT(*)>1"), [], 'extra payments are always flagged');
    assert.deepEqual(await q("SELECT o.id FROM ob_orders o JOIN ob_payments p ON p.order_id=o.id WHERE o.status='cancelled' AND p.status='success' AND p.review_reason<>'duplicate'"), [], 'no cancelled order quietly keeps the money');
    assert.deepEqual(await q("SELECT o.id FROM ob_orders o WHERE o.status<>(SELECT e.to_status FROM ob_order_events e WHERE e.order_id=o.id AND e.to_status IS NOT NULL ORDER BY e.created_at DESC LIMIT 1)"), [], 'history always explains the current status');
  });
  await t.test('garbage sent to every route is refused politely', async () => {
    const root = path.join(__dirname, '../../src'), routes = []; for (const f of fs.readdirSync(root)) for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/app\.(get|post|put|patch|delete)\('(\/[^']+)'/g)) if (!/logout|password'|staff\/login|webhooks/.test(m[0])) routes.push([m[1].toUpperCase(), m[2]]); assert.ok(routes.length > 70, `${routes.length} routes`);
    const order = (await db.query('SELECT id FROM ob_orders LIMIT 1')).rows[0].id, junk = [null, '', 'NaN', '1e999', -1, 0, 1e308, true, [], {}, [null], { a: 1 }, "'; DROP TABLE ob_users;--", '\u0000', '\ud800', 'x'.repeat(5000), '2026-02-31', '00000000-0000-4000-8000-000000000000', order, products[0].id];
    const keys = [...new Set([...fs.readdirSync(root).map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n').matchAll(/\b(?:req\.body|body|b)\.([a-zA-Z]+)\b/g)].map(m => m[1]))]; assert.ok(keys.length > 60);
    for (const [method, route] of routes) for (let i = 0; i < 9; i++) {
      const url = route.replace(/:id/, () => encodeURIComponent(String(pick([order, products[0].id, 'x', "1'--", zone.id, farm.id])))), body = Object.fromEntries(keys.map(k => [k, pick(junk)])), who = /admin/.test(route) ? admin : customers[i % 4];
      if (/admin\/staff/.test(route)) delete body.password; const r = method === 'GET' ? await who.get(`${url}?${['q', 'status', 'addressId', 'from', 'to', 'reference', 'token'].map(k => `${k}=${encodeURIComponent(String(pick(junk.slice(0, 16).filter(x => x !== '\ud800'))))}`).join('&').slice(0, 6000)}`) : await who.send(method, url, body);
      assert.ok(r.status < 500 || r.status === 503, `${method} ${url} gave ${r.status}\n${JSON.stringify(body).slice(0, 1500)}\n${server.log().slice(-700)}`); assert.doesNotMatch(JSON.stringify(r.data), /syntax error|relation "|at [\w.]+ \(|node_modules/i, 'no internals leaked');
    }
    assert.equal((await db.query("SELECT COUNT(*)::int n FROM ob_users WHERE role='admin'")).rows[0].n, 1);
  });
});
