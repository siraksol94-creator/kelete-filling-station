// HQ supplier pool — LIVE read, no mirrors.
//
// HQ owns the supplier master (in HQ's own tenant DB, defaultDb). Each branch's
// 1Card ticket + fuel-delivery dropdowns show HQ suppliers whose `supplies`
// field matches this branch's kind (shop vs fuel), read live on request. The
// branch's local `suppliers` table is for branch-added suppliers only (rare);
// GET /api/suppliers unions both.
//
// Before 2026-12-17 this file pushed physical mirror rows into every matching
// branch on create/update, and a backfill endpoint reconciled stragglers. That
// mirror model leaked suppliers across kinds whenever the supplies field was
// unset or a branch was offline during a push. Replaced wholesale by the
// live-pool read below. Cleanup of stray mirror rows is handled by
// POST /api/hq/suppliers/pool/cleanup-mirrors.

const { getTenantDb } = require('../config/tenantDb');
const db = require('../config/database');

const kindOf = (bt) => String(bt || '').toLowerCase() === 'grocery' ? 'shop' : 'fuel';

function branchKindBySlug(slug) {
  if (!slug) return null;
  try {
    const bdb = getTenantDb(slug);
    const bs = bdb.prepare('SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1').get();
    if (!bs || bs.business_type == null || bs.business_type === '') return null;
    return kindOf(bs.business_type);
  } catch (_) { return null; }
}

function hqDb() { return db.defaultDb; }

// HQ suppliers visible at a branch of the given kind. A supplier is visible
// when its `supplies` field equals the branch kind, or is 'both'. Legacy rows
// with NULL supplies are NOT included — the HQ admin must classify them first.
function listHqSuppliersForKind(kind) {
  const hdb = hqDb();
  if (!hdb || !kind) return [];
  try {
    return hdb.prepare(`
      SELECT * FROM suppliers
       WHERE deleted_at IS NULL
         AND COALESCE(status, 'Active') != 'Deleted'
         AND LOWER(COALESCE(supplies, '')) IN ('both', ?)
       ORDER BY name COLLATE NOCASE ASC
    `).all(kind);
  } catch (_) { return []; }
}

module.exports = {
  branchKindBySlug,
  listHqSuppliersForKind,
};
