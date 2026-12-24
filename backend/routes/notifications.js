/**
 * notifications.js — sidebar badge counts for the currently-selected
 * branch. One round-trip returns:
 *   - cashier_pending      (orders status='PENDING_PAYMENT' in that branch)
 *   - dispatch_pending     (orders status='PAID' in that branch)
 *   - incoming_stock       (hq_purchase_items pending for that branch
 *                           — lives in master.db, joined on destination_slug)
 *   - incoming_transfers   (stock_transfers PENDING with to_slug=this branch
 *                           — also in master.db, for the inter-branch flow)
 *
 * Designed to be cheap + polled every 30s from the sidebar. Each count is
 * a single COUNT(*) with an index already in place. Errors per source are
 * swallowed individually so one broken branch can't blank the others.
 */
const express = require('express');
const router  = express.Router();
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../config/secrets');
const { masterDb, isRegistered, listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');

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

function safeCount(fn) { try { return fn() || 0; } catch { return 0; } }

// 2026-12-19 — fuel lines on a HQ PO are committed at the branch through
// /api/fuel-deliveries/receive (tank_movements + supplier AP via the
// fuel_deliveries row itself). HQ never generates a GRN for them, so they
// must not count in any HQ "waiting for GRN" badge, popup or list.
// Detection, per destination branch:
//   (a) product_sync_id matches a branch product whose category has
//       is_fuel = 1, OR
//   (b) product_name matches an active fuel_grades.name on that branch
//       (case-insensitive, trimmed) — the fallback catches PO lines that
//       reached the branch before their product mirror did.
function branchFuelDetector(slug) {
  let fuelSyncIds = new Set();
  let fuelNames = new Set();
  try {
    const tdb = getTenantDb(slug);
    if (!tdb) return () => false;
    try {
      const rows = tdb.prepare(`
        SELECT p.sync_id FROM products p
          JOIN categories c ON c.id = p.category_id
         WHERE c.is_fuel = 1 AND p.sync_id IS NOT NULL
      `).all();
      fuelSyncIds = new Set(rows.map(r => r.sync_id));
    } catch (_) { /* no is_fuel column */ }
    try {
      const grades = tdb.prepare("SELECT name FROM fuel_grades WHERE COALESCE(status, 'Active') = 'Active'").all();
      fuelNames = new Set(grades.map(g => String(g.name || '').trim().toLowerCase()));
    } catch (_) { /* no fuel_grades table */ }
  } catch (_) { return () => false; }
  return (line) => {
    if (line.product_sync_id && fuelSyncIds.has(line.product_sync_id)) return true;
    const nm = String(line.product_name || '').trim().toLowerCase();
    return !!(nm && fuelNames.has(nm));
  };
}


router.get('/badges', hqAuth, (req, res) => {
  try {
    const slug = String(req.query.slug || '').toLowerCase();

    // HQ-scope counts (returned regardless of slug so HQ sidebar badges
    // are always live whether or not a branch is currently picked).
    const hqPendingGrn = safeCount(() => masterDb.prepare(
      `SELECT COUNT(*) AS n FROM hq_purchase_items WHERE status = 'GRN_SUBMITTED'`
    ).get()?.n);
    // Damages live per-branch — sum PENDING rows across every registered
    // tenant. Cheap (1 COUNT per branch, 3 branches today).
    let hqPendingDamages = 0;
    try {
      for (const t of listTenants()) {
        try {
          const db = getTenantDb(t.slug);
          hqPendingDamages += safeCount(() => db.prepare(
            `SELECT COUNT(*) AS n FROM sales_returns WHERE deleted_at IS NULL AND status = 'PENDING'`
          ).get()?.n);
        } catch (_) { /* skip broken branch */ }
      }
    } catch (_) { /* listTenants failure → 0 */ }
    // 2026-12-24 — unresolved inter-branch transfer variances. Purchase-side
    // variances aren't counted here because they have no resolved-tracking,
    // so the number would never go down.
    const hqPendingVariances = safeCount(() => masterDb.prepare(
      `SELECT COUNT(*) AS n FROM transfer_variances WHERE resolved_at IS NULL`
    ).get()?.n);

    if (!slug || !isRegistered(slug)) {
      return res.json({
        cashier_pending: 0, dispatch_pending: 0,
        incoming_stock: 0, incoming_transfers: 0,
        hq_pending_grn:       hqPendingGrn,
        hq_pending_damages:   hqPendingDamages,
        hq_pending_variances: hqPendingVariances,
      });
    }

    const db = getTenantDb(slug);
    const cashier  = safeCount(() => db.prepare(
      `SELECT COUNT(*) AS n FROM orders WHERE deleted_at IS NULL AND status = 'PENDING_PAYMENT'`
    ).get()?.n);
    const dispatch = safeCount(() => db.prepare(
      `SELECT COUNT(*) AS n FROM orders WHERE deleted_at IS NULL AND status = 'PAID'`
    ).get()?.n);

    // Branch's "Incoming Stock" badge counts only the AWAITING_GRN rows
    // (action items for the branch). GRN_SUBMITTED lines are read-only
    // for the branch until HQ confirms / rejects.
    // 2026-12-19 — fuel lines are received on the Fuel Deliveries page
    // (dip reading), so they must not inflate the Incoming Stock badge.
    // 2026-12-24 — but they DO count against a separate "Fuel Deliveries"
    // badge, so the branch sees a notification when an HQ PO drops a fuel
    // line to receive.
    let incomingStock = 0;
    let fuelDeliveriesPending = 0;
    try {
      const rows = masterDb.prepare(
        `SELECT product_sync_id, product_name FROM hq_purchase_items
          WHERE destination_slug = ? AND status = 'AWAITING_GRN'`
      ).all(slug);
      const isFuel = branchFuelDetector(slug);
      for (const r of rows) {
        if (isFuel(r)) fuelDeliveriesPending += 1;
        else incomingStock += 1;
      }
    } catch (_) { incomingStock = 0; fuelDeliveriesPending = 0; }

    const incomingTransfers = safeCount(() => masterDb.prepare(
      `SELECT COUNT(*) AS n FROM stock_transfers WHERE to_slug = ? AND status = 'PENDING'`
    ).get(slug)?.n);

    res.json({
      cashier_pending:          cashier,
      dispatch_pending:         dispatch,
      incoming_stock:           incomingStock,
      incoming_transfers:       incomingTransfers,
      fuel_deliveries_pending:  fuelDeliveriesPending,
      hq_pending_grn:           hqPendingGrn,
      hq_pending_damages:       hqPendingDamages,
      hq_pending_variances:     hqPendingVariances,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2026-09-15 — what is waiting for this depot to receive, with enough detail
// for the on-screen notice: HQ deliveries (one row per purchase, lines still
// AWAITING_GRN) and inter-branch transfers still PENDING. Polled every 10s.
router.get('/incoming', hqAuth, (req, res) => {
  try {
    const slug = String(req.query.slug || '').toLowerCase();

    // 2026-09-19 — HQ's own version of the same notice. A depot confirming a
    // delivery puts it in HQ's Generate GRN queue, and until someone there
    // generates it there is no GRN and no payable: the supplier's invoice is
    // sitting in a drawer with nothing in the system to match it to. HQ had
    // neither a notice nor a working badge for that (the badge was asked for
    // with an empty slug and skipped), so it was only ever found by chance.
    //
    // One row per purchase, like the depot's — a delivery, not a line.
    if (String(req.query.scope || '').toLowerCase() === 'hq') {
      let grns = [];
      try {
        grns = masterDb.prepare(`
          SELECT p.id, p.purchase_number, p.supplier_name, p.date,
                 i.destination_slug AS slug, COUNT(i.id) AS lines,
                 MAX(i.received_at) AS confirmed_at
            FROM hq_purchase_items i
            JOIN hq_purchases p ON p.id = i.purchase_id
           WHERE i.status = 'GRN_SUBMITTED'
           GROUP BY p.id, i.destination_slug
           ORDER BY confirmed_at DESC, p.id DESC`).all();
      } catch (_) { grns = []; }
      const nameOf = (s) => {
        try { return listTenants().find(t => t.slug === s)?.business_name || s; }
        catch (_) { return s; }
      };
      // 2026-12-24 — damages and variances surface as HQ-scope notices too.
      // Damages: per-tenant PENDING sales_returns. Variances: unresolved
      // transfer_variances, grouped by transfer so the popup shows one row
      // per incident.
      let damages = [];
      try {
        for (const t of listTenants()) {
          try {
            const tdb = getTenantDb(t.slug);
            if (!tdb) continue;
            const rows = tdb.prepare(`
              SELECT id, return_number, reason, created_at, total_amount
                FROM sales_returns
               WHERE deleted_at IS NULL AND status = 'PENDING'
               ORDER BY created_at DESC, id DESC`).all();
            for (const r of rows) damages.push({ ...r, slug: t.slug, branch_name: t.business_name || t.slug });
          } catch (_) { /* skip broken branch */ }
        }
      } catch (_) { damages = []; }
      let variances = [];
      try {
        variances = masterDb.prepare(`
          SELECT transfer_sync_id, transfer_number, from_slug, to_slug,
                 COUNT(*) AS lines, MAX(created_at) AS created_at
            FROM transfer_variances
           WHERE resolved_at IS NULL
           GROUP BY transfer_sync_id
           ORDER BY created_at DESC`).all();
        variances = variances.map(v => ({ ...v, from_name: nameOf(v.from_slug), to_name: nameOf(v.to_slug) }));
      } catch (_) { variances = []; }
      return res.json({
        stock: [], transfers: [],
        grns: grns.map(g => ({ ...g, branch_name: nameOf(g.slug) })),
        damages, variances,
      });
    }

    if (!slug || !isRegistered(slug)) return res.json({ stock: [], transfers: [] });
    // 2026-12-19 — fuel lines on an HQ PO are received through the Fuel
    // Deliveries page (dip reading), NOT the Confirm GRN flow. They must NOT
    // trigger the "Incoming stock from HQ" popup nor count on the sidebar
    // badge. Fuel = product_sync_id in an is_fuel category on this branch OR
    // product_name matches an active fuel_grades.name (case-insensitive).
    let fuelSyncIds = new Set();
    let fuelNames = new Set();
    try {
      const tdb = getTenantDb(slug);
      if (tdb) {
        try {
          const rows = tdb.prepare(`
            SELECT p.sync_id FROM products p
              JOIN categories c ON c.id = p.category_id
             WHERE c.is_fuel = 1 AND p.sync_id IS NOT NULL
          `).all();
          fuelSyncIds = new Set(rows.map(r => r.sync_id));
        } catch (_) { /* branch may lack is_fuel column — fall back to names */ }
        try {
          const grades = tdb.prepare("SELECT name FROM fuel_grades WHERE COALESCE(status, 'Active') = 'Active'").all();
          fuelNames = new Set(grades.map(g => String(g.name || '').trim().toLowerCase()));
        } catch (_) { /* no fuel_grades table on this branch */ }
      }
    } catch (_) { /* tenant DB unavailable — fall through, no fuel filter */ }

    let stock = [];
    let fuel = [];
    try {
      // Pull lines, not purchase groups, so we can drop fuel rows and only
      // then count what remains per purchase. A fuel-only PO vanishes from
      // the popup entirely; a mixed PO shows only its non-fuel line count.
      // 2026-12-24 — fuel lines get their OWN group list so the branch
      // sees a separate "Fuel delivery pending" notification pointing at
      // the Fuel Deliveries page.
      const lines = masterDb.prepare(`
        SELECT i.id, i.product_sync_id, i.product_name,
               p.id AS p_id, p.purchase_number, p.supplier_name, p.date
          FROM hq_purchase_items i
          JOIN hq_purchases p ON p.id = i.purchase_id
         WHERE i.destination_slug = ? AND i.status = 'AWAITING_GRN'
         ORDER BY p.date DESC, p.id DESC`).all(slug);
      const byPo = new Map();
      const byPoFuel = new Map();
      for (const row of lines) {
        const nm = String(row.product_name || '').trim().toLowerCase();
        const isFuel = (row.product_sync_id && fuelSyncIds.has(row.product_sync_id))
                    || (nm && fuelNames.has(nm));
        const bucket = isFuel ? byPoFuel : byPo;
        if (!bucket.has(row.p_id)) {
          bucket.set(row.p_id, { id: row.p_id, purchase_number: row.purchase_number, supplier_name: row.supplier_name, date: row.date, lines: 0 });
        }
        bucket.get(row.p_id).lines += 1;
      }
      stock = Array.from(byPo.values());
      fuel  = Array.from(byPoFuel.values());
    } catch (_) { stock = []; fuel = []; }
    let transfers = [];
    try {
      transfers = masterDb.prepare(`
        SELECT id, transfer_number, from_slug, from_name, total_items, created_at
          FROM stock_transfers
         WHERE to_slug = ? AND status = 'PENDING'
         ORDER BY created_at DESC, id DESC`).all(slug);
    } catch (_) { transfers = []; }
    res.json({ stock, transfers, fuel });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── Push registration ───────────────────────────────────────────────────────
//
// 2026-09-18. The phone says where to reach it. Called on every login in the
// APK, not once at install: Firebase reissues a token whenever it feels like
// it, and a stale one silently delivers nothing. So this is an upsert.
//
// The token is written to the book the user belongs to, which is the one this
// request is already on — a depot's users live in that depot's database, HQ's
// in HQ's own. See services/push.js.
router.post('/push-token', hqAuth, (req, res) => {
  try {
    const pushSvc = require('../services/push');
    const token = String(req.body?.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Token is required.' });
    const slug = String(req.headers['x-tenant'] || req.hostname || '').toLowerCase().split('.')[0];
    pushSvc.saveToken(null, {
      token,
      userId: req.user?.id,
      slug,
      platform: String(req.body?.platform || 'android'),
    });
    res.json({ ok: true, pushEnabled: pushSvc.isOn() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Logging out on a shared till must stop that phone getting the next
// cashier's alerts.
router.delete('/push-token', hqAuth, (req, res) => {
  try {
    const pushSvc = require('../services/push');
    pushSvc.removeToken(null, String(req.body?.token || req.query?.token || ''));
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
