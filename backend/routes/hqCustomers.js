// 2026-12-09 — Customers at Head Office: every branch's customers in one
// list, with what each one owes that branch. HQ had no Customers screen at
// all (hidden since the first version); a customer is still kept and edited
// in its own branch's books (View → the branch → Customers), so this list is
// read-only. "Owes" is worked out exactly as on the branch Customers screen:
// opening balance + sales − cash taken at the till − payments.
const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');
const { listTenants, masterDb } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { getJwtSecret } = require('../config/secrets');
const businessTime = require('../config/businessTime');
const { pushCustomerToPool } = require('../services/customerPool');
const { buildPoolStatement } = require('../services/customerStatementPool');

// Same resolver middleware/tenant.js uses — masters.branches wins, then
// per-branch sync_config, then any existing row's tenant_id. Needed so an
// HQ-created customer carries the SAME tenant_id the branch filters by on
// its own Customers screen; otherwise the row sits in the DB unseen.
function resolveRealTenantId(slug, branchDb) {
  try {
    const r = masterDb?.prepare('SELECT tenant_id FROM branches WHERE slug = ? LIMIT 1').get(slug);
    if (r?.tenant_id) return r.tenant_id;
  } catch (_) {}
  try {
    const r = branchDb.prepare("SELECT value FROM sync_config WHERE key = 'tenant_id' OR key = ? ORDER BY (key = 'tenant_id') DESC LIMIT 1").get(`tenant:${slug}`);
    if (r?.value) return r.value;
  } catch (_) {}
  try {
    const r = branchDb.prepare("SELECT tenant_id FROM products WHERE tenant_id IS NOT NULL AND tenant_id != '' LIMIT 1").get();
    if (r?.tenant_id) return r.tenant_id;
  } catch (_) {}
  return null;
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function hqAuth(req, res, next) {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Access denied' });
    req.user = jwt.verify(token, getJwtSecret());
    next();
  } catch (_) {
    res.status(401).json({ error: 'Invalid token' });
  }
}
function about(t, bdb) {
  let name = t.business_name || t.slug, kind = 'fuel';
  try {
    const b = bdb.prepare('SELECT business_name, business_type FROM business_settings ORDER BY id ASC LIMIT 1').get();
    if (b?.business_name) name = b.business_name;
    if (String(b?.business_type || '').toLowerCase() === 'grocery') kind = 'shop';
  } catch (_) { /* older book */ }
  return { name, kind };
}

const CUSTOMERS = `
  SELECT c.id, c.sync_id, c.name, c.type, c.phone, c.email, c.credit_limit, c.payment_terms_days, c.credit_status,
         COALESCE(c.opening_balance, 0) + COALESCE(o.total_sold, 0) - COALESCE(o.cash_at_sale, 0) - COALESCE(p.total_paid, 0) AS outstanding,
         COALESCE(o.total_sold, 0) AS total_sold, COALESCE(p.total_paid, 0) AS total_paid, u.oldest AS oldest_unpaid_date
    FROM customers c
    LEFT JOIN (SELECT customer_sync_id, SUM(total_amount) AS total_sold,
                      SUM(CASE WHEN COALESCE(amount_received, 0) > total_amount THEN total_amount ELSE COALESCE(amount_received, 0) END) AS cash_at_sale
                 FROM orders WHERE deleted_at IS NULL AND (status IS NULL OR status != 'Reversed') AND customer_sync_id IS NOT NULL
                GROUP BY customer_sync_id) o ON o.customer_sync_id = c.sync_id
    LEFT JOIN (SELECT customer_sync_id, SUM(amount) AS total_paid FROM customer_payments
                WHERE deleted_at IS NULL AND customer_sync_id IS NOT NULL GROUP BY customer_sync_id) p ON p.customer_sync_id = c.sync_id
    LEFT JOIN (SELECT customer_sync_id, MIN(COALESCE(business_date, DATE(created_at))) AS oldest FROM orders
                WHERE deleted_at IS NULL AND (status IS NULL OR status != 'Reversed') AND customer_sync_id IS NOT NULL
                  AND total_amount - COALESCE(amount_received, 0) > 0.004
                GROUP BY customer_sync_id) u ON u.customer_sync_id = c.sync_id
   WHERE c.deleted_at IS NULL
   ORDER BY c.name COLLATE NOCASE`;

// GET /api/hq/customers — one row per unique customer (deduped by sync_id).
// After Phase 2 shared-pool mirrors, the same customer exists in every branch
// of its kind; HQ should still read as "one customer, one line" with the
// home branch shown and outstanding aggregated across the pool.
router.get('/', hqAuth, (req, res) => {
  try {
    const today = businessTime.businessDate();
    const bySync = new Map();   // sync_id -> aggregated customer row
    const branches = [];
    const tenantMeta = new Map(); // slug -> { name, kind }

    for (const t of listTenants()) {
      if (Number(t.is_active ?? 1) === 0) continue;
      let bdb;
      try { bdb = getTenantDb(t.slug); } catch (_) { continue; }
      const b = about(t, bdb);
      tenantMeta.set(t.slug, b);
      let list = [];
      try { list = bdb.prepare(CUSTOMERS).all(); } catch (_) { list = []; }
      let owed = 0;
      for (const c of list) {
        const outstanding = r2(c.outstanding);
        const terms = Number(c.payment_terms_days) || 0;
        const days = c.oldest_unpaid_date ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${c.oldest_unpaid_date}T00:00:00Z`)) / 86400000) : 0;
        const limit = Number(c.credit_limit) || 0;
        const homeSlug = String(c.home_branch_slug || t.slug).toLowerCase();

        if (!bySync.has(c.sync_id)) {
          bySync.set(c.sync_id, {
            sync_id: c.sync_id, name: c.name, type: c.type, phone: c.phone, email: c.email,
            credit_limit: limit, payment_terms_days: terms, credit_status: c.credit_status || 'Active',
            // branch_* fields point at the HOME branch so AR landing rows still open the home book.
            branch_slug: homeSlug,
            branch_name: (tenantMeta.get(homeSlug) || b).name,
            branch_kind: (tenantMeta.get(homeSlug) || b).kind,
            id: c.id,           // local id at the home branch (filled below if different)
            total_sold: 0, total_paid: 0, outstanding: 0,
            oldest_unpaid_date: null,
            pool_branches: [],
          });
        }
        const agg = bySync.get(c.sync_id);
        if (homeSlug === t.slug) { agg.id = c.id; }
        agg.total_sold  = r2(agg.total_sold  + r2(c.total_sold));
        agg.total_paid  = r2(agg.total_paid  + r2(c.total_paid));
        agg.outstanding = r2(agg.outstanding + outstanding);
        if (c.oldest_unpaid_date && (!agg.oldest_unpaid_date || c.oldest_unpaid_date < agg.oldest_unpaid_date)) {
          agg.oldest_unpaid_date = c.oldest_unpaid_date;
        }
        if (!agg.pool_branches.some(p => p.slug === t.slug)) {
          agg.pool_branches.push({ slug: t.slug, name: b.name, outstanding });
        }

        if (outstanding > 0) owed += outstanding;
      }
      branches.push({ slug: t.slug, name: b.name, kind: b.kind, customers: list.length, owed: r2(owed) });
    }

    const rows = [];
    for (const agg of bySync.values()) {
      const terms = Number(agg.payment_terms_days) || 0;
      const days = agg.oldest_unpaid_date ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${agg.oldest_unpaid_date}T00:00:00Z`)) / 86400000) : 0;
      const limit = Number(agg.credit_limit) || 0;
      rows.push({
        ...agg,
        overdue: agg.outstanding > 0.004 && terms > 0 && days > terms,
        over_limit: limit > 0 && agg.outstanding > limit + 0.004,
      });
    }

    res.json({
      customers: rows,
      branches,
      totals: {
        customers: rows.length,
        owed: r2(rows.reduce((s, c) => s + Math.max(0, c.outstanding), 0)),
        overdue: rows.filter((c) => c.overdue).length,
        over_limit: rows.filter((c) => c.over_limit).length,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/hq/customers — create a customer in a specific branch's book.
// Body: { name, phone?, email?, address?, tpin?, credit_limit?, payment_terms_days?,
//         credit_status?, type?, home_branch_slug }
// The customer is written into the picked branch's tenant DB with
// home_branch_slug stamped (equal to the branch slug). This is the ONLY way
// HQ can create a customer; HQ itself never owns customers.
router.post('/', hqAuth, (req, res) => {
  try {
    const {
      name, type, phone, email, address, tpin,
      credit_limit, payment_terms_days, credit_status,
      opening_balance,
      home_branch_slug,
    } = req.body || {};
    const slug = String(home_branch_slug || '').toLowerCase().trim();
    if (!slug) return res.status(400).json({ error: 'home_branch_slug required' });
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'name required' });

    const t = listTenants().find(x => String(x.slug || '').toLowerCase() === slug);
    if (!t || Number(t.is_active ?? 1) === 0) return res.status(404).json({ error: 'Branch not found or inactive' });
    if (slug === 'local-only') return res.status(400).json({ error: 'HQ cannot own customers' });

    let bdb;
    try { bdb = getTenantDb(slug); } catch (_) { return res.status(404).json({ error: 'Branch not reachable' }); }

    // The branch filters its own customers by tenant_id = JWT tenantId. That
    // JWT value is NOT the URL slug — it is the real tenant_id stored in
    // master.branches (or sync_config on older books). Using the slug here
    // would write a row the branch cannot see. v1.13.235c.
    const realTenantId = resolveRealTenantId(slug, bdb) || slug;

    const info = bdb.prepare(
      `INSERT INTO customers (name, type, phone, email, address, tpin,
         credit_limit, payment_terms_days, credit_status, opening_balance,
         sync_id, tenant_id, branch_id, device_id, home_branch_slug,
         synced, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))`
    ).run(
      String(name).trim(),
      type || 'Regular',
      phone || null, email || null, address || null,
      (tpin || '').trim() || null,
      parseFloat(credit_limit || 0),
      parseInt(payment_terms_days || 0),
      credit_status || 'Active',
      parseFloat(opening_balance || 0),
      randomUUID(), realTenantId, null, null, slug
    );
    const row = bdb.prepare('SELECT * FROM customers WHERE id = ?').get(info.lastInsertRowid);
    const b = about(t, bdb);
    // Phase 2 — mirror to every other branch of the same kind so the customer
    // is visible at any shop (or any fuel station) they walk into. Mirrors
    // carry opening_balance = 0; transactions remain per-branch.
    let pool = { mirrored: 0, skipped: 0 };
    try { pool = pushCustomerToPool(row, slug); } catch (_) {}
    res.status(201).json({
      ...row,
      branch_slug: slug, branch_name: b.name, branch_kind: b.kind,
      pool_mirrored: pool.mirrored, pool_skipped: pool.skipped,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/hq/customers/pool/backfill — one-shot sweep that mirrors every
// existing customer to the other branches of its kind. Safe to re-run; the
// UPSERT inside pushCustomerToPool makes repeats idempotent. Phase 2 only
// handles new/edited customers automatically; this catches legacy rows.
router.post('/pool/backfill', hqAuth, (req, res) => {
  try {
    const { branchKindBySlug } = require('../services/customerPool');
    const tenants = (listTenants() || []).filter(t => Number(t.is_active ?? 1) === 1 && String(t.slug || '').toLowerCase() !== 'local-only');
    let seen = 0, mirrored = 0, skipped = 0, pruned = 0;
    // Pass 1 — ensure every customer appears in every other branch of its
    // kind. Pass 2 — remove mirrors sitting in branches of the WRONG kind
    // (clean-up for the earlier default-to-fuel bug). Native rows at the
    // customer's own home branch are always kept.
    for (const t of tenants) {
      const slug = String(t.slug).toLowerCase();
      let bdb;
      try { bdb = getTenantDb(slug); } catch (_) { continue; }
      const rows = bdb.prepare('SELECT * FROM customers WHERE deleted_at IS NULL').all();
      for (const row of rows) {
        seen += 1;
        const originSlug = row.home_branch_slug || slug;
        const r = pushCustomerToPool(row, originSlug);
        mirrored += r.mirrored; skipped += r.skipped;
      }
    }
    for (const t of tenants) {
      const slug = String(t.slug).toLowerCase();
      const myKind = branchKindBySlug(slug);
      if (!myKind) continue;
      let bdb;
      try { bdb = getTenantDb(slug); } catch (_) { continue; }
      const rows = bdb.prepare("SELECT id, home_branch_slug FROM customers WHERE deleted_at IS NULL AND home_branch_slug IS NOT NULL AND home_branch_slug != ''").all();
      for (const row of rows) {
        const homeSlug = String(row.home_branch_slug).toLowerCase();
        if (homeSlug === slug) continue; // native row, keep
        const homeKind = branchKindBySlug(homeSlug);
        if (!homeKind) continue; // cannot verify — do not delete
        if (homeKind !== myKind) {
          bdb.prepare('DELETE FROM customers WHERE id = ?').run(row.id);
          pruned += 1;
        }
      }
    }
    res.json({ seen, mirrored, skipped, pruned });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/hq/customers/:syncId/pool-statement — pool-wide statement for HQ.
router.get('/:syncId/pool-statement', hqAuth, (req, res) => {
  try {
    const data = buildPoolStatement(String(req.params.syncId || ''));
    if (!data) return res.status(404).json({ error: 'Customer not found' });
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/hq/customers/:syncId/statement?branch=<slug>
// Opens the chosen branch's own customer-statement logic (orders + payments +
// opening) and tags every row with the branch name, so the HQ modal can show
// "Served at" per line. For now customers belong to one branch; when shared
// customers land, this will loop every branch and merge.
router.get('/:syncId/statement', hqAuth, (req, res) => {
  try {
    const syncId = String(req.params.syncId || '');
    const branchSlug = String(req.query.branch || '').toLowerCase();
    if (!syncId || !branchSlug) return res.status(400).json({ error: 'syncId and branch required' });
    let bdb;
    try { bdb = getTenantDb(branchSlug); } catch (_) { return res.status(404).json({ error: 'Branch not reachable.' }); }
    const t = listTenants().find(x => x.slug === branchSlug);
    const b = t ? about(t, bdb) : { name: branchSlug, kind: 'fuel' };

    const customer = bdb.prepare('SELECT * FROM customers WHERE sync_id = ? AND deleted_at IS NULL').get(syncId);
    if (!customer) return res.status(404).json({ error: 'Customer not found in that branch.' });

    const orders = bdb.prepare(`
      SELECT id, order_number,
             total_amount AS amount,
             total_amount, COALESCE(amount_received, 0) AS cash_at_sale,
             COALESCE(cash_received, 0)  AS cash_received,
             COALESCE(momo_received, 0)  AS momo_received,
             COALESCE(bank_received, 0)  AS bank_received,
             created_at AS date, 'order' AS type
        FROM orders
       WHERE deleted_at IS NULL AND (status IS NULL OR status != 'Reversed')
         AND customer_sync_id = ?
    `).all(customer.sync_id);

    const openingRows = (parseFloat(customer.opening_balance) || 0) !== 0 ? [{
      id: 0, order_number: null,
      amount: parseFloat(customer.opening_balance) || 0,
      total_amount: parseFloat(customer.opening_balance) || 0,
      cash_at_sale: 0, cash_received: 0, momo_received: 0, bank_received: 0,
      date: '1970-01-01 00:00:00', type: 'opening',
    }] : [];

    const arPayments = bdb.prepare(`
      SELECT cp.id, NULL AS order_number, -cp.amount AS amount, cp.payment_date AS date, 'payment' AS type,
             cp.payment_method, cp.reference, cp.notes, 'manual' AS source,
             (SELECT cr.receipt_number FROM cash_receipts cr
               WHERE cr.sync_id = cp.cash_receipt_sync_id AND cr.deleted_at IS NULL LIMIT 1) AS receipt_number
        FROM customer_payments cp
       WHERE cp.deleted_at IS NULL AND cp.customer_sync_id = ?
    `).all(customer.sync_id);

    const posPayments = orders
      .filter(o => parseFloat(o.cash_at_sale) > 0.001)
      .map(o => {
        const methods = ['cash_received', 'momo_received', 'bank_received'].filter(k => parseFloat(o[k]) > 0);
        const method = methods.length > 1 ? 'Mixed'
          : methods[0] === 'cash_received' ? 'Cash'
          : methods[0] === 'momo_received' ? 'Mobile Money'
          : methods[0] === 'bank_received' ? 'Bank Transfer'
          : 'Cash';
        const cappedAmount = Math.min(parseFloat(o.cash_at_sale), parseFloat(o.total_amount));
        return {
          id: -o.id, order_id: o.id, order_number: null,
          amount: -cappedAmount, date: (o.date || '').slice(0, 10), type: 'payment',
          payment_method: method, reference: o.order_number, notes: 'Paid at sale',
          cash_amount: parseFloat(o.cash_received || 0),
          bank_amount: parseFloat(o.bank_received || 0),
          momo_amount: parseFloat(o.momo_received || 0),
          source: 'pos',
        };
      });

    const ordersClean = orders.map(({ cash_received, momo_received, bank_received, ...rest }) => rest); // eslint-disable-line no-unused-vars
    const combined = [...openingRows, ...ordersClean, ...arPayments, ...posPayments]
      .map(r => ({ ...r, served_at_slug: branchSlug, served_at_name: b.name }))
      .sort((a, b2) => (a.date < b2.date ? -1 : a.date > b2.date ? 1 : 0));

    let running = 0;
    combined.forEach(row => { running += parseFloat(row.amount); row.running_balance = running; });

    res.json({ customer: { ...customer, branch_slug: branchSlug, branch_name: b.name }, entries: combined, outstanding: running });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
