'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isStaffSessionRequest } = require('../src/session-scope');

test('operations pages use the staff session', () => {
  assert.equal(isStaffSessionRequest('/ops'), true);
  assert.equal(isStaffSessionRequest('/ops/dashboard'), true);
  assert.equal(isStaffSessionRequest('/ops/dashboard?tab=orders'), true);
});

test('staff authentication endpoints use the staff session', () => {
  for (const path of ['/api/v2/auth/staff/csrf', '/api/v2/auth/staff/me', '/api/v2/auth/staff/login', '/api/v2/auth/staff/logout', '/api/v2/auth/staff/forgot-password']) {
    assert.equal(isStaffSessionRequest(path), true, path);
  }
});

test('admin APIs use the staff session', () => {
  assert.equal(isStaffSessionRequest('/api/v2/admin/products'), true);
  assert.equal(isStaffSessionRequest('/api/v2/admin/password'), true);
});

test('customer and public routes use the customer session', () => {
  for (const path of ['/', '/shop', '/account', '/api/v2/auth/me', '/api/v2/security/csrf', '/api/v2/auth/customer/login', '/api/v2/auth/forgot-password', '/api/v2/customer/profile', '/api/v2/store/cart']) {
    assert.equal(isStaffSessionRequest(path), false, path);
  }
});
