// 2026-12-09 — one answer to "is this request Head Office?", shared by the
// request router (middleware/tenant.js) and HQ's push to the branches
// (middleware/hqPush.js). They had separate lists: the push code knew only
// Red Sea's old 'keletedistributionzm', so nothing saved at keletezm.com was
// pushed to the branches until the server restarted; and both read
// "www.keletezm.com" as "www", so HQ's View-a-branch did not switch books there.
const HQ_SLUGS = new Set(['keletezm', 'keletedistributionzm']);

// The first part of the address, with a leading "www." dropped:
// www.keletezm.com → keletezm, lumumba.keletezm.com → lumumba.
function hostSlug(req) {
  const host = String(req.headers?.['x-tenant'] || req.hostname || '').toLowerCase().split(':')[0];
  const parts = host.split('.').filter(Boolean);
  if (parts[0] === 'www' && parts.length > 2) parts.shift();
  return parts[0] || '';
}

const isHqHost = (req) => HQ_SLUGS.has(hostSlug(req));

module.exports = { HQ_SLUGS, hostSlug, isHqHost };
