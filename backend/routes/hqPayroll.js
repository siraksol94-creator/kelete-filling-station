// HQ approves and pays the branches' payrolls (decision 2026-12-28).
//
// Each branch's HR prepares its month and sends it (routes/hr.js, submit).
// Here HQ sees every branch, opens the figures and attendance that were sent,
// and approves or returns them. Approving pays everyone from HQ's Cash Book —
// it is HQ's expense, not the branch's — and freezes the month at the branch.
// Staff advances and NAPSA / NHIMA / PAYE for a branch are paid here too.
//
//   GET  /api/hq/payroll/:period                       every branch
//   GET  /api/hq/payroll/:slug/:period                 one branch, in full
//   POST /api/hq/payroll/:slug/:period/approve|return|undo
//   POST /api/hq/payroll/:slug/:period/absence         approve / remove one
//   POST /api/hq/payroll/:slug/:period/remit[/undo]
//   POST /api/hq/payroll/advances/:slug/:sync/approve|decline|undo
//
// Needs the HRApprove right at HQ (Administrators have it). "View" alone may
// look; deciding needs Add or Edit; undoing a payment is for Administrators.
const router = require('express').Router();
const db = require('../config/database');
const { auth, requirePagePerm, isActiveAdmin } = require('../middleware/auth');
const { businessDate } = require('../config/businessTime');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { payroll, latestSubmission, withAbsence, totalsOf, safeJson, ABSENCE_KIND, monthBounds, r2 } = require('../services/hrPayroll');
const { postVoucher, cancelVoucher, salaryDescription, remittanceDescription, method } = require('../services/hrCashBook');
const flow = require('../services/hrPayrollFlow');
const attendance = require('../services/hrAttendance');
const { overdraw } = require('./hr');

const fail = (res, status, error, code) => res.status(status).json(code ? { error, code } : { error });
const refuse = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (e) { fail(res, e.status || 500, e.message); } };
const who = (req) => [req.user.firstName || req.user.name, req.user.lastName].filter(Boolean).join(' ') || req.user.email || 'HQ';
const ymd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (p) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

router.use(auth, (req, res, next) => (flow.isBranchBook(req)
  ? fail(res, 403, 'Payroll is approved at HQ.', 'HQ_ONLY') : next()), requirePagePerm('HRApprove'));

const mayDecide = (req, res, next) => {
  if (isActiveAdmin(req)) return next();
  const u = db.prepare('SELECT permissions, status FROM users WHERE id = ? AND deleted_at IS NULL').get(req.user.id);
  const p = safeJson(u && u.permissions) || [];
  if (u && (!u.status || u.status === 'Active') && ['All', 'Full Access', 'HRApprove', 'HRApprove:Add', 'HRApprove:Edit'].some((k) => p.includes(k))) return next();
  return fail(res, 403, 'You can look at branch payrolls but not approve them.');
};
const adminOnly = (req, res, next) => (isActiveAdmin(req) ? next() : fail(res, 403, 'Only an Administrator can undo an HQ payment.'));

const active = () => listTenants().filter((t) => Number(t.is_active ?? 1) !== 0);
function branchName(t, bdb) {
  try { return bdb.prepare('SELECT business_name FROM business_settings ORDER BY id ASC LIMIT 1').get()?.business_name || t.business_name || t.name || t.slug; }
  catch (_) { return t.business_name || t.name || t.slug; }
}
function open(slug) {
  const t = active().find((x) => x.slug === slug);
  if (!t) throw refuse(404, 'Branch not found.');
  const bdb = getTenantDb(slug);
  return { slug, bdb, name: branchName(t, bdb) };
}
const tenantOf = (row) => (row && row.tenant_id) || null;

function pendingAdvances(b) {
  return b.bdb.prepare(`SELECT a.*, s.name, s.job_title, s.basic_salary FROM hr_advances a LEFT JOIN hr_staff s ON s.sync_id = a.staff_sync_id
    WHERE a.deleted_at IS NULL AND a.status = 'Requested' ORDER BY a.date, a.id`).all().map((a) => ({ ...a, branch_slug: b.slug, branch_name: b.name }));
}

// Advances HQ paid in this month, so a mistake can be undone before any is repaid.
function paidAdvances(b, period) {
  return b.bdb.prepare(`SELECT a.*, s.name, s.job_title, EXISTS (SELECT 1 FROM hr_advance_repayments r WHERE r.advance_sync_id = a.sync_id AND r.deleted_at IS NULL) AS repaying
    FROM hr_advances a LEFT JOIN hr_staff s ON s.sync_id = a.staff_sync_id
    WHERE a.deleted_at IS NULL AND a.status = 'Approved' AND a.paid_book = 'hq' AND substr(a.date, 1, 7) = ? ORDER BY a.date DESC, a.id DESC`).all(period).map((a) => ({ ...a, branch_slug: b.slug, branch_name: b.name }));
}

// What HQ calls the state of a month at a branch.
function stateOf(p) {
  if (p.submission && p.submission.status === 'Submitted') return 'waiting';
  if (p.submission && p.submission.status === 'Approved') return 'approved';
  if (p.status === 'paid' || p.status === 'final') return 'approved';
  if (p.submission && p.submission.status === 'Returned') return 'returned';
  return 'not_sent';
}

// ── Advances a branch has asked for ─────────────────────────────────────────
// (Before the /:slug/:period routes, which would otherwise match.)
function advance(b, sync, wanted) {
  const a = b.bdb.prepare('SELECT * FROM hr_advances WHERE sync_id = ? AND deleted_at IS NULL').get(sync);
  if (!a) throw refuse(404, 'That advance was not found. The branch may have removed it.');
  if (a.status !== wanted) throw refuse(409, wanted === 'Requested' ? 'This advance has already been decided.' : 'This advance is not approved.');
  return { a, person: b.bdb.prepare('SELECT * FROM hr_staff WHERE sync_id = ?').get(a.staff_sync_id) };
}
router.post('/advances/:slug/:sync/approve', mayDecide, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a, person } = advance(b, req.params.sync, 'Requested');
  const { paid_from, date, force_overdraw } = req.body || {};
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const sub = latestSubmission(b.bdb, a.start_period);
  if (sub && ['Submitted', 'Approved'].includes(sub.status)) return fail(res, 409, `Repayments start in ${monthLabel(a.start_period)}, but that payroll is already ${sub.status === 'Approved' ? 'approved' : 'waiting for approval'}. Decline it and ask the branch to start from a later month.`);
  if (!force_overdraw) { const short = overdraw(req, paid_from, a.amount); if (short) return fail(res, 409, short); }
  const pv = db.transaction(() => {
    const v = postVoucher(db, req, { paidTo: person.name, category: 'Staff advances', amount: a.amount, date: d, paidFrom: paid_from,
      description: `Staff ${String(a.kind || 'Advance').toLowerCase()} · ${b.name} — ${person.name}${a.reason ? ` (${a.reason})` : ''}: paid back from pay over ${a.instalments} month${a.instalments === 1 ? '' : 's'} from ${monthLabel(a.start_period)} · HR & Payroll` });
    flow.patch(b.bdb, 'hr_advances', a.sync_id, { status: 'Approved', date: d, decided_by: who(req), decided_at: new Date().toISOString(), decision_note: null,
      pv_sync_id: v.pv_sync_id, pv_number: v.pv_number, paid_from: v.paid_from, paid_book: 'hq' });
    return v;
  })();
  res.json({ ok: true, pv_number: pv.pv_number });
}));
router.post('/advances/:slug/:sync/decline', mayDecide, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a } = advance(b, req.params.sync, 'Requested');
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return fail(res, 400, 'Say why, so the branch knows.');
  flow.patch(b.bdb, 'hr_advances', a.sync_id, { status: 'Declined', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: reason });
  res.json({ ok: true });
}));
router.post('/advances/:slug/:sync/undo', adminOnly, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a, person } = advance(b, req.params.sync, 'Approved');
  if (b.bdb.prepare('SELECT 1 FROM hr_advance_repayments WHERE advance_sync_id = ? AND deleted_at IS NULL').get(a.sync_id)) return fail(res, 409, 'Repayments have already been taken from pay; it cannot be undone.');
  const sub = latestSubmission(b.bdb, a.start_period);
  if (sub && sub.status === 'Submitted') return fail(res, 409, 'A payroll that takes a repayment for it is waiting for approval. Return that payroll first.');
  db.transaction(() => {
    cancelVoucher(db, req, a.pv_sync_id, `HR: advance to ${person?.name || 'staff'} at ${b.name} undone`);
    flow.patch(b.bdb, 'hr_advances', a.sync_id, { status: 'Requested', decided_by: null, decided_at: null, pv_sync_id: null, pv_number: null, paid_from: null, paid_book: null });
  })();
  res.json({ ok: true });
}));

// ── Every branch, one month ─────────────────────────────────────────────────
router.get('/:period', wrap((req, res) => {
  const { period } = req.params;
  monthBounds(period);
  const branches = [], advances = [], paid = [];
  for (const t of active()) {
    try {
      const b = open(t.slug);
      const p = payroll(b.bdb, period);
      branches.push({ slug: b.slug, name: b.name, state: stateOf(p), submission: p.submission, totals: p.totals });
      advances.push(...pendingAdvances(b));
      paid.push(...paidAdvances(b, period));
    } catch (e) {
      branches.push({ slug: t.slug, name: t.business_name || t.slug, state: 'error', error: e.message });
    }
  }
  const rank = { waiting: 0, returned: 1, not_sent: 2, approved: 3, error: 4 };
  branches.sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
  res.json({ period, branches, advances, paid_advances: paid });
}));

// ── One branch's month ──────────────────────────────────────────────────────
function detail(b, period) {
  const p = payroll(b.bdb, period);
  const staff = b.bdb.prepare('SELECT * FROM hr_staff WHERE deleted_at IS NULL').all();
  return { branch: { slug: b.slug, name: b.name }, state: stateOf(p), ...p, staff,
    attendance: attendance.monthAttendance(b.bdb, period, attendance.staffForMonth(b.bdb, period)),
    remittances: flow.remittanceSummary(b.bdb, period) };
}
router.get('/:slug/:period', wrap((req, res) => {
  monthBounds(req.params.period);
  res.json(detail(open(req.params.slug), req.params.period));
}));

const waiting = (b, period) => {
  monthBounds(period);
  const s = latestSubmission(b.bdb, period);
  if (!s || s.status !== 'Submitted') throw refuse(409, s && s.status === 'Approved' ? 'This payroll is already approved.' : 'This payroll is not waiting for approval. The branch may have taken it back.');
  return s;
};

router.post('/:slug/:period/approve', mayDecide, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const s = waiting(b, period);
  const { paid_from, date, force_overdraw, submission } = req.body || {};
  // The screen says which figures it is approving: the branch may have taken
  // them back and sent others since they were opened.
  if (submission && submission !== s.sync_id) return fail(res, 409, 'The branch has sent new figures since you opened this. Look at them first.');
  if (r2(req.body?.net) !== r2(s.total_net)) return fail(res, 409, 'The figures have changed since you opened this. Look at them first.');
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const lines = (safeJson(s.snapshot_json)?.lines || []).filter((l) => !l.paid);
  if (!force_overdraw) {
    const short = overdraw(req, paid_from, lines.reduce((t, l) => t + Math.max(0, l.net), 0));
    if (short) return fail(res, 409, short);
  }
  const by = who(req), at = new Date().toISOString();
  const stamp = () => flow.branchStamp(b.bdb, tenantOf(s));
  db.transaction(() => {
    const vouchers = lines.map((l) => (l.net > 0.004
      ? postVoucher(db, req, { paidTo: l.name, description: salaryDescription(l, monthLabel(period), b.name), category: 'Salaries', amount: l.net, date: d, paidFrom: paid_from })
      : null));
    b.bdb.transaction(() => {
      lines.forEach((l, i) => flow.freezeLine(b.bdb, stamp, period, l, vouchers[i], { paidFrom: method(paid_from), book: 'hq', date: d, by, at }));
      flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { status: 'Approved', decided_by: by, decided_at: at, paid_from: method(paid_from), pay_date: d });
    })();
  })();
  res.json(detail(b, period));
}));

router.post('/:slug/:period/return', mayDecide, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const s = waiting(b, period);
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return fail(res, 400, 'Say what needs fixing, so the branch knows.');
  flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { status: 'Returned', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: reason });
  res.json(detail(b, period));
}));

// Undo an approval: HQ's payments are cancelled and the month goes back to
// the branch, as if it had been returned.
router.post('/:slug/:period/undo', adminOnly, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const s = latestSubmission(b.bdb, period);
  if (!s || s.status !== 'Approved') return fail(res, 404, 'This payroll is not approved.');
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return fail(res, 400, 'Say why it is undone, so the branch knows.');
  const remitted = flow.remittanceSummary(b.bdb, period).kinds.filter((k) => k.paid).map((k) => k.kind);
  if (remitted.length) return fail(res, 409, `${remitted.join(', ')} for this month has been paid. Undo that first.`);
  // Only what this approval paid: pay approved the old way, from the branch's own book, stays.
  const lines = b.bdb.prepare(`SELECT * FROM hr_payroll_lines WHERE period = ? AND deleted_at IS NULL AND approved_at = ? AND paid_book = 'hq'`).all(period, s.decided_at);
  db.transaction(() => {
    for (const l of lines) cancelVoucher(db, req, l.pv_sync_id, `HR: ${b.name} payroll for ${period} undone — ${reason}`);
    b.bdb.transaction(() => {
      const now = b.bdb.prepare("SELECT datetime('now') AS t").get().t;
      for (const l of lines) {
        flow.patch(b.bdb, 'hr_payroll_lines', l.sync_id, { deleted_at: now });
        b.bdb.prepare(`UPDATE hr_advance_repayments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE staff_sync_id = ? AND period = ? AND deleted_at IS NULL`).run(l.staff_sync_id, period);
      }
      flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { status: 'Returned', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: `Approval undone: ${reason}` });
    })();
  })();
  res.json(detail(b, period));
}));

// HQ approves (or takes off) an absence deduction on a payroll that is waiting.
// Body: { staff_sync_id, amount, note }; amount 0 removes it.
router.post('/:slug/:period/absence', mayDecide, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const s = waiting(b, period);
  const { staff_sync_id, note } = req.body || {};
  const amount = r2(req.body?.amount);
  const snap = safeJson(s.snapshot_json);
  const i = snap.lines.findIndex((l) => l.staff_sync_id === staff_sync_id && !l.paid);
  if (i < 0) return fail(res, 404, 'That person is not on this payroll.');
  if (!(amount >= 0) || amount > snap.lines[i].basic) return fail(res, 400, `Between K0 and the basic salary (K${snap.lines[i].basic.toFixed(2)}).`);
  const staff = b.bdb.prepare('SELECT * FROM hr_staff WHERE sync_id = ?').get(staff_sync_id);
  b.bdb.transaction(() => {
    b.bdb.prepare(`UPDATE hr_adjustments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE staff_sync_id = ? AND period = ? AND kind = ? AND deleted_at IS NULL`).run(staff_sync_id, period, ABSENCE_KIND);
    const rows = amount > 0 ? [flow.insertInto(b.bdb, 'hr_adjustments', { ...flow.branchStamp(b.bdb, tenantOf(s)), staff_sync_id, period, kind: ABSENCE_KIND, amount, note: note ? String(note).trim() : null, created_by: `${who(req)} (HQ)` })] : [];
    snap.lines[i] = withAbsence(snap.lines[i], staff, rows);
    const t = totalsOf(snap.lines);
    flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { snapshot_json: JSON.stringify(snap), total_gross: t.gross, total_net: t.net });
  })();
  res.json(detail(b, period));
}));

// ── NAPSA / NHIMA / PAYE for a branch, from HQ's book ───────────────────────
router.post('/:slug/:period/remit', mayDecide, wrap((req, res) => {
  const { period } = req.params;
  monthBounds(period);
  const b = open(req.params.slug);
  const { kind, paid_from, date, reference, force_overdraw } = req.body || {};
  const row = flow.remittanceSummary(b.bdb, period).kinds.find((k) => k.kind === kind);
  if (!row) return fail(res, 400, 'Pick NAPSA, NHIMA or PAYE.');
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  if (row.paid) return fail(res, 409, `${kind} for ${monthLabel(period)} is already paid.`);
  if (!(row.total > 0.004)) return fail(res, 400, `Nothing to pay for ${kind}. Approve the payroll first.`);
  if (!force_overdraw) { const short = overdraw(req, paid_from, row.total); if (short) return fail(res, 409, short); }
  const ref = reference ? String(reference).trim() : null;
  db.transaction(() => {
    const pv = postVoucher(db, req, { paidTo: kind === 'PAYE' ? 'Zambia Revenue Authority' : kind, category: kind, amount: row.total, date: d, paidFrom: paid_from,
      description: remittanceDescription(kind, monthLabel(period), row.employee, row.employer, ref, b.name) });
    flow.insertInto(b.bdb, 'hr_remittances', { ...flow.branchStamp(b.bdb, tenantOf(latestSubmission(b.bdb, period))), period, kind,
      employee_portion: row.employee, employer_portion: row.employer, total: row.total, paid_at: d, paid_from: pv.paid_from, paid_book: 'hq',
      reference: ref, pv_sync_id: pv.pv_sync_id, pv_number: pv.pv_number, remitted_by: who(req) });
  })();
  res.json(detail(b, period));
}));
router.post('/:slug/:period/remit/undo', adminOnly, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const paid = flow.remittanceSummary(b.bdb, period).kinds.find((k) => k.kind === req.body?.kind)?.paid;
  if (!paid) return fail(res, 404, 'That has not been paid.');
  if (paid.paid_book !== 'hq') return fail(res, 409, 'This was paid from the branch\'s own Cash Book, before HQ approvals.');
  db.transaction(() => {
    cancelVoucher(db, req, paid.pv_sync_id, `HR: ${paid.kind} for ${b.name}, ${period} undone`);
    flow.patch(b.bdb, 'hr_remittances', paid.sync_id, { deleted_at: b.bdb.prepare("SELECT datetime('now') AS t").get().t });
  })();
  res.json(detail(b, period));
}));

module.exports = router;
