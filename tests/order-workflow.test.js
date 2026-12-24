'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TRANSITIONS, canTransition, assertTransition } = require('../src/order-workflow');

test('all declared order statuses have an explicit transition list', () => {
  for (const status of ['submitted','reviewing','awaiting_payment','confirmed','sourcing','picking','packed','out_for_delivery','delivered','cancelled','cancellation_requested']) {
    assert.ok(Array.isArray(TRANSITIONS[status]), `Missing transitions for ${status}`);
  }
});

test('happy path moves from submitted to delivered in sequence', () => {
  const path = [
    ['submitted','reviewing',{paymentStatus:'pending'}],
    ['reviewing','awaiting_payment',{paymentStatus:'pending'}],
    ['awaiting_payment','confirmed',{paymentStatus:'paid'}],
    ['confirmed','sourcing',{paymentStatus:'paid'}],
    ['sourcing','picking',{paymentStatus:'paid'}],
    ['picking','packed',{paymentStatus:'paid'}],
    ['packed','out_for_delivery',{paymentStatus:'paid'}],
    ['out_for_delivery','delivered',{paymentStatus:'paid'}]
  ];
  for (const [from,to,options] of path) assert.equal(canTransition(from,to,options), true, `${from} -> ${to}`);
});

test('paid orders cannot be confirmed or sourced until payment is verified', () => {
  assert.equal(canTransition('awaiting_payment','confirmed',{paymentStatus:'pending'}), false);
  assert.equal(canTransition('confirmed','sourcing',{paymentStatus:'pending'}), false);
  assert.equal(canTransition('awaiting_payment','confirmed',{paymentStatus:'paid'}), true);
});

test('delivered and cancelled are terminal states', () => {
  assert.deepEqual(TRANSITIONS.delivered, []);
  assert.deepEqual(TRANSITIONS.cancelled, []);
  assert.equal(canTransition('delivered','cancelled',{paymentStatus:'paid'}), false);
});

test('cancellation requests can be approved or cancelled', () => {
  assert.equal(canTransition('cancellation_requested','confirmed',{paymentStatus:'paid'}), true);
  assert.equal(canTransition('cancellation_requested','cancelled',{paymentStatus:'paid'}), true);
});

test('invalid transitions throw a conflict error', () => {
  assert.throws(() => assertTransition('submitted','delivered',{paymentStatus:'paid'}), error => error.status === 409);
});
