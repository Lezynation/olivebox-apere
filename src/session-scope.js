'use strict';
// Customer and staff requests use separate session cookies while sharing the same PostgreSQL session table.
// Keep this list aligned with the staff routes: /ops pages and /api/v2/admin APIs.
function isStaffSessionRequest(pathname) {
  const path = String(pathname || '').split('?')[0];
  return path === '/ops' || path.startsWith('/ops/') ||
    path === '/api/v2/admin' || path.startsWith('/api/v2/admin/') ||
    path === '/api/v2/auth/staff' || path.startsWith('/api/v2/auth/staff/');
}

module.exports = { isStaffSessionRequest };
