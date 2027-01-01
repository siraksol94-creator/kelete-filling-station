const router = require('express').Router();
const { posOnShifts, shiftExpectedCash } = require('../services/shiftPos');
// 2026-12-16 — overnight shifts: length, shifts covered, overdue warning.
const shiftSpan = require('../services/shiftSpan');
const withSpan = (row) => (row ? Object.assign(row, shiftSpan.describe(row)) : row);
const db = require('../config/database');
const { recordTankMovement } = require('../config/fuelSchema');
// F4 — shared shift controls (approval lock, one nozzle per open shift).
const { assertNotApproved, nozzlesInOpenShifts } = require('../services/fuelControls');
// UTC dates fix — trading day and DAY/NIGHT in Zambian time.
const businessTime = require('../config/businessTime');
const SHIFT_DATE = businessTime.shiftDateSql();       // for unaliased queries
const SHIFT_DATE_S = businessTime.shiftDateSql('s');  // FROM attendant_shifts s

// F5 — the forecourt's takings of a trading day are one cash receipt
// (services/fuelAccounting.js), recalculated whenever a shift of that day is
// closed, finalised, reopened or deleted. Runs inside the same transaction.
const fuelAccounting = require('../services/fuelAccounting');
const { freezeShiftCost } = require('../services/fuelProfit');
function refreshFuelReceipt(req, shift) {
  if (!shift || !shift.id) return;
  const cfg = syncConfig.getConfig() || {};
  // 2027-01-01 — per-shift × per-method receipts (replaces the old day-level
  // Mixed row). syncShiftReceipts writes/updates/voids this ONE shift's
  // Cash / Mobile Money / Bank rows; other shifts of the same day are
  // untouched and stay owned by their own cashier.
  fuelAccounting.syncShiftReceipts(db, {
    shift,
    tenantId: (req.user && req.user.tenantId) || cfg.tenantId,
    userId: (req.user && req.user.id) || null,
    branchId: cfg.branchId || null,
    deviceId: cfg.deviceId || null,
  });
}
const { auth, hasActiveRole, SUPERVISOR_ROLES } = require('../middleware/auth');
const syncConfig = require('../config/syncConfig');
const { randomUUID } = require('crypto');

// The till's shift picker is for supervisors, so POS rights alone let nobody
// read the shifts: it takes a right on a fuel page, or a supervisor's role.
const shiftAuth = require('../middleware/auth');
const canReadShifts = (req, res, next) => (shiftAuth.hasActiveRole(req, shiftAuth.SUPERVISOR_ROLES)
  ? next() : shiftAuth.requirePagePerm('Fuel', 'FuelShifts', 'FuelCredit', 'FuelCard', 'FuelCashReport', 'FuelDeliveries', 'FuelTanks', 'FuelPumps')(req, res, next));
// 2026-12-30 — credit and 1Card tickets share an address but are two pages, each
// with its own right. 2027-01-01 — add Discount (fuel sold at a cut price to
// walk-in or named customers; saved paid, no AR), Internal (fuel for station's
// own use — genset, workshop, demos) and RTT (calibration test: fuel pumped
// out then poured back into the same tank).
const { holdsPage } = require('../middleware/permissions');
const TICKET_PAGE = { Credit: 'FuelCredit', '1Card': 'FuelCard', Discount: 'FuelDiscount', Internal: 'FuelInternal', RTT: 'FuelRtt' };
const TICKET_LABEL = { Credit: 'credit', '1Card': '1Card', Discount: 'discount', Internal: 'internal-use', RTT: 'RTT' };
const mayTicket = (req, res, next, method) => (holdsPage(req, TICKET_PAGE[method] || 'FuelCredit') ? next()
  : res.status(403).json({ error: `You do not have permission for ${TICKET_LABEL[method] || 'credit'} tickets.`, code: 'PERMISSION_DENIED' }));
const canAddTicket = (req, res, next) => mayTicket(req, res, next, String((req.body || {}).payment_method || 'Credit').trim());
const canDeleteTicket = (req, res, next) => mayTicket(req, res, next, (db.prepare('SELECT payment_method FROM shift_credit_sales WHERE id = ?').get(req.params.cid) || {}).payment_method);
router.get('/', auth, canReadShifts, (req, res) => {
  try {
    const { status, from, to } = req.query;
    const where = [];
    const params = [];
    if (status) { where.push('s.status = ?'); params.push(status); }
    if (from)   { where.push(`${SHIFT_DATE_S} >= date(?)`); params.push(from); }
    if (to)     { where.push(`${SHIFT_DATE_S} <= date(?)`); params.push(to); }
    const sql = `
      SELECT s.*, u.first_name || ' ' || u.last_name AS attendant_name
        FROM attendant_shifts s
        LEFT JOIN users u ON u.id = s.attendant_user_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY s.opened_at DESC
    `;
    // 2026-12-09 — what each shift took: fuel at the meters + till sales on it
    // (the list used to rebuild it from the saved deductions, which leave out
    // the till's own mobile money / card sales).
    const rows = db.prepare(sql).all(...params);
    const fuelOf = db.prepare('SELECT COALESCE(SUM(expected_cash), 0) AS t FROM shift_nozzle_readings WHERE shift_id = ?');
    for (const r of rows) { r.gross_total = Number((Number(fuelOf.get(r.id).t) + posOnShifts(db, [r.id]).gross).toFixed(2)); withSpan(r); }
    // Which nozzles an open shift is using, so Open Shift can show those pumps
    // as taken (POST /open refuses them).
    const nozzlesOf = db.prepare('SELECT nozzle_id FROM shift_nozzle_readings WHERE shift_id = ?').pluck();
    for (const r of rows) if (r.status === 'Open') r.nozzle_ids = nozzlesOf.all(r.id);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/current', auth, (req, res) => {
  try {
    const row = db.prepare(`
      SELECT s.*, u.first_name || ' ' || u.last_name AS attendant_name
        FROM attendant_shifts s
        LEFT JOIN users u ON u.id = s.attendant_user_id
       WHERE s.status = 'Open' AND s.attendant_user_id = ?
       ORDER BY s.opened_at DESC
       LIMIT 1
    `).get(req.user.id);
    if (!row) return res.json(null);
    withSpan(row);
    row.readings = db.prepare(`
      SELECT snr.*, n.code AS nozzle_code, p.code AS pump_code,
             fg.name AS grade_name, fg.color AS grade_color
        FROM shift_nozzle_readings snr
        LEFT JOIN nozzles n ON n.id = snr.nozzle_id
        LEFT JOIN pumps p ON p.id = n.pump_id
        LEFT JOIN tanks t ON t.id = n.tank_id
        LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
       WHERE snr.shift_id = ?
    `).all(row.id);
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// NOTE: static-path GETs (/all-tickets, /daily-rollup) MUST sit before the
// /:id route — Express matches top-down and /:id would otherwise swallow
// 'all-tickets' as an id, 404 the request, and silently break every page
// that calls these endpoints inside a Promise.all.
router.get('/all-tickets', auth, (req, res) => {
  try {
    const { method, from, to, customer_id, attendant_user_id, shift_id } = req.query;
    const where = [];
    const params = [];
    if (method)             { where.push("cs.payment_method = ?"); params.push(method); }
    if (from)               { where.push(`COALESCE(cs.date, ${businessTime.sqlBusinessDate('cs.created_at')}) >= ?`); params.push(from); }
    if (to)                 { where.push(`COALESCE(cs.date, ${businessTime.sqlBusinessDate('cs.created_at')}) <= ?`); params.push(to); }
    if (customer_id) {
      // 2026-12-18 — match on id OR name (regardless of id's null-status).
      // Earlier we only fell back to name when cs.customer_id IS NULL, but
      // tickets can also carry a stale/non-matching id (e.g. the customer
      // was recreated after a wipe and has a new numeric id, while the
      // ticket still references the old one). Matching on name as a
      // parallel path finds those too. Uses TRIM/LOWER so whitespace or
      // case drift doesn't block the match.
      const picked = db.prepare('SELECT name FROM customers WHERE id = ?').get(customer_id);
      if (picked && picked.name) {
        where.push('(cs.customer_id = ? OR TRIM(LOWER(cs.customer_name)) = TRIM(LOWER(?)))');
        params.push(customer_id, picked.name);
      } else {
        where.push("cs.customer_id = ?");
        params.push(customer_id);
      }
    }
    if (attendant_user_id)  { where.push("s.attendant_user_id = ?"); params.push(attendant_user_id); }
    if (shift_id)           { where.push("cs.shift_id = ?"); params.push(shift_id); }
    const sql = `
      SELECT cs.*,
             s.attendant_user_id, u.first_name || ' ' || u.last_name AS attendant_name, s.status AS shift_status, s.opened_at,
             fg.name AS grade_name, fg.color AS grade_color,
             COALESCE(sup.name, (SELECT ap.supplier_name FROM ap_payments ap WHERE ap.sync_id = cs.linked_ap_payment_sync_id)) AS supplier_name
        FROM shift_credit_sales cs
        LEFT JOIN attendant_shifts s ON s.id = cs.shift_id
        LEFT JOIN users u ON u.id = s.attendant_user_id
        LEFT JOIN fuel_grades fg ON fg.id = cs.fuel_grade_id
        LEFT JOIN suppliers sup ON (cs.supplier_sync_id IS NOT NULL AND sup.sync_id = cs.supplier_sync_id) OR (cs.supplier_sync_id IS NULL AND sup.id = cs.supplier_id)
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY cs.created_at DESC
       LIMIT 1000
    `;
    res.json(db.prepare(sql).all(...params));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/daily-rollup', auth, (req, res) => {
  try {
    const { date } = req.query;
    if (!date) return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' });
    const shifts = db.prepare(`
      SELECT s.*, u.first_name || ' ' || u.last_name AS attendant_name
        FROM attendant_shifts s
        LEFT JOIN users u ON u.id = s.attendant_user_id
       WHERE ${SHIFT_DATE_S} = DATE(?)
       ORDER BY s.opened_at
    `).all(date);
    for (const s of shifts) {
      s.gross_from_nozzles = db.prepare("SELECT COALESCE(SUM(expected_cash),0) AS t FROM shift_nozzle_readings WHERE shift_id = ?").get(s.id).t;
      s.credit_total  = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Credit'").get(s.id).t;
      s.onecard_total = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = '1Card'").get(s.id).t;
      // 2027-01-01 — Discount-method tickets: K discounted on this shift.
      s.discount_total = db.prepare("SELECT COALESCE(SUM(discount_amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Discount'").get(s.id).t;
      // 2027-01-01 — Internal Use tickets: K fuel drawn for station's own use.
      s.internal_total = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Internal'").get(s.id).t;
      // 2027-01-01 — RTT tickets: K pumped out and returned to the tank.
      s.rtt_total = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'RTT'").get(s.id).t;

      // POS sales rolled up per shift (services/shiftPos — the same count the
      // server uses for expected cash).
      const posSums = posOnShifts(db, [s.id]);
      s.pos_gross       = posSums.gross;
      s.pos_credit      = posSums.credit;
      s.pos_momo        = posSums.momo;
      s.pos_bank        = posSums.bank;
      s.pos_cash        = posSums.cash;

      s.shift_type = s.shift_type || 'DAY';
      withSpan(s);
      s.approval = db.prepare(`
        SELECT a.*, u.first_name || ' ' || u.last_name AS approved_by_name
          FROM fuel_shift_approvals a
          LEFT JOIN users u ON u.id = a.approved_by
         WHERE a.approval_date = DATE(?) AND a.shift_type = ?
      `).get(date, s.shift_type) || null;
    }
    res.json(shifts);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Day summary: everything the Fuel Cash Report bottom panel needs — fuel
// sales broken down per pump × grade, dip-vs-reading per grade, deductions
// (mobile money + swipes typed on shifts, plus 1Card and credit totals
// per customer from the ticket ledger), and the station totals for the
// date. One trip to the backend so the UI doesn't have to shred it.
router.get('/day-summary', auth, (req, res) => {
  try {
    const { date } = req.query;
    if (!date) return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' });
    // Optional DAY/NIGHT filter. Null = both shifts. When provided we
    // scope every figure (nozzle reads, tickets, tank dips) to that
    // shift window — the summary then matches what the operator sees
    // above it for the chosen shift.
    const t = req.query.shift_type ? String(req.query.shift_type).toUpperCase() : null;
    if (t && !['DAY', 'NIGHT'].includes(t)) return res.status(400).json({ error: "shift_type must be 'DAY' or 'NIGHT'" });

    const shifts = db.prepare(`
      SELECT id, status, payment_cash, payment_mobile, payment_swipes, payment_other, expected_cash, shift_type
        FROM attendant_shifts
       WHERE ${SHIFT_DATE} = DATE(?)
         AND (? IS NULL OR UPPER(COALESCE(shift_type, 'DAY')) = ?)
    `).all(date, t, t);
    const shiftIds = shifts.map(s => s.id);
    const placeholders = shiftIds.map(() => '?').join(',') || "''";

    // Per pump × grade fuel sales (from nozzle readings)
    const pumpGrades = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT p.id AS pump_id, p.code AS pump_code, p.name AS pump_name,
             fg.id AS grade_id, fg.name AS grade_name, fg.color AS grade_color,
             COALESCE(SUM(snr.litres_sold), 0) AS litres,
             COALESCE(SUM(snr.expected_cash), 0) AS amount
        FROM shift_nozzle_readings snr
        JOIN nozzles n ON n.id = snr.nozzle_id
        JOIN pumps p ON p.id = n.pump_id
        LEFT JOIN tanks t ON t.id = n.tank_id
        LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
       WHERE snr.shift_id IN (${placeholders})
       GROUP BY p.id, fg.id
       ORDER BY p.code, fg.name
    `).all(...shiftIds);

    // DIP vs READ per grade — two measurements of the SAME quantity
    // (litres sold today) from two different sources:
    //   READ = sum of nozzle meter deltas for the date (electronic)
    //   DIP  = opening tank level + deliveries - closing tank level,
    //          summed across all tanks of that grade (physical)
    //   Variance = READ - DIP  (positive = meter counted more than
    //              tank gave up; negative = tank lost more than meter)
    //
    // Opening tank level for the date = measured_litres from the most
    // recent tank_dips row strictly BEFORE the date. If no prior dip
    // exists for a tank, that tank is excluded from the comparison
    // (we can't compute its drop).
    const readingByGrade = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT fg.id AS grade_id, fg.name AS grade_name, fg.color AS grade_color,
             COALESCE(SUM(snr.litres_sold), 0) AS reading_total
        FROM shift_nozzle_readings snr
        JOIN nozzles n ON n.id = snr.nozzle_id
        JOIN tanks t ON t.id = n.tank_id
        JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
       WHERE snr.shift_id IN (${placeholders})
       GROUP BY fg.id
    `).all(...shiftIds);
    const readMap = Object.fromEntries(readingByGrade.map(r => [r.grade_id, { name: r.grade_name, color: r.grade_color, read: Number(r.reading_total) }]));

    // Per-tank dip detail — the "TANK DIPS" strip at the top of the paper
    // form. One row per tank with the CLOSING dip for the window, the
    // opening baseline (the window's prior dip — previous shift on the
    // same day for NIGHT, previous day's last dip for DAY / All), and
    // the deliveries that landed inside the window.
    //
    // Dip formula (physical, per tank): opening_dip + deliveries − closing_dip.
    //
    // Opening source priority (2026-12-18):
    //   1. Prior dip (previous shift's closing dip) — the gold standard.
    //   2. Fallback: tank_movements balance at the START of the dip day,
    //      EXCLUDING dip_adjustment / reversal rows (those are reconciliation
    //      posts from the current dip itself and would double-count). This
    //      is exactly the "Book" value shown on the Tank Dips page before a
    //      dip is saved — i.e. what the ledger says the tank should contain.
    //      For a NIGHT shift the window also includes the DAY shift's prior
    //      activity, so we take all movements strictly BEFORE the dip row.
    //   3. If neither exists (brand-new tank, no opening movement yet) —
    //      dip_total stays null and the UI shows "needs 2+ dips".
    //
    // Historical note: a prior naïve fallback used `tanks.current_volume`
    // which gave "−closing_dip" as the variance on a fresh tank with a 0
    // balance (the −44,000 L bug). The new fallback uses movement history,
    // so a brand-new tank with no activity simply has no fallback value.
    const tankDipsDetail = db.prepare(`
      SELECT t.id AS tank_id, t.code AS tank_code, t.name AS tank_name, t.group_code,
             fg.id AS grade_id, fg.name AS grade_name, fg.color AS grade_color,
             (
               SELECT dp.measured_litres FROM tank_dips dp
                WHERE dp.tank_id = t.id AND dp.dip_date = DATE(?)
                  AND (? IS NULL OR UPPER(COALESCE(dp.shift_type, 'DAY')) = ?)
                ORDER BY dp.id DESC LIMIT 1
             ) AS closing_dip,
             (
               SELECT dp.measured_litres FROM tank_dips dp
                WHERE dp.tank_id = t.id
                  AND (
                    dp.dip_date < DATE(?)
                    OR (dp.dip_date = DATE(?) AND ? = 'NIGHT' AND UPPER(COALESCE(dp.shift_type, 'DAY')) = 'DAY')
                  )
                ORDER BY dp.dip_date DESC, (CASE UPPER(COALESCE(dp.shift_type, 'DAY')) WHEN 'NIGHT' THEN 2 ELSE 1 END) DESC, dp.id DESC
                LIMIT 1
             ) AS prior_dip,
             (
               SELECT COALESCE(SUM(fd.litres_delivered), 0) FROM fuel_deliveries fd
                WHERE fd.tank_id = t.id AND DATE(fd.delivery_date) = DATE(?)
             ) AS deliveries,
             (
               -- Fallback opening when there's no prior dip: take the most
               -- recent OPENING movement (or sum of openings) for this tank,
               -- plus any deliveries since the last opening. That's the
               -- shift-start book baseline the user sees in the Tank Ledger
               -- as the 'Opening' row. Sales are DELIBERATELY excluded —
               -- they represent what left during a shift, not the starting
               -- stock. dip_adjustment / reversal excluded to avoid
               -- double-counting the current reconciliation.
               SELECT COALESCE(SUM(tm.litres), 0) FROM tank_movements tm
                WHERE tm.tank_id = t.id
                  AND tm.type IN ('opening', 'delivery', 'adjustment')
                  AND DATE(tm.movement_date) <= DATE(?)
             ) AS ledger_opening
        FROM tanks t
        LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
       WHERE t.status = 'Active'
       ORDER BY t.code
    `).all(date, t, t, date, date, t, date, date);
    for (const row of tankDipsDetail) {
      if (row.prior_dip != null) {
        row.opening_dip = Number(row.prior_dip);
        row.opening_source = 'dip';
      } else if (row.ledger_opening != null && Number(row.ledger_opening) > 0) {
        row.opening_dip = Number(row.ledger_opening);
        row.opening_source = 'ledger';
      } else {
        row.opening_dip = null;
        row.opening_source = null;
      }
    }

    // Roll per-tank drops into per-grade DIP totals, but only count tanks
    // that have BOTH an opening and a closing dip (otherwise the drop is
    // meaningless).
    const dipByGrade = {};
    for (const t of tankDipsDetail) {
      if (t.closing_dip == null || t.opening_dip == null) continue;
      if (!t.grade_id) continue;
      const drop = Number(t.opening_dip) + Number(t.deliveries || 0) - Number(t.closing_dip);
      if (!dipByGrade[t.grade_id]) dipByGrade[t.grade_id] = { name: t.grade_name, color: t.grade_color, dip: 0, counted_tanks: 0 };
      dipByGrade[t.grade_id].dip += drop;
      dipByGrade[t.grade_id].counted_tanks += 1;
    }

    // Final per-grade reconciliation — union of grades that had READ or DIP
    const gradeIds = Array.from(new Set([...Object.keys(readMap), ...Object.keys(dipByGrade)]));
    const dips = gradeIds.map(gid => {
      const r = readMap[gid] || { read: 0 };
      const d = dipByGrade[gid] || { dip: null, counted_tanks: 0 };
      const name = r.name || d.name || '';
      const color = r.color || d.color || '#6b7280';
      const read_total = Number(r.read || 0);
      const dip_total = d.dip == null ? null : Number(d.dip);
      const variance = dip_total == null ? null : Number((read_total - dip_total).toFixed(2));
      return { grade_id: Number(gid), grade_name: name, grade_color: color,
               read_total, dip_total, variance, counted_tanks: d.counted_tanks };
    });

    // Per-customer breakdown (credit + 1card)
    const credits = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT customer_name, COALESCE(SUM(amount), 0) AS total
        FROM shift_credit_sales
       WHERE shift_id IN (${placeholders}) AND payment_method = 'Credit'
       GROUP BY customer_name
       ORDER BY customer_name
    `).all(...shiftIds);

    const onecards = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT customer_name, card_number, COALESCE(SUM(amount), 0) AS total
        FROM shift_credit_sales
       WHERE shift_id IN (${placeholders}) AND payment_method = '1Card'
       GROUP BY customer_name, card_number
       ORDER BY customer_name
    `).all(...shiftIds);

    // 2027-01-01 — Discount-method tickets per customer: the attendant sold
    // fuel at a cut price, so the report shows how much was given away.
    const discounts = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT customer_name,
             COALESCE(SUM(litres), 0) AS litres,
             COALESCE(SUM(amount), 0) AS paid,
             COALESCE(SUM(discount_amount), 0) AS total
        FROM shift_credit_sales
       WHERE shift_id IN (${placeholders}) AND payment_method = 'Discount'
       GROUP BY customer_name
       ORDER BY customer_name
    `).all(...shiftIds);

    // 2027-01-01 — Internal Use tickets per purpose (Genset, Workshop, …):
    // fuel drawn for the station's own consumption; deduct from expected cash.
    const internals = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT COALESCE(purpose, '—') AS purpose,
             COALESCE(SUM(litres), 0) AS litres,
             COALESCE(SUM(amount), 0) AS total
        FROM shift_credit_sales
       WHERE shift_id IN (${placeholders}) AND payment_method = 'Internal'
       GROUP BY COALESCE(purpose, '—')
       ORDER BY purpose
    `).all(...shiftIds);

    // 2027-01-01 — RTT tickets per inspector body (ZMBS, ERB, …): litres
    // pumped out and returned to the tank during a calibration test.
    const rtts = shiftIds.length === 0 ? [] : db.prepare(`
      SELECT COALESCE(inspector_body, '—') AS body,
             COALESCE(inspector_name, '—') AS inspector,
             COALESCE(doc_ref, '—') AS doc_ref,
             COALESCE(SUM(litres), 0) AS litres,
             COALESCE(SUM(amount), 0) AS total
        FROM shift_credit_sales
       WHERE shift_id IN (${placeholders}) AND payment_method = 'RTT'
       GROUP BY COALESCE(inspector_body, '—'), COALESCE(inspector_name, '—'), COALESCE(doc_ref, '—')
       ORDER BY body
    `).all(...shiftIds);

    // Totals
    const grossRow = shiftIds.length === 0 ? { t: 0 } : db.prepare(`
      SELECT COALESCE(SUM(expected_cash), 0) AS t
        FROM shift_nozzle_readings
       WHERE shift_id IN (${placeholders})
    `).get(...shiftIds);
    const gross = Number(grossRow.t);
    const mobileMoney = shifts.reduce((s, x) => s + Number(x.payment_mobile || 0), 0);
    const swipes      = shifts.reduce((s, x) => s + Number(x.payment_swipes || 0), 0);
    const creditTotal = credits.reduce((s, r) => s + Number(r.total), 0);
    const onecardTotal = onecards.reduce((s, r) => s + Number(r.total), 0);
    // 2027-01-01 — K given away on Discount tickets for these shifts.
    const discountTotal = discounts.reduce((s, r) => s + Number(r.total), 0);
    // 2027-01-01 — K fuel drawn for station's own use (Internal) and K pumped
    // out + returned during calibration (RTT): both come off expected cash.
    const internalTotal = internals.reduce((s, r) => s + Number(r.total), 0);
    const rttTotal      = rtts.reduce((s, r) => s + Number(r.total), 0);
    const otherTotal  = shifts.reduce((s, x) => s + Number(x.payment_other || 0), 0); // "Other" tender
    // till sales on these shifts (lubricants etc.): in the takings, and their
    // non-cash part off the cash (as the Fuel Cash Report)
    const pos = posOnShifts(db, shiftIds);
    const totalDeductions = mobileMoney + swipes + otherTotal + creditTotal + onecardTotal + discountTotal + internalTotal + rttTotal + pos.credit + pos.momo + pos.bank;
    const expectedCash = Math.max(0, Number((gross + pos.gross - totalDeductions).toFixed(2)));
    const cashInHand   = shifts.reduce((s, x) => s + Number(x.payment_cash || 0), 0);
    const variance     = Number((cashInHand - expectedCash).toFixed(2));

    res.json({
      pumpGrades, dips, tank_dips_detail: tankDipsDetail, credits, onecards, discounts, internals, rtts,
      deductions: { mobile_money: mobileMoney + pos.momo, swipes: swipes + pos.bank, other: otherTotal, onecard_total: onecardTotal, credit_total: creditTotal + pos.credit, discount_total: discountTotal, internal_total: internalTotal, rtt_total: rttTotal, total: totalDeductions },
      totals: { gross: Number((gross + pos.gross).toFixed(2)), fuel_gross: gross, pos_gross: pos.gross, expected_cash: expectedCash, cash_in_hand: cashInHand, variance },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 2026-12-16 — shifts worked per attendant over a range of trading days. A
// shift that ran 17:00 → 09:00 counts as 2 (services/shiftSpan.js).
router.get('/shifts-worked', auth, (req, res) => {
  try {
    const today = businessTime.businessDate();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? req.query.from : today;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? req.query.to : from;
    res.json({ from, to, attendants: shiftSpan.shiftsWorked(db, from, to) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/:id', auth, (req, res) => {
  const row = db.prepare(`
    SELECT s.*, u.first_name || ' ' || u.last_name AS attendant_name
      FROM attendant_shifts s
      LEFT JOIN users u ON u.id = s.attendant_user_id
     WHERE s.id = ?
  `).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  withSpan(row);
  row.readings = db.prepare(`
    SELECT snr.*, n.code AS nozzle_code, p.code AS pump_code,
           n.tank_id, t.code AS tank_code,
           fg.id AS grade_id, fg.name AS grade_name, fg.color AS grade_color
      FROM shift_nozzle_readings snr
      LEFT JOIN nozzles n ON n.id = snr.nozzle_id
      LEFT JOIN pumps p ON p.id = n.pump_id
      LEFT JOIN tanks t ON t.id = n.tank_id
      LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
     WHERE snr.shift_id = ?
  `).all(req.params.id);
  row.credit_sales = db.prepare(`
    SELECT cs.*, fc.name AS fleet_customer_name,
           fg.name AS grade_name, fg.color AS grade_color
      FROM shift_credit_sales cs
      LEFT JOIN fleet_customers fc ON fc.id = cs.fleet_customer_id
      LEFT JOIN fuel_grades fg ON fg.id = cs.fuel_grade_id
     WHERE cs.shift_id = ?
     ORDER BY cs.id
  `).all(req.params.id);
  row.dips = db.prepare(`
    SELECT d.*, t.code AS tank_code, t.name AS tank_name,
           fg.name AS grade_name, fg.color AS grade_color
      FROM shift_dips d
      LEFT JOIN tanks t ON t.id = d.tank_id
      LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
     WHERE d.shift_id = ?
  `).all(req.params.id);
  res.json(row);
});

// Open a shift: attendant + list of nozzle_ids to assign (opening meter is snapshotted from each nozzle)
router.post('/open', auth, (req, res) => {
  const tx = db.transaction(() => {
    const { attendant_user_id, nozzle_ids = [], branch_id = null, notes = '', shift_type = null, shift_date: shiftDateBody = null } = req.body;
    if (!attendant_user_id) throw new Error('attendant_user_id is required');
    // 2026-12-28 — shift_date may be back-dated by the operator (e.g. recording
    // a shift that physically happened over the weekend). Guard: YYYY-MM-DD,
    // not in the future. Blank → fall back to today's business date.
    const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    const today = businessTime.businessDate();
    let shiftDate = today;
    if (shiftDateBody) {
      if (!isDay(shiftDateBody)) throw new Error('shift_date must be YYYY-MM-DD');
      if (String(shiftDateBody) > today) throw new Error('shift_date cannot be in the future');
      shiftDate = String(shiftDateBody);
    }
    if (!Array.isArray(nozzle_ids) || nozzle_ids.length === 0) throw new Error('nozzle_ids (array) is required');
    // F4 — a nozzle can be in only ONE open shift. Two shifts on one nozzle
    // start from the same meter reading, so the same litres would be counted
    // (and charged to attendants) twice.
    if (new Set(nozzle_ids.map(Number)).size !== nozzle_ids.length) throw new Error('The same nozzle is listed twice.');

    // Default DAY/NIGHT by current hour if the UI didn't supply one.
    const inferType = () => {
      // The station's hour, not the server's (a VPS runs on UTC).
      const h = new Date(businessTime.now().getTime() + businessTime.offsetMinutes() * 60000).getUTCHours();
      return (h >= 6 && h < 18) ? 'DAY' : 'NIGHT';
    };
    const t = (shift_type && ['DAY', 'NIGHT'].includes(String(shift_type).toUpperCase()))
      ? String(shift_type).toUpperCase()
      : inferType();

    // Station-wide window rule (2026-12-17): only one shift window is open
    // at a time. If any DAY shift is still Open you can't open a NIGHT
    // (and vice versa) — close the current window out first. Keeps the
    // cash + meter counts bound to their own window; otherwise mixed-type
    // shifts stack up and the Fuel Cash Report can't tell them apart.
    const other = t === 'DAY' ? 'NIGHT' : 'DAY';
    const crossOpen = db.prepare("SELECT id FROM attendant_shifts WHERE status = 'Open' AND UPPER(COALESCE(shift_type, 'DAY')) = ?").get(other);
    if (crossOpen) {
      throw new Error(`A ${other} shift (#${crossOpen.id}) is still open. Close every ${other} shift before opening a ${t} shift.`);
    }

    // Attendant-level check first (400) so a re-open attempt by the same
    // attendant on the same nozzle returns the attendant error rather than
    // the lower-level nozzle-409. One OPEN shift per attendant PER shift_type.
    const openSame = db.prepare("SELECT id FROM attendant_shifts WHERE attendant_user_id = ? AND status = 'Open' AND UPPER(shift_type) = ?").get(attendant_user_id, t);
    if (openSame) throw new Error(`Attendant already has an open ${t} shift (#${openSame.id}). Close it first.`);

    // F4 — a nozzle can be in only ONE open shift. Two shifts on one nozzle
    // start from the same meter reading, so the same litres would be counted
    // (and charged to attendants) twice.
    const busy = nozzlesInOpenShifts(nozzle_ids.map(Number));
    if (busy.length) {
      throw Object.assign(new Error(`Nozzle ${busy.map(b => `${b.nozzle_code} (shift #${b.shift_id}, ${b.attendant})`).join(', ')} is already in an open shift. Close that shift first.`), { status: 409 });
    }

    const info = db.prepare(`
      INSERT INTO attendant_shifts (attendant_user_id, branch_id, opened_by, notes, shift_type, shift_date)
      VALUES (?,?,?,?,?,?)
    `).run(attendant_user_id, branch_id, req.user?.id || null, notes, t, shiftDate);
    const shiftId = info.lastInsertRowid;

    const insReading = db.prepare(`
      INSERT INTO shift_nozzle_readings (shift_id, nozzle_id, opening_reading, price_per_litre)
      VALUES (?,?,?,?)
    `);
    for (const nid of nozzle_ids) {
      const n = db.prepare(`
        SELECT n.*, fg.selling_price
          FROM nozzles n
          LEFT JOIN tanks t ON t.id = n.tank_id
          LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
         WHERE n.id = ?
      `).get(nid);
      if (!n) throw new Error('Nozzle not found: ' + nid);
      insReading.run(shiftId, nid, n.current_meter_reading || 0, n.selling_price || 0);
    }
    return db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(shiftId);
  });
  try { res.status(201).json(tx()); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Add a credit sale (receivable ticket) to an open shift during the shift.
// Also usable in batch at close by submitting them with the close call.
// Lazy-get the products row for a fuel grade so credit sales can insert a
// matching order_items line. Keeps the fuel grade and the "product" (what
// Account Receivables sees) in lock-step without needing a seed script.
function ensureProductForGrade(gradeId, syncCfg, tenantId, userSyncId) {
  if (!gradeId) return null;
  const grade = db.prepare('SELECT * FROM fuel_grades WHERE id = ?').get(gradeId);
  if (!grade) return null;
  // 2026-12-09 — the grade's own item in Item Details (category Fuel) first.
  try {
    const item = require('../services/fuelItems').itemForGrade(db, grade);
    if (item) return { id: item.id, sync_id: item.sync_id };
  } catch (_) { /* fall back to the ticket product */ }
  const existing = db.prepare('SELECT id, sync_id FROM products WHERE LOWER(code) = LOWER(?) AND deleted_at IS NULL AND tenant_id = ?')
    .get(`FUEL-${grade.code}`, tenantId);
  if (existing) return existing;
  const info = db.prepare(`
    INSERT INTO products (code, name, unit, cost_price, selling_price, current_stock, min_stock,
                           sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))
  `).run(`FUEL-${grade.code}`, grade.name, grade.unit || 'L', grade.cost_price || 0,
         grade.selling_price || 0, 0, 0,
         randomUUID(), tenantId, syncCfg.branchId, syncCfg.deviceId);
  return { id: info.lastInsertRowid, sync_id: db.prepare('SELECT sync_id FROM products WHERE id = ?').get(info.lastInsertRowid).sync_id };
}

function nextOrderNumber(tenantId) {
  // Pick MAX suffix across ALL FUEL-* orders (including soft-deleted),
  // otherwise deleting a ticket drops the count and the next ticket
  // collides with the retired order_number (UNIQUE constraint fires).
  const row = db.prepare(`
    SELECT MAX(CAST(SUBSTR(order_number, 6) AS INTEGER)) AS maxN
      FROM orders
     WHERE tenant_id = ? AND order_number LIKE 'FUEL-%'
  `).get(tenantId);
  const next = (Number(row?.maxN) || 0) + 1;
  return `FUEL-${String(next).padStart(7, '0')}`;
}

router.post('/:id/credit-sales', auth, canAddTicket, (req, res) => {
  const tx = db.transaction(() => {
    const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
    if (!shift) throw new Error('Shift not found');
    if (shift.status !== 'Open') throw new Error('Shift already closed');
    assertNotApproved(shift, 'changed');   // F4
    const { payment_method = 'Credit',
            customer_id = null, customer_sync_id = null,
            customer_name, card_number = '',
            supplier_id = null,
            vehicle_registration = '', fuel_grade_id = null,
            tank_id = null,
            litres, price_per_litre, amount = null,
            discount_per_litre = 0,
            purpose = '', inspector_name = '', inspector_body = '', doc_ref = '',
            receipt_number = '', notes = '', date = null } = req.body;
    const method = String(payment_method).trim() || 'Credit';
    // 2027-01-01 — Discount / Internal / RTT tickets may be walk-in: customer_name
    // is optional (defaults to a method-specific label). Credit / 1Card still
    // demand it for the audit trail (who got the fuel on account / on the card).
    const defaultName = method === 'Discount' ? 'Walk-in'
      : method === 'Internal' ? 'Internal Use'
      : method === 'RTT' ? 'RTT Calibration'
      : '';
    const name = String(customer_name || '').trim() || defaultName;
    if (!name || !(Number(litres) > 0)) throw new Error('customer_name and litres are required');
    // 2027-01-01 — Internal tickets must name WHY the fuel was drawn, so the
    // accounting side has a cost-centre to post against.
    if (method === 'Internal' && !String(purpose || '').trim()) {
      throw Object.assign(new Error('An Internal Use ticket must name the purpose (Genset, Workshop, Staff vehicle, …).'), { status: 400 });
    }
    // 2027-01-01 — RTT tickets are a regulatory record: who inspected, which
    // body, which doc.
    if (method === 'RTT') {
      if (!String(inspector_name || '').trim()) throw Object.assign(new Error('An RTT ticket must name the inspector.'), { status: 400 });
      if (!String(inspector_body || '').trim()) throw Object.assign(new Error('An RTT ticket must name the body (ZMBS, ERB, …).'), { status: 400 });
      if (!String(doc_ref || '').trim())        throw Object.assign(new Error('An RTT ticket must carry the inspection reference document number.'), { status: 400 });
    }
    // 2026-12-29 — credit + 1Card tickets must land on the shift's trading
    // day, not on the clock-day of the save: a shift opened on the 28th but
    // reported on the 29th was filing its tickets under the 29th and
    // breaking per-day reconciliation.
    const shiftDay = shift.shift_date || String(shift.opened_at || '').slice(0, 10) || businessTime.businessDate();
    const ppl = Number(price_per_litre) || 0;
    const qty = Number(litres);
    // 2027-01-01 — Discount tickets: save the amount NET of the discount. The
    // attendant types the posted price and per-litre discount; stored amount
    // is what the customer actually paid (qty × (ppl − discPerL)). Credit /
    // 1Card keep the existing rule (amt = qty × ppl).
    const discPerL = method === 'Discount' ? Math.max(0, Number(discount_per_litre) || 0) : 0;
    const netPpl = method === 'Discount' ? Math.max(0, ppl - discPerL) : ppl;
    const amt = amount != null ? Number(amount) : Number((qty * netPpl).toFixed(2));
    const discAmt = Number((qty * discPerL).toFixed(2));
    // Typed as money: the litres are rounded to 2 decimals, so allow that much.
    if (method === '1Card' && amount != null && !(amt > 0 && Math.abs(qty * ppl - amt) <= ppl * 0.005 + 0.011)) {
      throw Object.assign(new Error(`${qty} litres at K${ppl} does not come to K${amt.toFixed(2)}.`), { status: 400 });
    }

    // Resolve the standard customer row (sync_id is what Account Receivables
    // joins on). Local id-lookup first; if the customer lives at a sibling
    // same-kind branch (shared pool, no local mirror) fall back to a sync_id
    // lookup across the pool so an inter-branch Credit ticket still validates.
    let customer = null;
    if (customer_id) {
      customer = db.prepare('SELECT id, sync_id, name, credit_limit, credit_status FROM customers WHERE id = ? AND deleted_at IS NULL').get(customer_id);
    }
    if (!customer && customer_sync_id) {
      const { slugFromTenantId, findPoolCustomer } = require('../services/customerPool');
      const mySlug = slugFromTenantId(req.user.tenantId);
      const found = mySlug ? findPoolCustomer(mySlug, customer_sync_id) : null;
      if (found) {
        customer = { id: null, sync_id: found.row.sync_id, name: found.row.name, credit_limit: found.row.credit_limit, credit_status: found.row.credit_status };
      }
    }
    // F2 — a Credit ticket is money a customer owes. Without a customer
    // account it used to create NO receivable order, yet still counted as
    // credit when the shift's expected cash was worked out — so the amount
    // was owed by nobody, anywhere. The ticket screen already asks staff to
    // pick a customer; the server now insists.
    if (method === 'Credit' && !customer) {
      throw Object.assign(new Error(customer_id
        ? 'That customer account no longer exists. Pick another customer.'
        : 'A Credit ticket must be linked to a customer account. Pick the customer from the list (or add them under Customers first).'), { status: 400 });
    }

    // 2026-12-09 — the same credit rule as the shop till (routes/orders.js):
    // an account On Hold gets no more credit, and a ticket may not take the
    // account past its credit limit (0 = no limit). Before, fuel tickets
    // skipped both, so a fleet could run far past its limit at the pumps.
    if (method === 'Credit' && customer) {
      if (customer.credit_status === 'OnHold') {
        throw Object.assign(new Error(`${customer.name} is on hold — no more credit until the account is settled or taken off hold (Customers).`), { status: 400, code: 'CREDIT_ON_HOLD' });
      }
      const limit = parseFloat(customer.credit_limit || 0);
      if (limit > 0) {
        const sold = db.prepare(`SELECT COALESCE(SUM(total_amount - COALESCE(amount_received, 0)), 0) AS s FROM orders
                                  WHERE deleted_at IS NULL AND (status IS NULL OR status != 'Reversed') AND customer_sync_id = ?`).get(customer.sync_id).s;
        const paid = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM customer_payments WHERE deleted_at IS NULL AND customer_sync_id = ?').get(customer.sync_id).p;
        const owed = Number(sold) - Number(paid);
        if (owed + amt > limit + 0.001) {
          throw Object.assign(new Error(`This ticket takes ${customer.name} past the credit limit of K${limit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}: owed now K${owed.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, this ticket K${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Take a payment or raise the limit under Customers.`), { status: 400, code: 'CREDIT_LIMIT' });
        }
      }
    }

    // A 1Card ticket reduces what we owe the fuel-card supplier (Engen,
    // Puma, …): the supplier has effectively paid by taking fuel. The
    // ticket screen shows a supplier picker, and the server insists on it.
    let supplier = null;
    if (method === '1Card') {
      if (!supplier_id) {
        throw Object.assign(new Error('A 1Card ticket must be linked to a supplier. Pick the fuel-card supplier from the list.'), { status: 400 });
      }
      // 2026-12-30 — by sync_id when the screen sends it: this station's supplier
      // no. 1 is not HQ's supplier no. 1.
      const supSync = req.body.supplier_sync_id || null;
      supplier = supSync
        ? db.prepare('SELECT id, sync_id, name FROM suppliers WHERE sync_id = ? AND deleted_at IS NULL').get(supSync)
        : db.prepare('SELECT id, sync_id, name FROM suppliers WHERE id = ? AND deleted_at IS NULL').get(supplier_id);
      // 2026-12-26 — the picker unions local + HQ suppliers, so an id that
      // misses locally may belong to an HQ-pool supplier. Look it up there
      // before giving up. We keep the HQ id in supplier_id and carry sync_id
      // through, which is what the AP aggregates match on.
      if (!supplier) {
        try {
          const { branchKindBySlug, listHqSuppliersForKind } = require('../services/supplierPool');
          const { slugFromTenantId } = require('../services/customerPool');
          const mySlug = slugFromTenantId(req.user.tenantId);
          const myKind = mySlug ? branchKindBySlug(mySlug) : null;
          if (myKind) {
            const hq = listHqSuppliersForKind(myKind).find((s) => (supSync ? s.sync_id === supSync : Number(s.id) === Number(supplier_id)));
            if (hq) supplier = { id: hq.id, sync_id: hq.sync_id, name: hq.name };
          }
        } catch (_) { /* fall through to the error below */ }
      }
      if (!supplier) {
        throw Object.assign(new Error('That supplier account no longer exists. Pick another supplier.'), { status: 400 });
      }
      // 2026-12-30 — only a supplier HQ ticked for this station.
      const { suppliesBranch, suppliersOfBranch } = require('../services/supplierPool');
      const { slugFromTenantId } = require('../services/customerPool');
      const station = slugFromTenantId(req.user.tenantId);
      if (!suppliesBranch(station, supplier)) {
        throw Object.assign(new Error(`${supplier.name} does not supply this station. Pick ${suppliersOfBranch(station).map((s) => s.name).join(' or ')}, or change it in HQ Suppliers.`), { status: 400 });
      }
    }

    let linkedOrderId = null;
    let linkedOrderSyncId = null;
    // 'Credit' routes through the standard AR plumbing by writing an order
    // + line item. '1Card' auto-posts an AP payment against the picked
    // supplier (further down), so the supplier balance drops by the ticket
    // amount — allowed even with zero outstanding (becomes a prepayment /
    // credit balance, same as HQ AP Pay).
    if (method === 'Credit' && customer) {
      const syncCfg = syncConfig.getConfig();
      const tenantId = req.user.tenantId;
      const userSyncId = db.prepare('SELECT sync_id FROM users WHERE id = ?').get(req.user.id)?.sync_id || null;
      const product = ensureProductForGrade(fuel_grade_id, syncCfg, tenantId, userSyncId);
      const orderNumber = nextOrderNumber(tenantId);
      const orderSyncId = randomUUID();
      const info = db.prepare(`
        INSERT INTO orders (order_number, customer_name, customer_id, customer_sync_id,
                            subtotal, tax_amount, total_amount, discount,
                            amount_received, cash_received,
                            payment_method, created_by, created_by_sync_id,
                            status, sync_id, tenant_id, branch_id, device_id, synced,
                            shift_id,
                            created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,datetime('now'),datetime('now'))
      `).run(orderNumber, customer.name, customer.id, customer.sync_id,
             amt, 0, amt, 0,
             0, 0,
             'Credit', req.user.id, userSyncId,
             null, orderSyncId, tenantId, syncCfg.branchId, syncCfg.deviceId,
             Number(req.params.id));
      linkedOrderId = info.lastInsertRowid;
      linkedOrderSyncId = orderSyncId;
      if (product) {
        // F2 — the line used to carry only numeric ids. Reports, statements
        // and sync join order lines by order_sync_id / product_sync_id, so the
        // fuel line was invisible to them (and arrived on the VPS without a
        // valid link). Write the full set, as a POS sale line does.
        db.prepare(`
          INSERT INTO order_items (order_id, order_sync_id, product_id, product_sync_id, product_name,
                                   quantity, unit, unit_price, total_price,
                                   sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))
        `).run(linkedOrderId, orderSyncId, product.id, product.sync_id,
               db.prepare('SELECT name FROM fuel_grades WHERE id = ?').get(fuel_grade_id)?.name || 'Fuel',
               qty, db.prepare('SELECT unit FROM fuel_grades WHERE id = ?').get(fuel_grade_id)?.unit || 'L', ppl, amt,
               randomUUID(), tenantId, syncCfg.branchId, syncCfg.deviceId);
      }
    }

    // 1Card — post the AP payment first, then save its ids onto the ticket
    // row so the ticket owns its link. Reversal (ticket delete) can then
    // soft-delete the exact payment row that was created for this ticket.
    let linkedApPaymentId = null;
    let linkedApPaymentSyncId = null;
    if (method === '1Card' && supplier) {
      const syncCfg = syncConfig.getConfig();
      const tenantId = req.user.tenantId;
      const paymentNum = syncConfig.generateNumber('APR', 'ap_payments');
      const paymentSync = randomUUID();
      const gradeName = fuel_grade_id
        ? (db.prepare('SELECT name FROM fuel_grades WHERE id = ?').get(fuel_grade_id)?.name || 'Fuel')
        : 'Fuel';
      const cardLabel = card_number ? ` · ${String(card_number).trim()}` : '';
      const desc = `1Card Sale — ${name}${cardLabel} — ${qty.toFixed(2)}L ${gradeName}`;
      // 2026-12-29 — when the picker returned an HQ-pool supplier, supplier.id
      // is an id from HQ's own DB and does not exist in this branch's
      // `suppliers` table. ap_payments.supplier_id has a real FK against local
      // suppliers → INSERT died with "FOREIGN KEY constraint failed". Resolve
      // to the LOCAL id (by sync_id) if we have a mirror row; otherwise write
      // NULL + keep supplier_sync_id/name, which is how HQ-only suppliers are
      // tracked elsewhere.
      const localSup = supplier.sync_id
        ? db.prepare('SELECT id FROM suppliers WHERE sync_id = ? AND deleted_at IS NULL').get(supplier.sync_id)
        : null;
      const apSupplierId = localSup ? localSup.id : null;
      const apInfo = db.prepare(`
        INSERT INTO ap_payments (payment_number, supplier_id, supplier_sync_id, supplier_name,
                                  amount, cash_amount, bank_amount, momo_amount,
                                  usd_amount, fra_amount, k_amount,
                                  description, date, paid_from, created_by,
                                  sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
        VALUES (?,?,?,?,?,0,0,0,0,0,0,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))
      `).run(paymentNum, apSupplierId, supplier.sync_id, supplier.name,
             amt,
             desc, date || shiftDay,
             '1Card', req.user.id,
             paymentSync, tenantId, syncCfg.branchId || null, syncCfg.deviceId || null);
      linkedApPaymentId = apInfo.lastInsertRowid;
      linkedApPaymentSyncId = paymentSync;
    }

    const info = db.prepare(`
      INSERT INTO shift_credit_sales (
        shift_id, payment_method, customer_id, customer_sync_id, customer_name,
        card_number, vehicle_registration, fuel_grade_id,
        litres, price_per_litre, amount, receipt_number, notes,
        linked_order_id, linked_order_sync_id,
        supplier_id, supplier_sync_id,
        linked_ap_payment_id, linked_ap_payment_sync_id,
        discount_per_litre, discount_amount,
        purpose, inspector_name, inspector_body, doc_ref,
        date
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(req.params.id, method, customer?.id || null, customer?.sync_id || null, name,
           card_number, vehicle_registration, fuel_grade_id,
           qty, ppl, amt, receipt_number, notes,
           linkedOrderId, linkedOrderSyncId,
           // supplier?.id can be an HQ-pool id with no local row; carry
           // sync_id + name regardless so AP aggregates still match.
           (supplier && supplier.sync_id)
             ? (db.prepare('SELECT id FROM suppliers WHERE sync_id = ? AND deleted_at IS NULL').get(supplier.sync_id)?.id ?? null)
             : (supplier?.id ?? null),
           supplier?.sync_id || null,
           linkedApPaymentId, linkedApPaymentSyncId,
           discPerL, discAmt,
           method === 'Internal' ? String(purpose || '').trim() : null,
           method === 'RTT' ? String(inspector_name || '').trim() : null,
           method === 'RTT' ? String(inspector_body || '').trim() : null,
           method === 'RTT' ? String(doc_ref || '').trim() : null,
           date || shiftDay);
    const ticketId = info.lastInsertRowid;

    // 2027-01-01 — RTT tickets: the calibration litres were pumped out (the
    // nozzle close already dropped the tank) AND poured straight back into
    // the SAME tank. Post a +litres return_to_tank movement so the net tank
    // change is zero; the ledger shows both rows so the audit trail is
    // honest (totaliser moved, physical stock unchanged). Tank is resolved
    // either from the explicit tank_id (if the caller sent one) or from the
    // fuel grade — pick the FIRST active tank of that grade at this branch.
    // Internal tickets deliberately do NOT post a second movement: the fuel
    // really did leave the tank (and the nozzle close already debited it).
    if (method === 'RTT' && qty > 0) {
      let rttTankId = tank_id ? Number(tank_id) : null;
      if (!rttTankId && fuel_grade_id) {
        const firstTank = db.prepare(`SELECT id FROM tanks WHERE fuel_grade_id = ? AND COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 1`).get(fuel_grade_id);
        if (firstTank) rttTankId = firstTank.id;
      }
      if (rttTankId) {
        recordTankMovement(db, {
          tank_id: rttTankId, litres: qty, type: 'return_to_tank',
          ref_table: 'shift_credit_sales', ref_id: ticketId,
          notes: `RTT return: ${String(inspector_body || '').trim()} inspection ${String(doc_ref || '').trim()} — ${qty}L pumped out and poured back`,
          created_by: req.user?.id || null,
          movement_date: date || shiftDay,
        });
      }
    }

    return db.prepare('SELECT * FROM shift_credit_sales WHERE id = ?').get(ticketId);
  });
  try { res.status(201).json(tx()); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Finalize a shift's cash reconciliation (called by Fuel Cash Report).
// Requires nozzle readings to be already saved (gross known). Takes the
// typed payment amounts (Cash, Mobile Money, Swipes). Expected cash is
// derived from gross minus (mobile + swipes + credit + 1card).
router.post('/:id/finalize', auth, (req, res) => {
  const tx = db.transaction(() => {
    const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
    if (!shift) throw new Error('Shift not found');
    // Lock: once this shift's (date, shift_type) window is approved,
    // cash fields are frozen. Admin would need to un-approve on Fuel
    // Cash Report first.
    const approved = db.prepare(`
      SELECT 1 FROM fuel_shift_approvals
       WHERE approval_date = DATE(?) AND shift_type = COALESCE(?, 'DAY')
    `).get(shift.shift_date || shift.opened_at, shift.shift_type);  // its trading day, not the UTC date
    if (approved) throw new Error(`${shift.shift_type || 'DAY'} shift is approved — un-approve on Fuel Cash Report first.`);
    const { payment_cash = 0, payment_mobile = 0, payment_swipes = 0, payment_other = null, notes = '' } = req.body;
    const gross = db.prepare("SELECT COALESCE(SUM(expected_cash),0) AS t FROM shift_nozzle_readings WHERE shift_id = ?").get(req.params.id).t;
    const credit  = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Credit'").get(req.params.id).t;
    const onecard = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = '1Card'").get(req.params.id).t;
    // 2027-01-01 — Discount tickets: the drawer holds net, not gross. Sum the
    // stored discount_amount (already litres × disc/L) across this shift and
    // feed it to shiftExpectedCash as another non-cash deduction.
    const discount = db.prepare("SELECT COALESCE(SUM(discount_amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Discount'").get(req.params.id).t;
    // 2027-01-01 — Internal Use + RTT tickets: drawer doesn't hold this fuel's
    // cash value either, so both come off expected cash.
    const internal = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Internal'").get(req.params.id).t;
    const rtt      = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'RTT'").get(req.params.id).t;
    // Decision 2026-11-18: "Other" tender reduces expected cash (the stored value when none is sent).
    const other = payment_other == null ? Number(shift.payment_other || 0) : Number(payment_other || 0);
    const expectedCash = shiftExpectedCash({ fuelGross: gross, credit, onecard, discount, internal, rtt, mobile: payment_mobile, swipes: payment_swipes, other, pos: posOnShifts(db, [req.params.id]) });
    const variance = Number((Number(payment_cash) - expectedCash).toFixed(2));
    db.prepare(`
      UPDATE attendant_shifts
         SET status = 'Closed', closed_at = COALESCE(closed_at, datetime('now')), closed_by = COALESCE(closed_by, ?),
             expected_cash = ?, actual_cash = ?, variance = ?,
             payment_cash = ?, payment_mobile = ?, payment_swipes = ?,
             payment_1card = ?, payment_other = COALESCE(?, payment_other), payment_credit = ?,
             notes = COALESCE(?, notes), updated_at = datetime('now')
       WHERE id = ?
    `).run(req.user?.id || null, expectedCash, Number(payment_cash), variance,
           Number(payment_cash), Number(payment_mobile), Number(payment_swipes),
           Number(onecard), payment_other == null ? null : Number(payment_other), Number(credit),
           notes || null, req.params.id);
    freezeShiftCost(db, req.params.id);   // Profit Report: cost per litre as at close
    refreshFuelReceipt(req, shift);   // F5
    return db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
  });
  try { res.json(tx()); } catch (e) { res.status(400).json({ error: e.message }); }
});

// Hard-delete a shift and everything downstream. Requires the caller's
// own password (must be Administrator role).
//
// What gets removed/reversed:
//   - shift_nozzle_readings       → ON DELETE CASCADE
//     + reverses nozzles.current_meter_reading back to opening_reading
//     + adds litres_sold back to tanks.current_volume
//   - shift_credit_sales          → ON DELETE CASCADE
//     + soft-deletes each row's linked orders (AR stops showing them)
//   - shift_dips                  → ON DELETE CASCADE (no side-effect)
//   - fuel_sales                  → explicit DELETE (legacy table, no cascade)
//   - attendant_shifts            → the shift itself
router.post('/:id/delete', auth, async (req, res) => {
  try {
    const { password } = req.body || {};
    if (!password) return res.status(400).json({ error: 'Password required' });
    const bcrypt = require('bcrypt');
    const admin = db.prepare("SELECT id, password, role FROM users WHERE id = ? AND deleted_at IS NULL").get(req.user?.id);
    if (!admin) return res.status(401).json({ error: 'User not found' });
    if (admin.role !== 'Administrator') return res.status(403).json({ error: 'Only administrators can delete shifts' });
    if (!(await bcrypt.compare(String(password), admin.password))) {
      return res.status(401).json({ error: 'Wrong password' });
    }

    const tx = db.transaction(() => {
      const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
      if (!shift) throw new Error('Shift not found');
      assertNotApproved(shift, 'deleted');   // F4
      // F4 — deleting resets each nozzle meter to THIS shift's opening reading.
      // If a later shift has used the same nozzle, that would rewind the meter
      // under it and corrupt its litres. Delete later shifts first.
      const later = db.prepare(`
        SELECT DISTINCT r2.shift_id FROM shift_nozzle_readings r1
          JOIN shift_nozzle_readings r2 ON r2.nozzle_id = r1.nozzle_id AND r2.shift_id > r1.shift_id
         WHERE r1.shift_id = ?
      `).all(shift.id).map(r => r.shift_id);
      if (later.length) {
        throw Object.assign(new Error(`Later shift(s) #${later.join(', #')} used the same nozzle(s). Delete those first, newest first.`), { status: 409 });
      }

      // Reverse nozzle meter + tank volume side-effects of the close
      const readings = db.prepare('SELECT * FROM shift_nozzle_readings WHERE shift_id = ?').all(req.params.id);
      const updNozzle = db.prepare("UPDATE nozzles SET current_meter_reading = ?, updated_at = datetime('now') WHERE id = ?");
      for (const r of readings) {
        updNozzle.run(Number(r.opening_reading || 0), r.nozzle_id);
        const litres = Number(r.litres_sold || 0);
        if (litres > 0) {
          const noz = db.prepare('SELECT tank_id FROM nozzles WHERE id = ?').get(r.nozzle_id);
          if (noz?.tank_id) {
            recordTankMovement(db, {
              tank_id: noz.tank_id, litres, type: 'reversal',
              ref_table: 'attendant_shifts', ref_id: Number(req.params.id),
              notes: `Reversed sales for deleted shift #${req.params.id}`,
              created_by: req.user?.id || null,
            });
          }
        }
      }

      // Soft-delete the AR orders created from credit tickets
      const sales = db.prepare('SELECT linked_order_id FROM shift_credit_sales WHERE shift_id = ? AND linked_order_id IS NOT NULL').all(req.params.id);
      const softDelOrder = db.prepare("UPDATE orders SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE id = ?");
      for (const s of sales) softDelOrder.run(s.linked_order_id);

      // Legacy POS-style fuel_sales rows (no cascade)
      db.prepare('DELETE FROM fuel_sales WHERE shift_id = ?').run(req.params.id);

      // The shift itself (cascades handle shift_nozzle_readings / shift_credit_sales / shift_dips)
      db.prepare('DELETE FROM attendant_shifts WHERE id = ?').run(req.params.id);
      refreshFuelReceipt(req, shift);   // F5: the day's receipt without this shift
    });
    tx();
    res.json({ message: 'Shift deleted' });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Reopen a closed shift (e.g. a credit sale was missed and the attendant
// needs to add it before finalising for the day). Does NOT touch any
// readings/payments already saved — just flips status back to Open so
// the Credit/1Card ticket pages let the user post to it.
router.post('/:id/reopen', auth, (req, res) => {
  try {
    const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
    if (!shift) return res.status(404).json({ error: 'Shift not found' });
    if (shift.status === 'Open') return res.json({ message: 'Already open', shift });
    // Business decision 2026-11-18 — reopening a closed shift (which lets its
    // readings, tickets and cash be changed) is for supervisors (Manager role)
    // and administrators only.
    if (!hasActiveRole(req, SUPERVISOR_ROLES)) {
      return res.status(403).json({ error: 'Only a supervisor (Manager) or Administrator can reopen a shift.' });
    }
    // F4 — an approved shift is locked: reopening it would let its readings,
    // tickets and cash be changed after sign-off.
    assertNotApproved(shift, 'reopened');
    // F4 — its nozzles may have been given to a newer shift since it closed.
    const mine = db.prepare('SELECT nozzle_id FROM shift_nozzle_readings WHERE shift_id = ?').all(shift.id).map(r => r.nozzle_id);
    const busy = nozzlesInOpenShifts(mine, shift.id);
    if (busy.length) {
      return res.status(409).json({ error: `Cannot reopen: nozzle ${busy.map(b => `${b.nozzle_code} is in open shift #${b.shift_id}`).join(', ')}.` });
    }
    db.prepare(`
      UPDATE attendant_shifts
         SET status = 'Open', closed_at = NULL, closed_by = NULL,
             updated_at = datetime('now')
       WHERE id = ?
    `).run(req.params.id);
    refreshFuelReceipt(req, shift);   // F5: an open shift's takings are not counted
    res.json({ message: 'Reopened', shift: db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id) });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

router.delete('/credit-sales/:cid', auth, canDeleteTicket, (req, res) => {
  const tx = db.transaction(() => {
    const cs = db.prepare('SELECT * FROM shift_credit_sales WHERE id = ?').get(req.params.cid);
    if (!cs) throw new Error('Not found');
    const parent = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(cs.shift_id);
    if (parent) assertNotApproved(parent, 'changed');   // F4
    // Soft-delete the linked order so AR stops counting it (no hard delete —
    // sync peers would re-create it on next pull)
    if (cs.linked_order_id) {
      db.prepare("UPDATE orders SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE id = ?")
        .run(cs.linked_order_id);
    }
    // 1Card — reverse the auto-posted AP payment so the supplier balance
    // returns to what it was before the ticket. Soft delete only (same
    // reason as orders above — sync peers would re-create a hard delete).
    if (cs.linked_ap_payment_id) {
      db.prepare("UPDATE ap_payments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE id = ?")
        .run(cs.linked_ap_payment_id);
    }
    // 2027-01-01 — RTT tickets posted a +litres return_to_tank movement so the
    // tank wouldn't appear to have lost the calibration fuel. Deleting the
    // ticket means the physical fuel really did leave (or the ticket was
    // wrong): reverse the return by posting a matching negative movement.
    if (cs.payment_method === 'RTT' && Number(cs.litres) > 0) {
      const ret = db.prepare(`
        SELECT id, tank_id, litres FROM tank_movements
         WHERE ref_table = 'shift_credit_sales' AND ref_id = ? AND type = 'return_to_tank'
         LIMIT 1
      `).get(cs.id);
      if (ret) {
        recordTankMovement(db, {
          tank_id: ret.tank_id, litres: -Number(ret.litres), type: 'reversal',
          ref_table: 'shift_credit_sales', ref_id: cs.id,
          notes: `RTT ticket deleted — reversing the ${ret.litres}L return`,
          created_by: req.user?.id || null,
          movement_date: cs.date || null,
        });
      }
    }
    db.prepare('DELETE FROM shift_credit_sales WHERE id = ?').run(req.params.cid);
    return { message: 'Deleted' };
  });
  try { res.json(tx()); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Close a shift with the full reconciliation: nozzle closings, payment
// breakdown, credit-sale tickets (optional batch), dip readings per tank.
// Expected cash = gross nozzle sales - (swipes + 1card + mobile + other + credits).
// Cash variance = payment_cash - expected cash.
router.post('/:id/close', auth, (req, res) => {
  const tx = db.transaction(() => {
    const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
    if (!shift) throw new Error('Shift not found');
    if (shift.status !== 'Open') throw new Error('Shift already closed');
    assertNotApproved(shift, 'closed again');   // F4 (defence in depth; reopen is also blocked)
    const {
      readings = [],
      payment_cash = 0, payment_swipes = 0, payment_1card = 0,
      payment_mobile = 0, payment_other = 0,
      credit_sales_batch = [],  // optional: insert these in one shot
      dips = [],                // [{tank_id, dip_litres}]
      notes = '',
      // 2026-12-28 — back-dating on close:
      //   shift_date — the shift's trading day (rewrite of what was stamped
      //   at open); temporarily editable here so operators can fix shifts
      //   that were stamped "today" because open had no date picker. Will be
      //   locked once the backlog is cleaned up — close should only ever
      //   stamp closed_at.
      //   closed_at — when the operator is sitting down to record the close,
      //   not when it physically happened; backend defaults to now() if the
      //   operator leaves it blank.
      shift_date: shiftDateBody = null,
      closed_at:  closedAtBody  = null,
    } = req.body;
    if (!Array.isArray(readings) || readings.length === 0) throw new Error('readings array is required');

    const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    const today = businessTime.businessDate();
    let shiftDay = shift.shift_date || String(shift.opened_at || '').slice(0, 10) || today;
    if (shiftDateBody) {
      if (!isDay(shiftDateBody)) throw new Error('shift_date must be YYYY-MM-DD');
      if (String(shiftDateBody) > today) throw new Error('shift_date cannot be in the future');
      shiftDay = String(shiftDateBody);
    }
    let closedAtOverride = null;
    if (closedAtBody) {
      if (!isDay(closedAtBody)) throw new Error('closed_at must be YYYY-MM-DD');
      if (String(closedAtBody) > today) throw new Error('closed_at cannot be in the future');
      if (String(closedAtBody) < shiftDay) throw new Error('closed_at cannot be before the shift date');
      // Store as end-of-day on the chosen date so sorting by closed_at still
      // puts it after any opens on that day; keeps the Fuel Cash Report's
      // "closed on" filter intuitive.
      closedAtOverride = `${closedAtBody} 23:59:59`;
    }

    // 1. Nozzle closings → gross sales + per-nozzle updates
    let grossSales = 0;
    const updReading = db.prepare(`
      UPDATE shift_nozzle_readings
         SET closing_reading = ?, testing_litres = ?, litres_sold = ?, expected_cash = ?
       WHERE id = ?
    `);
    const updNozzle = db.prepare('UPDATE nozzles SET current_meter_reading = ?, updated_at = datetime(\'now\') WHERE id = ?');

    for (const r of readings) {
      const base = db.prepare('SELECT * FROM shift_nozzle_readings WHERE id = ?').get(r.id);
      if (!base) throw new Error('Reading not found: ' + r.id);
      const closing = Number(r.closing_reading);
      if (!isFinite(closing) || closing < base.opening_reading) {
        throw new Error(`Closing < opening for nozzle reading ${r.id}`);
      }
      const testing = Number(r.testing_litres || 0);
      const litresSold = Math.max(closing - base.opening_reading - testing, 0);
      const expected = Number((litresSold * base.price_per_litre).toFixed(2));
      const prevLitres = Number(base.litres_sold || 0);  // 0 on first close
      updReading.run(closing, testing, litresSold, expected, base.id);
      grossSales += expected;

      const noz = db.prepare('SELECT * FROM nozzles WHERE id = ?').get(base.nozzle_id);
      updNozzle.run(closing, base.nozzle_id);
      // Bin-card: outbound sale → one ledger row per nozzle per shift close
      // (negative litres). Delta semantics preserved so Reopen → re-Close
      // doesn't double-drain: the previous close's row stays, and we post
      // only the difference.
      const deltaLitres = litresSold - prevLitres;
      if (deltaLitres !== 0) {
        recordTankMovement(db, {
          tank_id: noz.tank_id, litres: -deltaLitres,
          // the shift's trading day, not the day (or UTC day) it was closed
          movement_date: shiftDay,
          type: 'sale', ref_table: 'attendant_shifts', ref_id: Number(req.params.id),
          notes: `Shift #${req.params.id} close · nozzle ${base.nozzle_id}`,
          created_by: req.user?.id || null,
        });
      }
    }

    // 2. Batch credit sales (if any were submitted with the close rather
    //    than inserted individually during the shift)
    const insCredit = db.prepare(`
      INSERT INTO shift_credit_sales (
        shift_id, fleet_customer_id, customer_name, vehicle_registration,
        fuel_grade_id, litres, price_per_litre, amount, receipt_number, notes
      ) VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    const updFleet = db.prepare('UPDATE fleet_customers SET current_balance = current_balance + ?, updated_at = datetime(\'now\') WHERE id = ?');
    for (const cs of credit_sales_batch) {
      if (!cs.customer_name || !(Number(cs.litres) > 0)) continue;
      // F2 — same rule as the ticket route: credit with no account behind it
      // would be counted as credit yet owed by nobody. This batch path is not
      // offered by any screen today (AttendantShifts.js never renders it);
      // fleet-linked rows still work until F3 settles the fleet model.
      if (!cs.fleet_customer_id) {
        throw Object.assign(new Error(`Credit for "${cs.customer_name}" has no customer account. Record it on the Credit Tickets page instead.`), { status: 400 });
      }
      // F3: a fleet account merged into Customers keeps no balance of its own —
      // its credit belongs on the Credit Tickets page (a receivable order).
      const fleetRow = db.prepare('SELECT merged_at FROM fleet_customers WHERE id = ?').get(cs.fleet_customer_id);
      if (fleetRow && fleetRow.merged_at) {
        throw Object.assign(new Error(`"${cs.customer_name}" is now a Customer account. Record this credit on the Credit Tickets page instead.`), { status: 400 });
      }
      const ppl = Number(cs.price_per_litre) || 0;
      const amt = cs.amount != null ? Number(cs.amount) : Number((Number(cs.litres) * ppl).toFixed(2));
      insCredit.run(req.params.id, cs.fleet_customer_id || null, cs.customer_name.trim(),
        cs.vehicle_registration || '', cs.fuel_grade_id || null, Number(cs.litres), ppl, amt,
        cs.receipt_number || '', cs.notes || '');
      if (cs.fleet_customer_id) updFleet.run(amt, cs.fleet_customer_id);
    }

    // 3. Dip readings per tank → compare to book volume. Clear any prior
    //    dips for this shift first so Reopen → re-Close replaces rather
    //    than duplicates.
    db.prepare('DELETE FROM shift_dips WHERE shift_id = ?').run(req.params.id);
    const insDip = db.prepare(`
      INSERT INTO shift_dips (shift_id, tank_id, dip_litres, reading_litres, variance)
      VALUES (?,?,?,?,?)
    `);
    for (const d of dips) {
      if (!d.tank_id || d.dip_litres == null) continue;
      const tank = db.prepare('SELECT current_volume FROM tanks WHERE id = ?').get(d.tank_id);
      const reading = tank ? Number(tank.current_volume) : null;
      const variance = reading != null ? Number((Number(d.dip_litres) - reading).toFixed(2)) : null;
      insDip.run(req.params.id, d.tank_id, Number(d.dip_litres), reading, variance);
    }

    // 4. Sum per-method ticket totals for this shift. Credit (receivables)
    //    and 1Card (Engen pre-paid card) are both auto-summed from the
    //    shift_credit_sales ledger — the attendant doesn't type them.
    const creditTotal  = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Credit'").get(req.params.id).t;
    const onecardTotal = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = '1Card'").get(req.params.id).t;
    // 2027-01-01 — total K discounted across Discount-method tickets on this shift.
    const discountTotal = db.prepare("SELECT COALESCE(SUM(discount_amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Discount'").get(req.params.id).t;
    // 2027-01-01 — Internal Use + RTT: non-cash deductions like Discount.
    const internalTotal = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'Internal'").get(req.params.id).t;
    const rttTotal      = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM shift_credit_sales WHERE shift_id = ? AND payment_method = 'RTT'").get(req.params.id).t;

    // 5. Expected cash = gross - all non-cash deductions. Only Mobile Money
    //    and Swipes come in as typed numbers; Credit + 1Card + Discount +
    //    Internal + RTT are computed from shift_credit_sales.
    // Decision 2026-11-18: an "Other" tender (e.g. vouchers) also reduces expected cash.
    // Till sales made on this shift are in it too (services/shiftPos).
    const expectedCash = shiftExpectedCash({ fuelGross: grossSales, credit: creditTotal, onecard: onecardTotal, discount: discountTotal,
      internal: internalTotal, rtt: rttTotal,
      mobile: payment_mobile || 0, swipes: payment_swipes || 0, other: payment_other || 0, pos: posOnShifts(db, [req.params.id]) });
    const variance = Number((Number(payment_cash || 0) - expectedCash).toFixed(2));

    db.prepare(`
      UPDATE attendant_shifts
         SET status = 'Closed',
             closed_at = COALESCE(?, datetime('now')),
             shift_date = ?,
             closed_by = ?,
             expected_cash = ?, actual_cash = ?, variance = ?,
             payment_cash = ?, payment_swipes = ?, payment_1card = ?,
             payment_mobile = ?, payment_other = ?, payment_credit = ?,
             notes = COALESCE(?, notes), updated_at = datetime('now')
       WHERE id = ?
    `).run(closedAtOverride, shiftDay, req.user?.id || null, expectedCash, Number(payment_cash) || 0, variance,
           Number(payment_cash) || 0, Number(payment_swipes) || 0, Number(onecardTotal),
           // "Other" as sent (it used to be dropped and the credit total stored
           // in its place); the credit total has its own column. Neither changes
           // expected cash, which is worked out above exactly as before.
           Number(payment_mobile) || 0, Number(payment_other) || 0, Number(creditTotal),
           notes || null, req.params.id);

    freezeShiftCost(db, req.params.id);   // Profit Report: cost per litre as at close
    refreshFuelReceipt(req, shift);   // F5
    return db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(req.params.id);
  });
  try { res.json(tx()); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

module.exports = router;
