// 2026-12-09 — HR in this version (ported from main): a pump attendant's
// short shift comes off their pay, and pay can be approved for a picked group
// at once (batch payment), one Cash Book payment each.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');
const businessTime = require('../config/businessTime');

let app, staff, fuel;
const T = () => staff.tokens.owner;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const hr = (m, p, body) => app.request(m, `/api/hr${p}`, { token: T(), body });
const period = () => businessTime.businessDate().slice(0, 7);

before(async () => { app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T()); });
after(async () => { await app.close(); });

test('a short pump shift comes off the attendant\'s pay', async () => {
  const sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open');
  const rd = ok(await app.request('GET', `/api/attendant-shifts/${sh.id}`, { token: T() }), 'detail').readings[0];
  // 100 L @25 = 2,500 expected; 2,380 handed in: 120 short
  ok(await app.request('POST', `/api/attendant-shifts/${sh.id}/close`, { token: T(), body: { readings: [{ id: rd.id, closing_reading: Number(rd.opening_reading) + 100 }], payment_cash: 2380 } }), 'close');
  const list = ok(await hr('GET', '/staff'), 'staff');
  for (const s of list) if (['att1', 'att2', 'cashier'].includes(s.login_email)) ok(await hr('PUT', `/staff/${s.sync_id}`, { basic_salary: 3500, napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 }), 'salary');
  const pay = ok(await hr('GET', `/payroll/${period()}`), 'payroll');
  const att1 = pay.lines.find((l) => l.name.startsWith('Attendant One'));
  assert.equal(att1.shortages, 120);
  assert.equal(att1.net, 3380);
});

test('batch payment: the picked people are paid together, one Cash Book payment each; the rest stay to approve', async () => {
  const list = ok(await hr('GET', '/staff'), 'staff');
  const ids = list.filter((s) => ['att1', 'att2'].includes(s.login_email)).map((s) => s.sync_id);
  const r = ok(await hr('POST', `/payroll/${period()}/approve`, { staff_sync_ids: ids, paid_from: 'Bank', date: businessTime.businessDate(), force_overdraw: true }), 'batch');
  assert.equal(r.approved.length, 2);
  assert.ok(r.approved.every((a) => /^PV/.test(a.pv_number || '')), JSON.stringify(r.approved));
  const pvs = app.db.prepare("SELECT amount, category FROM payment_vouchers WHERE category = 'Salaries' AND deleted_at IS NULL").all();
  assert.equal(pvs.length, 2);
  assert.equal(pvs.reduce((t, p) => t + p.amount, 0), 3380 + 3500);
  const after = ok(await hr('GET', `/payroll/${period()}`), 'payroll');
  const cashier = after.lines.find((l) => l.name && list.find((s) => s.login_email === 'cashier' && s.sync_id === l.staff_sync_id));
  assert.ok(cashier && !cashier.paid, 'not picked, still to approve');
  assert.equal((await hr('POST', `/payroll/${period()}/approve`, { staff_sync_ids: ids, paid_from: 'Bank' })).status, 400, 'cannot be paid twice');
});
