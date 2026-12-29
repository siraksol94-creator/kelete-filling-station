// What one person owes the business and can pay back in cash (2026-12-28):
// shortages, shortage plans, advances and loans, and other deductions.
//
// Whatever a payroll has already taken, or will take because it is with HQ or
// Accounts, is not owed any more and cannot be paid a second time in cash.
const { payroll, cashPaid, fixedMonths, planTaken, shortagePlansFor, shortagesFor, r2 } = require('./hrPayroll');

// period: the month on screen. Shortages and other deductions belong to one
// month; plans and advances are listed whole, whatever the month.
function debtsFor(db, staffSync, period) {
  const fixed = fixedMonths(db, staffSync);
  const cash = cashPaid(db, staffSync);
  const pending = [...fixed.values()].filter((m) => m.pending);
  const out = [];
  const add = (d) => { if (d.left > 0.01) out.push({ ...d, left: r2(d.left), waiting: r2(d.waiting || 0) }); };

  const line = fixed.has(period) ? null : payroll(db, period).lines.find((l) => l.staff_sync_id === staffSync);
  for (const s of line?.details.shortages || []) add({ key: s.source_key, label: `${s.kind} shortage ${s.date}`, date: s.date, left: s.deducted });

  for (const [source, p] of shortagePlansFor(db, staffSync, period)) {
    const sum = (list) => list.reduce((t, m) => t + planTaken(m.details, p.plan_sync_id), 0);
    add({ key: source, plan_sync_id: p.plan_sync_id, label: `Shortage spread over ${p.instalments} months from ${p.start_period}`, date: `${p.start_period}-01`,
      left: p.total - p.paid - sum([...fixed.values()]), waiting: sum(pending) });
  }

  for (const a of db.prepare("SELECT * FROM hr_advances WHERE staff_sync_id = ? AND deleted_at IS NULL AND COALESCE(status, 'Approved') = 'Approved'").all(staffSync)) {
    const taken = db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM hr_advance_repayments WHERE advance_sync_id = ? AND deleted_at IS NULL').get(a.sync_id).t;
    const waiting = pending.reduce((t, m) => t + (m.details.advances || []).filter((x) => x.advance_sync_id === a.sync_id).reduce((x, y) => x + y.instalment, 0), 0);
    add({ key: `advance:${a.sync_id}`, label: `${a.kind} ${a.date}`, date: a.date, left: a.amount - taken - waiting - (cash.bySource.get(`advance:${a.sync_id}`) || 0), waiting });
  }

  for (const o of line?.details.other_deductions || []) add({ key: `adjustment:${o.sync_id}`, label: `Deduction${o.note ? ` — ${o.note}` : ''}`, date: `${period}-01`, left: o.amount });

  out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return out;
}

// Shortages listed like loans: how much, repaid (from pay or in cash), left,
// and each cash payment. This month's, and any other on a plan or paid in cash.
function shortageDebts(db, period) {
  const { byUser } = shortagesFor(db, period);
  const payments = paymentsByKey(db);
  const out = [];
  for (const s of db.prepare('SELECT * FROM hr_staff WHERE deleted_at IS NULL ORDER BY name').all()) {
    const found = new Map(((s.user_sync_id && byUser.get(s.user_sync_id)) || []).map((x) => [x.source_key, x]));
    const plans = shortagePlansFor(db, s.sync_id, period);
    const paid = [...payments.values()].flat().filter((p) => p.staff_sync_id === s.sync_id && /^(cash_report|shift):/.test(p.source_key));
    for (const key of [...plans.keys(), ...paid.map((p) => p.source_key)]) if (!found.has(key)) { const x = shortageOf(db, key); if (x) found.set(key, x); }
    if (!found.size) continue;
    const months = [...fixedMonths(db, s.sync_id).values()];
    for (const x of found.values()) {
      const key = x.source_key, plan = plans.get(key) || null;
      const waived = db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM hr_shortage_waivers WHERE staff_sync_id = ? AND source_key = ? AND deleted_at IS NULL').get(s.sync_id, key).t;
      const amount = r2(x.amount - waived);
      if (!(amount > 0)) continue;
      const taken = (list) => list.reduce((t, m) => t
        + (m.details.shortages || []).filter((y) => y.source_key === key).reduce((a, y) => a + (Number(y.deducted) || 0), 0)
        + (m.details.shortage_plans || []).filter((y) => y.source_key === key).reduce((a, y) => a + (Number(y.amount) || 0), 0), 0);
      const list = payments.get(key) || [];
      const repaid = r2(taken(months.filter((m) => !m.pending)) + list.reduce((t, p) => t + p.amount, 0));
      const left = r2(Math.max(0, amount - repaid));
      out.push({ key, staff_sync_id: s.sync_id, name: s.name, what: `${x.kind} shortage`, date: x.date, amount, waived: r2(waived), repaid,
        left: left > 0.01 ? left : 0, waiting: r2(taken(months.filter((m) => m.pending))),
        plan: plan && { instalments: plan.instalments, each: r2(plan.total / plan.instalments), start_period: plan.start_period }, payments: list });
    }
  }
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// One shortage by its key, whatever its month.
function shortageOf(db, key) {
  const [type, sync] = key.split(':');
  const r = type === 'cash_report'
    ? db.prepare('SELECT date, -difference AS amount FROM cash_reports WHERE sync_id = ? AND deleted_at IS NULL').get(sync)
    : db.prepare('SELECT COALESCE(shift_date, DATE(closed_at)) AS date, -variance AS amount FROM attendant_shifts WHERE sync_id = ?').get(sync);
  return r && r.amount > 0 ? { source_key: key, kind: type === 'cash_report' ? 'Shop cash report' : 'Fuel shift', date: r.date, amount: r2(r.amount) } : null;
}

// Every cash payment, by the debt it was for.
function paymentsByKey(db) {
  const out = new Map();
  for (const p of db.prepare('SELECT staff_sync_id, source_key, amount, date, cr_number, paid_into FROM hr_debt_payments WHERE deleted_at IS NULL ORDER BY id').all()) out.set(p.source_key, [...(out.get(p.source_key) || []), p]);
  return out;
}

// Cash payments, one per receipt, newest first.
function paymentsFor(db, staffSync) {
  return db.prepare(`SELECT cr_sync_id, cr_number, date, paid_into, note, received_by, ROUND(SUM(amount), 2) AS amount, GROUP_CONCAT(label, ', ') AS labels
    FROM hr_debt_payments WHERE staff_sync_id = ? AND deleted_at IS NULL GROUP BY cr_sync_id ORDER BY MAX(id) DESC`).all(staffSync);
}

// Pay fixed after this payment was worked out with it, so the payment must stay.
function fixedSince(db, staffSync, createdAt) {
  const t = Date.parse(`${createdAt.replace(' ', 'T')}Z`);
  for (const [period, m] of fixedMonths(db, staffSync)) if (Date.parse(String(m.at).replace(' ', 'T')) >= t) return period;
  return null;
}

module.exports = { shortageDebts, paymentsByKey, debtsFor, paymentsFor, fixedSince };
