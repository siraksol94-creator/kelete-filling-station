// HR & Payroll (decision 2026-12-07): staff (logins + others), payroll with
// shortages deducted automatically (manager can waive), advances paid back
// over months, leave, and an HR permission nobody else has.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');
const { randomUUID } = require('crypto');

const TODAY = businessDate();
const PERIOD = TODAY.slice(0, 7);
const nextMonth = (p, n = 1) => { const [y, m] = p.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
let app, staff;
const as = (who) => (m, url, body) => app.request(m, `/api/hr${url}`, { token: staff.tokens[who], body });
const hr = as('owner');
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };

before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });

const person = async (emailLike) => (ok(await hr('GET', '/staff'), 'staff')).find((s) => s.login_email === emailLike);
const line = async (sync, period = PERIOD) => ok(await hr('GET', `/payroll/${period}`), 'payroll').lines.find((l) => l.staff_sync_id === sync);

test('only HR can see HR: a cashier and a manager without the permission get 403', async () => {
  assert.equal((await as('cashier')('GET', '/staff')).status, 403);
  assert.equal((await as('supervisor')('GET', '/staff')).status, 403);
  assert.equal((await as('cashier')('GET', `/payroll/${PERIOD}`)).status, 403);
  assert.equal((await hr('GET', '/staff')).status, 200);
});

test('granting HR in Users lets that person in', async () => {
  app.db.prepare("UPDATE users SET permissions = ? WHERE id = ?").run(JSON.stringify(['HR']), staff.users.supervisor.id);
  assert.equal((await as('supervisor')('GET', '/staff')).status, 200);
  app.db.prepare("UPDATE users SET permissions = '[]' WHERE id = ?").run(staff.users.supervisor.id);
});

test('staff: every login is on the list automatically; others are added by hand', async () => {
  const list = ok(await hr('GET', '/staff'), 'staff');
  for (const e of ['owner', 'cashier', 'att1']) assert.ok(list.some((s) => s.login_email === e), e);
  // Phone/NRC get normalised: 0971234567 → +260971234567; 123456781 → 123456/78/1.
  const guard = ok(await hr('POST', '/staff', { name: 'Joseph Banda', job_title: 'Guard', basic_salary: 2500,
    nrc: '123456101', phone: '0971234567', napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 }), 'guard');
  assert.equal(guard.user_sync_id, null);
  assert.equal(guard.phone, '+260971234567', 'phone normalised with +260');
  assert.equal(guard.nrc, '123456/10/1', 'NRC formatted with slashes');
  assert.match(guard.employee_code || '', /^EMP\d{4}$/, 'auto-generated employee ID');
  assert.equal((await hr('POST', '/staff', { name: '' })).status, 400);
  assert.equal((await hr('POST', '/staff', { name: 'X', basic_salary: -1 })).status, 400);
  // Validation: a 10-digit NRC and a 3-digit phone are refused with a clear message.
  assert.equal((await hr('POST', '/staff', { name: 'Y', nrc: '12345' })).status, 400);
  assert.equal((await hr('POST', '/staff', { name: 'Y', phone: '12345' })).status, 400);
  // A duplicate custom employee code is refused.
  assert.equal((await hr('POST', '/staff', { name: 'Z', employee_code: guard.employee_code })).status, 409);
  // Opening HR again does not duplicate anyone.
  const again = ok(await hr('GET', '/staff'), 'again');
  assert.equal(again.filter((s) => s.login_email === 'cashier').length, 1);
});

test('payroll: a shop cash-report shortage comes off the cashier\'s pay; an over is never paid; a waiver reduces it', async () => {
  const c = await person('cashier');
  ok(await hr('PUT', `/staff/${c.sync_id}`, { basic_salary: 3000, napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 }), 'salary');
  const cr = (diff, cashier) => app.db.prepare(`INSERT INTO cash_reports (date, difference, cashier_id, status, sync_id, created_at, updated_at, total, expected)
    VALUES (?, ?, ?, 'Short', ?, datetime('now'), datetime('now'), 0, 0)`).run(TODAY.slice(0, 8) + '01', diff, cashier, randomUUID());
  cr(-120, staff.users.cashier.id);
  app.db.prepare(`INSERT INTO cash_reports (date, difference, cashier_id, status, sync_id, created_at, updated_at, total, expected)
    VALUES (?, 40, ?, 'Over', ?, datetime('now'), datetime('now'), 0, 0)`).run(TODAY.slice(0, 8) + '02', staff.users.cashier.id, randomUUID());
  cr(-75, 0); // "All cashiers": can't be put on one person
  let l = await line(c.sync_id);
  assert.equal(l.shortages, 120);
  assert.equal(l.net, 2880);
  const p = ok(await hr('GET', `/payroll/${PERIOD}`), 'payroll');
  assert.ok(p.unassigned.some((u) => u.amount === 75), 'the All-cashiers shortage is listed, not deducted');

  const key = l.details.shortages[0].source_key;
  assert.equal((await hr('POST', '/waivers', { staff_sync_id: c.sync_id, source_key: key, period: PERIOD, amount: 20 })).status, 400, 'a reason is required');
  ok(await hr('POST', '/waivers', { staff_sync_id: c.sync_id, source_key: key, period: PERIOD, amount: 20, reason: 'Till miscount confirmed' }), 'waiver');
  l = await line(c.sync_id);
  assert.equal(l.shortages, 100);
  assert.equal(l.net, 2900);
  assert.equal(l.details.shortages[0].waiver_reason, 'Till miscount confirmed');
  assert.equal((await hr('POST', '/waivers', { staff_sync_id: c.sync_id, source_key: key, period: PERIOD, amount: 200, reason: 'x' })).status, 400, 'cannot waive more than is left');
});

test('payroll: a fuel shift shortage comes off the attendant\'s pay', async () => {
  const a = await person('att1');
  ok(await hr('PUT', `/staff/${a.sync_id}`, { basic_salary: 2800, napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 }), 'salary');
  app.db.prepare(`INSERT INTO attendant_shifts (attendant_user_id, status, opened_at, closed_at, shift_date, expected_cash, actual_cash, variance, sync_id, created_at, updated_at)
    VALUES (?, 'Closed', datetime('now'), datetime('now'), ?, 1000, 950, -50, ?, datetime('now'), datetime('now'))`).run(staff.users.att1.id, TODAY, randomUUID());
  const l = await line(a.sync_id);
  assert.equal(l.shortages, 50);
  assert.equal(l.details.shortages[0].kind, 'Fuel shift');
  assert.equal(l.net, 2750);
});

test('additions and other deductions for the month', async () => {
  const g = (ok(await hr('GET', '/staff'), 'staff')).find((s) => s.name === 'Joseph Banda');
  ok(await hr('POST', '/adjustments', { staff_sync_id: g.sync_id, period: PERIOD, kind: 'Overtime', amount: 300, note: '6 hours' }), 'overtime');
  ok(await hr('POST', '/adjustments', { staff_sync_id: g.sync_id, period: PERIOD, kind: 'Deduction', amount: 100, note: 'Uniform' }), 'deduction');
  assert.equal((await hr('POST', '/adjustments', { staff_sync_id: g.sync_id, period: PERIOD, kind: 'Gift', amount: 5 })).status, 400);
  const l = await line(g.sync_id);
  assert.deepEqual([l.basic, l.additions, l.gross, l.other_deductions, l.net], [2500, 300, 2800, 100, 2700]);
});

const vouchers = (cat) => app.db.prepare("SELECT * FROM payment_vouchers WHERE category = ? AND deleted_at IS NULL ORDER BY id").all(cat);

test('an advance leaves the Cash Book when it is given and comes back from pay in instalments', async () => {
  const g = (ok(await hr('GET', '/staff'), 'staff')).find((s) => s.name === 'Joseph Banda');
  const asked = ok(await hr('POST', '/advances', { staff_sync_id: g.sync_id, amount: 1000, instalments: 2, start_period: PERIOD, reason: 'School fees' }), 'advance');
  assert.equal(vouchers('Staff advances').length, 0, 'no money moves until Accounts pays it');
  ok(await app.request('POST', `/api/hq/payroll/advances/hq/${asked.sync_id}/pay`, { token: staff.tokens.owner, body: { paid_from: 'Cash', force_overdraw: true } }), 'pay');
  const adv = ok(await hr('GET', '/advances'), 'advances').find((x) => x.sync_id === asked.sync_id);
  assert.ok(adv.pv_number, 'the advance has a payment voucher');
  const pv = vouchers('Staff advances').find((v) => v.sync_id === adv.pv_sync_id);
  assert.equal(pv.amount, 1000);
  assert.equal(pv.paid_to, 'Joseph Banda');
  assert.match(pv.description, /School fees/);
  const l = await line(g.sync_id);
  assert.equal(l.advance, 500);
  assert.equal(l.net, 2200);
});

test('approving one person\'s pay freezes it and pays the net through the Cash Book', async () => {
  const g = (ok(await hr('GET', '/staff'), 'staff')).find((s) => s.name === 'Joseph Banda');
  const p = ok(await hr('POST', `/payroll/${PERIOD}/approve`, { staff_sync_ids: [g.sync_id], paid_from: 'Bank', force_overdraw: true }), 'approve');
  assert.equal(p.status, 'part');
  const l = p.lines.find((x) => x.staff_sync_id === g.sync_id);
  assert.ok(l.paid && l.paid.pv_number, 'paid, with its voucher');
  const pv = vouchers('Salaries').find((v) => v.sync_id === l.paid.pv_sync_id);
  assert.equal(pv.amount, 2200, 'the voucher is the net pay');
  assert.equal(pv.paid_from, 'Bank');
  assert.match(pv.description, /basic K2,500\.00 \+ extra pay K300\.00 − advance repaid K500\.00 − other deductions K100\.00 = net K2,200\.00/);
  // Locked: no changes, no second payment.
  assert.equal((await hr('POST', '/adjustments', { staff_sync_id: g.sync_id, period: PERIOD, kind: 'Bonus', amount: 50 })).status, 409);
  assert.equal((await hr('POST', `/payroll/${PERIOD}/approve`, { staff_sync_ids: [g.sync_id] })).status, 400, 'not twice');
  ok(await hr('PUT', `/staff/${g.sync_id}`, { basic_salary: 9999 }), 'raise');
  assert.equal((await line(g.sync_id)).net, 2200, 'a raise now does not change an approved month');
  const a = ok(await hr('GET', '/advances'), 'advances').find((x) => x.reason === 'School fees');
  assert.deepEqual([a.repaid, a.remaining], [500, 500]);
  assert.equal((await hr('DELETE', `/advances/${a.sync_id}`)).status, 409, 'cannot delete once repayments were taken');
  assert.equal((await line(g.sync_id, nextMonth(PERIOD))).advance, 500, 'next month takes the rest');
});

test('approve all pays everyone not yet paid, one voucher each', async () => {
  const before = vouchers('Salaries').length;
  const p = ok(await hr('POST', `/payroll/${PERIOD}/approve`, { all: true, paid_from: 'Cash', force_overdraw: true }), 'approve all');
  assert.equal(p.status, 'paid');
  const withPay = p.approved.filter((x) => x.net > 0).length;
  assert.equal(vouchers('Salaries').length, before + withPay);
  assert.equal(p.totals.paid_people, p.lines.length);
  assert.equal((await hr('POST', `/payroll/${PERIOD}/approve`, { all: true })).status, 400, 'nobody left');
});

test('undoing an approval (Administrators only) cancels its Cash Book payment and the repayments', async () => {
  const g = (ok(await hr('GET', '/staff'), 'staff')).find((s) => s.name === 'Joseph Banda');
  const l = await line(g.sync_id);
  app.db.prepare("UPDATE users SET permissions = ? WHERE id = ?").run(JSON.stringify(['HR']), staff.users.supervisor.id);
  assert.equal((await as('supervisor')('POST', `/payroll/${PERIOD}/undo/${g.sync_id}`)).status, 403);
  const p = ok(await hr('POST', `/payroll/${PERIOD}/undo/${g.sync_id}`), 'undo');
  assert.equal(p.status, 'part');
  assert.ok(!vouchers('Salaries').some((v) => v.sync_id === l.paid.pv_sync_id), 'its voucher is cancelled');
  const cancelled = app.db.prepare('SELECT delete_reason FROM payment_vouchers WHERE sync_id = ?').get(l.paid.pv_sync_id);
  assert.match(cancelled.delete_reason, /undone/);
  const a = ok(await hr('GET', '/advances'), 'advances').find((x) => x.reason === 'School fees');
  assert.equal(a.repaid, 0);
});

test('leave: one person cannot have two leaves on the same day', async () => {
  const p = ok(await hr('POST', '/staff', { name: 'Leave Overlap', basic_salary: 1000 }), 'person');
  const q = ok(await hr('POST', '/staff', { name: 'Leave Other', basic_salary: 1000 }), 'other person');
  const add = (who, from, to, kind = 'Annual') => hr('POST', '/leave', { staff_sync_id: who.sync_id, kind, from_date: `${PERIOD}-${from}`, to_date: `${PERIOD}-${to}` });
  const first = ok(await add(p, '10', '12'), 'first leave');
  for (const [from, to, kind] of [['10', '12'], ['12', '14'], ['08', '10'], ['11', '11', 'Sick'], ['09', '13']]) {
    const r = await add(p, from, to, kind);
    assert.equal(r.status, 409, `${from} to ${to} overlaps`);
    assert.match(r.text, /already has Annual leave/);
  }
  assert.equal((ok(await hr('GET', '/staff'), 'staff')).find((s) => s.sync_id === p.sync_id).annual_taken, 3, 'counted once');
  ok(await add(p, '13', '14'), 'the day after is free');
  ok(await add(q, '10', '12'), 'someone else, same dates');
  ok(await hr('DELETE', `/leave/${first.sync_id}`), 'remove');
  ok(await add(p, '10', '12'), 'free again once removed');
});

test('leave: days taken come off the year\'s annual leave', async () => {
  const c = await person('cashier');
  ok(await hr('POST', '/leave', { staff_sync_id: c.sync_id, kind: 'Annual', from_date: `${PERIOD}-10`, to_date: `${PERIOD}-12` }), 'leave');
  assert.equal((await hr('POST', '/leave', { staff_sync_id: c.sync_id, from_date: `${PERIOD}-12`, to_date: `${PERIOD}-10` })).status, 400);
  ok(await hr('POST', '/leave', { staff_sync_id: c.sync_id, kind: 'Sick', from_date: `${PERIOD}-15`, to_date: `${PERIOD}-15` }), 'sick');
  const s = await person('cashier');
  assert.equal(s.annual_taken, 3, 'sick leave does not use annual leave');
  assert.equal(s.annual_left, 21);
});

test('HR tables travel with sync', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'sync.js'), 'utf8');
  for (const t of ['hr_staff', 'hr_adjustments', 'hr_shortage_waivers', 'hr_advances', 'hr_advance_repayments', 'hr_leave', 'hr_payroll_runs', 'hr_payroll_lines']) {
    assert.ok(src.includes(`'${t}'`), t);
  }
});

test('statutory remittances: what is owed, pay across, undo', async () => {
  // Set up a fresh person for a new month so we don't collide with earlier tests.
  const PERIOD2 = nextMonth(PERIOD, 2);
  const p2 = ok(await hr('POST', '/staff', { name: 'Remit Target', job_title: 'Clerk', basic_salary: 8000 }), 'person');
  // Approve this person's pay for PERIOD2 so the remittance screen has
  // numbers to work with. Gross 8000 → NAPSA 400, NHIMA 80, PAYE 550.
  ok(await hr('POST', `/payroll/${PERIOD2}/approve`, { staff_sync_ids: [p2.sync_id], paid_from: 'Bank', force_overdraw: true }), 'approve');

  const owed = ok(await hr('GET', `/remittances/${PERIOD2}`), 'owed');
  const napsa = owed.kinds.find((k) => k.kind === 'NAPSA');
  const nhima = owed.kinds.find((k) => k.kind === 'NHIMA');
  const paye = owed.kinds.find((k) => k.kind === 'PAYE');
  assert.equal(napsa.employee, 400);
  assert.equal(napsa.employer, 400);       // matched
  assert.equal(napsa.total, 800);
  assert.equal(nhima.employee, 80);
  assert.equal(nhima.employer, 80);
  assert.equal(nhima.total, 160);
  assert.equal(paye.employee, 550);
  assert.equal(paye.employer, 0);          // PAYE has no employer match
  assert.equal(paye.total, 550);
  assert.equal(napsa.paid, null);          // not remitted yet

  // Remit NAPSA — should post one voucher, category NAPSA.
  const r = ok(await hr('POST', `/remittances/${PERIOD2}/pay`, { kind: 'NAPSA', paid_from: 'Bank', reference: 'ACK-001' }), 'remit');
  assert.ok(r.remitted.pv_number, 'has a voucher');
  const napsaPv = vouchers('NAPSA').find((v) => v.sync_id === r.remitted.pv_sync_id);
  assert.equal(napsaPv.amount, 800);
  assert.match(napsaPv.description, /employee K400\.00 \+ employer K400\.00/);
  assert.match(napsaPv.description, /Ref ACK-001/);

  // A second remit for the same kind + period is refused.
  assert.equal((await hr('POST', `/remittances/${PERIOD2}/pay`, { kind: 'NAPSA', paid_from: 'Bank' })).status, 409);

  // Owed view now reports NAPSA as remitted.
  const after = ok(await hr('GET', `/remittances/${PERIOD2}`), 'after');
  const napsa2 = after.kinds.find((k) => k.kind === 'NAPSA');
  assert.ok(napsa2.paid);
  assert.equal(napsa2.paid.pv_number, r.remitted.pv_number);

  // Undo (Administrator only) cancels the voucher and clears the row.
  const undone = ok(await hr('POST', `/remittances/${r.remitted.sync_id}/undo`), 'undo');
  const napsa3 = undone.kinds.find((k) => k.kind === 'NAPSA');
  assert.equal(napsa3.paid, null);
  const cancelled = app.db.prepare('SELECT deleted_at FROM payment_vouchers WHERE sync_id = ?').get(r.remitted.pv_sync_id);
  assert.ok(cancelled && cancelled.deleted_at, 'voucher soft-deleted');
});

test('Zambia statutory deductions (NAPSA / NHIMA / PAYE) are computed per band', () => {
  const { statutoryFor, paye } = require('../services/hrPayroll');
  const none = { napsa_exempt: 0, nhima_exempt: 0, paye_exempt: 0 };

  // Low earner: PAYE 0 (gross − NAPSA below the K5,100 band).
  const low = statutoryFor(3000, none);
  assert.equal(low.napsa, 150);    // 5% of 3000
  assert.equal(low.nhima, 30);     // 1% of 3000
  assert.equal(low.paye, 0);

  // Middle earner: PAYE hits the 20% band.
  // Gross 8000 → NAPSA 400, NHIMA 80, taxable 7600.
  //  First 5100 @ 0%  = 0; next 2000 @ 20% = 400; next 500 @ 30% = 150; total 550.
  const mid = statutoryFor(8000, none);
  assert.equal(mid.napsa, 400);
  assert.equal(mid.nhima, 80);
  assert.equal(mid.paye, 550);

  // High earner: NAPSA caps at K1,221.80, PAYE spans every band.
  // Gross 30000 → NAPSA 1221.80 (cap, not 1500), NHIMA 300, taxable 28778.20.
  //  First 5100 @ 0%  = 0
  //  next 2000 @ 20% = 400
  //  next 2100 @ 30% = 630
  //  rest 19578.20 @ 37% = 7243.934 → 7243.93
  //  total 8273.93
  const hi = statutoryFor(30000, none);
  assert.equal(hi.napsa, 1221.80);
  assert.equal(hi.nhima, 300);
  assert.equal(hi.paye, 8273.93);

  // Exemptions zero each line out.
  const ex = statutoryFor(8000, { napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 });
  assert.deepEqual(ex, { napsa: 0, nhima: 0, paye: 0 });

  // PAYE on exact band edges.
  assert.equal(paye(5100), 0);           // exactly tax-free ceiling
  assert.equal(paye(5101), 0.2);         // just over
});

test('spreading a shortage over several months swaps the one-off deduction for monthly instalments', async () => {
  // Make a fresh cashier for a clean month.
  const PERIOD3 = nextMonth(PERIOD, 3);
  const PERIOD4 = nextMonth(PERIOD, 4);
  const PERIOD5 = nextMonth(PERIOD, 5);
  const PERIOD6 = nextMonth(PERIOD, 6);
  const u = app.db.prepare(`INSERT INTO users (email, first_name, last_name, role, status, permissions, sync_id, created_at, updated_at, password)
    VALUES ('planpivot', 'Plan', 'Pivot', 'Cashier', 'Active', '[]', ?, datetime('now'), datetime('now'), 'x')`).run(randomUUID());
  ok(await hr('GET', '/staff'), 'seed'); // trigger ensureStaffForUsers
  const list = ok(await hr('GET', '/staff'), 'list');
  const p = list.find((s) => s.login_email === 'planpivot');
  ok(await hr('PUT', `/staff/${p.sync_id}`, { basic_salary: 5000, napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 }), 'salary');
  // One big shortage in PERIOD3.
  app.db.prepare(`INSERT INTO cash_reports (date, difference, cashier_id, status, sync_id, created_at, updated_at, total, expected)
    VALUES (?, -1200, ?, 'Short', ?, datetime('now'), datetime('now'), 0, 0)`).run(`${PERIOD3}-05`, u.lastInsertRowid, randomUUID());
  const l = await line(p.sync_id, PERIOD3);
  assert.equal(l.shortages, 1200, 'full shortage deducts by default');
  assert.equal(l.net, 3800);
  const key = l.details.shortages[0].source_key;

  // Spread it over 4 months starting PERIOD3.
  const plan = ok(await hr('POST', '/shortage-plans', { staff_sync_id: p.sync_id, source_key: key, total: 1200, instalments: 4, start_period: PERIOD3, note: 'Agreed' }), 'plan');
  assert.ok(plan.sync_id);

  // Each month takes only 300.
  const lp = await line(p.sync_id, PERIOD3);
  assert.equal(lp.shortages, 0, 'original shortage no longer deducts');
  assert.equal(lp.shortage_plan, 300, 'one quarter this month');
  assert.equal(lp.net, 4700);
  assert.equal((await line(p.sync_id, PERIOD4)).shortage_plan, 300);
  assert.equal((await line(p.sync_id, PERIOD5)).shortage_plan, 300);
  assert.equal((await line(p.sync_id, PERIOD6)).shortage_plan, 300);
  // Month 5 after start: plan is over.
  assert.equal((await line(p.sync_id, nextMonth(PERIOD, 7))).shortage_plan, 0);

  // Duplicate plan refused.
  assert.equal((await hr('POST', '/shortage-plans', { staff_sync_id: p.sync_id, source_key: key, total: 1200, instalments: 4, start_period: PERIOD3 })).status, 409);

  // Approving a month covered by the plan freezes the instalment and blocks delete.
  ok(await hr('POST', `/payroll/${PERIOD3}/approve`, { staff_sync_ids: [p.sync_id], paid_from: 'Cash', force_overdraw: true }), 'approve');
  assert.equal((await hr('DELETE', `/shortage-plans/${plan.sync_id}`)).status, 409);
  // Undo the approval → delete succeeds.
  ok(await hr('POST', `/payroll/${PERIOD3}/undo/${p.sync_id}`), 'undo');
  assert.equal((await hr('DELETE', `/shortage-plans/${plan.sync_id}`)).status, 200);
  // After removal the original shortage is back.
  assert.equal((await line(p.sync_id, PERIOD3)).shortages, 1200);
});
