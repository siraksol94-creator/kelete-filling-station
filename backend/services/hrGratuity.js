// Gratuity for staff on fixed contracts (decision 2026-12-30).
//
//   gratuity = basic pay earned in the contract × gratuity %
//
// Basic pay earned is what was really paid: every paid month's basic salary
// less approved absence (hr_payroll_lines). Allowances are not counted. Months
// from before Kelete's payroll come from one figure on the staff record
// (gratuity_basic_before, up to and including gratuity_before_to).
//
// Each person is paid at the end of the contract ('End') or after every 12
// months of it ('Yearly', the last part being whatever is left). Someone who
// leaves early gets the part up to the day they left.
//
// A request (hr_gratuities) keeps the months it covers. A month covered by a
// request that was not declined is never counted again, whatever is changed on
// the contract afterwards, so nobody is paid twice for the same month.
//
// Tax is not worked out here: Accounts enters it when paying.
const { r2, safeJson } = require('./hrPayroll');

const LAW_PERCENT = 25;
const ym = (d) => String(d).slice(0, 7);
const nextMonth = (p, n = 1) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
function monthsBetween(from, to) { const out = []; for (let p = from; p <= to; p = nextMonth(p)) out.push(p); return out; }
const dayBefore = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
// The same day n years on; 29 February becomes 1 March in an ordinary year.
function addYears(d, n) { const [y, m, x] = d.split('-').map(Number); return new Date(Date.UTC(y + n, m - 1, x)).toISOString().slice(0, 10); }

const isFixed = (s) => s.contract_type === 'Fixed' && !!s.contract_start && !!s.contract_end;
const endOf = (s) => (s.status === 'Left' && s.end_date && s.end_date < s.contract_end ? s.end_date : s.contract_end);

// The parts of the contract that are each paid once: { from, to, months }.
function partsOf(s) {
  const end = endOf(s), out = [];
  if (!isFixed(s) || end < s.contract_start) return out;
  if (s.gratuity_when !== 'Yearly') return [{ from: s.contract_start, to: end, months: monthsBetween(ym(s.contract_start), ym(end)) }];
  for (let n = 0; ; n += 1) {
    const from = addYears(s.contract_start, n), next = addYears(s.contract_start, n + 1);
    const last = next > end;
    // A month belongs to one part only: the one that starts in it, or runs on into it at the very end.
    out.push({ from, to: last ? end : dayBefore(next), months: monthsBetween(ym(from), last ? ym(end) : nextMonth(ym(next), -1)) });
    if (last) return out;
  }
}

// Basic less absence for each paid month.
function earnedByMonth(db, staffSync) {
  const out = new Map();
  for (const l of db.prepare('SELECT period, basic, absence FROM hr_payroll_lines WHERE staff_sync_id = ? AND deleted_at IS NULL ORDER BY id').all(staffSync)) {
    out.set(l.period, r2(Math.max(0, (Number(l.basic) || 0) - (Number(l.absence) || 0))));
  }
  return out;
}
const liveRows = (db, staffSync) => db.prepare("SELECT * FROM hr_gratuities WHERE staff_sync_id = ? AND deleted_at IS NULL AND status <> 'Declined' ORDER BY id").all(staffSync);

// What this person has built up and not yet asked for, part by part.
function gratuityFor(db, s, today) {
  if (!isFixed(s)) return [];
  const rows = liveRows(db, s.sync_id), earned = earnedByMonth(db, s.sync_id);
  const covered = (p) => rows.some((r) => p >= r.from_period && p <= r.to_period);
  const before = Number(s.gratuity_basic_before) || 0, upTo = s.gratuity_before_to || '';
  const percent = Number(s.gratuity_percent ?? LAW_PERCENT);
  const out = [];
  for (const part of partsOf(s)) {
    const months = part.months.filter((p) => !covered(p));
    if (!months.length) continue;
    // Contract years that ended before Kelete's payroll began were settled outside it.
    if (upTo && part.months[part.months.length - 1] < upTo) continue;
    const useBefore = !!upTo && months.includes(upTo);
    const own = months.filter((p) => !(useBefore && p <= upTo));
    const lines = own.filter((p) => earned.has(p)).map((p) => ({ period: p, basic: earned.get(p) }));
    const ended = part.to <= today;
    const basic = r2(lines.reduce((t, l) => t + l.basic, 0) + (useBefore ? before : 0));
    out.push({
      from: part.from, to: part.to, from_period: months[0], to_period: months[months.length - 1],
      percent, basic, amount: r2(basic * percent / 100), lines, before: useBefore ? { up_to: upTo, basic: r2(before) } : null,
      // Months that should have been paid by now and are not on any paid payroll.
      missing: own.filter((p) => !earned.has(p) && (ended || p < ym(today))),
      state: ended ? 'due' : part.from <= today ? 'building' : 'later',
    });
  }
  return out;
}

// Has a month this request counted been undone or paid differently since?
function changedSince(db, row) {
  const earned = earnedByMonth(db, row.staff_sync_id);
  return ((safeJson(row.details_json) || {}).lines || []).some((l) => r2(earned.has(l.period) ? earned.get(l.period) : -1) !== r2(l.basic));
}

// The paid gratuity that counted this month's pay, if any (for one person, or anybody).
// That month can't be undone until the gratuity is.
function paidUsing(db, period, staffSync = null) {
  return db.prepare("SELECT g.*, s.name FROM hr_gratuities g LEFT JOIN hr_staff s ON s.sync_id = g.staff_sync_id WHERE g.deleted_at IS NULL AND g.status = 'Paid' AND g.from_period <= ? AND g.to_period >= ?").all(period, period)
    .find((g) => (!staffSync || g.staff_sync_id === staffSync) && ((safeJson(g.details_json) || {}).lines || []).some((l) => l.period === period)) || null;
}
const paidMessage = (g) => `${g.name || 'Somebody'}'s gratuity (${g.pv_number || 'paid'}) was worked out from this month's pay. Undo that gratuity first.`;

// Gratuity built up under the contract as it is that a changed contract would
// no longer count, in Kwacha. Changing the dates for a renewal must not lose it.
function lostByChange(db, before, after, today) {
  const kept = new Set(partsOf(after).flatMap((p) => p.months));
  return r2(gratuityFor(db, before, today).reduce((t, p) => {
    const basic = p.lines.filter((l) => !kept.has(l.period)).reduce((n, l) => n + l.basic, 0) + (p.before && !kept.has(p.before.up_to) ? p.before.basic : 0);
    return t + r2(basic * p.percent / 100);
  }, 0));
}

// A request still on its way that the changed contract would leave behind: if
// it were declined, its months could not be asked for again.
function pendingOutside(db, after) {
  const kept = new Set(partsOf(after).flatMap((p) => p.months));
  return liveRows(db, after.sync_id).find((g) => {
    const d = safeJson(g.details_json) || {};
    return g.status !== 'Paid' && [...(d.lines || []).map((l) => l.period), ...(d.before ? [d.before.up_to] : [])].some((p) => !kept.has(p));
  }) || null;
}

module.exports = { paidUsing, paidMessage, pendingOutside, lostByChange, LAW_PERCENT, isFixed, partsOf, gratuityFor, changedSince, addYears };
