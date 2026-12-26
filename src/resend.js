'use strict';

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';

/**
 * Sends one transactional email through Resend's HTTPS API.
 * fetchImpl is injectable so the provider contract can be unit-tested without network access.
 */
async function sendResendEmail({ apiKey, from, to, subject, html, text }, fetchImpl = globalThis.fetch) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('RESEND_API_KEY is required.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is not available in this Node.js runtime.');

  let response;
  try {
    response = await fetchImpl(RESEND_EMAILS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        html,
        text
      }),
      signal: AbortSignal.timeout(15000)
    });
  } catch (error) {
    throw new Error(`Resend request failed: ${error?.message || 'network error'}`);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // A provider/proxy may return an empty or non-JSON response.
  }

  if (!response.ok) {
    const detail = typeof payload?.message === 'string'
      ? payload.message
      : typeof payload?.name === 'string' ? payload.name : '';
    throw new Error(`Resend rejected the email (HTTP ${response.status})${detail ? `: ${detail.slice(0, 240)}` : ''}.`);
  }

  return payload;
}

module.exports = { sendResendEmail };
