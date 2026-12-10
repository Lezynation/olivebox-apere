(function () {
  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    const init = { ...options, headers, credentials: 'same-origin' };
    if (options.body && typeof options.body !== 'string') {
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(options.body);
    }
    const response = await fetch(path, init);
    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
      ? await response.json()
      : { error: await response.text() };
    if (!response.ok) {
      const error = new Error(payload.error || `Request failed (${response.status})`);
      error.status = response.status;
      error.code = payload.code;
      throw error;
    }
    return payload;
  }
  window.OBAPI = { request };
})();
