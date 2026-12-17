// HQ suppliers mirrored to branches of matching kind — so an HQ-added fuel
// supplier (Engen, Puma…) shows up in each fuel station's 1Card ticket and
// delivery dropdowns without the manager re-entering it per branch.
//
// Matching rule, driven by hq.suppliers.supplies:
//   'fuel'  → mirror to every active fuel-kind branch
//   'shop'  → mirror to every active shop-kind branch
//   'both'  → mirror to every active branch
//
// Branch rows keep their own numeric id but share the authoritative sync_id,
// so AP aggregation at HQ (which joins by sync_id / name) still works.
// Each mirror row stamps the receiving branch's own tenant_id and starts
// with outstanding = 0; branch-side AP is computed from local purchases.

const { listTenants, masterDb } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');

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

const SUPPLIES_OK = new Set(['fuel', 'shop', 'both']);

// Returns true only when the HQ supplier has an explicit, matching supplies
// value. A NULL / empty / unknown supplies no longer defaults to 'both' — the
// old default pushed shop-only suppliers into fuel branches when the admin
// had not yet classified the supplier. The admin now has to tick a kind.
function wantsKind(supplies, branchKind) {
  const s = String(supplies || '').toLowerCase();
  if (!SUPPLIES_OK.has(s)) return false;
  if (s === 'both') return true;
  return s === branchKind;
}

function pushSupplierToBranches(supplierRow) {
  const out = { mirrored: 0, skipped: 0 };
  if (!supplierRow || !supplierRow.sync_id) return out;

  const tenants = (listTenants() || []).filter(t => {
    const slug = String(t.slug || '').toLowerCase();
    return slug && slug !== 'local-only' && Number(t.is_active ?? 1) === 1;
  });

  for (const t of tenants) {
    const slug = String(t.slug).toLowerCase();
    const kind = branchKindBySlug(slug);
    if (!kind) { out.skipped += 1; continue; }
    if (!wantsKind(supplierRow.supplies, kind)) { out.skipped += 1; continue; }

    let bdb;
    try { bdb = getTenantDb(slug); } catch (_) { out.skipped += 1; continue; }

    try {
      const realTenantId = realTenantIdFor(slug, bdb);
      const existing = bdb.prepare('SELECT id FROM suppliers WHERE sync_id = ?').get(supplierRow.sync_id);
      if (existing) {
        bdb.prepare(
          `UPDATE suppliers SET name=?, phone=?, email=?, address=?, contact_person=?, tpin=?,
             supplies=?, status=COALESCE(?, status),
             updated_at=datetime('now'), synced=0
           WHERE id=?`
        ).run(
          supplierRow.name,
          supplierRow.phone || null, supplierRow.email || null, supplierRow.address || null,
          supplierRow.contact_person || null, supplierRow.tpin || null,
          String(supplierRow.supplies || 'both').toLowerCase(),
          supplierRow.status || null,
          existing.id
        );
      } else {
        bdb.prepare(
          `INSERT INTO suppliers (name, phone, email, address, contact_person, tpin,
             supplies, status, sync_id, tenant_id, branch_id, device_id,
             outstanding, synced, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,0,datetime('now'),datetime('now'))`
        ).run(
          supplierRow.name,
          supplierRow.phone || null, supplierRow.email || null, supplierRow.address || null,
          supplierRow.contact_person || null, supplierRow.tpin || null,
          String(supplierRow.supplies || 'both').toLowerCase(),
          supplierRow.status || 'Active',
          supplierRow.sync_id, realTenantId, null, null
        );
      }
      out.mirrored += 1;
    } catch (_) { out.skipped += 1; }
  }
  return out;
}

module.exports = { pushSupplierToBranches, branchKindBySlug };
