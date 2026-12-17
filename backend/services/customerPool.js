// Phase 2 of the customer shared-pool: shop customers are visible at every
// shop branch, fuel-station customers at every fuel branch, so one person can
// buy on credit at any store of the same kind they already belong to.
//
// Each branch keeps its OWN customers row (its own numeric id, its own
// tenant_id) but every mirror row shares the authoritative sync_id of the
// home-branch row, so transactions aggregate correctly at HQ.
//
// The home branch owns the opening balance and the credit limit; mirror
// rows start with opening_balance = 0 and never alter the home row's totals.
// A later Phase 3 lets HQ settle across branches.

const { listTenants, masterDb } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');

const kindOf = (bt) => String(bt || '').toLowerCase() === 'grocery' ? 'shop' : 'fuel';

// Returns 'shop' | 'fuel' | null. null means "we could not read a settings row
// for this branch"; the caller MUST skip in that case (defaulting to 'fuel'
// was a Phase-2 bug that leaked shop customers into fuel branches whose
// business_settings table was empty).
function branchKindBySlug(slug) {
  if (!slug) return null;
  try {
    const bdb = getTenantDb(slug);
    const bs = bdb.prepare('SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1').get();
    if (!bs) return null;
    if (bs.business_type == null || bs.business_type === '') return null;
    return kindOf(bs.business_type);
  } catch (_) { return null; }
}

function realTenantIdFor(slug, bdb) {
  try {
    const r = masterDb?.prepare('SELECT tenant_id FROM branches WHERE slug = ? LIMIT 1').get(slug);
    if (r?.tenant_id) return r.tenant_id;
  } catch (_) {}
  try {
    const r = bdb.prepare("SELECT value FROM sync_config WHERE key = 'tenant_id' OR key = ? ORDER BY (key = 'tenant_id') DESC LIMIT 1").get(`tenant:${slug}`);
    if (r?.value) return r.value;
  } catch (_) {}
  return slug;
}

// Mirror a customer row from its home branch to every OTHER active branch
// of the same kind. Returns { mirrored: n, skipped: n } — never throws, so a
// branch being offline does not block the create/update at the home branch.
function pushCustomerToPool(customerRow, originSlug) {
  const out = { mirrored: 0, skipped: 0 };
  if (!customerRow || !customerRow.sync_id) return out;
  const origin = String(originSlug || '').toLowerCase();
  if (!origin || origin === 'local-only') return out;

  const myKind = branchKindBySlug(origin);
  // Unknown origin kind = refuse to guess. Better to skip the push than to
  // leak a customer into every branch of the WRONG kind.
  if (!myKind) return out;
  const tenants = (listTenants() || []).filter(t => {
    const slug = String(t.slug || '').toLowerCase();
    return slug && slug !== 'local-only' && slug !== origin && Number(t.is_active ?? 1) === 1;
  });

  for (const t of tenants) {
    const slug = String(t.slug).toLowerCase();
    let bdb;
    try { bdb = getTenantDb(slug); } catch (_) { out.skipped += 1; continue; }
    const targetKind = branchKindBySlug(slug);
    if (!targetKind || targetKind !== myKind) { out.skipped += 1; continue; }

    try {
      const existing = bdb.prepare('SELECT id FROM customers WHERE sync_id = ?').get(customerRow.sync_id);
      const realTenantId = realTenantIdFor(slug, bdb);

      if (existing) {
        bdb.prepare(
          `UPDATE customers SET name=?, type=?, phone=?, email=?, address=?, tpin=?,
             credit_limit=?, payment_terms_days=?, credit_status=?,
             home_branch_slug=?, updated_at=datetime('now'), synced=0
           WHERE id=?`
        ).run(
          customerRow.name,
          customerRow.type || 'Regular',
          customerRow.phone || null, customerRow.email || null, customerRow.address || null,
          customerRow.tpin || null,
          Number(customerRow.credit_limit || 0),
          parseInt(customerRow.payment_terms_days || 0),
          customerRow.credit_status || 'Active',
          customerRow.home_branch_slug || origin,
          existing.id
        );
      } else {
        bdb.prepare(
          `INSERT INTO customers (name, type, phone, email, address, tpin,
             credit_limit, payment_terms_days, credit_status, opening_balance,
             sync_id, tenant_id, branch_id, device_id, home_branch_slug,
             synced, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,0,datetime('now'),datetime('now'))`
        ).run(
          customerRow.name,
          customerRow.type || 'Regular',
          customerRow.phone || null, customerRow.email || null, customerRow.address || null,
          customerRow.tpin || null,
          Number(customerRow.credit_limit || 0),
          parseInt(customerRow.payment_terms_days || 0),
          customerRow.credit_status || 'Active',
          customerRow.sync_id, realTenantId, null, null,
          customerRow.home_branch_slug || origin
        );
      }
      out.mirrored += 1;
    } catch (_) { out.skipped += 1; }
  }
  return out;
}

// Find a branch's slug from its tenant_id — used when the mirror is kicked
// off from a branch POST (which knows its tenant_id but not its slug).
function slugFromTenantId(tenantId) {
  if (!tenantId) return null;
  try {
    const r = masterDb?.prepare('SELECT slug FROM branches WHERE tenant_id = ? LIMIT 1').get(tenantId);
    if (r?.slug) return String(r.slug).toLowerCase();
  } catch (_) {}
  return null;
}

module.exports = { pushCustomerToPool, branchKindBySlug, slugFromTenantId };
