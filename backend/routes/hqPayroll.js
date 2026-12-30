// HQ approves the branches' payrolls, then Accounts pays them (decision 2026-12-28).
//
// Each branch's HR prepares its month and sends it (routes/hr.js, submit).
// Here HQ sees every branch, opens the figures and attendance that were sent,
// and approves or returns them. An approved month is with Accounts, who pay
// everybody or some at a time from HQ's Cash Book — it is HQ's expense, not
// the branch's. The branch sees each step.
// Staff advances and NAPSA / NHIMA / PAYE for a branch are paid here too.
// Head Office's own staff are 'hq' in place of a branch: nobody approves them
// here (HQ's HR sends them, routes/hr.js), Accounts pays them, and only those
// who may pay see them.
//
//   GET  /api/hq/payroll/:period                       every branch
//   GET  /api/hq/payroll/:slug/:period                 one branch, in full
//   POST /api/hq/payroll/:slug/:period/approve|pay|return|undo
//   POST /api/hq/payroll/:slug/:period/absence         approve / remove one
//   POST /api/hq/payroll/:slug/:period/remit[/undo]
//   POST /api/hq/payroll/advances/:slug/:sync/approve|pay|decline|undo
//   POST /api/hq/payroll/gratuities/:slug/:sync/approve|pay|tax|decline|undo
//
// HRApprove decides, HRPay (Accounts) pays; Administrators do both. "View" alone
// may look, the rest needs Add or Edit; undoing a payment is for Administrators.
const router = require('express').Router();
const db = require('../config/database');
const { auth, isActiveAdmin } = require('../middleware/auth');
const { businessDate } = require('../config/businessTime');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { payroll, latestSubmission, withAbsence, totalsOf, safeJson, ABSENCE_KIND, monthBounds, r2 } = require('../services/hrPayroll');
const { postVoucher, cancelVoucher, salaryDescription, remittanceDescription, method, K } = require('../services/hrCashBook');
const flow = require('../services/hrPayrollFlow');
const attendance = require('../services/hrAttendance');
const { changedSince, paidUsing, paidMessage } = require('../services/hrGratuity');
const { overdraw } = require('./hr');

const fail = (res, status, error, code) => res.status(status).json(code ? { error, code } : { error });
const refuse = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (e) { fail(res, e.status || 500, e.message); } };
const who = (req) => [req.user.firstName || req.user.name, req.user.lastName].filter(Boolean).join(' ') || req.user.email || 'HQ';
const ymd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (p) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

const { holds } = flow;
const LOOK = ['', ':View', ':Add', ':Edit', ':Delete'];
router.use(auth, (req, res, next) => (flow.isBranchBook(req)
  ? fail(res, 403, 'Payroll is approved at HQ.', 'HQ_ONLY') : next()),
  (req, res, next) => (holds(req, ['HRApprove', 'HRPay'], LOOK) ? next() : fail(res, 403, 'You need the right to approve or pay payrolls.', 'PERMISSION_DENIED')));

const seesOwn = (req) => holds(req, ['HRPay'], LOOK);
router.param('slug', (req, res, next, slug) => (slug === 'hq' && !seesOwn(req) ? fail(res, 403, "Only Accounts sees Head Office's own payroll here.") : next()));
// Whoever sent Head Office's own pay does not also pay it (Administrators may).
const sameHands = (req, b, sender) => b.slug === 'hq' && !isActiveAdmin(req) && sender === who(req);

const mayDecide = (req, res, next) => (holds(req, ['HRApprove']) ? next() : fail(res, 403, 'You can look at branch payrolls but not approve them.'));
const mayPay = (req, res, next) => (holds(req, ['HRPay']) ? next() : fail(res, 403, 'Only Accounts pays. Ask an Administrator for the right.'));
const adminOnly = (req, res, next) => (isActiveAdmin(req) ? next() : fail(res, 403, 'Only an Administrator can undo an HQ payment.'));

const active = () => listTenants().filter((t) => Number(t.is_active ?? 1) !== 0);
function branchName(t, bdb) {
  try { return bdb.prepare('SELECT business_name FROM business_settings ORDER BY id ASC LIMIT 1').get()?.business_name || t.business_name || t.name || t.slug; }
  catch (_) { return t.business_name || t.name || t.slug; }
}
function open(slug) {
  if (slug === 'hq') return { slug, bdb: db, name: 'Head Office' };
  const t = active().find((x) => x.slug === slug);
  if (!t) throw refuse(404, 'Branch not found.');
  const bdb = getTenantDb(slug);
  return { slug, bdb, name: branchName(t, bdb) };
}
const tenantOf = (row) => (row && row.tenant_id) || null;

// Asked for ('Requested'), or approved and with Accounts ('ToPay').
function pendingAdvances(b) {
  return b.bdb.prepare(`SELECT a.*, s.name, s.job_title, s.basic_salary FROM hr_advances a LEFT JOIN hr_staff s ON s.sync_id = a.staff_sync_id
    WHERE a.deleted_at IS NULL AND a.status IN ('Requested', 'ToPay') ORDER BY a.date, a.id`).all().map((a) => ({ ...a, branch_slug: b.slug, branch_name: b.name }));
}

// Advances HQ paid in this month, so a mistake can be undone before any is repaid.
function paidAdvances(b, period) {
  return b.bdb.prepare(`SELECT a.*, s.name, s.job_title, EXISTS (SELECT 1 FROM hr_advance_repayments r WHERE r.advance_sync_id = a.sync_id AND r.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM hr_debt_payments p WHERE p.source_key = 'advance:' || a.sync_id AND p.deleted_at IS NULL) AS repaying
    FROM hr_advances a LEFT JOIN hr_staff s ON s.sync_id = a.staff_sync_id
    WHERE a.deleted_at IS NULL AND a.status = 'Approved' AND a.paid_book = 'hq' AND substr(a.date, 1, 7) = ? ORDER BY a.date DESC, a.id DESC`).all(period).map((a) => ({ ...a, branch_slug: b.slug, branch_name: b.name }));
}

// Gratuities asked for or with Accounts, and those paid in this month or whose tax is still to be paid over.
function gratuitiesOf(b, period) {
  return b.bdb.prepare(`SELECT g.*, s.name, s.job_title FROM hr_gratuities g LEFT JOIN hr_staff s ON s.sync_id = g.staff_sync_id
    WHERE g.deleted_at IS NULL AND (g.status IN ('Requested', 'ToPay') OR (g.status = 'Paid' AND (substr(g.pay_date, 1, 7) = ? OR (g.tax > 0 AND g.tax_pv_sync_id IS NULL))))
    ORDER BY g.date, g.id`).all(period).map((g) => ({ ...g, branch_slug: b.slug, branch_name: b.name }));
}

// What HQ calls the state of a month at a branch.
function stateOf(p) {
  if (p.submission && p.submission.status === 'Submitted') return 'waiting';
  if (p.submission && p.submission.status === 'ToPay') return 'accounts';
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
  if (a.status !== wanted) throw refuse(409, wanted === 'Requested' ? 'This advance has already been decided.' : wanted === 'ToPay' ? 'This advance is not waiting to be paid.' : 'This advance has not been paid.');
  return { a, person: b.bdb.prepare('SELECT * FROM hr_staff WHERE sync_id = ?').get(a.staff_sync_id) };
}
// Its repayments must still be able to start when it says.
function startOpen(b, a) {
  const sub = latestSubmission(b.bdb, a.start_period);
  if (sub && ['Submitted', 'ToPay', 'Approved'].includes(sub.status)) throw refuse(409, `Repayments start in ${monthLabel(a.start_period)}, but that payroll is already ${sub.status === 'Submitted' ? 'waiting for approval' : 'approved'}. ${b.slug === 'hq' ? 'Remove it on the HR page and add it again' : 'Decline it and ask the branch to start'} from a later month.`);
}
router.post('/advances/:slug/:sync/approve', mayDecide, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a } = advance(b, req.params.sync, 'Requested');
  startOpen(b, a);
  flow.patch(b.bdb, 'hr_advances', a.sync_id, { status: 'ToPay', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: null });
  res.json({ ok: true });
}));
router.post('/advances/:slug/:sync/pay', mayPay, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a, person } = advance(b, req.params.sync, 'ToPay');
  if (sameHands(req, b, a.created_by)) return fail(res, 403, 'You entered this advance, so somebody else in Accounts must pay it.');
  const { paid_from, date, force_overdraw } = req.body || {};
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  startOpen(b, a);
  if (!force_overdraw) { const short = overdraw(req, paid_from, a.amount); if (short) return fail(res, 409, short); }
  const pv = db.transaction(() => {
    const v = postVoucher(db, req, { paidTo: person.name, category: 'Staff advances', amount: a.amount, date: d, paidFrom: paid_from,
      description: `Staff ${String(a.kind || 'Advance').toLowerCase()} · ${b.name} — ${person.name}${a.reason ? ` (${a.reason})` : ''}: paid back from pay over ${a.instalments} month${a.instalments === 1 ? '' : 's'} from ${monthLabel(a.start_period)} · HR & Payroll` });
    flow.patch(b.bdb, 'hr_advances', a.sync_id, { status: 'Approved', date: d, paid_by: who(req), pv_sync_id: v.pv_sync_id, pv_number: v.pv_number, paid_from: v.paid_from, paid_book: 'hq' });
    return v;
  })();
  res.json({ ok: true, pv_number: pv.pv_number });
}));
router.post('/advances/:slug/:sync/decline', mayDecide, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a } = advance(b, req.params.sync, req.body?.approved ? 'ToPay' : 'Requested');   // approved: HQ changes its mind before it is paid
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return fail(res, 400, 'Say why, so the branch knows.');
  flow.patch(b.bdb, 'hr_advances', a.sync_id, { status: 'Declined', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: reason });
  res.json({ ok: true });
}));
router.post('/advances/:slug/:sync/undo', adminOnly, wrap((req, res) => {
  const b = open(req.params.slug);
  const { a, person } = advance(b, req.params.sync, 'Approved');
  if (b.bdb.prepare('SELECT 1 FROM hr_advance_repayments WHERE advance_sync_id = ? AND deleted_at IS NULL').get(a.sync_id)) return fail(res, 409, 'Repayments have already been taken from pay; it cannot be undone.');
  if (b.bdb.prepare('SELECT 1 FROM hr_debt_payments WHERE source_key = ? AND deleted_at IS NULL').get(`advance:${a.sync_id}`)) return fail(res, 409, 'Part of it has been paid back in cash; it cannot be undone.');
  const sub = latestSubmission(b.bdb, a.start_period);
  if (sub && ['Submitted', 'ToPay'].includes(sub.status)) return fail(res, 409, 'A payroll that takes a repayment for it is waiting for approval or payment. Return that payroll first.');
  db.transaction(() => {
    cancelVoucher(db, req, a.pv_sync_id, `HR: advance to ${person?.name || 'staff'} at ${b.name} undone`);
    flow.patch(b.bdb, 'hr_advances', a.sync_id, { ...(b.slug === 'hq' ? { status: 'ToPay' } : { status: 'Requested', decided_by: null, decided_at: null }), paid_by: null, pv_sync_id: null, pv_number: null, paid_from: null, paid_book: null });
  })();
  res.json({ ok: true });
}));

// ── Gratuities: HQ approves a branch's, Accounts enters the tax and pays ────
function gratuity(b, sync, wanted) {
  const g = b.bdb.prepare('SELECT * FROM hr_gratuities WHERE sync_id = ? AND deleted_at IS NULL').get(sync);
  if (!g) throw refuse(404, 'That gratuity was not found. HR may have removed it.');
  if (g.status !== wanted) throw refuse(409, wanted === 'Requested' ? 'This gratuity has already been decided.' : wanted === 'ToPay' ? 'This gratuity is not waiting to be paid.' : 'This gratuity has not been paid.');
  return { g, person: b.bdb.prepare('SELECT * FROM hr_staff WHERE sync_id = ?').get(g.staff_sync_id) };
}
const stillRight = (b, g) => { if (changedSince(b.bdb, g)) throw refuse(409, 'A payroll this gratuity was worked out from has changed since. Decline it, so HR can ask again with the right amount.'); };
router.post('/gratuities/:slug/:sync/approve', mayDecide, wrap((req, res) => {
  const b = open(req.params.slug);
  const { g } = gratuity(b, req.params.sync, 'Requested');
  stillRight(b, g);
  flow.patch(b.bdb, 'hr_gratuities', g.sync_id, { status: 'ToPay', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: null });
  res.json({ ok: true });
}));
// Body: { tax (0 if none; must be given), paid_from, date }. The person gets amount − tax.
router.post('/gratuities/:slug/:sync/pay', mayPay, wrap((req, res) => {
  const b = open(req.params.slug);
  const { g, person } = gratuity(b, req.params.sync, 'ToPay');
  if (sameHands(req, b, g.created_by)) return fail(res, 403, 'You entered this gratuity, so somebody else in Accounts must pay it.');
  const { tax, paid_from, date, force_overdraw } = req.body || {};
  if (tax === undefined || tax === null || String(tax).trim() === '') return fail(res, 400, 'Enter the tax. Put 0 if there is none.');
  const t = Number(tax);
  if (!Number.isFinite(t) || t < 0 || r2(t) >= g.amount) return fail(res, 400, 'The tax must be 0 or more, and less than the gratuity.');
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  stillRight(b, g);
  const off = r2(t), net = r2(g.amount - off);
  if (!force_overdraw) { const short = overdraw(req, paid_from, net); if (short) return fail(res, 409, short); }
  const pv = db.transaction(() => {
    const v = postVoucher(db, req, { paidTo: person.name, category: 'Gratuity', amount: net, date: d, paidFrom: paid_from,
      description: `Gratuity · ${b.name} — ${person.name}, ${g.from_date} to ${g.to_date}: ${g.percent}% of basic ${K(g.basic)} = ${K(g.amount)}${off > 0 ? ` − tax ${K(off)} = net ${K(net)}` : ''} · HR & Payroll` });
    flow.patch(b.bdb, 'hr_gratuities', g.sync_id, { status: 'Paid', tax: off, net, pay_date: d, paid_by: who(req), pv_sync_id: v.pv_sync_id, pv_number: v.pv_number, paid_from: v.paid_from, paid_book: 'hq' });
    return v;
  })();
  res.json({ ok: true, net, pv_number: pv.pv_number });
}));
// The tax kept back goes to the revenue authority.
router.post('/gratuities/:slug/:sync/tax', mayPay, wrap((req, res) => {
  const b = open(req.params.slug);
  const { g, person } = gratuity(b, req.params.sync, 'Paid');
  if (!(g.tax > 0)) return fail(res, 409, 'No tax was taken from this gratuity.');
  if (g.tax_pv_sync_id) return fail(res, 409, `This tax has already been paid over (${g.tax_pv_number}).`);
  const { paid_from, date, force_overdraw } = req.body || {};
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  if (!force_overdraw) { const short = overdraw(req, paid_from, g.tax); if (short) return fail(res, 409, short); }
  db.transaction(() => {
    const v = postVoucher(db, req, { paidTo: 'Zambia Revenue Authority', category: 'PAYE', amount: g.tax, date: d, paidFrom: paid_from,
      description: `Tax on gratuity · ${b.name} — ${person?.name || 'staff'} (${g.pv_number}) · HR & Payroll` });
    flow.patch(b.bdb, 'hr_gratuities', g.sync_id, { tax_pay_date: d, tax_pv_sync_id: v.pv_sync_id, tax_pv_number: v.pv_number });
  })();
  res.json({ ok: true });
}));
router.post('/gratuities/:slug/:sync/decline', mayDecide, wrap((req, res) => {
  const b = open(req.params.slug);
  const { g } = gratuity(b, req.params.sync, req.body?.approved ? 'ToPay' : 'Requested');
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return fail(res, 400, 'Say why, so HR knows.');
  flow.patch(b.bdb, 'hr_gratuities', g.sync_id, { status: 'Declined', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: reason });
  res.json({ ok: true });
}));
router.post('/gratuities/:slug/:sync/undo', adminOnly, wrap((req, res) => {
  const b = open(req.params.slug);
  const { g, person } = gratuity(b, req.params.sync, 'Paid');
  db.transaction(() => {
    const why = `HR: gratuity to ${person?.name || 'staff'} at ${b.name} undone`;
    cancelVoucher(db, req, g.pv_sync_id, why);
    cancelVoucher(db, req, g.tax_pv_sync_id, why);
    flow.patch(b.bdb, 'hr_gratuities', g.sync_id, { ...(b.slug === 'hq' ? { status: 'ToPay' } : { status: 'Requested', decided_by: null, decided_at: null }),
      tax: null, net: null, paid_by: null, pay_date: null, pv_sync_id: null, pv_number: null, paid_from: null, paid_book: null, tax_pay_date: null, tax_pv_sync_id: null, tax_pv_number: null });
  })();
  res.json({ ok: true });
}));

// ── Every branch, one month ─────────────────────────────────────────────────
router.get('/:period', wrap((req, res) => {
  const { period } = req.params;
  monthBounds(period);
  const branches = [], advances = [], paid = [], gratuities = [];
  for (const t of [...(seesOwn(req) ? [{ slug: 'hq', business_name: 'Head Office' }] : []), ...active()]) {
    try {
      const b = open(t.slug);
      const p = payroll(b.bdb, period);
      branches.push({ slug: b.slug, name: b.name, state: stateOf(p), submission: p.submission, totals: p.totals });
      advances.push(...pendingAdvances(b));
      paid.push(...paidAdvances(b, period));
      gratuities.push(...gratuitiesOf(b, period));
    } catch (e) {
      branches.push({ slug: t.slug, name: t.business_name || t.slug, state: 'error', error: e.message });
    }
  }
  const rank = { waiting: 0, accounts: 1, returned: 2, not_sent: 3, approved: 4, error: 5 };
  branches.sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
  res.json({ period, branches, advances, paid_advances: paid, gratuities });
}));

// ── One branch's month ──────────────────────────────────────────────────────
function detail(b, period) {
  const p = payroll(b.bdb, period);
  const staff = b.bdb.prepare('SELECT * FROM hr_staff WHERE deleted_at IS NULL').all();
  return { branch: { slug: b.slug, name: b.name }, book: b.slug === 'hq' ? 'hq' : 'branch', state: stateOf(p), ...p, staff,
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
  if (!s || s.status !== 'Submitted') throw refuse(409, s && ['ToPay', 'Approved'].includes(s.status) ? 'This payroll is already approved.' : 'This payroll is not waiting for approval. The branch may have taken it back.');
  return s;
};

router.post('/:slug/:period/approve', mayDecide, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const s = waiting(b, period);
  // The screen says which figures it is approving: the branch may have taken
  // them back and sent others since they were opened.
  const { submission } = req.body || {};
  if (submission && submission !== s.sync_id) return fail(res, 409, 'The branch has sent new figures since you opened this. Look at them first.');
  if (r2(req.body?.net) !== r2(s.total_net)) return fail(res, 409, 'The figures have changed since you opened this. Look at them first.');
  flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { status: 'ToPay', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: null });
  res.json(detail(b, period));
}));

// Accounts pays: everybody still unpaid, or only staff_sync_ids. Body also:
// { net, paid_from, date }, net being the total the screen showed.
router.post('/:slug/:period/pay', mayPay, wrap((req, res) => {
  const { period } = req.params;
  monthBounds(period);
  const b = open(req.params.slug);
  const s = latestSubmission(b.bdb, period);
  if (!s || s.status !== 'ToPay') return fail(res, 409, s && s.status === 'Approved' ? 'Everyone on this payroll has already been paid.' : b.slug === 'hq' ? 'HR has not sent this payroll to Accounts.' : 'HQ has not approved this payroll.');
  if (sameHands(req, b, s.submitted_by)) return fail(res, 403, 'You sent this payroll, so somebody else in Accounts must pay it.');
  const { paid_from, date, force_overdraw, staff_sync_ids } = req.body || {};
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const due = payroll(b.bdb, period).lines.filter((l) => !l.paid);
  const ids = Array.isArray(staff_sync_ids) ? new Set(staff_sync_ids) : null;
  const lines = ids ? due.filter((l) => ids.has(l.staff_sync_id)) : due;
  if (!lines.length || (ids && lines.length !== ids.size)) return fail(res, 409, 'Some of these people have already been paid. Look at the list again.');
  const total = r2(lines.reduce((t, l) => t + Math.max(0, l.net), 0));
  if (r2(req.body?.net) !== total) return fail(res, 409, 'The amount has changed since you opened this. Look at it first.');
  if (!force_overdraw) { const short = overdraw(req, paid_from, total); if (short) return fail(res, 409, short); }
  const stamp = () => flow.branchStamp(b.bdb, tenantOf(s));
  db.transaction(() => {
    const vouchers = lines.map((l) => (l.net > 0.004
      ? postVoucher(db, req, { paidTo: l.name, description: salaryDescription(l, monthLabel(period), b.name), category: 'Salaries', amount: l.net, date: d, paidFrom: paid_from })
      : null));
    b.bdb.transaction(() => {
      lines.forEach((l, i) => flow.freezeLine(b.bdb, stamp, period, l, vouchers[i], { paidFrom: method(paid_from), book: 'hq', date: d, by: s.decided_by, at: s.decided_at }));
      if (lines.length === due.length) flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { status: 'Approved', paid_by: who(req), paid_at: new Date().toISOString(), paid_from: method(paid_from), pay_date: d });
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

// Undo an approval: any payments are cancelled (Administrators only) and the month goes back to
// the branch, as if it had been returned.
router.post('/:slug/:period/undo', mayDecide, wrap((req, res) => {
  const { period } = req.params;
  const b = open(req.params.slug);
  const s = latestSubmission(b.bdb, period);
  if (!s || !['ToPay', 'Approved'].includes(s.status)) return fail(res, 404, 'This payroll is not approved.');
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return fail(res, 400, 'Say why it is undone, so the branch knows.');
  // Only what this approval paid: pay approved the old way, from the branch's own book, stays.
  const lines = b.bdb.prepare(`SELECT * FROM hr_payroll_lines WHERE period = ? AND deleted_at IS NULL AND approved_at = ? AND paid_book = 'hq'`).all(period, s.decided_at);
  if (lines.length && !isActiveAdmin(req)) return fail(res, 403, 'People have been paid. Only an Administrator can undo it.');
  const remitted = flow.remittanceSummary(b.bdb, period).kinds.filter((k) => k.paid).map((k) => k.kind);
  if (remitted.length) return fail(res, 409, `${remitted.join(', ')} for this month has been paid. Undo that first.`);
  for (const l of lines) { const used = paidUsing(b.bdb, period, l.staff_sync_id); if (used) return fail(res, 409, paidMessage(used)); }
  db.transaction(() => {
    for (const l of lines) cancelVoucher(db, req, l.pv_sync_id, `HR: ${b.name} payroll for ${period} undone — ${reason}`);
    b.bdb.transaction(() => {
      const now = b.bdb.prepare("SELECT datetime('now') AS t").get().t;
      for (const l of lines) {
        flow.patch(b.bdb, 'hr_payroll_lines', l.sync_id, { deleted_at: now });
        b.bdb.prepare(`UPDATE hr_advance_repayments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE staff_sync_id = ? AND period = ? AND deleted_at IS NULL`).run(l.staff_sync_id, period);
      }
      flow.patch(b.bdb, 'hr_payroll_submissions', s.sync_id, { status: 'Returned', decided_by: who(req), decided_at: new Date().toISOString(), decision_note: `Approval undone: ${reason}`, paid_by: null, paid_at: null, paid_from: null, pay_date: null });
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
router.post('/:slug/:period/remit', mayPay, wrap((req, res) => {
  const { period } = req.params;
  monthBounds(period);
  const b = open(req.params.slug);
  const { kind, paid_from, date, reference, force_overdraw } = req.body || {};
  const row = flow.remittanceSummary(b.bdb, period).kinds.find((k) => k.kind === kind);
  if (!row) return fail(res, 400, 'Pick NAPSA, NHIMA or PAYE.');
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  if (latestSubmission(b.bdb, period)?.status === 'ToPay') return fail(res, 409, 'Pay everybody on this payroll first.');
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
