const router = require('express').Router();
const db = require('../config/database');
const { auth, readOnlyGuard } = require('../middleware/auth');

// Supplier ledger — what each supplier is owed (services/supplierLedger.js):
// GRNs and fuel deliveries (bought), supplier payments incl. 1Card offsets
// (paid) and credit notes. Optional from/to give a period view.
const { ledgerRows, ledgerTotals } = require('../services/supplierLedger');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');

const HQ_TENANT_ID = 'local-only';

router.get('/', auth, readOnlyGuard, (req, res) => {
  try {
    const { from, to } = req.query;
    res.json(ledgerRows(db, req.user.tenantId, { from, to }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Stats from the same rows, so the cards always add up to the table.
router.get('/stats', auth, readOnlyGuard, (req, res) => {
  try {
    const { from, to } = req.query;
    res.json(ledgerTotals(ledgerRows(db, req.user.tenantId, { from, to })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Supplier breakdown — GRNs + AP payments
router.get('/breakdown/:supplierId', auth, readOnlyGuard, (req, res) => {
  try {
    const supplierId = parseInt(req.params.supplierId);
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(supplierId, req.user.tenantId);
    if (!supplier) return res.status(404).json({ error: 'Supplier not found' });

    // total_amount is final_payable; cn_amount is what was taken off it, so
    // the statement can print the invoice total and deduct the credit notes
    // itself, exactly as the supplier's own statement does.
    const grns = db.prepare(`
      SELECT g.id, g.grn_number, g.date, g.total_amount, g.notes,
             g.supplier_invoice_number,
             COALESCE((SELECT SUM(c.amount) FROM supplier_credit_notes c
                        WHERE c.grn_sync_id = g.sync_id AND c.deleted_at IS NULL
                          AND (c.raised_by_branch IS NULL OR c.branch_confirmed_at IS NOT NULL)), 0) AS cn_amount
      FROM grn g WHERE g.supplier_sync_id = ? AND g.deleted_at IS NULL AND g.tenant_id = ?
      ORDER BY g.date ASC
    `).all(supplier.sync_id, req.user.tenantId);

    const payments = db.prepare(`
      SELECT id, payment_number, date, amount, description, paid_from
      FROM ap_payments WHERE supplier_id = ? AND deleted_at IS NULL AND tenant_id = ? ORDER BY date ASC
    `).all(supplierId, req.user.tenantId);

    // Every credit note, attached to a GRN or not. The Purchases list above
    // is gross, so each one is deducted here exactly once.
    const credits = db.prepare(`
      SELECT id, credit_note_number, date, amount, reason, reference, notes, grn_sync_id
      FROM supplier_credit_notes
      WHERE supplier_sync_id = ? AND deleted_at IS NULL AND tenant_id = ?
        AND (raised_by_branch IS NULL OR branch_confirmed_at IS NOT NULL)
      ORDER BY date ASC
    `).all(supplier.sync_id, req.user.tenantId);

    // 2026-11-28 — fuel deliveries are purchases from their supplier too.
    let deliveries = [];
    try {
      deliveries = db.prepare(`
        SELECT d.id, d.delivery_number, d.delivery_date AS date, d.litres_delivered, d.cost_per_litre,
               d.total_cost, d.invoice_number, g.name AS grade_name, t.code AS tank_code
          FROM fuel_deliveries d
          LEFT JOIN fuel_grades g ON g.id = d.fuel_grade_id
          LEFT JOIN tanks t ON t.id = d.tank_id
         WHERE d.supplier_id = ? AND COALESCE(d.status, 'Received') NOT IN ('Cancelled', 'Void')
         ORDER BY d.delivery_date ASC, d.id ASC
      `).all(supplierId);
    } catch (_) { /* no fuel tables on this database */ }

    // 2026-12-17 — when HQ opens a supplier statement, also surface every
    // 1Card ticket drawn against this supplier at any station, and the
    // auto-posted 1Card ap_payments that cleared them. Without this HQ's
    // statement showed only its own GRNs + PVs and missed the branch
    // activity entirely — the user would see "No activity" even though
    // the per-station statement had rows.
    const onecardTickets = [];
    const branchPayments = [];
    if (req.user.tenantId === HQ_TENANT_ID) {
      try {
        for (const t of listTenants()) {
          if (Number(t.is_active ?? 1) === 0) continue;
          let bdb;
          try { bdb = getTenantDb(t.slug); } catch (_) { continue; }
          // Match the branch's own supplier row by sync_id (preferred) or
          // by name (older rows that were never sync-linked).
          let branchSup = null;
          try {
            branchSup = bdb.prepare('SELECT id, sync_id, name FROM suppliers WHERE sync_id = ? AND deleted_at IS NULL').get(supplier.sync_id);
            if (!branchSup) {
              branchSup = bdb.prepare('SELECT id, sync_id, name FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND deleted_at IS NULL LIMIT 1').get(supplier.name || '');
            }
          } catch (_) { /* older branch book */ }
          if (!branchSup) continue;
          // 1Card tickets: debits (invoice side)
          try {
            const tix = bdb.prepare(`
              SELECT cs.id, COALESCE(cs.date, DATE(cs.created_at)) AS date, cs.amount,
                     cs.customer_name, cs.card_number, cs.vehicle_registration, cs.litres,
                     fg.name AS grade_name
                FROM shift_credit_sales cs
                LEFT JOIN fuel_grades fg ON fg.id = cs.fuel_grade_id
               WHERE cs.payment_method = '1Card'
                 AND (cs.supplier_sync_id = ? OR cs.supplier_id = ?)
            `).all(branchSup.sync_id, branchSup.id);
            for (const r of tix) {
              onecardTickets.push({
                id: `b${t.slug}-cs${r.id}`, branch: t.slug, branch_name: t.name || t.slug,
                date: r.date, invoice_number: `INV-${String(r.id).padStart(5, '0')}`,
                amount: r.amount, customer_name: r.customer_name, card_number: r.card_number,
                vehicle: r.vehicle_registration, litres: r.litres, grade_name: r.grade_name,
              });
            }
          } catch (_) { /* older branch book without 1Card columns */ }
          // 1Card auto-payments: credits (settlement side)
          try {
            const pays = bdb.prepare(`
              SELECT id, payment_number, date, amount, description, paid_from
                FROM ap_payments
               WHERE supplier_id = ? AND deleted_at IS NULL
                 AND (paid_from = '1Card' OR paid_from = 'HQ')
            `).all(branchSup.id);
            for (const p of pays) {
              branchPayments.push({
                id: `b${t.slug}-ap${p.id}`, branch: t.slug, branch_name: t.name || t.slug,
                payment_number: p.payment_number, date: p.date, amount: p.amount,
                description: p.description, paid_from: p.paid_from,
              });
            }
          } catch (_) { /* older branch book */ }
        }
      } catch (_) { /* master.db not reachable */ }
    }

    res.json({ supplier, grns, deliveries, payments, credits, onecard_tickets: onecardTickets, branch_payments: branchPayments });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
