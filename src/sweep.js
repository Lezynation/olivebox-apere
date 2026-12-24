'use strict';
// Background housekeeping: closes orders whose payment window has passed and returns their goods to stock.
const { pool, tx } = require('./core');
const { lockOrder } = require('./order-data');
const { settleOpenPayment } = require('./payments');
const { cancelUnpaid } = require('./orders');

let running = null, last = 0;
async function sweep() {
  const { rows } = await pool.query(`SELECT id,payment_due_at<NOW()-INTERVAL '60 minutes' long_overdue FROM ob_orders WHERE status='awaiting_payment' AND payment_due_at<=NOW() ORDER BY payment_due_at LIMIT 50`);
  for (const row of rows) {
    try {
      // A customer may be paying at this very moment, so ask Paystack first. If it cannot answer, wait up to an hour.
      try { await settleOpenPayment(row.id); } catch (e) { if (!row.long_overdue) continue; }
      await tx(async db => {
        const order = await lockOrder(db, row.id);
        if (order?.status !== 'awaiting_payment' || !order.payment_due_at || new Date(order.payment_due_at) > new Date()) return;
        await cancelUnpaid(order, { reason: 'The time to pay ran out.', type: 'payment_window_expired' }, db);
      });
    } catch (e) { console.error('Could not close an unpaid order:', e.message); }
  }
}
function maybeSweep() {
  if (running || Date.now() - last < 60000) return running;
  running = sweep().catch(e => console.error('Housekeeping failed:', e.message)).finally(() => { last = Date.now(); running = null; });
  return running;
}
module.exports = { sweep, maybeSweep };
