// Customer shared pool — LIVE read, no mirrors.
//
// A customer exists once, in its home branch's DB. A branch's Customers screen
// shows every customer whose home branch is of the same kind (shop vs fuel),
// computed on each request by walking every same-kind branch's DB. There is
// no mirror row at any sibling branch, so there is nothing to backfill, nothing
// to prune, and nothing to get out of sync.
//
// Transactions (orders, payments) stay at the branch where they happened. A
// customer's pool-wide outstanding is summed across every pool branch's orders
// and customer_payments for that sync_id.
//
// Before 2026-12-17 this file pushed physical mirror rows into every sibling
// branch on create/update, and a backfill endpoint reconciled stragglers. That
// mirror model leaked shop customers into fuel-branch DBs whenever any branch's
// business_settings row was missing or unsaved, and got out of step whenever a
// branch was offline during a push. It was replaced wholesale by the live-pool
// read below.

const { listTenants, masterDb } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { defaultDb: hqDb } = require('../config/database');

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

function slugFromTenantId(tenantId) {
  if (!tenantId) return null;
  try {
    const r = masterDb?.prepare('SELECT slug FROM branches WHERE tenant_id = ? LIMIT 1').get(tenantId);
    if (r?.slug) return String(r.slug).toLowerCase();
  } catch (_) {}
  return null;
}

// All active same-kind branches, as lowercase slugs.
function poolSlugsFor(myKind) {
  return (listTenants() || [])
    .map(t => String(t.slug || '').toLowerCase())
    .filter(s => s && s !== 'local-only')
    .filter(s => branchKindBySlug(s) === myKind);
}

// Returns pool-wide customer rows visible at mySlug. Shape mirrors the legacy
// GET /api/customers row: c.*, total_sold, cash_at_sale, total_paid,
// outstanding, oldest_unpaid_date, outstanding_fra, outstanding_k.
function listPoolCustomers(mySlug, filters = {}) {
  const myKind = branchKindBySlug(mySlug);
  if (!myKind) return [];
  const slugs = poolSlugsFor(myKind);

  // Step 1 — one customer row per sync_id, picked from its home branch.
  // A row whose home_branch_slug points at a branch we can read is treated as
  // native to that branch; a row with a blank or unknown home_branch_slug is
  // treated as native to whichever branch its row is sitting in (legacy data).
  const bySync = new Map(); // sync_id -> { slug, row }
  for (const slug of slugs) {
    let bdb;
    try { bdb = getTenantDb(slug); } catch (_) { continue; }
    let rows;
    try {
      rows = bdb.prepare(`
        SELECT * FROM customers
         WHERE deleted_at IS NULL
      `).all();
    } catch (_) { continue; }
    for (const r of rows) {
      if (!r.sync_id) continue;
      const home = String(r.home_branch_slug || '').toLowerCase();
      const isNative = !home || home === slug;
      if (!isNative) continue; // skip legacy mirror rows outright
      if (!bySync.has(r.sync_id)) bySync.set(r.sync_id, { slug, row: r });
    }
  }

  // Step 2 — pool-wide aggregates: orders + payments across every same-kind
  // branch, keyed by customer_sync_id.
  const agg = new Map(); // sync_id -> { total_sold, cash_at_sale, total_paid, oldest_unpaid, unpaid_fra, unpaid_k, unpaid_usd }
  const ensure = (id) => {
    if (!agg.has(id)) agg.set(id, { total_sold: 0, cash_at_sale: 0, total_paid: 0, oldest_unpaid: null, unpaid_fra: 0, unpaid_k: 0, unpaid_usd: 0 });
    return agg.get(id);
  };

  for (const slug of slugs) {
    let bdb;
    try { bdb = getTenantDb(slug); } catch (_) { continue; }

    try {
      const orders = bdb.prepare(`
        SELECT customer_sync_id,
          SUM(total_amount) AS total_sold,
          SUM(CASE WHEN COALESCE(amount_received,0) > total_amount
                   THEN total_amount ELSE COALESCE(amount_received,0) END) AS cash_at_sale,
          MIN(CASE WHEN total_amount - COALESCE(amount_received,0) > 0.004
                   THEN COALESCE(business_date, DATE(created_at)) ELSE NULL END) AS oldest_unpaid,
          SUM(CASE WHEN total_amount > COALESCE(amount_received,0)
                   THEN (total_amount - COALESCE(amount_received,0)) * COALESCE(selling_rate_used,0) ELSE 0 END) AS unpaid_fra,
          SUM(CASE WHEN total_amount > COALESCE(amount_received,0)
                   THEN (total_amount - COALESCE(amount_received,0)) * COALESCE(selling_rate_k_used,0) ELSE 0 END) AS unpaid_k,
          SUM(CASE WHEN total_amount > COALESCE(amount_received,0)
                   THEN (total_amount - COALESCE(amount_received,0)) ELSE 0 END) AS unpaid_usd
          FROM orders
         WHERE deleted_at IS NULL AND (status IS NULL OR status != 'Reversed')
           AND customer_sync_id IS NOT NULL
         GROUP BY customer_sync_id
      `).all();
      for (const o of orders) {
        if (!bySync.has(o.customer_sync_id)) continue;
        const a = ensure(o.customer_sync_id);
        a.total_sold   += Number(o.total_sold   || 0);
        a.cash_at_sale += Number(o.cash_at_sale || 0);
        a.unpaid_fra   += Number(o.unpaid_fra   || 0);
        a.unpaid_k     += Number(o.unpaid_k     || 0);
        a.unpaid_usd   += Number(o.unpaid_usd   || 0);
        if (o.oldest_unpaid && (!a.oldest_unpaid || o.oldest_unpaid < a.oldest_unpaid)) a.oldest_unpaid = o.oldest_unpaid;
      }
    } catch (_) {}

    try {
      const pays = bdb.prepare(`
        SELECT customer_sync_id, SUM(amount) AS total_paid
          FROM customer_payments
         WHERE deleted_at IS NULL AND customer_sync_id IS NOT NULL
         GROUP BY customer_sync_id
      `).all();
      for (const p of pays) {
        if (!bySync.has(p.customer_sync_id)) continue;
        ensure(p.customer_sync_id).total_paid += Number(p.total_paid || 0);
      }
    } catch (_) {}
  }

  // 2026-12-28 — HQ-collected receipts count toward the pool balance too.
  // A customer can pay at HQ for an order raised at any branch; HQ writes
  // the payment into its own customer_payments table (customer_id NULL,
  // customer_sync_id set). Without this pass the branch Customers screen
  // would still show the customer as owing until the payment was manually
  // re-entered at the branch.
  try {
    const pays = hqDb.prepare(`
      SELECT customer_sync_id, SUM(amount) AS total_paid
        FROM customer_payments
       WHERE deleted_at IS NULL AND customer_sync_id IS NOT NULL
       GROUP BY customer_sync_id
    `).all();
    for (const p of pays) {
      if (!bySync.has(p.customer_sync_id)) continue;
      ensure(p.customer_sync_id).total_paid += Number(p.total_paid || 0);
    }
  } catch (_) {}

  // Step 3 — merge and apply filters.
  const out = [];
  for (const [syncId, { slug: homeSlug, row }] of bySync) {
    const a = agg.get(syncId) || { total_sold: 0, cash_at_sale: 0, total_paid: 0, oldest_unpaid: null, unpaid_fra: 0, unpaid_k: 0, unpaid_usd: 0 };
    const opening = Number(row.opening_balance || 0);
    const outstanding = opening + a.total_sold - a.cash_at_sale - a.total_paid;
    const outPos = Math.max(0, outstanding);
    const ratio = a.unpaid_usd > 0 ? Math.min(1, outPos / a.unpaid_usd) : 0;
    out.push({
      ...row,
      home_branch_slug: homeSlug,
      total_sold: a.total_sold,
      cash_at_sale: a.cash_at_sale,
      total_paid: a.total_paid,
      outstanding,
      oldest_unpaid_date: a.oldest_unpaid,
      outstanding_fra: a.unpaid_fra * ratio,
      outstanding_k:   a.unpaid_k   * ratio,
    });
  }

  let rows = out;
  if (filters.type && filters.type !== 'All Types') rows = rows.filter(r => r.type === filters.type);
  if (filters.search) {
    const s = String(filters.search).toLowerCase();
    rows = rows.filter(r => String(r.name || '').toLowerCase().includes(s) || String(r.phone || '').includes(s));
  }
  rows.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  return rows;
}

// Pool-wide "customer exists" lookup by sync_id. Returns { slug, row } at the
// home branch, or null. Used by statement / insight / delete endpoints that
// receive a sync_id from a branch where the customer is not natively stored.
function findPoolCustomer(mySlug, syncId) {
  if (!syncId) return null;
  const myKind = branchKindBySlug(mySlug);
  if (!myKind) return null;
  for (const slug of poolSlugsFor(myKind)) {
    let bdb;
    try { bdb = getTenantDb(slug); } catch (_) { continue; }
    try {
      const r = bdb.prepare('SELECT * FROM customers WHERE sync_id = ? AND deleted_at IS NULL LIMIT 1').get(syncId);
      if (r) {
        const home = String(r.home_branch_slug || '').toLowerCase();
        if (!home || home === slug) return { slug, row: r };
      }
    } catch (_) {}
  }
  return null;
}

module.exports = {
  branchKindBySlug,
  slugFromTenantId,
  poolSlugsFor,
  listPoolCustomers,
  findPoolCustomer,
};
