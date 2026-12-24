'use strict';
// Reading orders, recording history, and shaping what customers versus staff are allowed to see.
const { config, pool, setting, naira, queueMail } = require('./core');
const { lagosToday } = require('./delivery');
const { STATUS_NAMES, STAFF_MOVES } = require('./order-workflow');

const ORDER_SELECT = 'SELECT o.*,u.full_name customer_name,u.email customer_email,u.phone customer_phone FROM ob_orders o JOIN ob_users u ON u.id=o.customer_id';
const CUSTOMER_STATUS = { submitted: 'Order received', reviewing: 'Checking the market', amended_pending_customer: 'Quote ready for you', awaiting_payment: 'Ready to pay', confirmed: 'Payment received', sourcing: 'Buying your food', picking: 'Being picked', packed: 'Checked and packed', out_for_delivery: 'On its way', delivered: 'Delivered', cancelled: 'Cancelled', cancellation_requested: 'Cancellation under review' };
const NEXT_OWNER = { submitted: 'Operations', reviewing: 'Operations', amended_pending_customer: 'Customer', awaiting_payment: 'Customer', confirmed: 'Sourcing', sourcing: 'Sourcing', picking: 'Operations', packed: 'Operations', out_for_delivery: 'Operations', cancellation_requested: 'Finance' };
const n = v => (v === null || v === undefined ? null : Number(v));

function itemView(r, audience) {
  const out = { id: r.id, productId: r.product_id, name: r.product_name, category: r.category_name, imageUrl: r.image_url, unit: r.unit_label, requestedQuantity: Number(r.requested_quantity), confirmedQuantity: n(r.confirmed_quantity), unitPrice: Number(r.confirmed_unit_price ?? r.quoted_unit_price), requestedUnitPrice: Number(r.quoted_unit_price), lineTotal: Number(r.line_total), substituteFor: r.substitute_for, note: r.review_note || '' };
  if (audience.staff) {
    out.sku = r.product_sku; out.fulfilmentStatus = r.fulfilment_status;
    if (audience.supply) { out.sourceSupplierName = r.source_supplier_name; out.sourceUnitCost = n(r.source_unit_cost); }
  }
  return out;
}
function orderView(row, items, audience) {
  const out = {
    id: row.id, orderNumber: row.order_number, address: row.address_snapshot, deliveryZoneName: row.delivery_zone_name, deliveryWindow: row.delivery_window, preferredDeliveryDate: row.preferred_delivery_date,
    frequency: row.subscription_frequency, orderType: row.order_type, subscriptionId: row.subscription_id, customerNote: row.customer_note, subtotal: Number(row.subtotal), deliveryFee: Number(row.delivery_fee), discount: Number(row.discount_amount), total: Number(row.total),
    status: row.status, paymentStatus: row.payment_status, paymentMethod: row.payment_method, quoteVersion: row.quote_version, quoteExpiresAt: row.quote_expires_at, customerApprovedAt: row.customer_approved_at, paymentDueAt: row.payment_due_at, paidAt: row.paid_at,
    createdAt: row.created_at, updatedAt: row.updated_at, items: items.map(i => itemView(i, audience))
  };
  if (audience.staff) Object.assign(out, { customerId: row.customer_id, customerName: row.customer_name, customerEmail: row.customer_email, customerPhone: row.customer_phone, internalNote: row.internal_note, cancellationReason: row.cancellation_reason, statusLabel: STATUS_NAMES[row.status], nextOwner: NEXT_OWNER[row.status] || null, waitingSince: row.status_changed_at || row.updated_at, nextMoves: STAFF_MOVES[row.status] || [] });
  else Object.assign(out, { statusLabel: CUSTOMER_STATUS[row.status], cancellationReason: row.status === 'cancelled' ? (row.cancellation_reason || '') : '', quoteExpired: row.status === 'amended_pending_customer' && quoteOver(row) });
  return out;
}
// A quote ends when its time runs out, or when the delivery day it promised has arrived.
const quoteOver = o => (!!o.quote_expires_at && new Date(o.quote_expires_at) <= new Date()) || (!!o.preferred_delivery_date && o.preferred_delivery_date <= lagosToday());
const CUSTOMER = { staff: false };
const audienceFor = user => ({ staff: true, supply: ['admin', 'operations_manager', 'sourcing_operator', 'finance'].includes(user.role) });

async function viewOrders(rows, audience, db = pool) {
  if (!rows.length) return [];
  const { rows: items } = await db.query('SELECT * FROM ob_order_items WHERE order_id=ANY($1::uuid[]) ORDER BY created_at,id', [rows.map(r => r.id)]);
  const byOrder = new Map(rows.map(r => [r.id, []])), substitutes = new Map();
  for (const i of items) if (i.substitute_for) substitutes.set(i.substitute_for, [...(substitutes.get(i.substitute_for) || []), i]);
  // A substitute sits directly after the line it replaces.
  for (const i of items) if (!i.substitute_for) byOrder.get(i.order_id).push(i, ...(substitutes.get(i.id) || []));
  return rows.map(r => orderView(r, byOrder.get(r.id), audience));
}
async function getOrder(id, audience, db = pool) {
  const { rows } = await db.query(`${ORDER_SELECT} WHERE o.id=$1`, [id]);
  return rows.length ? (await viewOrders(rows, audience, db))[0] : null;
}
async function logEvent(db, orderId, actorId, type, from, to, message = '', metadata = {}) {
  await db.query('INSERT INTO ob_order_events(order_id,actor_id,event_type,from_status,to_status,message,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,clock_timestamp())', [orderId, actorId || null, type, from, to, message, JSON.stringify(metadata)]);
}
/** Sets the order status, stamps when it changed and writes the history entry in one step. */
async function moveOrder(db, order, to, { actorId = null, type = 'status_changed', message = '', metadata = {}, set = '', values = [] } = {}) {
  await db.query(`UPDATE ob_orders SET status=$2,status_changed_at=NOW(),updated_at=NOW()${set ? `,${set}` : ''} WHERE id=$1`, [order.id, to, ...values]);
  await logEvent(db, order.id, actorId, type, order.status, to, message, metadata);
}
async function lockOrder(db, id, customerId = null) {
  const { rows } = await db.query('SELECT * FROM ob_orders WHERE id=$1::uuid AND ($2::uuid IS NULL OR customer_id=$2::uuid) FOR UPDATE', [id, customerId]);
  return rows[0] || null;
}

// Customers see plain-language history. Staff notes, references and supplier details never leave the staff side.
const EVENT_TITLES = {
  order_submitted: 'We received your order', subscription_cycle_generated: 'Your repeat order was prepared', order_reviewed: 'Your quote is ready', amendment_approved: 'You accepted the quote', quote_declined: 'You declined the quote', quote_refresh_requested: 'You asked for a new quote',
  supply_changed: 'Supply changed, so we are updating your quote', payment_verified: 'Payment received', manual_payment_recorded: 'Bank transfer received', payment_amount_mismatch: 'We are checking your payment', late_payment_after_cancellation: 'A late payment arrived and will be refunded', payment_duplicate: 'An extra payment arrived and will be refunded',
  payment_window_expired: 'The time to pay ran out, so the order was cancelled', cancellation_request: 'You asked to cancel', order_cancelled: 'Order cancelled', refund_initiated: 'Refund started', refund_processed: 'Refund completed', refund_failed: 'Refund delayed, we are looking into it', delivery_failed: "We couldn't deliver this time"
};
function customerEvents(rows) {
  return rows.map(e => ({ title: e.event_type === 'status_changed' ? CUSTOMER_STATUS[e.to_status] : EVENT_TITLES[e.event_type], message: String(e.metadata?.customerMessage || ''), at: e.created_at })).filter(e => e.title);
}
const refundsFor = async (orderId, db = pool) => (await db.query('SELECT r.*,u.full_name actor_name FROM ob_refunds r LEFT JOIN ob_users u ON u.id=r.initiated_by WHERE r.order_id=$1 ORDER BY r.created_at', [orderId])).rows;

/** Emails the customer about a change to their order. Sent only after the change is saved; silent when email is not configured. */
async function notifyCustomer(orderId, kind, db = pool) {
  const { rows } = await db.query(`${ORDER_SELECT} WHERE o.id=$1`, [orderId]);
  if (!rows.length) return;
  const o = rows[0], url = `${config.APP_BASE_URL}/orders?order=${o.id}`, hi = `Hello ${o.customer_name},`;
  const mail = {
    quote: [`Your quote for ${o.order_number} is ready`, [hi, `We have checked today's supply for your order. The total is ${naira(o.total)}, including delivery.`, 'Please look it over and accept or decline. We only ask for payment after you accept.'], 'See your quote'],
    paid: [`Payment received for ${o.order_number}`, [hi, `Thank you. We have received ${naira(o.total)} and will start buying your food.`], 'Track your order'],
    dispatched: [`${o.order_number} is on its way`, [hi, 'Your order has left us and is on its way to you.'], 'Track your order'],
    delivered: [`${o.order_number} has been delivered`, [hi, 'Your order has been delivered. If anything is missing or not right, tell us from your order page.'], 'See your order'],
    failed: [`We couldn't deliver ${o.order_number}`, [hi, 'We tried to deliver your order but could not complete it. We will contact you to arrange another time.'], 'See your order'],
    refunded: [`Refund for ${o.order_number}`, [hi, 'Your refund has been completed. Your bank may take a few working days to show it.'], 'See your order'],
    cancelled: [`${o.order_number} has been cancelled`, [hi, 'Your order has been cancelled.'], 'See your order']
  }[kind];
  if (mail) queueMail(o.customer_email, mail[0], mail[1], { url, label: mail[2] });
}
module.exports = { quoteOver, ORDER_SELECT, CUSTOMER_STATUS, CUSTOMER, audienceFor, viewOrders, getOrder, logEvent, moveOrder, lockOrder, customerEvents, refundsFor, notifyCustomer, setting };
