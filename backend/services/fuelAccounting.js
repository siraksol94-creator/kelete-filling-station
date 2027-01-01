/**
 * fuelAccounting.js — F5: forecourt fuel in the accounts.
 * Business decisions 2026-11-18:
 *   • fuel revenue from CLOSED shifts feeds the Dashboard and the cash book as
 *     daily receipts;
 *   • fuel stock is valued at weighted-average cost (the grade's cost_price,
 *     which every delivery re-averages).
 *
 * 2027-01-01 — per-shift × per-method receipts (replaces the old day-level
 * "Mixed" CR). Each closed shift writes up to three cash_receipts rows — one
 * per payment method that actually came in — each with a normal sequenced CR
 * number and the matching payment_method ('Cash' / 'Mobile Money' / 'Bank').
 * Cash Book no longer carries a "Mixed" bucket; its Money-In filter by method
 * finally adds up right. A short description names the shift + attendant +
 * method; the old long auto-note moves into a tooltip in the UI.
 *   amount lives in ONE of cash_amount / momo_amount / bank_amount, never
 *   split across them. k_amount mirrors amount so legacy K-only reports still
 *   work. Credit, 1Card and vouchers are owed-not-received and stay out of
 *   the receipt. Zero-amount methods are soft-deleted; reopened or deleted
 *   shifts soft-delete all three. Each sync_id is derived from the shift id
 *   and the method, so the till and the VPS update the SAME row.
 */
const crypto = require('crypto');
const bt = require('../config/businessTime');
const { posOnShifts } = require('./shiftPos');
const syncConfig = require('../config/syncConfig');

const SHIFT_DAY = bt.shiftDateSql('s');

// A stable UUID for "fuel receipt of <tenant> · shift <id> · method".
function shiftReceiptSyncId(tenantId, shiftId, method) {
  const h = crypto.createHash('sha1').update(`kelete-fuel-shift|${tenantId}|${shiftId}|${method}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// 2026-12-09 — the till's own mobile money and card sales made on these
// shifts are money in too (the typed mobile money / swipes are the fuel part);
// till cash is already in the cash counted. See services/shiftPos.
// Kept for callers that still want the day roll-up (Dashboard etc.).
function dayTakings(db, date) {
  const t = db.prepare(`
    SELECT COUNT(*) AS shifts,
           COALESCE(SUM(s.payment_cash), 0)   AS cash,
           COALESCE(SUM(s.payment_mobile), 0) AS momo,
           COALESCE(SUM(s.payment_swipes), 0) AS bank
      FROM attendant_shifts s
     WHERE s.status = 'Closed' AND ${SHIFT_DAY} = ?
  `).get(date);
  const ids = db.prepare(`SELECT s.id FROM attendant_shifts s WHERE s.status = 'Closed' AND ${SHIFT_DAY} = ?`).all(date).map((r) => r.id);
  const pos = posOnShifts(db, ids);
  return { ...t, momo: Number(t.momo) + pos.momo, bank: Number(t.bank) + pos.bank };
}

// Takings of a single shift, broken out by payment method. Till (POS) mobile
// and card attached to this shift count too; till cash is already inside
// shift.payment_cash (the drawer-counted figure).
function shiftTakings(db, shift) {
  if (!shift) return { cash: 0, momo: 0, bank: 0 };
  const pos = posOnShifts(db, [shift.id]);
  const cash = Number(shift.payment_cash || 0);
  const momo = Number(shift.payment_mobile || 0) + Number(pos.momo || 0);
  const bank = Number(shift.payment_swipes || 0) + Number(pos.bank || 0);
  return { cash: Number(cash.toFixed(2)), momo: Number(momo.toFixed(2)), bank: Number(bank.toFixed(2)) };
}

// Short attendant label for the description; falls back to "staff" if the
// name lookup fails — never blocks the receipt from being written.
function attendantLabel(db, shift) {
  if (!shift) return 'staff';
  try {
    const u = db.prepare('SELECT first_name, last_name FROM users WHERE id = ?').get(shift.attendant_user_id);
    const name = [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim();
    return name || 'staff';
  } catch (_) { return 'staff'; }
}

// Write / update / void one method's row for this shift. Zero amount =
// soft-delete; non-zero + existing = update in place; non-zero + new = insert
// with a freshly sequenced CR number.
function upsertMethodReceipt(db, { shift, method, amount, columnKey, shiftDay, label, tenantId, userId, branchId, deviceId }) {
  const sid = shiftReceiptSyncId(tenantId, shift.id, method);
  const existing = db.prepare('SELECT * FROM cash_receipts WHERE sync_id = ?').get(sid);
  const amt = Number(amount || 0);
  // Open shift → soft-delete whatever we had; reopening a shift must pull
  // its money back out of the Cash Book.
  if (String(shift.status) !== 'Closed' || amt <= 0) {
    if (existing && !existing.deleted_at) {
      db.prepare("UPDATE cash_receipts SET amount = 0, cash_amount = 0, bank_amount = 0, momo_amount = 0, k_amount = 0, deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE id = ?").run(existing.id);
    }
    return null;
  }
  const splits = { cash: 0, bank: 0, momo: 0 };
  splits[columnKey] = amt;
  const description = `Shift #${shift.id} · ${label} — ${method.toLowerCase()}`;
  if (existing) {
    db.prepare(`UPDATE cash_receipts
                   SET amount = ?, cash_amount = ?, bank_amount = ?, momo_amount = ?,
                       usd_amount = 0, fra_amount = 0, k_amount = ?,
                       description = ?, payment_method = ?, date = ?,
                       deleted_at = NULL, updated_at = datetime('now'), synced = 0
                 WHERE id = ?`).run(amt, splits.cash, splits.bank, splits.momo, amt, description, method, shiftDay, existing.id);
    return db.prepare('SELECT * FROM cash_receipts WHERE id = ?').get(existing.id);
  }
  const receiptNum = syncConfig.generateNumber('CR', 'cash_receipts');
  const info = db.prepare(`
    INSERT INTO cash_receipts (receipt_number, received_from, description, payment_method, amount,
                               cash_amount, bank_amount, momo_amount, usd_amount, fra_amount, k_amount,
                               date, created_by, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
    VALUES (?, 'Fuel sales', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `).run(receiptNum, description, method, amt, splits.cash, splits.bank, splits.momo, amt, shiftDay, userId, sid, tenantId, branchId, deviceId);
  return db.prepare('SELECT * FROM cash_receipts WHERE id = ?').get(info.lastInsertRowid);
}

// Create / update / void the three per-method receipts for ONE shift. Called
// from attendantShifts.js every time a shift is closed, finalised, edited,
// reopened or deleted. Non-closed / missing / zero-amount methods soft-delete
// their row. Always re-reads the shift's current state from the DB, because
// the caller passes the PRE-change snapshot (so status/amounts may be stale).
function syncShiftReceipts(db, { shift, tenantId, userId = null, branchId = null, deviceId = null }) {
  if (!shift || !shift.id || !tenantId) return [];
  const current = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(shift.id);
  // Deleted or non-closed shift → void all three methods.
  const live = current || { ...shift, status: 'Deleted', payment_cash: 0, payment_mobile: 0, payment_swipes: 0 };
  const shiftDay = live.shift_date || String(live.opened_at || shift.opened_at || '').slice(0, 10) || bt.businessDate();
  const voidAll = !current || String(live.status) !== 'Closed';
  const t = voidAll ? { cash: 0, momo: 0, bank: 0 } : shiftTakings(db, live);
  const label = attendantLabel(db, live);
  const common = { shift: live, shiftDay, label, tenantId, userId, branchId, deviceId };
  const out = [];
  for (const spec of [
    { method: 'Cash',         amount: t.cash, columnKey: 'cash' },
    { method: 'Mobile Money', amount: t.momo, columnKey: 'momo' },
    { method: 'Bank',         amount: t.bank, columnKey: 'bank' },
  ]) {
    const row = upsertMethodReceipt(db, { ...common, ...spec });
    if (row) out.push(row);
  }
  return out;
}

// Back-compat shim: older call sites pass { date, ... } expecting a day-level
// row. Those paths now fan out to every closed shift of that day so the
// per-shift rows stay accurate even on a bulk resync.
function syncFuelDayReceipt(db, { date, tenantId, userId = null, branchId = null, deviceId = null }) {
  if (!date || !tenantId) return null;
  const shifts = db.prepare(`SELECT * FROM attendant_shifts WHERE ${SHIFT_DAY} = ?`).all(date);
  const results = [];
  for (const s of shifts) results.push(...syncShiftReceipts(db, { shift: s, tenantId, userId, branchId, deviceId }));
  return results[0] || null;
}

// Fuel revenue by trading day for the Dashboard: what the closed shifts sold
// (litres × price at the nozzles) minus credit tickets, which are already
// customer orders (F2) and so already in the order totals. 2027-01-01 — also
// less every shift's discount_amount: Discount tickets sold fuel at a cut
// price, so gross nozzle receipts over-state what the business actually earned.
function fuelRevenueByDay(db, fromDate, toDate) {
  // 2027-01-01 — also less every shift's Internal + RTT ticket value:
  //   Internal tickets are fuel drawn for the station's own use (no revenue),
  //   RTT tickets are litres pumped out and poured back into the tank (no
  //   revenue either). Both inflate gross nozzle receipts but neither earns
  //   the business a kwacha, so strip them off the day's revenue figure.
  const rows = db.prepare(`
    SELECT ${SHIFT_DAY} AS day,
           COALESCE(SUM((SELECT COALESCE(SUM(r.expected_cash), 0) FROM shift_nozzle_readings r WHERE r.shift_id = s.id)), 0)
         - COALESCE(SUM((SELECT COALESCE(SUM(c.amount), 0) FROM shift_credit_sales c
                          WHERE c.shift_id = s.id AND COALESCE(c.payment_method, 'Credit') = 'Credit')), 0)
         - COALESCE(SUM((SELECT COALESCE(SUM(c.discount_amount), 0) FROM shift_credit_sales c
                          WHERE c.shift_id = s.id AND c.payment_method = 'Discount')), 0)
         - COALESCE(SUM((SELECT COALESCE(SUM(c.amount), 0) FROM shift_credit_sales c
                          WHERE c.shift_id = s.id AND c.payment_method IN ('Internal', 'RTT'))), 0) AS revenue
      FROM attendant_shifts s
     WHERE s.status = 'Closed' AND ${SHIFT_DAY} >= ? AND ${SHIFT_DAY} <= ?
     GROUP BY day
  `).all(fromDate, toDate);
  const out = {};
  for (const r of rows) out[r.day] = Number(r.revenue) || 0;
  return out;
}

// Fuel in the tanks at weighted-average cost (and at the selling price).
function fuelStockValue(db) {
  const r = db.prepare(`
    SELECT COALESCE(SUM(MAX(COALESCE(t.current_volume, 0), 0) * COALESCE(g.cost_price, 0)), 0)    AS at_cost,
           COALESCE(SUM(MAX(COALESCE(t.current_volume, 0), 0) * COALESCE(g.selling_price, 0)), 0) AS at_retail,
           COALESCE(SUM(MAX(COALESCE(t.current_volume, 0), 0)), 0)                                AS litres,
           SUM(CASE WHEN COALESCE(t.current_volume, 0) > 0 AND COALESCE(g.cost_price, 0) = 0 THEN 1 ELSE 0 END) AS tanks_without_cost
      FROM tanks t LEFT JOIN fuel_grades g ON g.id = t.fuel_grade_id
     WHERE COALESCE(t.status, 'Active') != 'Inactive'
  `).get();
  return { atCost: Number(r.at_cost) || 0, atRetail: Number(r.at_retail) || 0, litres: Number(r.litres) || 0, tanksWithoutCost: Number(r.tanks_without_cost) || 0 };
}

// Deprecated — kept so the old test module still loads. Day-level sync IDs
// have no meaning now that receipts are per shift × per method; this alias
// hashes the arguments into a stable UUID and nothing else.
function receiptSyncId(tenantId, date) {
  const h = crypto.createHash('sha1').update(`kelete-fuel-day-legacy|${tenantId}|${date}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

module.exports = {
  shiftReceiptSyncId,
  syncShiftReceipts,
  syncFuelDayReceipt,   // back-compat (now a per-shift fan-out)
  receiptSyncId,        // deprecated, kept for the old test import
  fuelRevenueByDay,
  fuelStockValue,
  dayTakings,
  shiftTakings,
};
