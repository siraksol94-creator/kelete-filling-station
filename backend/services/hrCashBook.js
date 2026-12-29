// HR money through the Cash Book (decision 2026-12-07).
//
// Approved pay and advances leave the business as payment vouchers, the same
// rows the Payment Voucher screen writes, so they appear in the Cash Book,
// in the day's expenses and in profit with no extra wiring:
//   • approved pay  → category "Salaries", amount = net pay, and the
//                     description spells out basic + extra − shortages −
//                     advance repaid − other deductions = net;
//   • an advance    → category "Staff advances"; later pay takes it back.
// The voucher's sync_id and number are kept on the HR row, so each side
// points at the other. Undoing an approval (or removing an unpaid advance)
// cancels its voucher the way a deleted voucher is cancelled: soft delete
// with a reason, so the Cash Book's history keeps it.
//
// The HR approval IS the approval, so the depot's daily expense limit
// (routes/paymentVouchers.js) does not apply to these vouchers.
const { randomUUID } = require('crypto');
const syncConfig = require('../config/syncConfig');
const { recalculateDailyProfit } = require('../config/profitHelper');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const K = (n) => `K${r2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Paid from → the Payment Voucher screen's own "paid_from" words, which the
// Cash Book reads to put the money under Cash, Bank or Mobile Money.
const METHODS = { Cash: 'Main cashier', Bank: 'Bank', 'Mobile money': 'Mobile money' };
const method = (v) => (METHODS[v] ? v : 'Cash');

function kwachaBook(db) {
  try {
    const bs = db.prepare('SELECT currency_mode FROM business_settings LIMIT 1').get();
    return !bs || String(bs.currency_mode || 'K').toUpperCase() === 'K';
  } catch (_) { return true; }
}

function who(req) {
  return [req.user.firstName || req.user.name, req.user.lastName].filter(Boolean).join(' ') || req.user.email || 'HR';
}

function refreshProfit(db, date, req) {
  try { recalculateDailyProfit(db, date, req.user.tenantId); } catch (_) { /* profit table not on this database */ }
}

// One payment voucher. Amount columns follow the Payment Voucher screen on a
// Kwacha book: cash in usd_amount, mobile money in fra_amount, bank in
// k_amount, and the cash/bank/momo columns the Cash Book totals.
function postVoucher(db, req, { paidTo, description, category, amount, date, paidFrom }) {
  const m = method(paidFrom);
  const amt = r2(amount);
  const cash = m === 'Cash' ? amt : 0;
  const bank = m === 'Bank' ? amt : 0;
  const momo = m === 'Mobile money' ? amt : 0;
  const k = kwachaBook(db);
  const number = syncConfig.generateNumber('PV', 'payment_vouchers');
  const { branchId, deviceId } = syncConfig.getConfig();
  const syncId = randomUUID();
  db.prepare(`INSERT INTO payment_vouchers (voucher_number, paid_to, description, category, amount,
      cash_amount, bank_amount, momo_amount, usd_amount, fra_amount, k_amount,
      date, paid_from, cashier_id, created_by, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
    VALUES (?,?,?,?,?, ?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, 0, datetime('now'), datetime('now'))`)
    .run(number, paidTo, description, category, amt,
      k ? cash : 0, k ? bank : 0, k ? momo : 0, cash, momo, bank,
      date, METHODS[m], 0, req.user.id, syncId, syncConfig.getTenantId(req), branchId || null, deviceId || null);
  refreshProfit(db, date, req);
  return { pv_sync_id: syncId, pv_number: number, paid_from: m };
}

function cancelVoucher(db, req, pvSyncId, reason) {
  if (!pvSyncId) return false;
  const pv = db.prepare('SELECT id, date FROM payment_vouchers WHERE sync_id = ? AND deleted_at IS NULL').get(pvSyncId);
  if (!pv) return false;
  db.prepare(`UPDATE payment_vouchers SET deleted_at = datetime('now'), deleted_by = ?, deleted_by_name = ?, delete_reason = ?,
      synced = 0, updated_at = datetime('now') WHERE id = ?`).run(req.user.id, who(req), reason, pv.id);
  refreshProfit(db, pv.date, req);
  return true;
}

// Money a person pays back: one Cash Receipt, the same row the Cash Receipts
// screen writes on a Kwacha book. The shortage itself was never in the Cash
// Book (it holds the money counted), so this is new money in, not a repeat.
const RECEIPT_METHODS = { Cash: 'Cash', Bank: 'Bank Transfer', 'Mobile money': 'Mobile Money' };
function postReceipt(db, req, { from, description, amount, date, paidInto }) {
  const m = method(paidInto);
  const amt = r2(amount);
  const cash = m === 'Cash' ? amt : 0, bank = m === 'Bank' ? amt : 0, momo = m === 'Mobile money' ? amt : 0;
  const number = syncConfig.generateNumber('CR', 'cash_receipts');
  const { branchId, deviceId } = syncConfig.getConfig();
  const syncId = randomUUID();
  db.prepare(`INSERT INTO cash_receipts (receipt_number, received_from, description, payment_method, amount,
      cash_amount, bank_amount, momo_amount, usd_amount, fra_amount, k_amount,
      date, created_by, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
    VALUES (?,?,?,?,?, ?,?,?, ?,?,?, ?,?,?,?,?,?, 0, datetime('now'), datetime('now'))`)
    .run(number, from, description, RECEIPT_METHODS[m], amt, cash, bank, momo, cash, momo, bank,
      date, req.user.id, syncId, syncConfig.getTenantId(req), branchId || null, deviceId || null);
  return { cr_sync_id: syncId, cr_number: number, paid_into: m };
}
const cancelReceipt = (db, syncId) => db.prepare("UPDATE cash_receipts SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE sync_id = ? AND deleted_at IS NULL").run(syncId).changes;

// "Salary December 2026 — Test Cashier (Cashier): basic K3,500.00 − shortages
// K190.00 = net K3,310.00" — only the parts that are not zero.
function salaryDescription(line, monthLabel, branch = '') {
  const parts = [`basic ${K(line.basic)}`];
  if (line.additions > 0) parts.push(`+ extra pay ${K(line.additions)}`);
  if (line.absence > 0) parts.push(`− absence ${K(line.absence)}`);
  if (line.napsa > 0) parts.push(`− NAPSA ${K(line.napsa)}`);
  if (line.nhima > 0) parts.push(`− NHIMA ${K(line.nhima)}`);
  if (line.paye > 0) parts.push(`− PAYE ${K(line.paye)}`);
  if (line.shortages > 0) parts.push(`− shortages ${K(line.shortages)}`);
  if (line.shortage_plan > 0) parts.push(`− shortage plan instalment ${K(line.shortage_plan)}`);
  if (line.advance > 0) parts.push(`− advance repaid ${K(line.advance)}`);
  if (line.other_deductions > 0) parts.push(`− other deductions ${K(line.other_deductions)}`);
  return `Salary ${monthLabel}${branch ? ` · ${branch}` : ''} — ${line.name}${line.job_title ? ` (${line.job_title})` : ''}: ${parts.join(' ')} = net ${K(line.net)} · HR & Payroll`;
}

// "NAPSA remittance November 2026 — employee K400.00 + employer K400.00
// = K800.00. Ref ABC123". Employer portion is skipped for PAYE.
function remittanceDescription(kind, monthLabel, employee, employer, reference, branch = '') {
  const parts = [`employee ${K(employee)}`];
  if (employer > 0) parts.push(`+ employer ${K(employer)}`);
  const total = r2(Number(employee) + Number(employer));
  const ref = reference ? ` · Ref ${reference}` : '';
  return `${kind} remittance ${monthLabel}${branch ? ` · ${branch}` : ''} — ${parts.join(' ')} = ${K(total)}${ref} · HR & Payroll`;
}

module.exports = { postReceipt, cancelReceipt, postVoucher, cancelVoucher, salaryDescription, remittanceDescription, METHODS, method, K };
