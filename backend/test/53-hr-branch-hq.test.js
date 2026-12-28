// 2026-12-28 — branch HR prepares the payroll (with attendance), HQ approves
// and pays it from HQ's Cash Book, the branch only sees that it is approved.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { createUser, seedStaff, PASSWORD } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');

const TODAY = businessDate();
const PERIOD = TODAY.slice(0, 7);
const FIRST = `${PERIOD}-01`;
let app, bdb, hqStaff, hrToken, plainToken, viewer, approver, accounts;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const at = (host, token) => (m, url, body) => app.request(m, `/api${url}`, { token, body, headers: { 'X-Tenant': host } });
let branch, hq;
const cashBook = () => app.db.prepare("SELECT * FROM payment_vouchers WHERE deleted_at IS NULL AND category IN ('Salaries','Staff advances','NAPSA','NHIMA','PAYE')").all();
const branchVouchers = () => bdb.prepare('SELECT COUNT(*) AS n FROM payment_vouchers WHERE deleted_at IS NULL').get().n;

before(async () => {
  app = await startApp({ which: 'tenant' });
  hqStaff = await seedStaff(app);
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  registerTenant('lumumba', 'Lumumba Road', null);
  bdb = getTenantDb('lumumba');
  bdb.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', 'tenant-lumumba')").run();
  await createUser(bdb, { email: 'mary', role: 'Staff', first: 'Mary', last: 'Phiri', permissions: ['HR:View', 'HR:Add', 'HR:Edit', 'HR:Delete'] });
  await createUser(bdb, { email: 'joseph', role: 'Cashier', first: 'Joseph', last: 'Banda', permissions: ['Fuel:View'] });
  await createUser(app.db, { email: 'finance', role: 'Staff', permissions: ['HRApprove:View', 'HRApprove:Edit'] });
  await createUser(app.db, { email: 'accounts', role: 'Staff', first: 'Alice', last: 'Accounts', permissions: ['HRPay:View', 'HRPay:Edit'] });
  await createUser(app.db, { email: 'looker', role: 'Staff', permissions: ['HRApprove:View'] });
  const login = async (host, email) => ok(await at(host)('POST', '/auth/login', { email, password: PASSWORD }), `login ${email}`).token;
  hrToken = await login('lumumba.keletezm.com', 'mary');
  plainToken = await login('lumumba.keletezm.com', 'joseph');
  approver = at('keletezm.com', await login('keletezm.com', 'finance'));
  accounts = at('keletezm.com', await login('keletezm.com', 'accounts'));
  viewer = at('keletezm.com', await login('keletezm.com', 'looker'));
  branch = at('lumumba.keletezm.com', hrToken);
  hq = at('keletezm.com', hqStaff.tokens.owner);
});
after(async () => { await app.close(); });

const people = async () => Object.fromEntries(ok(await branch('GET', '/hr/staff'), 'staff').map((s) => [s.name, s]));
const line = (p, name) => p.lines.find((l) => l.name === name);

test('branch HR has her own staff list; a colleague without the right does not see it', async () => {
  const s = await people();
  assert.deepEqual(Object.keys(s).sort(), ['Joseph Banda', 'Mary Phiri'], 'only this branch');
  assert.equal((await at('lumumba.keletezm.com', plainToken)('GET', '/hr/staff')).status, 403);
  ok(await branch('PUT', `/hr/staff/${s['Mary Phiri'].sync_id}`, { basic_salary: 6500 }), 'salary');
  ok(await branch('PUT', `/hr/staff/${s['Joseph Banda'].sync_id}`, { basic_salary: 3500 }), 'salary');
  ok(await branch('POST', '/hr/staff', { name: 'Daniel Sakala', job_title: 'Guard', basic_salary: 2500 }), 'guard');
});

test('attendance: pump shifts and leave fill in by themselves, HR marks the rest, a hand mark wins', async () => {
  const s = await people();
  const uid = bdb.prepare("SELECT id FROM users WHERE email = 'joseph'").get().id;
  bdb.prepare(`INSERT INTO attendant_shifts (attendant_user_id, opened_at, closed_at, status, shift_type, shift_date, variance, sync_id)
    VALUES (?, ?, ?, 'Closed', 'DAY', ?, -120, 'sh-1')`).run(uid, `${FIRST} 04:02:00`, `${FIRST} 16:05:00`, FIRST);
  let a = ok(await branch('GET', `/hr/attendance/${PERIOD}`), 'attendance');
  const cell = (name) => a.rows.find((r) => r.name === name).cells[0];
  assert.equal(cell('Joseph Banda').code, 'P');
  assert.equal(cell('Joseph Banda').text, 'Pump shift opened 06:02, closed 18:05', 'Zambian time, 24-hour');
  assert.equal(cell('Daniel Sakala').code, '', 'nobody is called absent unless a person says so');

  a = ok(await branch('POST', '/hr/attendance', { date: FIRST, marks: [{ staff_sync_id: s['Daniel Sakala'].sync_id, status: 'A' }, { staff_sync_id: s['Joseph Banda'].sync_id, status: 'H' }] }), 'mark');
  assert.equal(cell('Daniel Sakala').code, 'A');
  assert.equal(cell('Joseph Banda').code, 'H');
  a = ok(await branch('POST', '/hr/attendance', { date: FIRST, marks: [{ staff_sync_id: s['Joseph Banda'].sync_id, status: '' }] }), 'clear');
  assert.equal(cell('Joseph Banda').code, 'P', 'clearing a mark brings back what the system found');
  assert.equal((await branch('POST', '/hr/attendance', { date: '2099-01-01', marks: [{ staff_sync_id: s['Daniel Sakala'].sync_id, status: 'P' }] })).status, 400);
  ok(await branch('POST', '/hr/leave', { staff_sync_id: s['Mary Phiri'].sync_id, kind: 'Sick', from_date: FIRST, to_date: FIRST }), 'leave');
  a = ok(await branch('GET', `/hr/attendance/${PERIOD}`), 'attendance');
  assert.equal(cell('Mary Phiri').code, 'S');
});

test('absence shows on the payroll but does not touch pay until HR approves an amount', async () => {
  const s = await people();
  let p = ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'payroll');
  assert.equal(p.book, 'branch');
  let d = line(p, 'Daniel Sakala');
  assert.equal(d.details.attendance.absent, 1);
  assert.equal(d.gross, 2500);
  ok(await branch('POST', '/hr/adjustments', { staff_sync_id: d.staff_sync_id, period: PERIOD, kind: 'Allowance', amount: 300, note: 'Transport' }), 'allowance');
  ok(await branch('POST', '/hr/adjustments', { staff_sync_id: d.staff_sync_id, period: PERIOD, kind: 'Absence', amount: 100, note: '1 day absent' }), 'absence');
  assert.equal((await branch('POST', '/hr/adjustments', { staff_sync_id: d.staff_sync_id, period: PERIOD, kind: 'Absence', amount: 5 })).status, 409, 'one per month');
  d = line(ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'payroll'), 'Daniel Sakala');
  assert.deepEqual([d.basic, d.additions, d.absence, d.gross, d.napsa, d.nhima, d.net], [2500, 300, 100, 2700, 135, 27, 2538]);
  assert.ok(s);
});

test('an advance is only a request until HQ approves it; then Accounts pays it', async () => {
  const s = await people();
  const body = { staff_sync_id: s['Joseph Banda'].sync_id, amount: 1000, instalments: 2, start_period: PERIOD, reason: 'School fees' };
  assert.equal((await branch('POST', '/hr/advances', { ...body, reason: '' })).status, 400);
  const a = ok(await branch('POST', '/hr/advances', body), 'request');
  assert.equal(a.status, 'Requested');
  assert.equal(cashBook().length, 0);
  assert.equal(line(ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'payroll'), 'Joseph Banda').advance, 0, 'not taken back before it is given');
  const list = ok(await hq('GET', `/hq/payroll/${PERIOD}`), 'hq list');
  assert.equal(list.advances.length, 1);
  assert.equal(list.advances[0].branch_slug, 'lumumba');
  assert.equal((await viewer('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/approve`, { force_overdraw: true })).status, 403, 'View may not decide');
  assert.equal((await accounts('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/pay`, { force_overdraw: true })).status, 409, 'not before it is approved');
  assert.equal((await accounts('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/approve`, {})).status, 403, 'Accounts does not approve');
  ok(await approver('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/approve`, {}), 'approve');
  assert.equal(cashBook().length, 0, 'approving moves no money');
  assert.equal((await branch('DELETE', `/hr/advances/${a.sync_id}`)).status, 403);
  assert.equal((await approver('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/pay`, { force_overdraw: true })).status, 403, 'the approver does not pay');
  assert.equal((await accounts('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/pay`, { paid_from: 'Bank' })).status, 409, 'HQ has no money: warned first');
  ok(await accounts('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/pay`, { paid_from: 'Bank', force_overdraw: true }), 'pay');
  assert.equal((await approver('POST', `/hq/payroll/advances/lumumba/${a.sync_id}/approve`, { force_overdraw: true })).status, 409, 'not twice');
  assert.deepEqual(cashBook().map((v) => [v.category, v.amount]), [['Staff advances', 1000]]);
  assert.equal(branchVouchers(), 0);
  assert.equal(line(ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'payroll'), 'Joseph Banda').advance, 500);
  assert.equal((await branch('DELETE', `/hr/advances/${a.sync_id}`)).status, 403);

  const b = ok(await branch('POST', '/hr/advances', { ...body, amount: 50 }), 'second');
  assert.equal((await approver('POST', `/hq/payroll/advances/lumumba/${b.sync_id}/decline`, {})).status, 400, 'a reason is required');
  ok(await approver('POST', `/hq/payroll/advances/lumumba/${b.sync_id}/decline`, { reason: 'Too soon' }), 'decline');
  assert.equal(ok(await branch('GET', '/hr/advances'), 'list').find((x) => x.sync_id === b.sync_id).decision_note, 'Too soon');
});

test('the branch cannot approve, pay or undo anything itself', async () => {
  for (const url of [`/hr/payroll/${PERIOD}/approve`, `/hr/payroll/${PERIOD}/finalise`, `/hr/payroll/${PERIOD}/reopen`, `/hr/payroll/${PERIOD}/undo/x`, `/hr/remittances/${PERIOD}/pay`, '/hr/remittances/x/undo']) {
    const r = await branch('POST', url, { all: true, force_overdraw: true });
    assert.equal(r.status, 403, url); assert.ok(['HQ_ONLY', 'PERMISSION_DENIED'].includes(r.body.code), url);
  }
  assert.equal((await branch('GET', `/hq/payroll/${PERIOD}`)).status, 403);
  // Even an administrator working on the branch's own address.
  const admin = await createUser(bdb, { email: 'badmin', role: 'Administrator', permissions: ['All'] });
  const t = ok(await at('lumumba.keletezm.com')('POST', '/auth/login', { email: 'badmin', password: PASSWORD }), 'login').token;
  assert.equal((await at('lumumba.keletezm.com', t)('POST', `/hr/payroll/${PERIOD}/approve`, { all: true, force_overdraw: true })).status, 403);
  assert.equal((await at('lumumba.keletezm.com', t)('POST', `/hq/payroll/lumumba/${PERIOD}/approve`, { force_overdraw: true })).status, 403);
  bdb.prepare("UPDATE users SET deleted_at = datetime('now') WHERE id = ?").run(admin.id);
  bdb.prepare("DELETE FROM hr_staff WHERE user_sync_id = ?").run(admin.sync_id);
});

let sentNet;
test('sending freezes the month; the branch can take it back; HQ can return it with a reason', async () => {
  const s = await people();
  let p = ok(await branch('POST', `/hr/payroll/${PERIOD}/submit`, { note: 'November-style check' }), 'submit');
  assert.equal(p.status, 'submitted');
  assert.equal(p.submission.submitted_by, 'Mary Phiri');
  assert.equal((await branch('POST', `/hr/payroll/${PERIOD}/submit`, {})).status, 409);
  assert.equal((await branch('POST', '/hr/adjustments', { staff_sync_id: s['Joseph Banda'].sync_id, period: PERIOD, kind: 'Bonus', amount: 10 })).status, 409);
  assert.equal((await branch('POST', '/hr/attendance', { date: FIRST, marks: [{ staff_sync_id: s['Joseph Banda'].sync_id, status: 'A' }] })).status, 409);
  assert.equal((await branch('POST', '/hr/leave', { staff_sync_id: s['Joseph Banda'].sync_id, kind: 'Annual', from_date: FIRST, to_date: FIRST })).status, 409);
  // A salary changed meanwhile does not change what was sent.
  ok(await branch('PUT', `/hr/staff/${s['Joseph Banda'].sync_id}`, { basic_salary: 9999 }), 'salary');
  assert.equal(line(ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'p'), 'Joseph Banda').basic, 3500);
  ok(await branch('PUT', `/hr/staff/${s['Joseph Banda'].sync_id}`, { basic_salary: 3500 }), 'salary back');

  assert.equal(ok(await branch('POST', `/hr/payroll/${PERIOD}/withdraw`), 'withdraw').status, 'draft');
  ok(await branch('POST', `/hr/payroll/${PERIOD}/submit`, {}), 'again');
  assert.equal((await approver('POST', `/hq/payroll/lumumba/${PERIOD}/return`, {})).status, 400);
  ok(await approver('POST', `/hq/payroll/lumumba/${PERIOD}/return`, { reason: 'Check the allowance' }), 'return');
  p = ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'returned');
  assert.equal(p.status, 'draft');
  assert.equal(p.submission.status, 'Returned');
  assert.equal(p.submission.decision_note, 'Check the allowance');
  ok(await branch('POST', '/hr/adjustments', { staff_sync_id: s['Joseph Banda'].sync_id, period: PERIOD, kind: 'Allowance', amount: 600, note: 'Housing' }), 'editable again');
  p = ok(await branch('POST', `/hr/payroll/${PERIOD}/submit`, {}), 'third time');
  sentNet = p.totals.net;
});

test('HQ sees attendance and figures, can approve an absence deduction, then approves; Accounts pays from HQ', async () => {
  const before = cashBook().length;
  const list = ok(await viewer('GET', `/hq/payroll/${PERIOD}`), 'list');
  assert.equal(list.branches.find((b) => b.slug === 'lumumba').state, 'waiting');
  let d = ok(await viewer('GET', `/hq/payroll/lumumba/${PERIOD}`), 'detail');
  assert.equal(d.totals.net, sentNet);
  assert.equal(d.attendance.rows.length, 3);
  assert.equal((await viewer('POST', `/hq/payroll/lumumba/${PERIOD}/approve`, { net: sentNet, force_overdraw: true })).status, 403);

  const daniel = line(d, 'Daniel Sakala').staff_sync_id;
  d = ok(await approver('POST', `/hq/payroll/lumumba/${PERIOD}/absence`, { staff_sync_id: daniel, amount: 0 }), 'remove absence');
  assert.equal(line(d, 'Daniel Sakala').net, 2632, '2800 − 140 − 28');
  d = ok(await approver('POST', `/hq/payroll/lumumba/${PERIOD}/absence`, { staff_sync_id: daniel, amount: 100, note: '1 day' }), 'absence');
  assert.equal(line(d, 'Daniel Sakala').net, 2538);
  assert.equal(d.totals.net, sentNet);

  assert.equal((await approver('POST', `/hq/payroll/lumumba/${PERIOD}/approve`, { net: sentNet + 1, force_overdraw: true })).status, 409, 'must approve the figures on screen');
  const url = (x) => `/hq/payroll/lumumba/${PERIOD}/${x}`;
  assert.equal((await accounts('POST', url('approve'), { net: sentNet })).status, 403, 'Accounts does not approve');
  assert.equal((await accounts('POST', url('pay'), { net: sentNet, force_overdraw: true })).status, 409, 'nothing is paid before HQ approves');
  d = ok(await approver('POST', url('approve'), { net: sentNet }), 'approve');
  assert.equal(d.state, 'accounts'); assert.equal(d.totals.net, sentNet);
  assert.equal(cashBook().length, before, 'approving moves no money');
  let seen = ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'branch');
  assert.deepEqual([seen.submission.status, seen.totals.paid_people, seen.totals.net], ['ToPay', 0, sentNet], 'the branch sees it is with Accounts');
  assert.equal((await branch('POST', `/hr/payroll/${PERIOD}/withdraw`)).status, 409);
  assert.equal((await approver('POST', url('approve'), { net: sentNet })).status, 409, 'not approved twice');
  assert.equal((await approver('POST', url('pay'), { net: sentNet, force_overdraw: true })).status, 403, 'the approver does not pay');
  assert.equal((await accounts('POST', url('pay'), { net: sentNet, paid_from: 'Bank' })).status, 409, 'overdraw warned');
  // One person first, then the rest.
  const one = line(d, 'Daniel Sakala');
  d = ok(await accounts('POST', url('pay'), { staff_sync_ids: [daniel], net: one.net, paid_from: 'Bank', force_overdraw: true }), 'pay one');
  assert.equal(d.state, 'accounts'); assert.equal(d.totals.paid_people, 1); assert.equal(d.totals.net, sentNet);
  assert.equal((await accounts('POST', url('pay'), { staff_sync_ids: [daniel], net: one.net, force_overdraw: true })).status, 409, 'never paid twice');
  assert.equal((await accounts('POST', url('remit'), { kind: 'NAPSA', force_overdraw: true })).status, 409, 'NAPSA waits for everybody');
  seen = ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'branch'); assert.equal(seen.totals.paid_people, 1);
  assert.equal((await approver('POST', url('undo'), { reason: 'x y' })).status, 403, 'someone is paid: Administrators only');
  d = ok(await accounts('POST', url('pay'), { net: Math.round((sentNet - one.net) * 100) / 100, paid_from: 'Bank', force_overdraw: true }), 'pay the rest');
  assert.equal(d.state, 'approved'); assert.equal(d.submission.paid_by, 'Alice Accounts');
  assert.equal((await accounts('POST', url('pay'), { net: sentNet, force_overdraw: true })).status, 409);

  const v = cashBook().filter((x) => x.category === 'Salaries');
  assert.equal(cashBook().length, before + 3);
  assert.equal(Math.round(v.reduce((t, x) => t + x.k_amount, 0) * 100) / 100, sentNet);
  assert.match(v[0].description, /Lumumba|KELETE|Kelete/i);
  assert.equal(branchVouchers(), 0, 'not an expense of the branch');
});

test('the branch sees it is approved, by whom, and nothing can change', async () => {
  const s = await people();
  const p = ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'payroll');
  assert.equal(p.status, 'paid');
  assert.equal(p.submission.status, 'Approved');
  assert.ok(p.submission.decided_by && p.submission.pay_date);
  assert.equal(p.totals.net, sentNet);
  assert.equal(line(p, 'Daniel Sakala').details.attendance.absent, 1, 'attendance stays on the approved payroll');
  assert.equal((await branch('POST', `/hr/payroll/${PERIOD}/withdraw`)).status, 409);
  assert.equal((await branch('POST', '/hr/attendance', { date: FIRST, marks: [{ staff_sync_id: s['Daniel Sakala'].sync_id, status: 'P' }] })).status, 409);
});

test('NAPSA is paid from HQ; an approval can only be undone by an Administrator, after that', async () => {
  const d = ok(await accounts('POST', `/hq/payroll/lumumba/${PERIOD}/remit`, { kind: 'NAPSA', paid_from: 'Bank', force_overdraw: true }), 'remit');
  const n = d.remittances.kinds.find((k) => k.kind === 'NAPSA');
  assert.equal(n.total, Math.round(d.totals.napsa * 200) / 100);
  assert.ok(cashBook().some((v) => v.category === 'NAPSA' && v.amount === n.total));
  assert.equal((await approver('POST', `/hq/payroll/lumumba/${PERIOD}/undo`, { reason: 'x' })).status, 403);
  assert.equal((await hq('POST', `/hq/payroll/lumumba/${PERIOD}/undo`, { reason: 'x' })).status, 409, 'NAPSA first');
  ok(await hq('POST', `/hq/payroll/lumumba/${PERIOD}/remit/undo`, { kind: 'NAPSA' }), 'undo remit');
  ok(await hq('POST', `/hq/payroll/lumumba/${PERIOD}/undo`, { reason: 'Wrong bank' }), 'undo');
  assert.equal(cashBook().filter((v) => v.category === 'Salaries').length, 0);
  const p = ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'payroll');
  assert.equal(p.status, 'draft');
  assert.match(p.submission.decision_note, /Wrong bank/);
  assert.equal(line(p, 'Joseph Banda').advance, 500, 'the advance instalment is owed again');
});

test('a till cannot push an approval, nor overwrite HQ\'s decision', async () => {
  ok(await branch('POST', `/hr/payroll/${PERIOD}/submit`, {}), 'submit');
  const row = bdb.prepare("SELECT * FROM hr_payroll_submissions WHERE status = 'Submitted'").get();
  const push = (records) => app.request('POST', '/api/sync/push', { headers: { 'X-Tenant': 'lumumba.keletezm.com' }, body: { tenantId: 'tenant-lumumba', deviceId: 'till-1', records } });
  const later = '2099-01-01 00:00:00';
  const r = await push({ hr_payroll_submissions: [{ ...row, status: 'Approved', updated_at: later }, { ...row, id: undefined, sync_id: 'forged', status: 'Approved', updated_at: later }] });
  if (r.status === 200) {
    assert.equal(r.body.conflicts.length, 2, r.text);
    assert.equal(bdb.prepare('SELECT status FROM hr_payroll_submissions WHERE sync_id = ?').get(row.sync_id).status, 'Submitted');
    assert.equal(bdb.prepare("SELECT COUNT(*) AS n FROM hr_payroll_submissions WHERE sync_id = 'forged'").get().n, 0);
  } else assert.ok([401, 403].includes(r.status), r.text);
});

test('days away without pay are settled before a month is sent', async () => {
  ok(await branch('POST', `/hr/payroll/${PERIOD}/withdraw`), 'withdraw');
  const s = await people(), joseph = s['Joseph Banda'].sync_id, url = `/hr/payroll/${PERIOD}/submit`;
  ok(await branch('POST', '/hr/attendance', { date: FIRST, marks: [{ staff_sync_id: joseph, status: 'A' }] }), 'absent');
  const r = await branch('POST', url, {});
  assert.equal(r.status, 409); assert.equal(r.body.code, 'ABSENCE'); assert.match(r.body.error, /Joseph Banda/);
  assert.equal((await branch('POST', url, { absences: [{ staff_sync_id: joseph, amount: 99999 }] })).status, 400);
  const before = line(ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'p'), 'Joseph Banda');
  const after = line(ok(await branch('POST', url, { absences: [{ staff_sync_id: joseph, amount: 134.62 }] }), 'send'), 'Joseph Banda');
  assert.equal(after.absence, 134.62); assert.equal(after.gross, Math.round((before.gross - 134.62) * 100) / 100); assert.ok(after.net < before.net);
  // HQ approved, nobody paid yet: whoever approves may still change their mind.
  const d = ok(await approver('GET', `/hq/payroll/lumumba/${PERIOD}`), 'detail');
  ok(await approver('POST', `/hq/payroll/lumumba/${PERIOD}/approve`, { net: d.totals.net }), 'approve');
  ok(await approver('POST', `/hq/payroll/lumumba/${PERIOD}/undo`, { reason: 'Look again' }), 'undo');
  assert.equal(ok(await branch('GET', `/hr/payroll/${PERIOD}`), 'p').submission.status, 'Returned');
});
