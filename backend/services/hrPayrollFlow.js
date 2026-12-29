// HR & Payroll between a branch and HQ (decision 2026-12-28).
//
//   branch HR   marks attendance, prepares the month, sends it to HQ
//                 → hr_payroll_submissions 'Submitted' (figures frozen)
//   HQ          approves → 'ToPay' (now with Accounts), or returns it with a reason
//                 → 'Returned' (the branch can change it and send it again)
//   Accounts    pays people, together or some at a time → 'Approved' when all are paid
//   branch HR   sees each step; may take it back before HQ decides → 'Withdrawn'
//
// Head Office's own staff skip the approval but not Accounts: HQ's HR sends the
// month straight to Accounts ('ToPay'), and whoever sent it may not pay it.
//
// The money leaves HQ's Cash Book and is HQ's expense: payment vouchers go in
// HQ's book, the frozen lines in the branch's. The same goes for staff
// advances a branch asks for and for NAPSA / NHIMA / PAYE.
//
// A payment writes to two databases. The branch's rows are committed inside
// HQ's open transaction, so a failure in either leaves neither.
const { randomUUID } = require('crypto');
const mainDb = require('../config/database');
const { isActiveAdmin } = require('../middleware/auth');
const { r2, safeJson } = require('./hrPayroll');

// Has this person one of these rights? Read from the database, so taking a right away works at once.
function holds(req, pages, actions = ['', ':Add', ':Edit']) {
  if (isActiveAdmin(req)) return true;
  const u = mainDb.prepare('SELECT permissions, status FROM users WHERE id = ? AND deleted_at IS NULL').get(req.user.id);
  if (!u || (u.status && u.status !== 'Active')) return false;
  const p = safeJson(u.permissions) || [];
  return p.includes('All') || p.includes('Full Access') || pages.some((k) => actions.some((x) => p.includes(k + x)));
}

// Is this request working on a branch's book (its own web address, HQ's View
// a branch, or a till), rather than HQ's? KELETE_BOOK=branch|hq overrides it
// for a demo on one PC, where both look like localhost.
function isBranchBook(req) {
  const forced = String(process.env.KELETE_BOOK || '').toLowerCase();
  if (forced === 'branch') return true;
  if (forced === 'hq') return false;
  // On a developer's PC the screens at shop.localhost are a branch's and plain
  // localhost is HQ's (START-KELETE-TEST.bat); the server follows the screens.
  const seen = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').toLowerCase().split(':')[0];
  return !!process.env.ELECTRON_USER_DATA || !!req.hqBranchSlug || !!req.tenantDb || seen.endsWith('.localhost');
}

// Rows HQ writes into a branch's book carry that book's own identity, so the
// branch's screens find them and its tills pull them.
function branchStamp(bdb, tenantId) {
  const get = (k) => bdb.prepare('SELECT value FROM sync_config WHERE key = ?').get(k)?.value || null;
  return { sync_id: randomUUID(), tenant_id: tenantId || get('tenant_id'), branch_id: get('branch_id'), device_id: get('device_id') };
}
function insertInto(db, table, row) {
  const keys = Object.keys(row);
  const info = db.prepare(`INSERT INTO ${table} (${keys.join(', ')}, synced, created_at, updated_at) VALUES (${keys.map(() => '?').join(', ')}, 0, datetime('now'), datetime('now'))`).run(...keys.map((k) => row[k]));
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(info.lastInsertRowid);
}
function patch(db, table, syncId, values) {
  const keys = Object.keys(values);
  return db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now'), synced = 0 WHERE sync_id = ? AND deleted_at IS NULL`).run(...keys.map((k) => values[k]), syncId).changes;
}

// Freeze one person's approved month (hr_payroll_lines) and record the
// advance instalments it took back.
function freezeLine(db, stamp, period, l, pv, { paidFrom, book, date, by, at }) {
  insertInto(db, 'hr_payroll_lines', { ...stamp(), run_sync_id: '', staff_sync_id: l.staff_sync_id, period, name: l.name, job_title: l.job_title,
    basic: l.basic, additions: l.additions, absence: l.absence || 0, gross: l.gross,
    napsa: l.napsa || 0, nhima: l.nhima || 0, paye: l.paye || 0,
    shortages: l.shortages, advance: l.advance, other_deductions: l.other_deductions, net: l.net,
    details_json: JSON.stringify(l.details), pv_sync_id: pv ? pv.pv_sync_id : null, pv_number: pv ? pv.pv_number : null,
    paid_from: paidFrom, paid_book: book, pay_date: date, approved_by: by, approved_at: at });
  for (const a of (l.details.advances || [])) {
    if (a.instalment > 0) insertInto(db, 'hr_advance_repayments', { ...stamp(), advance_sync_id: a.advance_sync_id, staff_sync_id: l.staff_sync_id, period, amount: a.instalment });
  }
}

// ── NAPSA / NHIMA / PAYE owed for a month's approved pay ────────────────────
// NAPSA  : employee 5% + employer-match 5% → total = employee × 2
// NHIMA  : employee 1% + employer-match 1% → total = employee × 2
// PAYE   : employee only → total = employee
const KINDS = ['NAPSA', 'NHIMA', 'PAYE'];
const EMPLOYER_MATCH = { NAPSA: 1, NHIMA: 1, PAYE: 0 };
function remittanceSummary(db, period) {
  // Only lines that have been approved (frozen) count — a draft can still change.
  const row = db.prepare(`SELECT COALESCE(SUM(napsa), 0) AS napsa, COALESCE(SUM(nhima), 0) AS nhima, COALESCE(SUM(paye), 0) AS paye,
    COUNT(*) AS lines FROM hr_payroll_lines WHERE period = ? AND deleted_at IS NULL AND approved_at IS NOT NULL`).get(period);
  const paid = db.prepare(`SELECT kind, employee_portion, employer_portion, total, paid_at, paid_from, paid_book, pv_number, pv_sync_id, reference, sync_id
    FROM hr_remittances WHERE period = ? AND deleted_at IS NULL ORDER BY id`).all(period);
  const paidBy = new Map(paid.map((p) => [p.kind, p]));
  const employeeFor = { NAPSA: r2(row.napsa), NHIMA: r2(row.nhima), PAYE: r2(row.paye) };
  const kinds = KINDS.map((k) => {
    const employee = employeeFor[k];
    const employer = r2(employee * EMPLOYER_MATCH[k]);
    return { kind: k, employee, employer, total: r2(employee + employer), paid: paidBy.get(k) || null };
  });
  return { period, approved_lines: row.lines, kinds };
}

module.exports = { holds, isBranchBook, branchStamp, insertInto, patch, freezeLine, remittanceSummary, KINDS };
