'use strict';
// Customer orders, quotes and repeat orders.
const crypto = require('node:crypto');
const { config, pool, tx, httpError, asyncRoute, text, isUUID, idParam, money, naira, setting, storeOpen, audit } = require('./core');
const { requireCustomer, limits } = require('./auth');
const { claimSlot, nextCycleDate, weekday, lagosToday, daysBetween, availableSlots } = require('./delivery');
const { getProducts, readLines, isSellable, limitsFor, covers, assertZoneCovers } = require('./store');
const { reserveOrder, releaseOrder } = require('./stock');
const { ORDER_SELECT, CUSTOMER, viewOrders, getOrder, logEvent, moveOrder, lockOrder, customerEvents, refundsFor } = require('./order-data');
const payments = require('./payments');

const { quoteOver } = require('./order-data');
const orderNumber = () => `OB-${lagosToday().slice(2).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const FREQUENCIES = ['one_time', 'weekly', 'fortnightly', 'monthly'];
const ADDRESS_SQL = `SELECT a.*,z.name zone_name,z.fee zone_fee,z.minimum_order_value,z.active zone_active,z.areas,z.delivery_days,z.delivery_windows,z.order_cutoff
  FROM ob_addresses a LEFT JOIN ob_delivery_zones z ON z.id=a.zone_id WHERE a.id=$1 AND a.customer_id=$2`;
const zoneOf = a => ({ id: a.zone_id, delivery_days: a.delivery_days, delivery_windows: a.delivery_windows, order_cutoff: a.order_cutoff });
const snapshotOf = a => ({ recipientName: a.recipient_name, phone: a.phone, addressLine: a.address_line, area: a.area, city: a.city, state: a.state, landmark: a.landmark, instructions: a.delivery_instructions });
async function minimumFor(address, db) { return Math.max(Number(address.minimum_order_value), Number(await setting('minimum_order_value', 0, db)) || 0); }

async function insertOrder(db, o) {
  const { rows } = await db.query(`INSERT INTO ob_orders(order_number,customer_id,address_snapshot,delivery_zone_id,delivery_zone_name,delivery_window,preferred_delivery_date,subscription_id,order_type,subscription_frequency,customer_note,internal_note,subtotal,delivery_fee,total,client_request_id,status,payment_status,status_changed_at)
    VALUES($1,$2,$3::jsonb,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,'submitted','pending',NOW()) RETURNING *`,
  [orderNumber(), o.customerId, JSON.stringify(snapshotOf(o.address)), o.address.zone_id, o.address.zone_name, o.slot.window, o.slot.date, o.subscriptionId || null, o.type || 'one_time', o.frequency, o.note || '', o.internalNote || '', o.subtotal, o.fee, money(o.subtotal + o.fee), o.requestId || null]);
  for (const l of o.lines) await db.query(`INSERT INTO ob_order_items(order_id,product_id,product_name,product_sku,category_name,image_url,unit_label,requested_quantity,quoted_unit_price,line_total,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp())`,
    [rows[0].id, l.product.id, l.product.name, l.product.sku || '', l.product.category_name, l.product.image_url || '', l.product.unit_label, l.qty, l.price, l.lineTotal]);
  return rows[0];
}
const lineFor = (product, qty) => ({ product, qty, price: Number(product.selling_price), lineTotal: money(qty * Number(product.selling_price)) });

async function submitOrder(user, body) {
  const requestId = /^[A-Za-z0-9_-]{8,80}$/.test(body.requestId || '') ? body.requestId : null;
  const existing = async () => (requestId ? (await pool.query('SELECT id FROM ob_orders WHERE customer_id=$1 AND client_request_id=$2', [user.id, requestId])).rows[0] : null);
  const already = await existing();
  if (already) return { id: already.id, repeated: true };
  const lines = readLines(body.items ?? []);
  if (!lines.size) throw httpError(400, 'Your basket is empty.');
  if (!isUUID(body.addressId)) throw httpError(400, 'Choose a delivery address.');
  const frequency = body.frequency === undefined ? 'one_time' : body.frequency;
  if (!FREQUENCIES.includes(frequency)) throw httpError(400, 'Choose how often you want this order.');
  try {
    const id = await tx(async db => {
      if (!(await storeOpen(db))) throw httpError(409, 'We are not taking orders right now. Your basket is saved, so please check back soon.', 'STORE_CLOSED');
      const address = (await db.query(ADDRESS_SQL, [body.addressId, user.id])).rows[0];
      if (!address) throw httpError(400, 'Choose one of your saved delivery addresses.');
      if (!address.zone_id || !address.zone_active || !covers(address, address.area)) throw httpError(400, 'We are not delivering to this address at the moment. Edit it or choose another.', 'OUT_OF_ZONE');
      const products = await getProducts([...lines.keys()], db, true), problems = [], ready = [];
      for (const [productId, qty] of lines) {
        const p = products.get(productId);
        if (!p || !isSellable(p)) { problems.push(`${p ? p.name : 'A product in your basket'} is no longer available.`); continue; }
        const l = limitsFor(p), aligned = Math.abs(qty / l.step - Math.round(qty / l.step)) < 1e-4;
        if (qty < l.min || qty > l.max || !aligned) problems.push(`${p.name}: choose between ${l.min} and ${l.max} ${p.unit_label}${l.step !== 1 ? `, in steps of ${l.step}` : ''}.`);
        else ready.push(lineFor(p, qty));
      }
      if (problems.length) throw httpError(409, problems[0], 'BASKET_CHANGED', { problems });
      const subtotal = money(ready.reduce((s, x) => s + x.lineTotal, 0)), minimum = await minimumFor(address, db), fee = Number(address.zone_fee);
      const seen = body.expectedTotal === undefined || body.expectedTotal === null ? null : Number(body.expectedTotal);
      if (seen !== null && Math.abs(seen - (subtotal + fee)) > 0.01) throw httpError(409, `Prices have changed since you opened this page. Your total is now ${naira(subtotal + fee)}. Check it and place your order again.`, 'PRICE_CHANGED', { subtotal, deliveryFee: fee, total: money(subtotal + fee) });
      if (subtotal < minimum) throw httpError(400, `The smallest order for ${address.zone_name} is ${naira(minimum)}. Add ${naira(minimum - subtotal)} more to continue.`, 'BELOW_MINIMUM');
      const slot = body.preferredDeliveryDate ? null : (await availableSlots(zoneOf(address), { db })).find(d => d.windows.some(w => !w.full));
      if (!body.preferredDeliveryDate && !slot) throw httpError(409, 'There are no delivery times open for this area. Please check back soon.', 'SLOT_FULL');
      const delivery = await claimSlot(zoneOf(address), body.preferredDeliveryDate || slot.date, body.deliveryWindow || (slot && slot.windows.find(w => !w.full).label), db);
      let subscriptionId = null;
      if (frequency !== 'one_time') {
        subscriptionId = (await db.query(`INSERT INTO ob_subscriptions(customer_id,address_id,delivery_zone_id,frequency,budget,next_delivery_date,preferred_delivery_day,delivery_window,status) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,'pending') RETURNING id`,
          [user.id, address.id, address.zone_id, frequency, subtotal, nextCycleDate(frequency, delivery.date), weekday(delivery.date), delivery.window])).rows[0].id;
        for (const l of ready) await db.query('INSERT INTO ob_subscription_items(subscription_id,product_id,quantity) VALUES($1,$2,$3)', [subscriptionId, l.product.id, l.qty]);
      }
      const order = await insertOrder(db, { customerId: user.id, address, slot: delivery, subscriptionId, frequency, note: text(body.note, 1000), subtotal, fee, lines: ready, requestId });
      await logEvent(db, order.id, user.id, 'order_submitted', null, 'submitted', 'Customer submitted an order.');
      await db.query('DELETE FROM ob_carts WHERE customer_id=$1', [user.id]);
      return order.id;
    });
    return { id, repeated: false };
  } catch (e) {
    // Two copies of the same request arrived together: the first one won, so return its order.
    if (e.code === '23505' && e.constraint === 'ob_orders_client_request_idx') { const winner = await existing(); if (winner) return { id: winner.id, repeated: true }; }
    throw e;
  }
}
/** Ends a repeat plan only when its very first order never went ahead. Losing one later delivery must not cancel the plan. */
async function dropUnstartedPlan(order, db) {
  if (order.subscription_id && order.order_type === 'one_time') await db.query("UPDATE ob_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='pending'", [order.subscription_id]);
}
async function cancelUnpaid(order, { actorId, reason, type }, db) {
  await releaseOrder(order, actorId, reason || 'Order cancelled.', db);
  await db.query("UPDATE ob_order_quotes SET decision=$2,decided_at=NOW() WHERE order_id=$1 AND decision='pending'", [order.id, type === 'quote_declined' ? 'declined' : 'superseded']);
  await db.query("UPDATE ob_payments SET status='abandoned',updated_at=NOW() WHERE order_id=$1 AND status='initialised'", [order.id]);
  await moveOrder(db, order, 'cancelled', { actorId, type, message: reason, set: "cancellation_reason=$3,cancelled_at=NOW(),payment_due_at=NULL,customer_approval_required=FALSE,payment_status=CASE WHEN payment_status='initialised' THEN 'failed' ELSE payment_status END", values: [reason || ''] });
  await dropUnstartedPlan(order, db);
}

function register(app) {
  app.post('/api/v2/orders', requireCustomer, limits.orders, asyncRoute(async (req, res) => {
    const { id, repeated } = await submitOrder(req.user, req.body);
    res.status(repeated ? 200 : 201).json({ order: await getOrder(id, CUSTOMER), message: 'Order received. We will check the market and send you a quote before you pay.' });
  }));
  app.get('/api/v2/customer/orders', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`${ORDER_SELECT} WHERE o.customer_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [req.user.id]);
    res.json({ orders: await viewOrders(rows, CUSTOMER), onlinePayment: !!config.PAYSTACK_SECRET_KEY });
  }));
  app.get('/api/v2/customer/orders/:id', requireCustomer, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order');
    const { rows } = await pool.query(`${ORDER_SELECT} WHERE o.id=$1 AND o.customer_id=$2`, [id, req.user.id]);
    if (!rows.length) throw httpError(404, 'That order was not found.');
    const [[order], events, refunds, delivery, cases, quote] = await Promise.all([
      viewOrders(rows, CUSTOMER), pool.query('SELECT event_type,to_status,metadata,created_at FROM ob_order_events WHERE order_id=$1 ORDER BY created_at', [id]), refundsFor(id),
      pool.query('SELECT driver_name,tracking_reference,dispatched_at,received_by,delivered_at FROM ob_deliveries WHERE order_id=$1', [id]),
      pool.query('SELECT id,case_number,reason,status,created_at FROM ob_support_cases WHERE order_id=$1 ORDER BY created_at DESC', [id]),
      pool.query('SELECT snapshot FROM ob_order_quotes WHERE order_id=$1 ORDER BY version DESC LIMIT 1', [id])
    ]);
    const d = delivery.rows[0];
    res.json({
      order, events: customerEvents(events.rows), quoteChanges: quote.rows[0]?.snapshot?.changes || [], onlinePayment: !!config.PAYSTACK_SECRET_KEY,
      refunds: refunds.map(r => ({ amount: Number(r.amount_kobo) / 100, status: r.status, createdAt: r.created_at, processedAt: r.processed_at })),
      delivery: d && d.dispatched_at ? { driverName: d.driver_name, trackingReference: d.tracking_reference, dispatchedAt: d.dispatched_at, receivedBy: d.received_by, deliveredAt: d.delivered_at } : null,
      cases: cases.rows.map(c => ({ id: c.id, caseNumber: c.case_number, reason: c.reason, status: c.status, createdAt: c.created_at }))
    });
  }));

  app.post('/api/v2/customer/orders/:id/approve-amendment', requireCustomer, limits.orders, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order');
    try {
      await tx(async db => {
        const order = await lockOrder(db, id, req.user.id);
        if (!order) throw httpError(404, 'That order was not found.');
        if (order.status !== 'amended_pending_customer') throw httpError(409, 'There is no quote waiting for your answer on this order.', 'NO_QUOTE');
        if (Number(req.body.quoteVersion) !== order.quote_version) throw httpError(409, 'We updated this quote while you were looking at it. Please check the new version before accepting.', 'QUOTE_CHANGED');
        if (quoteOver(order)) throw httpError(409, 'This quote has expired because market prices move quickly. Ask us for a fresh one.', 'QUOTE_EXPIRED');
        await reserveOrder(id, req.user.id, db);
        await db.query("UPDATE ob_order_quotes SET decision='accepted',decided_at=NOW(),decided_by=$2 WHERE order_id=$1 AND version=$3", [id, req.user.id, order.quote_version]);
        await moveOrder(db, order, 'awaiting_payment', { actorId: req.user.id, type: 'amendment_approved', message: `Customer accepted quote ${order.quote_version}.`, metadata: { quoteVersion: order.quote_version, total: Number(order.total) }, set: 'customer_approval_required=FALSE,customer_approved_at=NOW(),payment_due_at=NOW()+make_interval(mins=>$3::int)', values: [Math.round(config.PAYMENT_WINDOW_MINUTES)] });
      });
    } catch (e) {
      if (e.code !== 'SUPPLY_SHORT') throw e;
      // The goods went while the customer was deciding: send it back to operations instead of leaving the customer stuck.
      await tx(async db => {
        const order = await lockOrder(db, id, req.user.id);
        if (order?.status === 'amended_pending_customer') await moveOrder(db, order, 'reviewing', { type: 'supply_changed', message: e.message, set: 'customer_approval_required=FALSE' });
      });
      throw httpError(409, 'Something in your order sold out while the quote was open. We are updating your quote and will let you know when it is ready.', 'SUPPLY_CHANGED');
    }
    res.json({ order: await getOrder(id, CUSTOMER) });
  }));
  app.post('/api/v2/customer/orders/:id/refresh-quote', requireCustomer, limits.orders, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order');
    await tx(async db => {
      const order = await lockOrder(db, id, req.user.id);
      if (!order) throw httpError(404, 'That order was not found.');
      if (order.status !== 'amended_pending_customer' || !quoteOver(order)) throw httpError(409, 'This quote is still open. You can accept or decline it.');
      await db.query("UPDATE ob_order_quotes SET decision='expired',decided_at=NOW() WHERE order_id=$1 AND decision='pending'", [id]);
      await moveOrder(db, order, 'submitted', { actorId: req.user.id, type: 'quote_refresh_requested', message: 'Quote expired. Customer asked for a new one.', set: 'customer_approval_required=FALSE,quote_expires_at=NULL' });
    });
    res.json({ order: await getOrder(id, CUSTOMER) });
  }));
  app.post('/api/v2/customer/orders/:id/cancel-request', requireCustomer, limits.orders, asyncRoute(async (req, res) => {
    const id = idParam(req, 'order'), reason = text(req.body.reason, 500);
    if (!(await pool.query('SELECT 1 FROM ob_orders WHERE id=$1 AND customer_id=$2', [id, req.user.id])).rowCount) throw httpError(404, 'That order was not found.');
    await payments.settleOpenPayment(id);
    await tx(async db => {
      const order = await lockOrder(db, id, req.user.id);
      const unpaid = ['submitted', 'reviewing', 'amended_pending_customer', 'awaiting_payment'].includes(order.status);
      if (unpaid) return cancelUnpaid(order, { actorId: req.user.id, reason, type: req.body.declineQuote === true && order.status === 'amended_pending_customer' ? 'quote_declined' : 'order_cancelled' }, db);
      if (!['confirmed', 'sourcing'].includes(order.status)) throw httpError(409, order.status === 'cancellation_requested' ? 'We already have your cancellation request.' : 'This order is too far along to cancel here. Use "Get help" on the order and we will look into it.');
      await moveOrder(db, order, 'cancellation_requested', { actorId: req.user.id, type: 'cancellation_request', message: reason, set: 'cancellation_reason=$3', values: [reason] });
    });
    res.json({ order: await getOrder(id, CUSTOMER) });
  }));

  // ---- repeat orders ----
  const ownPlan = async (db, req) => {
    const { rows } = await db.query('SELECT * FROM ob_subscriptions WHERE id=$1 AND customer_id=$2 FOR UPDATE', [idParam(req, 'repeat order'), req.user.id]);
    if (!rows.length) throw httpError(404, 'That repeat order was not found.');
    if (rows[0].status === 'cancelled') throw httpError(409, 'This repeat order has been cancelled. Place a new order to start another.');
    return rows[0];
  };
  app.get('/api/v2/customer/subscriptions', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`SELECT s.*,z.name zone_name,a.label address_label,a.area address_area FROM ob_subscriptions s LEFT JOIN ob_delivery_zones z ON z.id=s.delivery_zone_id LEFT JOIN ob_addresses a ON a.id=s.address_id WHERE s.customer_id=$1 ORDER BY (s.status='cancelled'),s.created_at DESC LIMIT 50`, [req.user.id]);
    const items = (await pool.query('SELECT si.subscription_id,si.product_id,si.quantity,p.name,p.unit_label,p.selling_price,p.active FROM ob_subscription_items si JOIN ob_products p ON p.id=si.product_id WHERE si.subscription_id=ANY($1::uuid[]) ORDER BY si.created_at', [rows.map(r => r.id)])).rows;
    res.json({ subscriptions: rows.map(s => {
      const mine = items.filter(i => i.subscription_id === s.id);
      return { id: s.id, name: s.name, frequency: s.frequency, budget: Number(s.budget), nextDeliveryDate: s.next_delivery_date, deliveryWindow: s.delivery_window, status: s.status, paymentMode: s.payment_mode, zoneName: s.zone_name, addressId: s.address_id, addressLabel: s.address_label ? `${s.address_label}, ${s.address_area}` : '', items: mine.map(i => ({ productId: i.product_id, name: i.name, quantity: Number(i.quantity), unit: i.unit_label, available: i.active })), estimate: money(mine.reduce((t, i) => t + Number(i.quantity) * Number(i.selling_price), 0)) };
    }) });
  }));
  app.patch('/api/v2/customer/subscriptions/:id', requireCustomer, asyncRoute(async (req, res) => {
    const { status, addressId, items } = req.body;
    if (status !== undefined && !['paused', 'active', 'cancelled'].includes(status)) throw httpError(400, 'Choose pause, resume or cancel.');
    if (status === undefined && addressId === undefined && items === undefined) throw httpError(400, 'Nothing to change.');
    const updated = await tx(async db => {
      const plan = await ownPlan(db, req);
      if (status === 'active' && plan.status !== 'paused') throw httpError(409, plan.status === 'pending' ? 'This repeat order starts once its first order is paid for.' : 'This repeat order is already running.');
      if (status === 'paused' && plan.status !== 'active') throw httpError(409, 'Only a running repeat order can be paused.');
      if (addressId !== undefined) {
        const address = isUUID(addressId) ? (await db.query('SELECT * FROM ob_addresses WHERE id=$1 AND customer_id=$2', [addressId, req.user.id])).rows[0] : null;
        if (!address) throw httpError(400, 'Choose one of your saved addresses.');
        await assertZoneCovers(address.zone_id, address.area, db);
        await db.query('UPDATE ob_subscriptions SET address_id=$2,delivery_zone_id=$3 WHERE id=$1', [plan.id, address.id, address.zone_id]);
      }
      if (items !== undefined) {
        const lines = readLines(items), products = await getProducts([...lines.keys()], db);
        if (!lines.size) throw httpError(400, 'Add something to your basket first.');
        let subtotal = 0;
        for (const [pid, qty] of lines) {
          const p = products.get(pid), l = p && limitsFor(p);
          if (!p || !isSellable(p) || qty < l.min || qty > l.max || Math.abs(qty / l.step - Math.round(qty / l.step)) > 1e-4) throw httpError(409, `${p ? p.name : 'A product'} is not available in that quantity.`);
          subtotal += qty * Number(p.selling_price);
        }
        await db.query('DELETE FROM ob_subscription_items WHERE subscription_id=$1', [plan.id]);
        for (const [pid, qty] of lines) await db.query('INSERT INTO ob_subscription_items(subscription_id,product_id,quantity,created_at) VALUES($1,$2,$3,clock_timestamp())', [plan.id, pid, qty]);
        await db.query('UPDATE ob_subscriptions SET budget=$2 WHERE id=$1', [plan.id, money(subtotal)]);
      }
      return (await db.query('UPDATE ob_subscriptions SET status=COALESCE($2,status),updated_at=NOW() WHERE id=$1 RETURNING id,status', [plan.id, status ?? null])).rows[0];
    });
    res.json({ subscription: updated });
  }));
  app.post('/api/v2/customer/subscriptions/:id/skip', requireCustomer, asyncRoute(async (req, res) => {
    const next = await tx(async db => {
      const plan = await ownPlan(db, req);
      if (plan.status !== 'active') throw httpError(409, 'Only a running repeat order has a delivery to skip.');
      const today = lagosToday();
      if (daysBetween(today, plan.next_delivery_date) > 62) throw httpError(409, 'Your next delivery is already more than two months away. Pause the repeat order instead.');
      const date = nextCycleDate(plan.frequency, plan.next_delivery_date > today ? plan.next_delivery_date : today);
      await db.query('UPDATE ob_subscriptions SET next_delivery_date=$2::date,updated_at=NOW() WHERE id=$1', [plan.id, date]);
      return date;
    });
    res.json({ nextDeliveryDate: next });
  }));
}

/** Staff action: turns a due repeat plan into an order. Items that cannot be supplied are left out and flagged, never swapped. */
async function generateCycle(planId, actor, req) {
  return tx(async db => {
    const plan = (await db.query('SELECT * FROM ob_subscriptions WHERE id=$1 FOR UPDATE', [planId])).rows[0];
    if (!plan) throw httpError(404, 'That repeat order was not found.');
    if (plan.status !== 'active') throw httpError(409, 'Only a running repeat order can create its next order.');
    if (!(await storeOpen(db))) throw httpError(409, 'The store is closed. Open it in Settings before creating repeat orders.');
    const today = lagosToday();
    // The lead time is shorter than one cycle, so a double click can never create two deliveries.
    const lead = plan.frequency === 'weekly' ? 6 : 10;
    if (daysBetween(today, plan.next_delivery_date) > lead) throw httpError(409, `The next delivery is planned for ${plan.next_delivery_date}. You can create its order from ${lead} days before.`);
    const customer = (await db.query('SELECT account_status FROM ob_users WHERE id=$1', [plan.customer_id])).rows[0];
    if (customer?.account_status !== 'active') throw httpError(409, 'This customer account is not active.');
    const address = plan.address_id ? (await db.query(ADDRESS_SQL, [plan.address_id, plan.customer_id])).rows[0] : null;
    if (!address || !address.zone_id || !address.zone_active || !covers(address, address.area)) throw httpError(409, 'The delivery address on this repeat order is missing or outside our zones. Ask the customer to update it.');
    const { rows: items } = await db.query('SELECT product_id,quantity FROM ob_subscription_items WHERE subscription_id=$1 ORDER BY created_at', [plan.id]);
    const products = await getProducts(items.map(i => i.product_id).filter(Boolean), db, true), lines = [], missing = [];
    for (const i of items) {
      const p = products.get(i.product_id), qty = Number(i.quantity), l = p && limitsFor(p);
      if (!p || !isSellable(p) || qty < l.min || qty > l.max || Math.abs(qty / l.step - Math.round(qty / l.step)) > 1e-4) missing.push(p ? p.name : 'A removed product'); else lines.push(lineFor(p, qty));
    }
    if (!lines.length) throw httpError(409, 'Nothing in this repeat order is available right now. Contact the customer before trying again.');
    const subtotal = money(lines.reduce((s, x) => s + x.lineTotal, 0)), minimum = await minimumFor(address, db);
    if (subtotal < minimum) throw httpError(409, `What is available comes to ${naira(subtotal)}, below the ${naira(minimum)} minimum for ${address.zone_name}.${missing.length ? ` Not available: ${missing.join(', ')}.` : ''}`);
    const slots = (await availableSlots(zoneOf(address), { days: 30, db })).filter(d => d.date >= plan.next_delivery_date);
    const wanted = (plan.delivery_window || '').toLowerCase();
    const day = slots.find(d => d.windows.some(w => !w.full && w.label.toLowerCase() === wanted)) || slots.find(d => d.windows.some(w => !w.full));
    if (!day) throw httpError(409, 'There are no delivery times open for this area in the next 30 days.');
    const slot = await claimSlot(zoneOf(address), day.date, (day.windows.find(w => !w.full && w.label.toLowerCase() === wanted) || day.windows.find(w => !w.full)).label, db);
    const flags = [missing.length ? `Not available this time: ${missing.join(', ')}.` : '', subtotal > Number(plan.budget) * 1.001 ? `Up from ${naira(plan.budget)} when the plan was set.` : ''].filter(Boolean).join(' ');
    const order = await insertOrder(db, { customerId: plan.customer_id, address, slot, subscriptionId: plan.id, type: 'subscription_cycle', frequency: plan.frequency, internalNote: flags, subtotal, fee: Number(address.zone_fee), lines });
    await logEvent(db, order.id, actor.id, 'subscription_cycle_generated', null, 'submitted', flags || 'Repeat order prepared for review.', { subscriptionId: plan.id, customerMessage: missing.length ? `Not available this time: ${missing.join(', ')}.` : '' });
    const next = nextCycleDate(plan.frequency, slot.date);
    await db.query('UPDATE ob_subscriptions SET last_generated_for=$2::date,next_delivery_date=$3::date,updated_at=NOW() WHERE id=$1', [plan.id, plan.next_delivery_date, next]);
    await audit(actor.id, 'subscription.cycle_generated', 'subscription', plan.id, null, { orderId: order.id, deliveryDate: slot.date, nextDeliveryDate: next }, req, db);
    return order.id;
  });
}
module.exports = { register, generateCycle, cancelUnpaid };
