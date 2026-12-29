// 2026-12-28 — Head Office's own staff: HQ's HR prepares the pay and sends it
// to Accounts; somebody else, with the HRPay right, pays it.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { createUser, seedStaff, PASSWORD } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');

const PERIOD = businessDate().slice(0, 7);
const HOST = 'keletezm.com';
let app, hr, accounts, both, approver, admin;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const as = (token) => (m, url, body) => app.request(m, `/api${url}`, { token, body, headers: { 'X-Tenant': HOST } });
const vouchers = () => app.db.prepare("SELECT category, amount FROM payment_vouchers WHERE deleted_at IS NULL AND category IN ('Salaries','Staff advances','NAPSA','NHIMA','PAYE') ORDER BY id").all();
const own = (x) => `/hq/payroll/hq/${PERIOD}${x ? `/${x}` : ''}`;
const HR = ['HR:View', 'HR:Add', 'HR:Edit', 'HR:Delete'];

before(async () => {
  app = await startApp({ which: 'tenant' });
  const staff = await seedStaff(app);
  const make = async (email, first, permissions) => {
    await createUser(app.db, { email, role: 'Staff', first, last: 'Test', permissions });
    return as(ok(await as()('POST', '/auth/login', { email, password: PASSWORD }), email).token);
  };
  hr = await make('hqhr', 'Ruth', HR);
  accounts = await make('acc', 'Alice', ['HRPay:View', 'HRPay:Edit']);
  both = await make('both', 'Brian', [...HR, 'HRPay:View', 'HRPay:Edit']);
  approver = await make('boss', 'Boris', ['HRApprove:View', 'HRApprove:Edit']);
  admin = as(staff.tokens.owner);
  // Only two people on Head Office's payroll.
  ok(await hr('GET', '/hr/staff'), 'staff');
  app.db.prepare("UPDATE hr_staff SET status = 'Left', end_date = '2020-01-01'").run();
  for (const [name, basic] of [['Moses Tembo', 4000], ['Lucy Banda', 3000]]) ok(await hr('POST', '/hr/staff', { name, basic_salary: basic }), name);
});
after(async () => { await app.close(); });

const month = async () => ok(await hr('GET', `/hr/payroll/${PERIOD}`), 'payroll');
const send = (who) => who('POST', `/hr/payroll/${PERIOD}/submit`, { allow_zero: true });

test('HR cannot pay, before or after sending; nobody else sees Head Office pay', async () => {
  assert.equal((await hr('POST', `/hr/payroll/${PERIOD}/approve`, { all: true, force_overdraw: true })).status, 403, 'the old single step');
  assert.equal((await hr('POST', `/hr/payroll/${PERIOD}/finalise`)).status, 403);
  assert.equal((await accounts('POST', own('pay'), { net: 1, force_overdraw: true })).status, 409, 'nothing sent yet');
  const p = ok(await send(hr), 'send');
  assert.equal(p.submission.status, 'ToPay'); assert.equal(p.submission.submitted_by, 'Ruth Test');
  assert.equal(vouchers().length, 0, 'sending moves no money');
  assert.equal((await hr('POST', own('pay'), { net: p.totals.net, force_overdraw: true })).status, 403);
  assert.equal((await approver('GET', own())).status, 403, 'an approver of branches does not see it');
  assert.ok(!ok(await approver('GET', `/hq/payroll/${PERIOD}`), 'list').branches.some((b) => b.slug === 'hq'));
  assert.equal(ok(await accounts('GET', `/hq/payroll/${PERIOD}`), 'list').branches.find((b) => b.slug === 'hq').state, 'accounts');
});

test('sent figures are fixed; HR can take them back until Accounts starts', async () => {
  const id = (await month()).lines[0].staff_sync_id;
  const add = () => hr('POST', '/hr/adjustments', { staff_sync_id: id, period: PERIOD, kind: 'Bonus', amount: 100 });
  assert.equal((await add()).status, 409);
  assert.equal(ok(await hr('POST', `/hr/payroll/${PERIOD}/withdraw`), 'back').submission.status, 'Withdrawn');
  ok(await add(), 'bonus');
  ok(await send(hr), 'send again');
});

test('Accounts pays one, then the rest, from HQ\'s Cash Book; never twice', async () => {
  let d = ok(await accounts('GET', own()), 'detail');
  const one = d.lines[0], total = d.totals.net;
  assert.equal((await accounts('POST', own('pay'), { net: total, paid_from: 'Bank' })).status, 409, 'warned: no money in the bank');
  d = ok(await accounts('POST', own('pay'), { staff_sync_ids: [one.staff_sync_id], net: one.net, paid_from: 'Bank', force_overdraw: true }), 'one');
  assert.equal(d.state, 'accounts'); assert.equal(d.totals.paid_people, 1);
  assert.equal((await hr('POST', `/hr/payroll/${PERIOD}/withdraw`)).status, 409, 'too late to take back');
  assert.equal((await accounts('POST', own('remit'), { kind: 'NAPSA', force_overdraw: true })).status, 409);
  d = ok(await accounts('POST', own('pay'), { net: Math.round((total - one.net) * 100) / 100, paid_from: 'Bank', force_overdraw: true }), 'rest');
  assert.equal(d.state, 'approved'); assert.equal(d.submission.paid_by, 'Alice Test');
  assert.deepEqual(vouchers().map((v) => v.category), ['Salaries', 'Salaries']);
  assert.equal(Math.round(vouchers().reduce((t, v) => t + v.amount, 0) * 100), Math.round(total * 100));
  assert.equal((await accounts('POST', own('pay'), { net: total, force_overdraw: true })).status, 409);
  assert.equal((await admin('POST', `/hr/payroll/${PERIOD}/approve`, { all: true, force_overdraw: true })).status, 409);
  const p = await month();
  assert.equal(p.submission.status, 'Approved'); assert.equal(p.lines.length, 2); assert.ok(p.lines.every((l) => l.paid));
});

test('NAPSA is for Accounts; a payment is undone by an Administrator only', async () => {
  assert.equal((await hr('POST', `/hr/remittances/${PERIOD}/pay`, { kind: 'NAPSA' })).status, 403);
  ok(await accounts('POST', own('remit'), { kind: 'NAPSA', force_overdraw: true }), 'napsa');
  assert.equal((await accounts('POST', own('undo'), { reason: 'wrong' })).status, 403);
  assert.equal((await admin('POST', own('undo'), { reason: 'wrong' })).status, 409, 'NAPSA first');
  ok(await admin('POST', own('remit/undo'), { kind: 'NAPSA' }), 'undo napsa');
  ok(await admin('POST', own('undo'), { reason: 'wrong month' }), 'undo');
  assert.equal(vouchers().length, 0);
  const p = await month();
  assert.equal(p.submission.status, 'Returned'); assert.ok(p.lines.every((l) => !l.paid));
});

test('whoever sent it may not pay it, even with both rights', async () => {
  const p = ok(await send(both), 'send');
  const r = await both('POST', own('pay'), { net: p.totals.net, force_overdraw: true });
  assert.equal(r.status, 403); assert.match(r.body.error, /somebody else/);
  ok(await accounts('POST', own('pay'), { net: p.totals.net, force_overdraw: true }), 'pay');
});

test('an advance: HR enters it, Accounts pays it, only an Administrator removes it after that', async () => {
  const [y, m] = PERIOD.split('-').map(Number), next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  const body = { staff_sync_id: (await month()).lines[0].staff_sync_id, amount: 500, instalments: 1, start_period: next, reason: 'School fees' };
  assert.equal((await hr('POST', '/hr/advances', { ...body, start_period: PERIOD })).status, 409, 'that month is already paid');
  const before = vouchers().length, a = ok(await hr('POST', '/hr/advances', body), 'enter'), url = `/hq/payroll/advances/hq/${a.sync_id}`;
  assert.equal(a.status, 'ToPay'); assert.equal(vouchers().length, before);
  assert.equal((await hr('POST', `${url}/pay`, { force_overdraw: true })).status, 403);
  assert.equal((await approver('POST', `${url}/pay`, { force_overdraw: true })).status, 403);
  ok(await accounts('POST', `${url}/pay`, { paid_from: 'Cash', force_overdraw: true }), 'pay');
  assert.equal(vouchers().length, before + 1);
  assert.equal((await hr('DELETE', `/hr/advances/${a.sync_id}`)).status, 403);
  ok(await admin('POST', `${url}/undo`), 'undo');
  assert.equal(vouchers().length, before);
  assert.equal(ok(await hr('GET', '/hr/advances'), 'list').find((x) => x.sync_id === a.sync_id).status, 'ToPay', 'back with Accounts');
  ok(await hr('DELETE', `/hr/advances/${a.sync_id}`), 'not paid: HR may remove it');
});
