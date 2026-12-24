'use strict';

const TRANSITIONS = Object.freeze({
  submitted: ['reviewing', 'cancelled'],
  reviewing: ['awaiting_payment', 'cancelled'],
  amended_pending_customer: ['awaiting_payment', 'cancelled'],
  awaiting_payment: ['confirmed', 'cancelled'],
  confirmed: ['sourcing', 'cancellation_requested'],
  sourcing: ['picking', 'cancellation_requested'],
  picking: ['packed', 'cancellation_requested'],
  packed: ['out_for_delivery', 'cancellation_requested'],
  out_for_delivery: ['delivered', 'packed'],
  delivered: [],
  cancelled: [],
  cancellation_requested: ['confirmed', 'cancelled']
});
// Moves staff can make by hand. Quoting, customer approval and payment have their own routes, so nobody can approve or pay on a customer's behalf.
const STAFF_MOVES = Object.freeze({
  submitted: ['reviewing'],
  confirmed: ['sourcing', 'cancellation_requested'],
  sourcing: ['picking', 'cancellation_requested'],
  picking: ['packed', 'cancellation_requested'],
  packed: ['out_for_delivery', 'cancellation_requested'],
  out_for_delivery: ['delivered', 'packed'],
  cancellation_requested: ['confirmed']
});
const PAID_ONLY = ['confirmed', 'sourcing', 'picking', 'packed', 'out_for_delivery', 'delivered'];
const STATUS_NAMES = Object.freeze({
  submitted: 'New order', reviewing: 'Being reviewed', amended_pending_customer: 'Quote sent', awaiting_payment: 'Awaiting payment', confirmed: 'Paid', sourcing: 'Sourcing',
  picking: 'Picking', packed: 'Packed', out_for_delivery: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled', cancellation_requested: 'Cancellation requested'
});

function canTransition(from, to, { paymentStatus = 'pending' } = {}) {
  if (!Object.hasOwn(TRANSITIONS, from) || !TRANSITIONS[from].includes(to)) return false;
  if (PAID_ONLY.includes(to) && paymentStatus !== 'paid') return false;
  return true;
}
function assertTransition(from, to, options) {
  if (!canTransition(from, to, options)) {
    const allowed = (STAFF_MOVES[from] || []).map(s => STATUS_NAMES[s]);
    const error = new Error(`This order is "${STATUS_NAMES[from] || from}" and can't make that move.${allowed.length ? ` Next step: ${allowed.join(' or ')}.` : ''}`);
    error.status = 409; error.expose = true;
    throw error;
  }
  return true;
}

module.exports = { TRANSITIONS, STAFF_MOVES, STATUS_NAMES, canTransition, assertTransition };
