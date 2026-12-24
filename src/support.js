'use strict';
// Help requests against an order, for customers and staff.
const crypto = require('node:crypto');
const { config, pool, tx, httpError, asyncRoute, text, isUUID, idParam, num, setting, audit, queueMail } = require('./core');
const { requireCustomer, requireStaff, limits } = require('./auth');
const { CUSTOMER_STATUS } = require('./order-data');

const REASONS = { missing_item: 'Something is missing', damaged: 'Item arrived damaged', poor_quality: 'Quality is not good', wrong_item: 'Wrong item', late_delivery: 'Delivery is late', cancellation: 'Cancel or change this order', payment: 'Payment or refund', other: 'Something else' };
const QUALITY = ['missing_item', 'damaged', 'poor_quality', 'wrong_item'];
const RESOLUTIONS = ['replacement', 'partial_refund', 'full_refund', 'credit', 'explanation'];
const CASE_SQL = `SELECT c.*,o.order_number,o.status order_status,o.total order_total,o.payment_status,i.product_name,i.unit_label,u.full_name customer_name,u.email customer_email,u.phone customer_phone,a.full_name assignee
  FROM ob_support_cases c JOIN ob_orders o ON o.id=c.order_id JOIN ob_users u ON u.id=c.customer_id LEFT JOIN ob_order_items i ON i.id=c.order_item_id LEFT JOIN ob_users a ON a.id=c.assigned_to`;
function caseView(c, staff) {
  const out = { id: c.id, caseNumber: c.case_number, orderId: c.order_id, orderNumber: c.order_number, orderStatus: staff ? c.order_status : CUSTOMER_STATUS[c.order_status], item: c.product_name || '', unit: c.unit_label || '', affectedQuantity: c.affected_quantity === null ? null : Number(c.affected_quantity), reason: c.reason, reasonLabel: REASONS[c.reason], status: c.status, resolutionType: c.resolution_type, resolutionNote: c.resolution_note, createdAt: c.created_at, updatedAt: c.updated_at, resolvedAt: c.resolved_at };
  if (staff) Object.assign(out, { customerName: c.customer_name, customerEmail: c.customer_email, customerPhone: c.customer_phone, orderTotal: Number(c.order_total), paymentStatus: c.payment_status, assignee: c.assignee || '' });
  return out;
}
const messages = async (caseId, staff) => (await pool.query(`SELECT m.*,u.full_name author FROM ob_support_messages m LEFT JOIN ob_users u ON u.id=m.author_id WHERE m.case_id=$1 ${staff ? '' : 'AND m.internal=FALSE'} ORDER BY m.created_at`, [caseId])).rows
  .map(m => ({ id: m.id, fromStaff: m.from_staff, internal: staff ? m.internal : undefined, author: staff ? m.author : m.from_staff ? 'Olive Box' : 'You', body: m.body, createdAt: m.created_at }));

function register(app) {
  app.get('/api/v2/customer/support-cases', requireCustomer, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`${CASE_SQL} WHERE c.customer_id=$1 ORDER BY c.updated_at DESC LIMIT 100`, [req.user.id]);
    res.json({ cases: rows.map(c => caseView(c, false)) });
  }));
  app.post('/api/v2/customer/support-cases', requireCustomer, limits.support, asyncRoute(async (req, res) => {
    const { orderId, itemId } = req.body, reason = text(req.body.reason, 32), body = text(req.body.message, 2000);
    if (!isUUID(orderId)) throw httpError(400, 'Choose the order you need help with.');
    if (!Object.hasOwn(REASONS, reason)) throw httpError(400, 'Choose what you need help with.');
    if (body.length < 5) throw httpError(400, 'Tell us a little about what happened.');
    const order = (await pool.query('SELECT o.id,o.status,d.delivered_at FROM ob_orders o LEFT JOIN ob_deliveries d ON d.order_id=o.id WHERE o.id=$1 AND o.customer_id=$2', [orderId, req.user.id])).rows[0];
    if (!order) throw httpError(404, 'That order was not found.');
    let item = null, quantity = null;
    if (itemId) {
      item = isUUID(itemId) ? (await pool.query('SELECT id,COALESCE(confirmed_quantity,requested_quantity) qty,unit_label FROM ob_order_items WHERE id=$1 AND order_id=$2', [itemId, orderId])).rows[0] : null;
      if (!item) throw httpError(400, 'Choose an item from this order.');
      if (req.body.quantity !== undefined && req.body.quantity !== null && req.body.quantity !== '') quantity = num(req.body.quantity, { min: 0.001, max: Number(item.qty) || 0.001, label: `quantity, up to ${Number(item.qty)} ${item.unit_label}` });
    }
    const windowHours = Number(await setting('complaint_window_hours', 0)) || 0;
    if (windowHours > 0 && QUALITY.includes(reason) && order.delivered_at && Date.now() - new Date(order.delivered_at) > windowHours * 3600000) throw httpError(409, `Problems with items need to be reported within ${windowHours} hours of delivery. Choose "Something else" if you still need help.`, 'WINDOW_CLOSED');
    const created = await tx(async db => {
      await db.query('SELECT id FROM ob_orders WHERE id=$1 FOR UPDATE', [orderId]);
      const same = (await db.query("SELECT id,case_number FROM ob_support_cases WHERE order_id=$1 AND reason=$2 AND order_item_id IS NOT DISTINCT FROM $3::uuid AND status<>'resolved' LIMIT 1", [orderId, reason, item?.id || null])).rows[0];
      const c = same || (await db.query('INSERT INTO ob_support_cases(case_number,customer_id,order_id,order_item_id,affected_quantity,reason) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,case_number', [`HELP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, req.user.id, orderId, item?.id || null, quantity, reason])).rows[0];
      await db.query('INSERT INTO ob_support_messages(case_id,author_id,body) VALUES($1,$2,$3)', [c.id, req.user.id, body]);
      if (same) await db.query('UPDATE ob_support_cases SET updated_at=NOW() WHERE id=$1', [c.id]);
      return c;
    });
    res.status(201).json({ case: { id: created.id, caseNumber: created.case_number }, message: `We have your request. Your reference is ${created.case_number}.` });
  }));
  const own = async req => { const c = (await pool.query(`${CASE_SQL} WHERE c.id=$1 AND c.customer_id=$2`, [idParam(req, 'request'), req.user.id])).rows[0]; if (!c) throw httpError(404, 'That help request was not found.'); return c; };
  app.get('/api/v2/customer/support-cases/:id', requireCustomer, asyncRoute(async (req, res) => { const c = await own(req); res.json({ case: caseView(c, false), messages: await messages(c.id, false) }); }));
  app.post('/api/v2/customer/support-cases/:id/messages', requireCustomer, limits.support, asyncRoute(async (req, res) => {
    const c = await own(req), body = text(req.body.message, 2000);
    if (!body) throw httpError(400, 'Write a message first.');
    await tx(async db => {
      await db.query('INSERT INTO ob_support_messages(case_id,author_id,body) VALUES($1,$2,$3)', [c.id, req.user.id, body]);
      // Replying to a resolved case opens it again.
      await db.query("UPDATE ob_support_cases SET status=CASE WHEN status IN ('resolved','awaiting_customer') THEN 'in_progress' ELSE status END,resolved_at=NULL,updated_at=NOW() WHERE id=$1", [c.id]);
    });
    res.status(201).json({ messages: await messages(c.id, false) });
  }));

  const SUPPORT = requireStaff(['admin', 'operations_manager', 'customer_support', 'finance']);
  app.get('/api/v2/admin/support-cases', SUPPORT, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`${CASE_SQL} ORDER BY (c.status='resolved'),c.updated_at DESC LIMIT 300`);
    res.json({ cases: rows.map(c => caseView(c, true)) });
  }));
  app.get('/api/v2/admin/support-cases/:id', SUPPORT, asyncRoute(async (req, res) => {
    const c = (await pool.query(`${CASE_SQL} WHERE c.id=$1`, [idParam(req, 'case')])).rows[0];
    if (!c) throw httpError(404, 'That case was not found.');
    res.json({ case: caseView(c, true), messages: await messages(c.id, true) });
  }));
  app.post('/api/v2/admin/support-cases/:id/reply', SUPPORT, asyncRoute(async (req, res) => {
    const id = idParam(req, 'case'), body = text(req.body.message, 2000), internal = req.body.internal === true;
    if (!body) throw httpError(400, 'Write a message first.');
    await tx(async db => {
      const c = (await db.query('SELECT c.*,u.email,u.full_name FROM ob_support_cases c JOIN ob_users u ON u.id=c.customer_id WHERE c.id=$1 FOR UPDATE OF c', [id])).rows[0];
      if (!c) throw httpError(404, 'That case was not found.');
      await db.query('INSERT INTO ob_support_messages(case_id,author_id,from_staff,internal,body) VALUES($1,$2,TRUE,$3,$4)', [id, req.user.id, internal, body]);
      await db.query("UPDATE ob_support_cases SET assigned_to=COALESCE(assigned_to,$2),status=CASE WHEN $3::boolean OR status='resolved' THEN status ELSE 'awaiting_customer' END,updated_at=NOW() WHERE id=$1", [id, req.user.id, internal]);
      if (!internal) queueMail(c.email, `Reply to your request ${c.case_number}`, [`Hello ${c.full_name},`, body], { url: `${config.APP_BASE_URL}/orders?order=${c.order_id}&help=${c.id}`, label: 'Open the conversation' });
    });
    res.status(201).json({ messages: await messages(id, true) });
  }));
  app.post('/api/v2/admin/support-cases/:id/resolve', SUPPORT, asyncRoute(async (req, res) => {
    const id = idParam(req, 'case'), type = text(req.body.resolutionType, 24), note = text(req.body.note, 2000);
    if (!RESOLUTIONS.includes(type)) throw httpError(400, 'Choose how this was resolved.');
    if (note.length < 5) throw httpError(400, 'Explain the outcome. The customer will see this.');
    await tx(async db => {
      const c = (await db.query('SELECT c.*,u.email,u.full_name FROM ob_support_cases c JOIN ob_users u ON u.id=c.customer_id WHERE c.id=$1 FOR UPDATE OF c', [id])).rows[0];
      if (!c) throw httpError(404, 'That case was not found.');
      if (c.status === 'resolved') throw httpError(409, 'This case is already resolved.');
      if (['partial_refund', 'full_refund'].includes(type) && !(await db.query("SELECT 1 FROM ob_refunds WHERE order_id=$1 AND status IN ('initiated','pending','processed')", [c.order_id])).rowCount) throw httpError(409, 'Start the refund from the order page first, then resolve the case.');
      await db.query("UPDATE ob_support_cases SET status='resolved',resolution_type=$2,resolution_note=$3,resolved_at=NOW(),assigned_to=COALESCE(assigned_to,$4),updated_at=NOW() WHERE id=$1", [id, type, note, req.user.id]);
      await audit(req.user.id, 'support.resolved', 'support_case', id, { status: c.status }, { resolutionType: type, note }, req, db);
      queueMail(c.email, `Your request ${c.case_number} is resolved`, [`Hello ${c.full_name},`, note], { url: `${config.APP_BASE_URL}/orders?order=${c.order_id}&help=${c.id}`, label: 'See the outcome' });
    });
    res.json({ ok: true });
  }));
}
module.exports = { register, REASONS };
