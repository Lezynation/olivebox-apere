'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
test('email verification mode', { skip: h.safe ? false : 'Set TEST_DATABASE_URL to a local test database to run this suite', timeout: 60000 }, async t => {
  await h.start({ EMAIL_VERIFICATION_REQUIRED: 'true' }); t.after(async () => { await h.stop(); await h.db.end(); });
  const body = { name: 'Ada', email: 'ada@test.ng', phone: '08031234567', password: 'CustomerPass123' }, a = new h.Client('10.0.0.1'), b = new h.Client('10.0.0.2');
  const first = await a.post('/api/v2/auth/customer/register', body), again = await b.post('/api/v2/auth/customer/register', body);
  assert.equal(first.status, 201); assert.deepEqual(first.data, again.data, 'an existing address must look the same as a new one'); assert.ok(await h.mail('ada@test.ng', /already have/));
  assert.equal((await a.get('/api/v2/store/catalog')).status, 401); assert.equal((await a.post('/api/v2/auth/customer/login', body)).data.code, 'EMAIL_NOT_VERIFIED');
  const token = (await h.mail('ada@test.ng', /^Verify/)).html.match(/token=([\w-]+)/)[1];
  assert.equal((await a.get(`/verify-email?token=${token}`)).headers.get('location'), '/?verified=1'); assert.equal((await a.get(`/verify-email?token=${token}`)).headers.get('location'), '/?verified=0', 'used link');
  assert.equal((await a.post('/api/v2/auth/customer/login', body)).status, 200); assert.equal((await a.get('/api/v2/store/catalog')).status, 200);
});
