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
  const guard = ok(await hr('POST', '/staff', { name: 'Joseph Banda', job_title: 'Guard', basic_salary: 2500, nrc: '123456/10/1' }), 'guard');
  assert.equal(guard.user_sync_id, null);
  assert.equal((await hr('POST', '/staff', { name: '' })).status, 400);
  assert.equal((await hr('POST', '/staff', { name: 'X', basic_salary: -1 })).status, 400);
  // Opening HR again does not duplicate anyone.
  const again = ok(await hr('GET', '/staff'), 'again');
  assert.equal(again.filter((s) => s.login_email === 'cashier').length, 1);
});

test('payroll: a shop cash-report shortage comes off the cashier\'s pay; an over is never paid; a waiver reduces it', async () => {
  const c = await person('cashier');
  ok(await hr('PUT', `/staff/${c.sync_id}`, { basic_salary: 3000 }), 'salary');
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
  ok(await hr('PUT', `/staff/${a.sync_id}`, { basic_salary: 2800 }), 'salary');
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

test('an advance is paid back in instalments; finalising a month freezes it and records the repayment', async () => {
  const g = (ok(await hr('GET', '/staff'), 'staff')).find((s) => s.name === 'Joseph Banda');
  ok(await hr('POST', '/advances', { staff_sync_id: g.sync_id, amount: 1000, instalments: 2, start_period: PERIOD, reason: 'School fees' }), 'advance');
  let l = await line(g.sync_id);
  assert.equal(l.advance, 500);
  assert.equal(l.net, 2200);

  const fin = ok(await hr('POST', `/payroll/${PERIOD}/finalise`), 'finalise');
  assert.equal(fin.status, 'final');
  assert.equal((await hr('POST', `/payroll/${PERIOD}/finalise`)).status, 409, 'not twice');
  assert.equal((await hr('POST', '/adjustments', { staff_sync_id: g.sync_id, period: PERIOD, kind: 'Bonus', amount: 50 })).status, 409, 'a final month cannot change');
  // Changing the salary now does not change the finalised month.
  ok(await hr('PUT', `/staff/${g.sync_id}`, { basic_salary: 9999 }), 'raise');
  l = await line(g.sync_id);
  assert.equal(l.net, 2200);

  const adv = ok(await hr('GET', '/advances'), 'advances').find((a) => a.reason === 'School fees');
  assert.deepEqual([adv.repaid, adv.remaining], [500, 500]);
  assert.equal((await hr('DELETE', `/advances/${adv.sync_id}`)).status, 409, 'cannot delete once repayments were taken');
  // Next month takes the rest, the month after nothing.
  assert.equal((await line(g.sync_id, nextMonth(PERIOD))).advance, 500);
});

test('reopening a finalised month (Administrators only) makes it a draft again and undoes its repayments', async () => {
  app.db.prepare("UPDATE users SET permissions = ? WHERE id = ?").run(JSON.stringify(['HR']), staff.users.supervisor.id);
  assert.equal((await as('supervisor')('POST', `/payroll/${PERIOD}/reopen`)).status, 403);
  const p = ok(await hr('POST', `/payroll/${PERIOD}/reopen`), 'reopen');
  assert.equal(p.status, 'draft');
  const adv = ok(await hr('GET', '/advances'), 'advances').find((a) => a.reason === 'School fees');
  assert.equal(adv.repaid, 0);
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
