'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sendResendEmail } = require('../src/resend');

test('sends transactional email through the Resend HTTPS API', async () => {
  let requestUrl;
  let request;
  const result = await sendResendEmail({
    apiKey: 're_test_example',
    from: 'Olive Box <no-reply@mail.olivebox.ng>',
    to: 'customer@example.com',
    subject: 'Verify your Olive Box account',
    html: '<p>Verify your account</p>',
    text: 'Verify your account'
  }, async (url, options) => {
    requestUrl = url;
    request = options;
    return { ok: true, status: 200, json: async () => ({ id: 'email_test_123' }) };
  });

  assert.equal(requestUrl, 'https://api.resend.com/emails');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.Authorization, 'Bearer re_test_example');
  assert.deepEqual(JSON.parse(request.body), {
    from: 'Olive Box <no-reply@mail.olivebox.ng>',
    to: ['customer@example.com'],
    subject: 'Verify your Olive Box account',
    html: '<p>Verify your account</p>',
    text: 'Verify your account'
  });
  assert.deepEqual(result, { id: 'email_test_123' });
});

test('reports a useful error when Resend rejects a message', async () => {
  await assert.rejects(
    sendResendEmail({
      apiKey: 're_test_example',
      from: 'Olive Box <no-reply@mail.olivebox.ng>',
      to: 'customer@example.com',
      subject: 'Test',
      html: '<p>Test</p>',
      text: 'Test'
    }, async () => ({
      ok: false,
      status: 403,
      json: async () => ({ name: 'validation_error', message: 'The sender is not verified.' })
    })),
    /Resend rejected the email \\(HTTP 403\\): The sender is not verified\\./
  );
});
