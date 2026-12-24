'use strict';
// Apere operations: order desk, quotes, fulfilment, repeat orders, customers and reports.
const { config, pool, tx, afterCommit, httpError, asyncRoute, text, isUUID, idParam, num, money, naira, followsStep, normalisePhone, setting, audit } = require('./core');
const { requireStaff, STAFF_ROLES } = require('./auth');
const { ORDER_SELECT, audienceFor, viewOrders, getOrder, moveOrder, lockOrder, refundsFor, notifyCustomer } = require('./order-data');
const { STATUS_NAMES, STAFF_MOVES, assertTransition } = require('./order-workflow');
const { getProducts, freeQuantity, PRODUCT_SELECT } = require('./store');
const { availableSlots, claimSlot, lagosToday } = require('./delivery');
const { assertCanSupply, reserveOrder, settleDelivered } = require('./stock');
const { settleOpenPayment } = require('./payments');
const { generateCycle, cancelUnpaid } = require('./orders');

const READ = requireStaff(['admin', 'operations_manager', 'customer_support', 'finance', 'sourcing_operator']);
const WRITE = requireStaff(['admin', 'operations_manager']);
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) ? String(v) : null);

function register(app) {
  app.get('/api/v2/admin/overview', requireStaff(), asyncRoute(async (req, res) => {
    const seesMoney = ['admin', 'operations_manager', 'finance'].includes(req.user.role);
    const month = "date_trunc('month',NOW() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos'";
    const [orders, products, customers, queue, cases, stale, open, sales, flags] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int n FROM ob_orders WHERE created_at>=${month}`), pool.query('SELECT COUNT(*)::int n FROM ob_products WHERE active=TRUE'),
      pool.query("SELECT COUNT(*)::int n FROM ob_users WHERE role='customer' AND account_status='active'"),
      pool.query("SELECT status,COUNT(*)::int count,MIN(COALESCE(status_changed_at,updated_at)) oldest FROM ob_orders WHERE status NOT IN ('delivered','cancelled') GROUP BY status"),
      pool.query("SELECT COUNT(*)::int n FROM ob_support_cases WHERE status IN ('open','in_progress')"),
      pool.query(`SELECT COUNT(*)::int n FROM ob_supplier_products sp JOIN ob_products p ON p.id=sp.product_id WHERE sp.status='active' AND p.active AND p.availability_mode='source_to_order' AND sp.available_quantity>0 AND sp.availability_confirmed_at<=NOW()-make_interval(hours=>$1::int)`, [Math.round(config.SUPPLIER_TTL_HOURS)]),
      setting('store_open', false),
      seesMoney ? pool.query(`SELECT COALESCE(SUM(o.total),0) paid,COALESCE(SUM(o.subtotal),0) food,COUNT(*)::int n FROM ob_orders o WHERE o.payment_status IN ('paid','refund_pending') AND o.paid_at>=${month}`) : null,
      seesMoney ? pool.query("SELECT p.id,p.review_reason,p.amount_kobo,p.gateway_response,o.id order_id,o.order_number FROM ob_payments p JOIN ob_orders o ON o.id=p.order_id WHERE p.review_reason<>'' AND p.status='success' ORDER BY p.verified_at DESC LIMIT 20") : null
    ]);
    const out = { monthOrders: orders.rows[0].n, activeProducts: products.rows[0].n, customers: customers.rows[0].n, orderQueue: queue.rows, openCases: cases.rows[0].n, staleOffers: stale.rows[0].n, storeOpen: open === true, freshnessHours: config.SUPPLIER_TTL_HOURS };
    if (seesMoney) {
      const [cost, refunds] = await Promise.all([
        pool.query(`SELECT COALESCE(SUM(i.confirmed_quantity*i.source_unit_cost),0) cost,COUNT(*) FILTER(WHERE i.source_unit_cost IS NULL AND i.confirmed_quantity>0)::int unknown FROM ob_order_items i JOIN ob_orders o ON o.id=i.order_id WHERE o.payment_status IN ('paid','refund_pending') AND o.paid_at>=${month}`),
        pool.query(`SELECT COALESCE(SUM(amount_kobo),0) k FROM ob_refunds WHERE status='processed' AND processed_at>=${month}`)
      ]);
      Object.assign(out, { paidValue: Number(sales.rows[0].paid), paidOrders: sales.rows[0].n, supplierCost: Number(cost.rows[0].cost), grossMargin: money(Number(sales.rows[0].food) - Number(cost.rows[0].cost)), linesWithoutCost: cost.rows[0].unknown, refunded: Number(refunds.rows[0].k) / 100,
        paymentsToReview: flags.rows.map(f => ({ paymentId: f.id, reason: f.review_reason, amount: Number(f.gateway_response?.amount || f.amount_kobo) / 100, orderId: f.order_id, orderNumber: f.order_number })) });
    }
    res.json(out);
  }));

  app.get('/api/v2/admin/orders', READ, asyncRoute(async (req, res) => {
    const status = text(req.query.status, 32), q = text(req.query.q, 100);
    const { rows } = await pool.query(`${ORDER_SELECT} WHERE ($1='' OR o.status=$1) AND ($2='' OR o.order_number ILIKE '%'||$2||'%' OR u.full_name ILIKE '%'||$2||'%' OR u.email ILIKE '%'||$2||'%' OR u.phone ILIKE '%'||$2||'%') ORDER BY o.created_at DESC LIMIT 300`, [status, q]);
    res.json({ orders: await viewOrders(rows, audienceFor(req.user)) });
  }));
  app.get('/api/v2/admin/orders/:id', READ, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order'), who = audienceFor(req.user), order = await getOrder(id, who);
    if (!order) throw httpError(404, 'That order was not found.');
    const [events, quotes, delivery, payments, refunds, cases] = await Promise.all([
      pool.query('SELECT e.event_type,e.from_status,e.to_status,e.message,e.metadata,e.created_at,u.full_name actor_name FROM ob_order_events e LEFT JOIN ob_users u ON u.id=e.actor_id WHERE e.order_id=$1 ORDER BY e.created_at', [id]),
      pool.query('SELECT version,total,snapshot,expires_at,decision,decided_at,created_at FROM ob_order_quotes WHERE order_id=$1 ORDER BY version DESC', [id]),
      pool.query('SELECT d.*,u.full_name checked_by FROM ob_deliveries d LEFT JOIN ob_users u ON u.id=d.quality_checked_by WHERE d.order_id=$1', [id]),
      pool.query('SELECT id,gateway,reference,amount_kobo,gateway_response,status,review_reason,verified_at,created_at FROM ob_payments WHERE order_id=$1 ORDER BY created_at DESC', [id]), refundsFor(id),
      pool.query('SELECT id,case_number,reason,status FROM ob_support_cases WHERE order_id=$1 ORDER BY created_at DESC', [id])
    ]);
    const strip = m => { if (who.supply) return m; const { reference, ...rest } = m || {}; return rest; };
    const zone = ['submitted', 'reviewing', 'amended_pending_customer'].includes(order.status) ? (await pool.query('SELECT z.* FROM ob_delivery_zones z JOIN ob_orders o ON o.delivery_zone_id=z.id WHERE o.id=$1', [id])).rows[0] : null;
    res.json({ order, slots: zone ? await availableSlots(zone) : [], events: events.rows.map(e => ({ ...e, metadata: strip(e.metadata) })), quotes: quotes.rows, delivery: delivery.rows[0] || null,
      payments: payments.rows.map(p => ({ id: p.id, gateway: p.gateway, reference: p.reference, amount: Number(p.gateway_response?.amount || p.amount_kobo) / 100, status: p.status, reviewReason: p.review_reason, verifiedAt: p.verified_at, createdAt: p.created_at })),
      refunds: refunds.map(r => ({ id: r.id, provider: r.provider, amount: Number(r.amount_kobo) / 100, status: r.status, reason: r.reason, by: r.actor_name, createdAt: r.created_at })), cases: cases.rows });
  }));
  // Products a reviewer can offer as a substitute.
  app.get('/api/v2/admin/substitutes', requireStaff(['admin', 'operations_manager']), asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`${PRODUCT_SELECT} WHERE p.active=TRUE AND c.active=TRUE AND p.availability_status<>'unavailable' ORDER BY c.sort_order,p.name`);
    res.json({ products: rows.map(p => ({ id: p.id, name: p.name, category: p.category_name, unit: p.unit_label, price: Number(p.selling_price), step: Number(p.quantity_step), available: freeQuantity(p) })) });
  }));

  /** Builds a new quote version. Every quote, changed or not, goes to the customer for an explicit yes. */
  app.post('/api/v2/admin/orders/:id/review', WRITE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order');
    await tx(async db => {
      const order = await lockOrder(db, id);
      if (!order) throw httpError(404, 'That order was not found.');
      if (!['submitted', 'reviewing', 'amended_pending_customer'].includes(order.status)) throw httpError(409, 'This order has moved past quoting. Refresh to see where it is now.');
      if (req.body.quoteVersion !== undefined && Number(req.body.quoteVersion) !== order.quote_version) throw httpError(409, 'A colleague has already sent a newer quote for this order. Refresh to see it.', 'QUOTE_CHANGED');
      const { rows: existing } = await db.query('SELECT * FROM ob_order_items WHERE order_id=$1 ORDER BY created_at,id FOR UPDATE', [id]);
      const input = new Map((Array.isArray(req.body.items) ? req.body.items : []).filter(x => x && typeof x === 'object').map(x => [x.id, x]));
      if (input.size !== existing.length || !existing.every(i => input.has(i.id))) throw httpError(400, 'Include every line of the order once. Set the quantity to 0 for anything you cannot supply.');
      const subs = Array.isArray(req.body.substitutions) ? req.body.substitutions : [];
      if (subs.length > 20) throw httpError(400, 'Offer up to 20 substitutes on one order.');
      const products = await getProducts([...new Set([...existing.map(i => i.product_id), ...subs.map(s => s?.productId)].filter(isUUID))], db, true);
      const demand = new Map(), changes = [], lines = [];
      const check = (product, name, unit, qty, price, max) => {
        if (qty > max) throw httpError(400, `${name}: the customer asked for ${max} ${unit}. You can't quote more than that.`);
        if (qty > 0 && product && !followsStep(qty, Number(product.quantity_step))) throw httpError(400, `${name} is sold in steps of ${Number(product.quantity_step)} ${unit}.`);
        if (qty > 0 && price <= 0) throw httpError(400, `${name}: enter a price.`);
        if (qty > 0) demand.set(product?.id, { product, qty: (demand.get(product?.id)?.qty || 0) + qty });
      };
      for (const old of existing) {
        const x = input.get(old.id), qty = num(x.quantity, { max: 1e6, label: `quantity for ${old.product_name}` }), price = money(num(x.unitPrice, { max: 1e8, label: `price for ${old.product_name}` })), product = products.get(old.product_id);
        check(product, old.product_name, old.unit_label, qty, price, Number(old.requested_quantity));
        if (qty !== Number(old.requested_quantity)) changes.push({ product: old.product_name, field: 'quantity', from: Number(old.requested_quantity), to: qty });
        if (price !== Number(old.quoted_unit_price) && qty > 0) changes.push({ product: old.product_name, field: 'price', from: Number(old.quoted_unit_price), to: price });
        lines.push({ id: old.id, name: old.product_name, unit: old.unit_label, qty, price, total: money(qty * price), note: text(x.note, 240) });
      }
      for (const s of subs) {
        const original = existing.find(i => i.id === s?.forItemId && !i.substitute_for), product = products.get(s?.productId);
        if (!original || !product || !product.active) throw httpError(400, 'Choose an available product for each substitute.');
        if (product.id === original.product_id) throw httpError(400, `${product.name} can't be a substitute for itself.`);
        if (lines.find(l => l.id === original.id).qty >= Number(original.requested_quantity)) throw httpError(400, `Reduce ${original.product_name} before offering a substitute for it.`);
        const qty = num(s.quantity, { min: 0.001, max: 1e6, label: `quantity for ${product.name}` }), price = money(num(s.unitPrice, { max: 1e8, label: `price for ${product.name}` }));
        check(product, product.name, product.unit_label, qty, price, 1e6);
        const row = (await db.query(`INSERT INTO ob_order_items(order_id,product_id,product_name,product_sku,category_name,image_url,unit_label,requested_quantity,quoted_unit_price,line_total,substitute_for,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,clock_timestamp()) RETURNING id`,
          [id, product.id, product.name, product.sku || '', product.category_name, product.image_url || '', product.unit_label, qty, price, original.id])).rows[0];
        changes.push({ product: product.name, field: 'substitute', from: original.product_name, to: `${qty} ${product.unit_label}` });
        lines.push({ id: row.id, name: product.name, unit: product.unit_label, qty, price, total: money(qty * price), substituteFor: original.product_name, note: text(s.note, 240) });
      }
      const subtotal = money(lines.reduce((t, l) => t + l.total, 0));
      if (!lines.some(l => l.qty > 0)) throw httpError(400, 'Nothing is left on this quote. Cancel the order instead.');
      for (const { product, qty } of demand.values()) await assertCanSupply(product, qty, db);
      const fee = money(num(req.body.deliveryFee, { max: 1e6, label: 'delivery fee' })), total = money(subtotal + fee), version = order.quote_version + 1;
      const zone = order.delivery_zone_id ? (await db.query('SELECT * FROM ob_delivery_zones WHERE id=$1', [order.delivery_zone_id])).rows[0] : null;
      const standard = Number(zone?.fee ?? order.delivery_fee);
      if (fee !== standard) changes.push({ product: 'Delivery', field: 'price', from: standard, to: fee });
      let date = order.preferred_delivery_date, window = order.delivery_window;
      if (req.body.deliveryDate && (req.body.deliveryDate !== date || text(req.body.deliveryWindow, 80) !== window)) {
        if (!zone) throw httpError(409, 'This order has no delivery zone, so its delivery day cannot be changed.');
        const slot = await claimSlot(zone, text(req.body.deliveryDate, 10), req.body.deliveryWindow, db);
        changes.push({ product: 'Delivery', field: 'date', from: `${date}, ${window}`, to: `${slot.date}, ${slot.window}` });
        date = slot.date; window = slot.window;
      }
      if (date <= lagosToday()) throw httpError(409, 'The delivery day on this order has passed. Choose a new one before sending the quote.', 'DATE_PASSED');
      for (const l of lines) await db.query("UPDATE ob_order_items SET confirmed_quantity=$2::numeric,confirmed_unit_price=$3::numeric,line_total=$4::numeric,review_note=$5,fulfilment_status=CASE WHEN $2::numeric=0 THEN 'unavailable' ELSE 'not_started' END,source_supplier_id=NULL,source_supplier_name='',source_unit_cost=NULL WHERE id=$1", [l.id, l.qty, l.price, l.total, l.note]);
      await db.query("UPDATE ob_order_quotes SET decision='superseded',decided_at=NOW() WHERE order_id=$1 AND decision='pending'", [id]);
      const expires = (await db.query('INSERT INTO ob_order_quotes(order_id,version,snapshot,total,expires_at,created_by) VALUES($1,$2,$3::jsonb,$4,NOW()+make_interval(hours=>$5::int),$6) RETURNING expires_at', [id, version, JSON.stringify({ lines, subtotal, deliveryFee: fee, total, deliveryDate: date, deliveryWindow: window, changes }), total, Math.round(config.QUOTE_WINDOW_HOURS), req.user.id])).rows[0].expires_at;
      await moveOrder(db, order, 'amended_pending_customer', { actorId: req.user.id, type: 'order_reviewed', message: changes.length ? `Quote ${version} sent with ${changes.length} change${changes.length === 1 ? '' : 's'}.` : `Quote ${version} sent. Everything is available as ordered.`, metadata: { version, changes },
        set: 'subtotal=$3::numeric,delivery_fee=$4::numeric,total=$5::numeric,quote_version=$6::int,quote_expires_at=$7::timestamptz,customer_approval_required=TRUE,customer_approved_at=NULL,payment_due_at=NULL,internal_note=$8,preferred_delivery_date=$9::date,delivery_window=$10', values: [subtotal, fee, total, version, expires, text(req.body.internalNote ?? order.internal_note, 2000), date, window] });
      await audit(req.user.id, 'quote.sent', 'order', id, { total: Number(order.total) }, { version, total, changes }, req, db);
      afterCommit(() => notifyCustomer(id, 'quote'));
    });
    res.json({ order: await getOrder(id, audienceFor(req.user)) });
  }));

  app.patch('/api/v2/admin/orders/:id/status', WRITE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order'), to = text(req.body.status, 32), note = text(req.body.message, 500), customerMessage = text(req.body.customerMessage, 300);
    await tx(async db => {
      const order = await lockOrder(db, id);
      if (!order) throw httpError(404, 'That order was not found.');
      const from = order.status;
      if (req.body.fromStatus !== undefined && req.body.fromStatus !== from) throw httpError(409, `A colleague has already moved this order to "${STATUS_NAMES[from]}". Refresh to continue.`, 'STATUS_CHANGED');
      // Staff can only make the moves listed for them. Quotes, approvals and payments are never set by hand.
      assertTransition(from, (STAFF_MOVES[from] || []).includes(to) ? to : 'not allowed', { paymentStatus: order.payment_status });
      await db.query('INSERT INTO ob_deliveries(order_id) VALUES($1) ON CONFLICT(order_id) DO NOTHING', [id]);
      let type = 'status_changed', metadata = customerMessage ? { customerMessage } : {}, set = '', values = [], message = note || `Moved to ${STATUS_NAMES[to]}.`;
      if (from === 'cancellation_requested') { await reserveOrder(id, req.user.id, db); set = "cancellation_reason=''"; message = note || 'Cancellation declined. Order resumed.'; }
      if (to === 'cancellation_requested') { set = 'cancellation_reason=$3'; values = [note]; if (note.length < 3) throw httpError(400, 'Say why this order should be cancelled.'); }
      if (to === 'packed' && from === 'picking') {
        const packages = num(req.body.packageCount, { min: 1, max: 500, label: 'number of packages' });
        if (!Number.isInteger(packages)) throw httpError(400, 'Enter a whole number of packages.');
        if (req.body.qualityChecked !== true) throw httpError(400, 'Confirm that every item was checked against the order for quality and quantity.');
        await db.query('UPDATE ob_deliveries SET package_count=$2,handling_notes=$3,quality_checked_by=$4,quality_checked_at=NOW(),updated_at=NOW() WHERE order_id=$1', [id, packages, text(req.body.handlingNotes, 1000), req.user.id]);
        message = note || `Quality checked and packed into ${packages} package${packages === 1 ? '' : 's'}.`;
      }
      if (to === 'packed' && from === 'out_for_delivery') {
        const failure = text(req.body.failureReason, 500);
        if (failure.length < 3) throw httpError(400, 'Say why the delivery could not be completed.');
        await db.query('UPDATE ob_deliveries SET last_failure_reason=$2,last_failed_at=NOW(),updated_at=NOW() WHERE order_id=$1', [id, failure]);
        type = 'delivery_failed'; message = failure; afterCommit(() => notifyCustomer(id, 'failed'));
      }
      if (to === 'out_for_delivery') {
        const driver = text(req.body.driverName, 140);
        if (driver.length < 2) throw httpError(400, 'Enter the name of the driver or delivery partner.');
        await db.query('UPDATE ob_deliveries SET driver_name=$2,driver_phone=$3,tracking_reference=$4,dispatched_at=NOW(),attempts=attempts+1,updated_at=NOW() WHERE order_id=$1', [id, driver, normalisePhone(req.body.driverPhone), text(req.body.trackingReference, 120)]);
        message = note || `Sent out with ${driver}.`; afterCommit(() => notifyCustomer(id, 'dispatched'));
      }
      if (to === 'delivered') {
        const receivedBy = text(req.body.receivedBy, 140);
        if (receivedBy.length < 2) throw httpError(400, 'Enter the name of the person who received the order.');
        await db.query('UPDATE ob_deliveries SET received_by=$2,delivery_note=$3,delivered_at=NOW(),updated_at=NOW() WHERE order_id=$1', [id, receivedBy, text(req.body.deliveryNote, 500)]);
        await settleDelivered(id, req.user.id, db);
        message = note || `Received by ${receivedBy}.`; metadata = { ...metadata, customerMessage: customerMessage || `Received by ${receivedBy}` }; afterCommit(() => notifyCustomer(id, 'delivered'));
      }
      await moveOrder(db, order, to, { actorId: req.user.id, type, message, metadata, set, values });
      await audit(req.user.id, 'order.status_changed', 'order', id, { status: from }, { status: to, note }, req, db);
    });
    res.json({ order: await getOrder(id, audienceFor(req.user)) });
  }));
  app.patch('/api/v2/admin/orders/:id/note', WRITE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order'), note = text(req.body.internalNote, 2000);
    const { rowCount } = await pool.query('UPDATE ob_orders SET internal_note=$2,updated_at=NOW() WHERE id=$1', [id, note]);
    if (!rowCount) throw httpError(404, 'That order was not found.');
    await audit(req.user.id, 'order.note_changed', 'order', id, null, { note }, req);
    res.json({ ok: true });
  }));
  app.post('/api/v2/admin/orders/:id/cancel', WRITE, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order'), reason = text(req.body.reason, 500);
    if (reason.length < 3) throw httpError(400, 'Say why you are cancelling. The customer will see this.');
    await settleOpenPayment(id);
    await tx(async db => {
      const order = await lockOrder(db, id);
      if (!order) throw httpError(404, 'That order was not found.');
      if (['delivered', 'cancelled'].includes(order.status)) throw httpError(409, 'This order can no longer be cancelled.');
      if (!['pending', 'failed', 'initialised'].includes(order.payment_status)) throw httpError(409, 'This order has been paid for. Move it to "Cancellation requested" and complete the refund; it will then close by itself.');
      await cancelUnpaid(order, { actorId: req.user.id, reason, type: 'order_cancelled' }, db);
      await audit(req.user.id, 'order.cancelled', 'order', id, { status: order.status }, { status: 'cancelled', reason }, req, db);
      afterCommit(() => notifyCustomer(id, 'cancelled'));
    });
    res.json({ order: await getOrder(id, audienceFor(req.user)) });
  }));

  app.get('/api/v2/admin/subscriptions', requireStaff(['admin', 'operations_manager']), asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`SELECT s.*,u.full_name customer_name,u.email customer_email,z.name zone_name,(SELECT COUNT(*)::int FROM ob_orders o WHERE o.subscription_id=s.id AND o.order_type='subscription_cycle') cycle_count
      FROM ob_subscriptions s JOIN ob_users u ON u.id=s.customer_id LEFT JOIN ob_delivery_zones z ON z.id=s.delivery_zone_id ORDER BY (s.status='cancelled'),s.next_delivery_date,s.created_at DESC LIMIT 500`);
    res.json({ subscriptions: rows.map(s => ({ ...s, budget: Number(s.budget), cycleCount: s.cycle_count, nextDeliveryDate: s.next_delivery_date, lastGeneratedFor: s.last_generated_for })) });
  }));
  app.post('/api/v2/admin/subscriptions/:id/generate-cycle', requireStaff(['admin', 'operations_manager']), asyncRoute(async (req, res) => {
    const orderId = await generateCycle(idParam(req, 'repeat order'), req.user, req);
    res.status(201).json({ order: await getOrder(orderId, audienceFor(req.user)), message: 'Repeat order created. Review it on the order desk and send the customer a quote.' });
  }));
  app.patch('/api/v2/admin/subscriptions/:id/status', requireStaff(['admin', 'operations_manager']), asyncRoute(async (req, res) => {
    const id = idParam(req, 'repeat order'), status = text(req.body.status, 20);
    if (!['active', 'paused', 'cancelled'].includes(status)) throw httpError(400, 'Choose resume, pause or cancel.');
    const updated = await tx(async db => {
      const plan = (await db.query('SELECT id,status FROM ob_subscriptions WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!plan) throw httpError(404, 'That repeat order was not found.');
      const allowed = { pending: ['cancelled'], active: ['paused', 'cancelled'], paused: ['active', 'cancelled'], cancelled: [] }[plan.status];
      if (!allowed.includes(status)) throw httpError(409, plan.status === 'pending' ? 'A new repeat order starts by itself when the first order is paid.' : `This repeat order is ${plan.status} and can't be changed to ${status}.`);
      await db.query('UPDATE ob_subscriptions SET status=$2,updated_at=NOW() WHERE id=$1', [id, status]);
      await audit(req.user.id, 'subscription.status_changed', 'subscription', id, { status: plan.status }, { status }, req, db);
      return { id, status };
    });
    res.json({ subscription: updated });
  }));

  app.get('/api/v2/admin/customers', requireStaff(['admin', 'operations_manager', 'customer_support', 'finance']), asyncRoute(async (req, res) => {
    const seesMoney = req.user.role !== 'customer_support';
    const { rows } = await pool.query(`SELECT u.id,u.full_name,u.email,u.phone,u.account_status,u.created_at,COUNT(o.id)::int order_count,COALESCE(SUM(CASE WHEN o.payment_status='paid' THEN o.total ELSE 0 END),0) lifetime_paid FROM ob_users u LEFT JOIN ob_orders o ON o.customer_id=u.id
      WHERE u.role='customer' AND ($1='' OR u.full_name ILIKE '%'||$1||'%' OR u.email ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%') GROUP BY u.id ORDER BY u.created_at DESC LIMIT 300`, [text(req.query.q, 100)]);
    res.json({ customers: rows.map(c => ({ ...c, lifetime_paid: seesMoney ? Number(c.lifetime_paid) : null })) });
  }));

  // CSV export. Values starting with = + - @ are quoted as text so a spreadsheet never runs them as formulas.
  app.get('/api/v2/admin/exports/orders.csv', requireStaff(['admin', 'operations_manager', 'finance']), asyncRoute(async (req, res) => {
    const from = day(req.query.from), to = day(req.query.to), status = text(req.query.status, 32);
    const { rows } = await pool.query(`SELECT o.*,u.full_name customer_name,(SELECT SUM(confirmed_quantity*source_unit_cost) FROM ob_order_items i WHERE i.order_id=o.id) cost,(SELECT COALESCE(SUM(amount_kobo),0) FROM ob_refunds r WHERE r.order_id=o.id AND r.status='processed') refunded
      FROM ob_orders o JOIN ob_users u ON u.id=o.customer_id WHERE ($1::date IS NULL OR (o.created_at AT TIME ZONE 'Africa/Lagos')::date>=$1::date) AND ($2::date IS NULL OR (o.created_at AT TIME ZONE 'Africa/Lagos')::date<=$2::date) AND ($3='' OR o.status=$3) ORDER BY o.created_at DESC LIMIT 5000`, [from, to, status]);
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    const stamp = new Date().toISOString();
    const table = [['Order', 'Placed', 'Customer', 'Delivery zone', 'Delivery date', 'Status', 'Payment', 'Food sales (NGN)', 'Delivery fee (NGN)', 'Customer total (NGN)', 'Supplier cost (NGN)', 'Refunded (NGN)'],
      ...rows.map(o => [o.order_number, new Date(o.created_at).toISOString(), o.customer_name, o.delivery_zone_name, o.preferred_delivery_date, STATUS_NAMES[o.status], o.payment_status, o.subtotal, o.delivery_fee, o.total, o.cost ?? 'not recorded', Number(o.refunded) / 100]),
      [], [`Generated ${stamp}`, `From ${from || 'the start'}`, `To ${to || 'today'}`, `Status: ${status || 'all'}`, rows.length === 5000 ? 'Limited to the newest 5,000 orders' : `${rows.length} orders`]];
    await audit(req.user.id, 'export.orders', 'export', 'orders.csv', null, { from, to, status, count: rows.length }, req);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="olive-box-orders-${stamp.slice(0, 10)}.csv"` }).send('\ufeff' + table.map(r => r.map(cell).join(',')).join('\r\n'));
  }));
}
module.exports = { register, STAFF_ROLES, naira };
