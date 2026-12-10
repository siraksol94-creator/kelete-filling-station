// 2026-12-09 — HQ pays the fuel suppliers (decision 2026-12-09).
//
// A station records its fuel deliveries and 1Card tickets against its OWN
// supplier rows (Engen, Puma), so what is owed lives in each station's book.
// HQ's Account Payables used to read only HQ's book, so that debt showed
// nowhere HQ could see it. This route reads every branch's supplier ledger
// (services/supplierLedger.js, the same figures as the station's Suppliers
// screen) and lets HQ record a payment for a station:
//   • the station's book gets an ap_payments row with paid_from 'HQ' — it
//     lowers what the station owes, is locked at the station, and stays out
//     of the station's Cash Book (the money did not leave the station);
//   • HQ's own book gets a payment voucher, so HQ's Cash Book shows the money
//     going out. HQ's own supplier balances (HQ purchases) are untouched.
//
//   GET  /api/hq/station-payables
//   GET  /api/hq/station-payables/:slug/:supplierId/statement
//   POST /api/hq/station-payables/:slug/:supplierId/pay
const express = require('express');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');
const router = express.Router();
const db = require('../config/database');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { getJwtSecret } = require('../config/secrets');
const { ledgerRows, supplierStatement } = require('../services/supplierLedger');
const businessTime = require('../config/businessTime');

const HQ_TENANT_ID = 'local-only';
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

// The tenant id a branch book stamps on its rows.
function bookTenant(bdb, fallback) {
  try {
    return bdb.prepare('SELECT tenant_id FROM suppliers WHERE tenant_id IS NOT NULL LIMIT 1').get()?.tenant_id || fallback || null;
  } catch (_) { return fallback || null; }
}
function businessType(bdb) {
  try {
    const t = String(bdb.prepare('SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1').get()?.business_type || 'fuel').toLowerCase();
    return t === 'grocery' ? 'shop' : 'fuel';
  } catch (_) { return 'fuel'; }
}
function branchName(t, bdb) {
  try {
    return bdb.prepare('SELECT business_name FROM business_settings ORDER BY id ASC LIMIT 1').get()?.business_name || t.name || t.slug;
  } catch (_) { return t.name || t.slug; }
}
function openBranch(slug) {
  const t = listTenants().find((x) => x.slug === slug && Number(x.is_active ?? 1) !== 0);
  if (!t) return null;
  const bdb = getTenantDb(slug);
  return { t, bdb, tenantId: bookTenant(bdb, t.tenant_id) };
}

// 2026-12-09 — HQ pays the FUEL suppliers (decision 2026-12-09); each branch
// pays its own shop-goods suppliers. A fuel supplier: marked Fuel, or (older
// "both" / unmarked records) one this branch has had fuel deliveries or 1Card
// tickets from. Shop-goods suppliers are left out of HQ's list and refused by Pay.
function isFuelSupplier(row, supplies) {
  const v = String(supplies || '').toLowerCase();
  if (v === 'fuel') return true;
  if (v === 'shop') return false;
  return Number(row.fuel_purchases || 0) > 0 || Number(row.offset_1card || 0) > 0;
}

router.get('/', hqAuth, (req, res) => {
  try {
    const stations = [];
    const bySupplier = new Map();
    for (const t of listTenants()) {
      if (Number(t.is_active ?? 1) === 0) continue;   // switched-off branches, as /api/hq/branches
      let bdb;
      try { bdb = getTenantDb(t.slug); } catch (_) { continue; }
      const tenantId = bookTenant(bdb, t.tenant_id);
      if (!tenantId) continue;
      let rows = [];
      try { rows = ledgerRows(bdb, tenantId); } catch (_) { rows = []; }
      let suppliesOf = new Map();
      try { suppliesOf = new Map(bdb.prepare('SELECT id, supplies FROM suppliers').all().map((x) => [x.id, x.supplies])); } catch (_) { /* older book */ }
      const suppliers = rows
        .filter((r) => Math.abs(r.balance) > 0.005 || r.total_purchases > 0)
        .filter((r) => isFuelSupplier(r, suppliesOf.get(r.id)))
        .map((r) => ({
          id: r.id, name: r.supplier_name || r.name || '', supplies: suppliesOf.get(r.id) || null,
          fuel_purchases: r2(r.fuel_purchases), grn_purchases: r2(r.grn_purchases),
          offset_1card: r2(r.offset_1card), total_paid: r2(r.total_paid), total_credits: r2(r.total_credits),
          balance: r2(r.balance), last_purchase_date: r.last_purchase_date || null,
        }));
      if (!suppliers.length) continue;
      const owed = r2(suppliers.reduce((s, x) => s + Math.max(0, x.balance), 0));
      stations.push({ slug: t.slug, name: branchName(t, bdb), kind: businessType(bdb), owed, offset_1card: r2(suppliers.reduce((s, x) => s + x.offset_1card, 0)), suppliers });
      for (const x of suppliers) {
        const key = x.name.trim().toLowerCase();
        const agg = bySupplier.get(key) || { name: x.name, owed: 0, offset_1card: 0, stations: 0 };
        agg.owed = r2(agg.owed + Math.max(0, x.balance));
        agg.offset_1card = r2(agg.offset_1card + x.offset_1card);
        agg.stations += 1;
        bySupplier.set(key, agg);
      }
    }
    stations.sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
    res.json({
      stations,
      suppliers: [...bySupplier.values()].sort((a, b) => b.owed - a.owed),
      totals: {
        owed: r2(stations.reduce((s, x) => s + x.owed, 0)),
        offset_1card: r2(stations.reduce((s, x) => s + x.offset_1card, 0)),
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:slug/:supplierId/statement', hqAuth, (req, res) => {
  try {
    const b = openBranch(req.params.slug);
    if (!b) return res.status(404).json({ error: 'Branch not found.' });
    const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : undefined);
    const st = supplierStatement(b.bdb, b.tenantId, parseInt(req.params.supplierId, 10), { from: ymd(req.query.from), to: ymd(req.query.to) });
    if (!st) return res.status(404).json({ error: 'Supplier not found at this branch.' });
    res.json({ ...st, branch: { slug: b.t.slug, name: branchName(b.t, b.bdb) } });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Recording a payment is money leaving HQ: Administrators, or users given
// Account Payables "Add" (or "All"). Seeing the balances needs a sign-in only,
// like the rest of HQ's read-only views.
function canPay(user) {
  if (!user) return false;
  if (user.role === 'Administrator' || user.role === 'Admin') return true;
  const p = Array.isArray(user.permissions) ? user.permissions : [];
  return p.includes('All') || p.includes('AccountPayables:Add') || p.includes('AccountPayables');
}

const PAID_FROM = { Cash: 'usd', 'Mobile Money': 'fra', Bank: 'k' };   // Kwacha book slots (paymentVouchers.methodColumns)

router.post('/:slug/:supplierId/pay', hqAuth, (req, res) => {
  try {
    if (!canPay(req.user)) return res.status(403).json({ error: 'Only an Administrator, or someone with Account Payables rights, can record a payment.' });
    const b = openBranch(req.params.slug);
    if (!b) return res.status(404).json({ error: 'Branch not found.' });
    const supplier = b.bdb.prepare('SELECT * FROM suppliers WHERE id = ? AND deleted_at IS NULL').get(parseInt(req.params.supplierId, 10));
    if (!supplier) return res.status(404).json({ error: 'Supplier not found at this branch.' });
    {
      let led = null;
      try { led = ledgerRows(b.bdb, b.tenantId).find((r) => r.id === supplier.id); } catch (_) { /* none */ }
      if (!isFuelSupplier(led || {}, supplier.supplies)) {
        return res.status(400).json({ error: `${supplier.name} supplies shop goods; the branch pays it from its own Account Payables.`, code: 'NOT_FUEL_SUPPLIER' });
      }
    }
    const amount = r2(req.body?.amount);
    if (!(amount > 0)) return res.status(400).json({ error: 'Enter the amount HQ paid.' });
    const method = String(req.body?.paid_from || 'Bank');
    if (!PAID_FROM[method]) return res.status(400).json({ error: 'Paid from must be Bank, Cash or Mobile Money.' });
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.date || '')) ? req.body.date : businessTime.businessDate();
    const ref = String(req.body?.reference || '').trim().slice(0, 80);
    const branch = branchName(b.t, b.bdb);

    // 1. The station's book: what it owes goes down.
    const n = (b.bdb.prepare("SELECT COUNT(*) AS n FROM ap_payments WHERE payment_number LIKE 'HQP-%'").get().n || 0) + 1;
    const paymentNumber = `HQP-${String(n).padStart(5, '0')}`;
    const desc = `Paid by HQ (${method})${ref ? ` · ${ref}` : ''}`;
    const info = b.bdb.prepare(`
      INSERT INTO ap_payments (payment_number, supplier_id, supplier_sync_id, supplier_name,
                               amount, cash_amount, bank_amount, momo_amount,
                               usd_amount, fra_amount, k_amount,
                               description, date, paid_from, created_by,
                               sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
      VALUES (?,?,?,?,?,0,0,0,0,0,0,?,?,'HQ',NULL,?,?,NULL,NULL,0,datetime('now'),datetime('now'))
    `).run(paymentNumber, supplier.id, supplier.sync_id, supplier.name, amount, desc, date, randomUUID(), b.tenantId);   // created_by: HQ's user is not in the station's users table

    // 2. HQ's book: the money leaves HQ's account.
    const hq = db.defaultDb || db;
    const slot = PAID_FROM[method];
    const pvCount = (hq.prepare("SELECT COUNT(*) AS n FROM payment_vouchers WHERE voucher_number LIKE 'PV-HQS-%'").get().n || 0) + 1;
    const voucher = `PV-HQS-${String(pvCount).padStart(5, '0')}`;
    hq.prepare(`
      INSERT INTO payment_vouchers (voucher_number, paid_to, description, category, amount,
                                    cash_amount, bank_amount, momo_amount, usd_amount, fra_amount, k_amount,
                                    date, paid_from, cashier_id, created_by,
                                    sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
      VALUES (?,?,?,?,?, ?,?,?, ?,?,?, ?,?,0,?, ?,?,NULL,NULL,0,datetime('now'),datetime('now'))
    `).run(voucher, supplier.name, `Supplier payment for ${branch} (${paymentNumber})${ref ? ` · ${ref}` : ''}`, 'Supplier payment (station)', amount,
           slot === 'usd' ? amount : 0, slot === 'k' ? amount : 0, slot === 'fra' ? amount : 0,
           slot === 'usd' ? amount : 0, slot === 'fra' ? amount : 0, slot === 'k' ? amount : 0,
           date, method, req.user.id || null, randomUUID(), HQ_TENANT_ID);

    res.status(201).json({ payment_number: paymentNumber, voucher_number: voucher, station_payment_id: info.lastInsertRowid });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
