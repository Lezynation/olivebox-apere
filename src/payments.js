'use strict';
// Paystack payments, bank transfers, refunds and webhooks. Money state changes only after the provider or finance confirms it.
const crypto = require('node:crypto');
const { config, pool, tx, afterCommit, httpError, asyncRoute, text, isUUID, idParam, num, naira, setting, audit } = require('./core');
const { requireCustomer, requireStaff, limits } = require('./auth');
const { releaseOrder } = require('./stock');
const { getOrder, audienceFor, logEvent, moveOrder, lockOrder, notifyCustomer } = require('./order-data');

const kobo = v => Math.round(Number(v) * 100);
const IN_PROGRESS = ['pending', 'ongoing', 'processing', 'queued'];
async function paystack(endpoint, body) {
  if (!config.PAYSTACK_SECRET_KEY) throw httpError(503, 'Online payment is not switched on yet. Your order is safe and we will contact you about payment.', 'PAYMENT_OFF');
  let response, data;
  try {
    response = await fetch(`https://api.paystack.co${endpoint}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    data = await response.json().catch(() => ({}));
  } catch (e) { throw Object.assign(httpError(502, 'We could not reach the payment company. Please try again in a moment.', 'PROVIDER_UNREACHABLE'), { unknown: true }); }
  if (response.status >= 500 || response.status === 429) throw Object.assign(httpError(502, 'The payment company is having trouble. Please try again in a moment.', 'PROVIDER_UNREACHABLE'), { unknown: true });
  if (!response.ok || !data.status) throw httpError(502, 'The payment company declined this request. Please try again or contact us.', 'PROVIDER_REFUSED', { provider: text(data.message, 200) });
  return data.data || {};
}
const capturedKobo = p => { const g = typeof p.gateway_response === 'string' ? JSON.parse(p.gateway_response || '{}') : p.gateway_response || {}; const n = Number(g.amount || p.amount_kobo); return Number.isSafeInteger(n) && n > 0 ? n : Number(p.amount_kobo); };

/**
 * Asks Paystack for the truth about one payment and applies it exactly once.
 * Returns 'paid', 'pending' (still processing), 'incomplete' (customer has not paid), 'failed', or 'review' (money arrived but finance must look at it).
 */
async function verifyPayment(reference) {
  const known = await pool.query('SELECT id FROM ob_payments WHERE reference=$1 AND gateway=$2', [reference, 'paystack']);
  if (!known.rowCount) throw httpError(404, 'Payment not found.', 'UNKNOWN_REFERENCE');
  const data = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
  return tx(async db => {
    const p0 = (await db.query('SELECT order_id FROM ob_payments WHERE reference=$1', [reference])).rows[0];
    const order = await lockOrder(db, p0.order_id);
    const p = (await db.query('SELECT * FROM ob_payments WHERE reference=$1 FOR UPDATE', [reference])).rows[0];
    if (['success', 'refunded'].includes(p.status)) return p.review_reason ? 'review' : 'paid';
    const amount = Number(data.amount), details = { status: data.status, amount, currency: data.currency, channel: data.channel || null, transactionId: data.id || null, expectedAmount: Number(p.amount_kobo), expectedCurrency: p.currency };
    if (data.status !== 'success') {
      if (IN_PROGRESS.includes(data.status)) return 'pending';
      if (data.status === 'abandoned' && p.status === 'initialised') return 'incomplete';
      await db.query("UPDATE ob_payments SET status=CASE WHEN status='abandoned' THEN status ELSE 'failed' END,gateway_response=$2::jsonb,updated_at=NOW() WHERE id=$1", [p.id, JSON.stringify(details)]);
      if (order.payment_status === 'initialised' && !(await db.query("SELECT 1 FROM ob_payments WHERE order_id=$1 AND status='initialised'", [order.id])).rowCount) await db.query("UPDATE ob_orders SET payment_status='failed',updated_at=NOW() WHERE id=$1", [order.id]);
      return 'failed';
    }
    const record = reason => db.query("UPDATE ob_payments SET status='success',transaction_id=$2,gateway_response=$3::jsonb,review_reason=$4,verified_at=NOW(),updated_at=NOW() WHERE id=$1", [p.id, String(data.id || ''), JSON.stringify(details), reason]);
    const meta = { reference, amount: amount / 100, currency: data.currency };
    if (['paid', 'refund_pending', 'refunded'].includes(order.payment_status)) {
      await record('duplicate');
      await logEvent(db, order.id, null, 'payment_duplicate', order.status, order.status, `A second payment of ${naira(amount / 100)} arrived for an order that was already settled. Refund it from the order page.`, meta);
      return 'review';
    }
    if (amount !== Number(p.amount_kobo) || amount !== kobo(order.total) || String(data.currency).toUpperCase() !== p.currency) {
      await record('mismatch');
      await releaseOrder(order, null, 'Payment did not match the order; supply released.', db);
      await moveOrder(db, order, 'cancellation_requested', { type: 'payment_amount_mismatch', message: `Paystack reported ${data.currency} ${amount / 100}; the order needed ${p.currency} ${Number(order.total)}. Refund it or contact the customer.`, metadata: meta, set: "payment_status='refund_pending',payment_due_at=NULL,cancellation_reason='The payment did not match the order total.'" });
      return 'review';
    }
    if (order.status !== 'awaiting_payment') {
      await record('late');
      await moveOrder(db, order, 'cancellation_requested', { type: 'late_payment_after_cancellation', message: 'A valid payment arrived after this order closed. Refund it, or resume the order if the goods are still available.', metadata: meta, set: "payment_status='paid',paid_at=NOW(),payment_due_at=NULL,cancellation_reason='Payment arrived after the order was cancelled.'" });
      return 'review';
    }
    await record('');
    await markPaid(db, order, { type: 'payment_verified', message: 'Paystack payment verified.', metadata: meta, method: 'paystack' });
    return 'paid';
  });
}
async function markPaid(db, order, { actorId = null, type, message, metadata, method }) {
  await db.query("UPDATE ob_payments SET status='abandoned',updated_at=NOW() WHERE order_id=$1 AND status='initialised'", [order.id]);
  await moveOrder(db, order, 'confirmed', { actorId, type, message, metadata, set: "payment_status='paid',payment_method=$3,paid_at=NOW(),payment_due_at=NULL", values: [method] });
  if (order.subscription_id) await db.query("UPDATE ob_subscriptions SET status='active',updated_at=NOW() WHERE id=$1 AND status='pending'", [order.subscription_id]);
  afterCommit(() => notifyCustomer(order.id, 'paid'));
}
const openPayment = async (orderId, db = pool) => (await db.query("SELECT * FROM ob_payments WHERE order_id=$1 AND status='initialised' AND gateway='paystack' ORDER BY created_at DESC LIMIT 1", [orderId])).rows[0] || null;
/** Before cancelling or recording a transfer, make sure no online payment is about to land. */
async function settleOpenPayment(orderId) {
  const open = await openPayment(orderId);
  if (!open) return null;
  let outcome;
  try { outcome = await verifyPayment(open.reference); }
  catch (e) { if (e.code === 'PROVIDER_REFUSED') outcome = 'incomplete'; else throw httpError(503, 'We are checking whether a payment is on its way. Please try again in a minute.', 'PAYMENT_CHECK'); }
  if (outcome === 'pending') throw httpError(409, 'A payment for this order is still being processed. Please wait a few minutes and try again.', 'PAYMENT_PENDING');
  return outcome;
}

async function startPayment(user, id) {
  const open = (await pool.query("SELECT 1 FROM ob_orders WHERE id=$1 AND customer_id=$2", [id, user.id])).rowCount ? await openPayment(id) : null;
  if (open) {
    // The customer left the payment page earlier. Continue the same payment rather than opening a second one that could charge twice.
    let outcome = 'incomplete';
    try { outcome = await verifyPayment(open.reference); } catch (e) { if (e.unknown) throw e; if (e.code === 'PROVIDER_REFUSED') await pool.query("UPDATE ob_payments SET status='failed',updated_at=NOW() WHERE id=$1 AND status='initialised'", [open.id]); }
    if (outcome === 'paid' || outcome === 'review') return { alreadyPaid: true };
    if (outcome === 'pending') throw httpError(409, 'Your payment is still being processed. We will update this page as soon as it clears.', 'PAYMENT_PENDING');
  }
  const start = await tx(async db => {
    const order = await lockOrder(db, id, user.id);
    if (!order) throw httpError(404, 'That order was not found.');
    if (order.status !== 'awaiting_payment' || !['pending', 'failed', 'initialised'].includes(order.payment_status)) throw httpError(409, 'This order is not waiting for payment.', 'NOT_PAYABLE');
    if (order.payment_due_at && new Date(order.payment_due_at) <= new Date()) throw httpError(409, 'The time to pay for this order has run out. Place the order again to get a new quote.', 'PAYMENT_WINDOW_OVER');
    if (!config.PAYSTACK_SECRET_KEY) throw httpError(503, 'Online payment is not switched on yet. Your order is safe and we will contact you about payment.', 'PAYMENT_OFF');
    const current = await openPayment(id, db), amount = kobo(order.total);
    if (current) {
      if (current.authorisation_url && Number(current.amount_kobo) === amount) return { resume: current };
      throw httpError(409, 'Your payment page is already opening. Wait a moment and try again.', 'PAYMENT_STARTING');
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) throw httpError(409, 'This order total cannot be paid online. Please contact us.');
    const reference = `OBPAY-${order.order_number}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const p = (await db.query("INSERT INTO ob_payments(order_id,reference,amount_kobo,currency,status) VALUES($1,$2,$3,$4,'initialised') RETURNING *", [id, reference, amount, config.PAYSTACK_CURRENCY])).rows[0];
    await db.query("UPDATE ob_orders SET payment_status='initialised',updated_at=NOW() WHERE id=$1", [id]);
    return { order, payment: p };
  });
  if (start.resume) return { authorizationUrl: start.resume.authorisation_url, reference: start.resume.reference };
  try {
    const data = await paystack('/transaction/initialize', { email: user.email, amount: Number(start.payment.amount_kobo), currency: start.payment.currency, reference: start.payment.reference, callback_url: config.PAYSTACK_CALLBACK_URL, metadata: { orderId: id, orderNumber: start.order.order_number, customerId: user.id } });
    if (!/^https:\/\//.test(data.authorization_url || '')) throw httpError(502, 'The payment page could not be opened. Please try again.');
    await pool.query('UPDATE ob_payments SET authorisation_url=$1,access_code=$2,updated_at=NOW() WHERE id=$3', [data.authorization_url, String(data.access_code || ''), start.payment.id]);
    return { authorizationUrl: data.authorization_url, reference: start.payment.reference };
  } catch (e) {
    // The customer never received a payment page, so this attempt can safely be closed.
    await pool.query("UPDATE ob_payments SET status='failed',updated_at=NOW() WHERE id=$1 AND status='initialised'", [start.payment.id]);
    await pool.query("UPDATE ob_orders SET payment_status='failed',updated_at=NOW() WHERE id=$1 AND payment_status='initialised'", [id]);
    throw e;
  }
}

// ---- refunds ----
const refundedKobo = async (paymentId, db, statuses = ['initiated', 'pending', 'processed']) => Number((await db.query('SELECT COALESCE(SUM(amount_kobo),0) s FROM ob_refunds WHERE payment_id=$1 AND status=ANY($2::text[])', [paymentId, statuses])).rows[0].s);
/** Applies a confirmed refund: closes cancelled orders, or marks the order fully refunded once everything has gone back. */
async function applyProcessedRefund(db, refund, payment, order, actorId, providerRef = '') {
  await db.query("UPDATE ob_refunds SET status='processed',provider_reference=CASE WHEN $2='' THEN provider_reference ELSE $2 END,processed_at=NOW(),updated_at=NOW() WHERE id=$1", [refund.id, providerRef]);
  const everything = !payment || (await refundedKobo(payment.id, db, ['processed'])) >= capturedKobo(payment);
  if (payment && everything) await db.query("UPDATE ob_payments SET status='refunded',updated_at=NOW() WHERE id=$1", [payment.id]);
  const meta = { refundId: refund.id, amount: Number(refund.amount_kobo) / 100, customerMessage: naira(Number(refund.amount_kobo) / 100) };
  if (refund.kind === 'duplicate' || payment?.review_reason === 'duplicate') await logEvent(db, order.id, actorId, 'refund_processed', order.status, order.status, 'Duplicate payment refunded.', meta);
  else if (order.status === 'cancellation_requested' && everything) {
    await releaseOrder(order, actorId, 'Refund completed; order cancelled.', db);
    await moveOrder(db, order, 'cancelled', { actorId, type: 'refund_processed', message: 'Refund completed and order cancelled.', metadata: meta, set: "payment_status='refunded',cancelled_at=NOW()" });
    if (order.subscription_id && order.order_type === 'one_time') await db.query("UPDATE ob_subscriptions SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status IN ('pending','active','paused')", [order.subscription_id]);
  } else {
    if (everything) await db.query("UPDATE ob_orders SET payment_status='refunded',updated_at=NOW() WHERE id=$1", [order.id]);
    await logEvent(db, order.id, actorId, 'refund_processed', order.status, order.status, 'Refund completed.', meta);
  }
  afterCommit(() => notifyCustomer(order.id, 'refunded'));
}
async function financeOnly(user) {
  if (user.role === 'operations_manager' && (await setting('refunds_need_finance_role', false)) === true) throw httpError(403, 'Payments and refunds are limited to Finance and administrators. Ask one of them to complete this.', 'ROLE_FORBIDDEN');
}
/** Works out what is being refunded and records the request. Shared by Paystack refunds and refunds made by bank transfer. */
async function openRefund(db, orderId, body, user, provider) {
  const reason = text(body.reason, 500), order = await lockOrder(db, orderId);
  if (!order) throw httpError(404, 'That order was not found.');
  const { rows: paid } = await db.query("SELECT * FROM ob_payments WHERE order_id=$1 AND status='success' ORDER BY verified_at DESC NULLS LAST FOR UPDATE", [orderId]);
  const payment = body.paymentId ? paid.find(p => p.id === body.paymentId) : paid.find(p => p.review_reason !== 'duplicate');
  const legacyTransfer = !payment && order.payment_method === 'bank_transfer' && order.payment_status === 'paid'; // transfers recorded before v3 have no payment row
  if (!payment && !legacyTransfer) throw httpError(409, 'There is no confirmed payment on this order to refund.');
  if (provider === 'paystack' && (!payment || payment.gateway !== 'paystack')) throw httpError(409, 'This was not paid through Paystack. Send the money by bank transfer, then record the refund.');
  const captured = payment ? capturedKobo(payment) : kobo(order.total);
  if ((await db.query("SELECT 1 FROM ob_refunds WHERE order_id=$1 AND status IN ('initiated','pending') AND payment_id IS NOT DISTINCT FROM $2::uuid", [orderId, payment?.id || null])).rowCount) throw httpError(409, 'A refund for this payment is already in progress.');
  const remaining = captured - (payment ? await refundedKobo(payment.id, db) : Number((await db.query("SELECT COALESCE(SUM(amount_kobo),0) s FROM ob_refunds WHERE order_id=$1 AND status='processed'", [orderId])).rows[0].s));
  const duplicate = payment?.review_reason === 'duplicate', closing = duplicate || order.status === 'cancellation_requested';
  if (!closing && !['paid'].includes(order.payment_status)) throw httpError(409, 'Only a paid order can be refunded.');
  const amount = closing ? remaining : kobo(num(body.amount, { min: 0.01, max: 1e9, label: 'refund amount' }));
  if (amount > remaining || remaining <= 0) throw httpError(409, `The most you can refund on this payment is ${naira(remaining / 100)}.`);
  if (!closing && reason.length < 3) throw httpError(400, 'Say why you are making this refund.');
  const refund = (await db.query('INSERT INTO ob_refunds(order_id,payment_id,provider,amount_kobo,status,reason,initiated_by,kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [orderId, payment?.id || null, provider, amount, 'initiated', reason, user.id, duplicate ? 'duplicate' : closing ? 'cancellation' : 'partial'])).rows[0];
  return { order, payment, refund, amount };
}

function register(app) {
  app.post('/api/v2/customer/orders/:id/pay', requireCustomer, limits.payments, asyncRoute(async (req, res) => res.json(await startPayment(req.user, idParam(req, 'order')))));
  app.get('/payment/callback', limits.callback, asyncRoute(async (req, res) => {
    const reference = text(req.query.reference || req.query.trxref, 100);
    let outcome = 'missing';
    if (reference) { try { outcome = await verifyPayment(reference); } catch (e) { outcome = e.code === 'UNKNOWN_REFERENCE' ? 'missing' : 'pending'; if (e.status >= 500 || !e.status) console.error('Payment callback check failed:', e.message); } }
    res.redirect(`/orders?payment=${outcome}`);
  }));
  app.post('/api/v2/webhooks/paystack', asyncRoute(async (req, res) => {
    if (!config.PAYSTACK_SECRET_KEY) return res.sendStatus(503);
    const signature = Buffer.from(String(req.get('x-paystack-signature') || ''));
    if (!Buffer.isBuffer(req.body) || !signature.length) return res.sendStatus(400);
    const expected = Buffer.from(crypto.createHmac('sha512', config.PAYSTACK_SECRET_KEY).update(req.body).digest('hex'));
    if (signature.length !== expected.length || !crypto.timingSafeEqual(signature, expected)) return res.sendStatus(401);
    let event;
    try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
    const data = event?.data || {};
    if (event.event === 'charge.success' && data.reference) {
      try { await verifyPayment(text(data.reference, 100)); }
      // Unknown references are acknowledged; temporary trouble returns an error so Paystack sends the event again.
      catch (e) { if (e.code !== 'UNKNOWN_REFERENCE') { console.error('Paystack webhook will be retried:', e.message); return res.sendStatus(500); } }
    }
    if (['refund.processed', 'refund.failed'].includes(event.event)) await refundEvent(event.event === 'refund.processed', data);
    res.sendStatus(200);
  }));

  const FINANCE = requireStaff(['admin', 'finance', 'operations_manager']);
  app.post('/api/v2/admin/orders/:id/record-transfer', FINANCE, asyncRoute(async (req, res) => {
    await financeOnly(req.user);
    const id = idParam(req, 'order'), reference = text(req.body.reference, 80).toUpperCase().replace(/\s+/g, ''), note = text(req.body.note, 500);
    if (reference.length < 4) throw httpError(400, 'Enter the bank transfer reference from your statement.');
    if (await settleOpenPayment(id) === 'paid') throw httpError(409, 'This order has just been paid online. There is no transfer to record.');
    await tx(async db => {
      const order = await lockOrder(db, id);
      if (!order) throw httpError(404, 'That order was not found.');
      if (order.status !== 'awaiting_payment') throw httpError(409, 'Only an order that is waiting for payment can be marked as paid.');
      if (req.body.amount !== undefined && kobo(num(req.body.amount, { label: 'amount received' })) !== kobo(order.total)) throw httpError(409, `The amount must match the order total of ${naira(order.total)}. If the customer sent a different amount, sort that out with them first.`);
      try { await db.query("INSERT INTO ob_payments(order_id,gateway,reference,transaction_id,amount_kobo,currency,status,verified_at) VALUES($1,'bank_transfer',$2,$3,$4,$5,'success',NOW())", [id, `BANK-${reference}`, reference, kobo(order.total), config.PAYSTACK_CURRENCY]); }
      catch (e) { if (e.code === '23505') throw httpError(409, 'That bank reference has already been used for another order. Check your statement.', 'REFERENCE_USED'); throw e; }
      await markPaid(db, order, { actorId: req.user.id, type: 'manual_payment_recorded', message: note || 'Bank transfer checked and recorded.', metadata: { reference }, method: 'bank_transfer' });
      await audit(req.user.id, 'payment.manually_recorded', 'order', id, null, { reference, amount: Number(order.total) }, req, db);
    });
    res.json({ order: await getOrder(id, audienceFor(req.user)) });
  }));
  app.post('/api/v2/admin/orders/:id/refund', FINANCE, asyncRoute(async (req, res) => {
    await financeOnly(req.user);
    const id = idParam(req, 'order');
    const r = await tx(async db => {
      const opened = await openRefund(db, id, req.body, req.user, 'paystack');
      if (opened.refund.kind === 'cancellation') await db.query("UPDATE ob_orders SET payment_status='refund_pending',updated_at=NOW() WHERE id=$1", [id]);
      await logEvent(db, id, req.user.id, 'refund_initiated', opened.order.status, opened.order.status, opened.refund.reason || 'Paystack refund requested.', { amount: opened.amount / 100, customerMessage: naira(opened.amount / 100) });
      await audit(req.user.id, 'refund.initiated', 'order', id, null, { provider: 'paystack', amount: opened.amount / 100, kind: opened.refund.kind }, req, db);
      return opened;
    });
    let reply;
    try { reply = await paystack('/refund', { transaction: r.payment.transaction_id || r.payment.reference, amount: r.amount, currency: r.payment.currency, merchant_note: `Olive Box ${r.order.order_number}: ${r.refund.reason || 'cancelled order'}`.slice(0, 200) }); }
    catch (e) {
      if (e.unknown) { await pool.query("UPDATE ob_refunds SET status='pending',updated_at=NOW() WHERE id=$1", [r.refund.id]); return res.status(202).json({ status: 'pending', message: 'Paystack did not answer, so we do not know yet if the refund went through. Check your Paystack dashboard before trying again.' }); }
      await tx(db => failRefund(db, r.refund.id, id, r.payment));
      throw e;
    }
    const processed = String(reply.status || '').toLowerCase() === 'processed', ref = String(reply.id || '');
    await tx(async db => {
      const order = await lockOrder(db, id), refund = (await db.query('SELECT * FROM ob_refunds WHERE id=$1 FOR UPDATE', [r.refund.id])).rows[0];
      if (refund.status !== 'initiated') return; // the webhook was faster
      if (processed) await applyProcessedRefund(db, refund, r.payment, order, req.user.id, ref);
      else await db.query("UPDATE ob_refunds SET status='pending',provider_reference=$2,updated_at=NOW() WHERE id=$1", [refund.id, ref]);
    });
    res.json({ status: processed ? 'processed' : 'pending', message: processed ? 'Refund completed.' : 'Refund sent to Paystack. The order updates by itself when Paystack confirms it.' });
  }));
  app.post('/api/v2/admin/orders/:id/record-refund', FINANCE, asyncRoute(async (req, res) => {
    await financeOnly(req.user);
    const id = idParam(req, 'order'), reference = text(req.body.reference, 120);
    if (reference.length < 4) throw httpError(400, 'Enter the bank reference for the money you sent back.');
    await tx(async db => {
      const r = await openRefund(db, id, req.body, req.user, 'manual');
      if (r.payment?.gateway === 'paystack' && req.body.confirmManual !== true) throw httpError(409, 'This order was paid through Paystack, so refund it through Paystack.');
      await applyProcessedRefund(db, r.refund, r.payment, r.order, req.user.id, reference);
      await audit(req.user.id, 'refund.manually_recorded', 'order', id, null, { reference, amount: r.amount / 100 }, req, db);
    });
    res.json({ order: await getOrder(id, audienceFor(req.user)) });
  }));
}
async function failRefund(db, refundId, orderId, payment) {
  await db.query("UPDATE ob_refunds SET status='failed',updated_at=NOW() WHERE id=$1", [refundId]);
  await db.query("UPDATE ob_orders SET payment_status=$2,updated_at=NOW() WHERE id=$1 AND payment_status='refund_pending'", [orderId, payment?.review_reason === 'mismatch' ? 'refund_pending' : 'paid']);
}
async function refundEvent(processed, data) {
  const reference = text(data.transaction_reference || data.transaction?.reference, 100), ids = [data.refund_reference, data.id].filter(Boolean).map(String), amount = Number(data.amount);
  if (!reference) return;
  await tx(async db => {
    const found = (await db.query('SELECT order_id FROM ob_payments WHERE reference=$1', [reference])).rows[0];
    if (!found) return;
    const order = await lockOrder(db, found.order_id), payment = (await db.query('SELECT * FROM ob_payments WHERE reference=$1 FOR UPDATE', [reference])).rows[0];
    const { rows } = await db.query('SELECT * FROM ob_refunds WHERE payment_id=$1 ORDER BY created_at FOR UPDATE', [payment.id]);
    const matches = r => (r.provider_reference && ids.includes(r.provider_reference)) || !Number.isFinite(amount) || Number(r.amount_kobo) === amount;
    const open = rows.find(r => ['initiated', 'pending'].includes(r.status) && matches(r));
    if (!processed) {
      if (!open) return;
      await failRefund(db, open.id, order.id, payment);
      return logEvent(db, order.id, null, 'refund_failed', order.status, order.status, 'Paystack could not complete the refund. Try again or refund by bank transfer.');
    }
    if (open) return applyProcessedRefund(db, open, payment, order, null, ids[0] || '');
    if (rows.some(r => r.status === 'processed' && matches(r))) return; // the same event delivered again
    // Refund made directly in the Paystack dashboard: record it, but never beyond what was captured.
    const left = capturedKobo(payment) - await refundedKobo(payment.id, db);
    if (!(amount > 0) || amount > left) return;
    const refund = (await db.query("INSERT INTO ob_refunds(order_id,payment_id,provider,amount_kobo,status,reason,kind) VALUES($1,$2,'paystack',$3,'initiated','Refunded in the Paystack dashboard.','partial') RETURNING *", [order.id, payment.id, amount])).rows[0];
    await applyProcessedRefund(db, refund, payment, order, null, ids[0] || '');
  });
}

module.exports = { register, verifyPayment, settleOpenPayment, financeOnly, isUUID };
