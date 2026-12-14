// HR & Payroll — one month's pay per person (decision 2026-12-07).
//
//   gross    = basic salary + additions (allowance / overtime / bonus)
//   statutory = NAPSA + NHIMA + PAYE (Zambia rates; 2026-12-14)
//   net      = gross − statutory − shortages (after waivers)
//              − advance instalments − other deductions
//
// Zambia statutory rates (2026):
//   NAPSA  : 5% of gross, capped at K1,221.80/month per person.
//   NHIMA  : 1% of gross.
//   PAYE   : bands applied to (gross − NAPSA):
//              0 – 5,100     → 0%
//              5,101 – 7,100 → 20%
//              7,101 – 9,200 → 30%
//              > 9,200       → 37%
// Each person can be flagged exempt from any of the three (hr_staff.*_exempt).
//
// Shortages are found automatically, for people who have a login:
//   • shop: a cash report for that cashier with a negative difference
//     (cash_reports.cashier_id = the user; "All cashiers" reports, id 0,
//     can't be put on one person — they are listed as unassigned, not deducted);
//   • fuel: a closed attendant shift for that attendant with a negative
//     variance (attendant_shifts.variance).
// Over-collections are never paid out. A manager can waive all or part of any
// shortage with a reason (hr_shortage_waivers, keyed by the shortage's source).
// Advances / staff loans come back in equal instalments from their start
// month until repaid; finalising a month records what was taken.
// A finalised month is frozen (hr_payroll_lines) and is what payslips show.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);
const hasCol = (db, t, c) => { try { return db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c); } catch (_) { return false; } };

const ADDITION_KINDS = ['Allowance', 'Overtime', 'Bonus'];
const DEDUCTION_KINDS = ['Deduction'];

// Zambia statutory rates — 2026-12.
const NAPSA_RATE = 0.05;
const NAPSA_CAP = 1221.80;
const NHIMA_RATE = 0.01;
const PAYE_BANDS = [
  { upto: 5100, rate: 0 },
  { upto: 7100, rate: 0.20 },
  { upto: 9200, rate: 0.30 },
  { upto: Infinity, rate: 0.37 },
];

function paye(taxable) {
  let tax = 0, prev = 0, left = Math.max(0, Number(taxable) || 0);
  for (const b of PAYE_BANDS) {
    const slice = Math.min(left, b.upto - prev);
    if (slice <= 0) break;
    tax += slice * b.rate;
    left -= slice; prev = b.upto;
    if (left <= 0) break;
  }
  return r2(tax);
}

function statutoryFor(gross, staff) {
  const g = Number(gross) || 0;
  const napsa = staff.napsa_exempt ? 0 : r2(Math.min(g * NAPSA_RATE, NAPSA_CAP));
  const nhima = staff.nhima_exempt ? 0 : r2(g * NHIMA_RATE);
  const taxable = Math.max(0, g - napsa);
  const payeAmt = staff.paye_exempt ? 0 : paye(taxable);
  return { napsa, nhima, paye: payeAmt };
}

function monthBounds(period) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ''))) throw Object.assign(new Error('Month must look like 2026-12.'), { status: 400 });
  const [y, m] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { from: `${period}-01`, to: last };
}

// Every shortage in the month, per user sync_id. Source keys are stable
// across devices (they use sync_ids), so a waiver made on one PC applies on
// every PC.
function shortagesFor(db, period) {
  const { from, to } = monthBounds(period);
  const byUser = new Map();
  const unassigned = [];
  const add = (userSync, s) => {
    if (!userSync) { unassigned.push(s); return; }
    if (!byUser.has(userSync)) byUser.set(userSync, []);
    byUser.get(userSync).push(s);
  };
  if (hasTable(db, 'cash_reports')) {
    const rows = db.prepare(`
      SELECT cr.sync_id, cr.date, cr.difference, cr.cashier_id, u.sync_id AS user_sync_id
        FROM cash_reports cr LEFT JOIN users u ON u.id = cr.cashier_id
       WHERE cr.deleted_at IS NULL AND cr.date BETWEEN ? AND ? AND cr.difference < -0.004`).all(from, to);
    for (const r of rows) {
      const s = { source_key: `cash_report:${r.sync_id}`, kind: 'Shop cash report', date: r.date, amount: r2(-r.difference) };
      add(r.cashier_id ? r.user_sync_id : null, s);
    }
  }
  if (hasTable(db, 'attendant_shifts') && hasCol(db, 'attendant_shifts', 'variance')) {
    const dateExpr = hasCol(db, 'attendant_shifts', 'shift_date') ? 'COALESCE(s.shift_date, DATE(s.closed_at))' : 'DATE(s.closed_at)';
    const rows = db.prepare(`
      SELECT s.sync_id, ${dateExpr} AS date, s.variance, u.sync_id AS user_sync_id
        FROM attendant_shifts s LEFT JOIN users u ON u.id = s.attendant_user_id
       WHERE s.closed_at IS NOT NULL AND COALESCE(s.status, '') NOT IN ('Open', 'Deleted', 'Void')
         AND s.variance < -0.004 AND ${dateExpr} BETWEEN ? AND ?`).all(from, to);
    for (const r of rows) add(r.user_sync_id, { source_key: `shift:${r.sync_id}`, kind: 'Fuel shift', date: r.date, amount: r2(-r.variance) });
  }
  return { byUser, unassigned };
}

// What each advance still owes, and this month's instalment.
function advanceInstalments(db, staffSync, period) {
  const adv = db.prepare(`SELECT * FROM hr_advances WHERE staff_sync_id = ? AND deleted_at IS NULL AND start_period <= ? ORDER BY date, id`).all(staffSync, period);
  const out = [];
  for (const a of adv) {
    const paid = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS t FROM hr_advance_repayments WHERE advance_sync_id = ? AND deleted_at IS NULL AND period <> ?`).get(a.sync_id, period).t;
    const remaining = r2(a.amount - paid);
    if (remaining <= 0.004) continue;
    const per = r2(a.amount / Math.max(1, Number(a.instalments) || 1));
    out.push({ advance_sync_id: a.sync_id, kind: a.kind, date: a.date, reason: a.reason, amount: a.amount, remaining_before: remaining, instalment: r2(Math.min(per, remaining)) });
  }
  return out;
}

// The month for everyone: a frozen final run if there is one, else a draft.
function payroll(db, period) {
  monthBounds(period);
  const run = db.prepare(`SELECT * FROM hr_payroll_runs WHERE period = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`).get(period);
  if (run) {
    const lines = db.prepare(`SELECT * FROM hr_payroll_lines WHERE run_sync_id = ? AND deleted_at IS NULL ORDER BY name`).all(run.sync_id)
      .map((l) => ({ ...l, details: safeJson(l.details_json) }));
    // Unassigned shortages ("All cashiers" reports) are never deducted, so
    // they are read live for information.
    return { period, status: 'final', run, lines, unassigned: shortagesFor(db, period).unassigned, totals: totalsOf(lines) };
  }
  const { from, to } = monthBounds(period);
  const staff = db.prepare(`SELECT * FROM hr_staff WHERE deleted_at IS NULL
      AND (status = 'Active' OR (end_date IS NOT NULL AND end_date >= ?))
      AND (start_date IS NULL OR start_date <= ?) ORDER BY name`).all(from, to);
  const { byUser, unassigned } = shortagesFor(db, period);
  // Pay approved one person at a time (migration 23, routes/hr.js approve):
  // that person's figures are frozen and paid through the Cash Book; the
  // rest stay live until they are approved too.
  const approved = approvedLines(db, period);
  const lines = staff.map((s) => approved.get(s.sync_id) || lineFor(db, s, period, byUser));
  // Someone approved this month who has since left still shows.
  for (const [sync, l] of approved) if (!staff.some((s) => s.sync_id === sync)) lines.push(l);
  lines.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const paid = lines.filter((l) => l.paid).length;
  const status = !lines.length || !paid ? 'draft' : paid === lines.length ? 'paid' : 'part';
  return { period, status, run: null, lines, unassigned, totals: { ...totalsOf(lines), paid_people: paid, paid_net: r2(lines.filter((l) => l.paid).reduce((t, l) => t + (Number(l.net) || 0), 0)) } };
}

function approvedLines(db, period) {
  const out = new Map();
  if (!hasCol(db, 'hr_payroll_lines', 'approved_at')) return out;
  const rows = db.prepare(`SELECT * FROM hr_payroll_lines WHERE period = ? AND deleted_at IS NULL AND approved_at IS NOT NULL ORDER BY id`).all(period);
  for (const l of rows) {
    out.set(l.staff_sync_id, {
      ...l, details: safeJson(l.details_json) || {},
      paid: { pv_number: l.pv_number, pv_sync_id: l.pv_sync_id, paid_from: l.paid_from, pay_date: l.pay_date, approved_by: l.approved_by, approved_at: l.approved_at },
    });
  }
  return out;
}

function shortagePlansFor(db, staffSync, period) {
  // Active plans for this person this month. A plan is active when
  // start_period <= period < start_period + instalments.
  if (!hasTable(db, 'hr_shortage_plans')) return new Map();
  const [cy, cm] = period.split('-').map(Number);
  const out = new Map();
  for (const p of db.prepare(`SELECT * FROM hr_shortage_plans WHERE staff_sync_id = ? AND deleted_at IS NULL`).all(staffSync)) {
    const [sy, sm] = String(p.start_period || '').split('-').map(Number);
    if (!sy || !sm) continue;
    const elapsed = (cy - sy) * 12 + (cm - sm);
    const n = Math.max(1, Number(p.instalments) || 1);
    const per = r2(p.total / n);
    out.set(p.source_key, {
      plan_sync_id: p.sync_id, total: p.total, instalments: n, start_period: p.start_period,
      elapsed, instalment: per, note: p.note,
      active: elapsed >= 0 && elapsed < n,
    });
  }
  return out;
}

function lineFor(db, s, period, byUser) {
  const adj = db.prepare(`SELECT * FROM hr_adjustments WHERE staff_sync_id = ? AND period = ? AND deleted_at IS NULL ORDER BY id`).all(s.sync_id, period);
  const additions = adj.filter((a) => ADDITION_KINDS.includes(a.kind));
  const otherDed = adj.filter((a) => DEDUCTION_KINDS.includes(a.kind));
  const waivers = new Map();
  for (const w of db.prepare(`SELECT * FROM hr_shortage_waivers WHERE staff_sync_id = ? AND deleted_at IS NULL ORDER BY id`).all(s.sync_id)) {
    const existing = waivers.get(w.source_key) || { amount: 0, reasons: [], sync_ids: [] };
    existing.amount = r2(existing.amount + w.amount);
    existing.reasons.push(w.reason);
    existing.sync_ids.push(w.sync_id);
    waivers.set(w.source_key, existing);
  }
  const plans = shortagePlansFor(db, s.sync_id, period);
  const shortages = (s.user_sync_id ? byUser.get(s.user_sync_id) || [] : []).map((x) => {
    const w = waivers.get(x.source_key);
    const waived = r2(Math.min(x.amount, w ? w.amount : 0));
    const plan = plans.get(x.source_key) || null;
    // While a plan exists for a shortage, the full amount is NOT deducted this
    // month: the plan's monthly instalment comes off instead (listed below).
    const deducted = plan ? 0 : r2(x.amount - waived);
    return { ...x, waived,
      waiver_reason: w ? w.reasons.filter(Boolean).join(' · ') : null,
      waiver_sync_ids: w ? w.sync_ids : [],
      plan, deducted };
  });
  // Monthly plan instalments for this person this month (one per active plan).
  const planLines = [];
  for (const [sourceKey, p] of plans) {
    if (!p.active) continue;
    planLines.push({ source_key: sourceKey, plan_sync_id: p.plan_sync_id,
      total: p.total, instalments: p.instalments, start_period: p.start_period,
      elapsed: p.elapsed, amount: p.instalment, note: p.note });
  }
  const adv = advanceInstalments(db, s.sync_id, period);
  const basic = r2(s.basic_salary);
  const add = r2(additions.reduce((t, a) => t + a.amount, 0));
  const gross = r2(basic + add);
  const { napsa, nhima, paye: payeAmt } = statutoryFor(gross, s);
  const shortTotal = r2(shortages.reduce((t, x) => t + x.deducted, 0));
  const planTotal = r2(planLines.reduce((t, p) => t + p.amount, 0));
  const advTotal = r2(adv.reduce((t, a) => t + a.instalment, 0));
  const other = r2(otherDed.reduce((t, a) => t + a.amount, 0));
  const net = r2(gross - napsa - nhima - payeAmt - shortTotal - planTotal - advTotal - other);
  return {
    staff_sync_id: s.sync_id, name: s.name, job_title: s.job_title, user_sync_id: s.user_sync_id,
    basic, additions: add, gross,
    napsa, nhima, paye: payeAmt,
    shortages: shortTotal, shortage_plan: planTotal,
    advance: advTotal, other_deductions: other, net,
    details: { additions, other_deductions: otherDed, shortages, shortage_plans: planLines, advances: adv, below_zero: net < 0 },
  };
}

function totalsOf(lines) {
  const sum = (k) => r2(lines.reduce((t, l) => t + (Number(l[k]) || 0), 0));
  return {
    people: lines.length,
    gross: sum('gross'),
    napsa: sum('napsa'), nhima: sum('nhima'), paye: sum('paye'),
    shortages: sum('shortages'), shortage_plan: sum('shortage_plan'),
    advance: sum('advance'), other_deductions: sum('other_deductions'),
    net: sum('net'),
  };
}

function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } }

module.exports = { payroll, approvedLines, shortagesFor, advanceInstalments, monthBounds, statutoryFor, paye, ADDITION_KINDS, DEDUCTION_KINDS, r2 };
