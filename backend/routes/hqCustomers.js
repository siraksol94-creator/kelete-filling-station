// 2026-12-09 — Customers at Head Office: every branch's customers in one
// list, with what each one owes that branch. HQ had no Customers screen at
// all (hidden since the first version); a customer is still kept and edited
// in its own branch's books (View → the branch → Customers), so this list is
// read-only. "Owes" is worked out exactly as on the branch Customers screen:
// opening balance + sales − cash taken at the till − payments.
const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { getJwtSecret } = require('../config/secrets');
const businessTime = require('../config/businessTime');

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

// GET /api/hq/customers — every active branch's customers.
router.get('/', hqAuth, (req, res) => {
  try {
    const today = businessTime.businessDate();
    const rows = [];
    const branches = [];
    for (const t of listTenants()) {
      if (Number(t.is_active ?? 1) === 0) continue;
      let bdb;
      try { bdb = getTenantDb(t.slug); } catch (_) { continue; }
      const b = about(t, bdb);
      let list = [];
      try { list = bdb.prepare(CUSTOMERS).all(); } catch (_) { list = []; }
      let owed = 0;
      for (const c of list) {
        const outstanding = r2(c.outstanding);
        const terms = Number(c.payment_terms_days) || 0;
        const days = c.oldest_unpaid_date ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${c.oldest_unpaid_date}T00:00:00Z`)) / 86400000) : 0;
        const limit = Number(c.credit_limit) || 0;
        rows.push({
          branch_slug: t.slug, branch_name: b.name, branch_kind: b.kind,
          id: c.id, sync_id: c.sync_id, name: c.name, type: c.type, phone: c.phone, email: c.email,
          credit_limit: limit, payment_terms_days: terms, credit_status: c.credit_status || 'Active',
          total_sold: r2(c.total_sold), total_paid: r2(c.total_paid), outstanding,
          oldest_unpaid_date: c.oldest_unpaid_date || null,
          overdue: outstanding > 0.004 && terms > 0 && days > terms,
          over_limit: limit > 0 && outstanding > limit + 0.004,
        });
        if (outstanding > 0) owed += outstanding;
      }
      branches.push({ slug: t.slug, name: b.name, kind: b.kind, customers: list.length, owed: r2(owed) });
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

module.exports = router;
