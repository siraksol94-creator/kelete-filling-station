// Shop tills (business_type 'grocery', shown as "Shop") — decision 2026-12-07.
//
// A fuel station's POS sale must sit under an open attendant shift (routes/
// orders.js), and a shift needs a fuel nozzle. A shop has no nozzles, so that
// rule made every shop sale fail. Shops use the cash report instead:
//
//   • no attendant shift is needed;
//   • a cashier cannot sell on a new business day until the cash report for
//     the last earlier day they sold on is saved — either their own report or
//     the "All cashiers" one (cash_reports.cashier_id = 0);
//   • managers get a list of the days still waiting for a cash report.
//
// "A cashier's sales on a day" uses exactly the Cash Report's own definition
// (routes/cashReport.js /daily): orders.created_by, the order's business day
// COALESCE(business_date, DATE(created_at)), not deleted, not Reversed.
// Only the LAST earlier sales day is checked, so years of history without
// cash reports can never lock a till on the day this rule is switched on.

const { businessDate } = require('../config/businessTime');

const ORDER_DAY = 'COALESCE(o.business_date, DATE(o.created_at))';
const LIVE_SALE = "o.deleted_at IS NULL AND (o.status IS NULL OR o.status != 'Reversed')";

function isShop(db) {
  try {
    const row = db.prepare('SELECT business_type FROM business_settings WHERE deleted_at IS NULL ORDER BY id ASC LIMIT 1').get();
    return String((row && row.business_type) || 'fuel').toLowerCase() === 'grocery';
  } catch (_) {
    return false; // no settings table yet: behave as before (fuel)
  }
}

function reportSaved(db, date, userId) {
  return !!db.prepare(
    'SELECT 1 FROM cash_reports WHERE date = ? AND cashier_id IN (?, 0) AND deleted_at IS NULL LIMIT 1'
  ).get(date, userId);
}

// The earlier day this cashier still owes a cash report for, or null.
// → { date, count, total }
function cashReportDue(db, userId, tenantId, today = businessDate()) {
  const last = db.prepare(`
    SELECT ${ORDER_DAY} AS date, COUNT(*) AS count, COALESCE(SUM(o.total_amount), 0) AS total
      FROM orders o
     WHERE o.created_by = ? AND o.tenant_id = ? AND ${LIVE_SALE}
       AND ${ORDER_DAY} < ?
     GROUP BY ${ORDER_DAY}
     ORDER BY ${ORDER_DAY} DESC
     LIMIT 1
  `).get(userId, tenantId, today);
  if (!last || reportSaved(db, last.date, userId)) return null;
  return { date: last.date, count: last.count, total: Math.round(last.total * 100) / 100 };
}

// Every (cashier, day) in the last `days` days, before today, with sales but
// no cash report. Newest first. → [{ cashier_id, cashier_name, date, count, total }]
function missingCashReports(db, tenantId, { today = businessDate(), days = 30 } = {}) {
  const rows = db.prepare(`
    SELECT o.created_by AS cashier_id,
           TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS cashier_name,
           ${ORDER_DAY} AS date, COUNT(*) AS count, COALESCE(SUM(o.total_amount), 0) AS total
      FROM orders o
      LEFT JOIN users u ON u.id = o.created_by
     WHERE o.tenant_id = ? AND ${LIVE_SALE}
       AND ${ORDER_DAY} < ? AND ${ORDER_DAY} >= DATE(?, ?)
       AND o.created_by IS NOT NULL
     GROUP BY o.created_by, ${ORDER_DAY}
     ORDER BY ${ORDER_DAY} DESC, cashier_name ASC
  `).all(tenantId, today, today, `-${Math.max(1, days)} days`);
  return rows
    .filter((r) => !reportSaved(db, r.date, r.cashier_id))
    .map((r) => ({ ...r, cashier_name: r.cashier_name || `User #${r.cashier_id}`, total: Math.round(r.total * 100) / 100 }));
}

function formatK(n) {
  return 'K' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

module.exports = { isShop, cashReportDue, missingCashReports, formatK };
