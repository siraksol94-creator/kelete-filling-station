// 2026-12-09 — a shop has no shifts. A cashier's trading day stays open until
// their cash report for it is saved (decision 2026-12-09):
//   • the last earlier day a cashier sold on (outside any pump shift) is
//     "open" while there is no cash report for it — the cashier's own, or the
//     "All cashiers" one (cashier_id 0);
//   • while it is open, every new sale of theirs belongs to that day, even
//     after midnight, so the drawer is counted against what it really holds;
//   • once that report is saved, the next sale starts the new day.
// Only the last earlier sales day counts, so old unreported history never
// drags today's sales backwards. Nothing is locked.
function isShop(db) {
  try {
    const bt = db.prepare('SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1').get();
    return String(bt?.business_type || '').toLowerCase() === 'grocery';
  } catch (_) { return false; }
}

const OWN_SALES = `deleted_at IS NULL AND shift_id IS NULL AND COALESCE(order_number, '') NOT LIKE 'FUEL-%'
                   AND (status IS NULL OR status != 'Reversed')`;

function reported(db, date, cashierId) {
  return !!db.prepare('SELECT 1 FROM cash_reports WHERE date = ? AND cashier_id IN (?, 0) LIMIT 1').get(date, cashierId);
}

// The day a new sale by this cashier belongs to, or null for today.
function openDayFor(db, cashierId, today) {
  if (!cashierId) return null;
  const last = db.prepare(`SELECT MAX(COALESCE(business_date, DATE(created_at, '+120 minutes'))) AS d FROM orders
                            WHERE created_by = ? AND ${OWN_SALES} AND COALESCE(business_date, DATE(created_at, '+120 minutes')) < ?`).get(cashierId, today)?.d;
  if (!last) return null;
  return reported(db, last, cashierId) ? null : last;
}

// Every cashier-day still open (for the Cash Report's "Still open" list).
function openDays(db, today) {
  const rows = db.prepare(`
    SELECT o.created_by AS cashier_id, COALESCE(u.first_name || ' ' || u.last_name, 'Cashier') AS cashier_name,
           COALESCE(o.business_date, DATE(o.created_at, '+120 minutes')) AS date, COUNT(*) AS sales, COALESCE(SUM(o.total_amount), 0) AS amount
      FROM orders o LEFT JOIN users u ON u.id = o.created_by
     WHERE o.deleted_at IS NULL AND o.shift_id IS NULL AND COALESCE(o.order_number, '') NOT LIKE 'FUEL-%'
       AND (o.status IS NULL OR o.status != 'Reversed')
     GROUP BY o.created_by, COALESCE(o.business_date, DATE(o.created_at, '+120 minutes'))`).all();
  const latest = new Map();
  for (const r of rows) {
    const cur = latest.get(r.cashier_id);
    if (!cur || r.date > cur.date) latest.set(r.cashier_id, r);
  }
  return [...latest.values()]
    .filter((r) => !reported(db, r.date, r.cashier_id))
    .map((r) => ({ ...r, amount: Math.round(r.amount * 100) / 100, is_today: r.date === today }))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.cashier_name).localeCompare(String(b.cashier_name)));
}

module.exports = { isShop, openDayFor, openDays };
