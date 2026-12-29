// 2026-12-28 — someone pays back in cash what they owe (a shortage, a plan over
// several months, an advance, another deduction): the money is in the Cash Book
// and pay stops taking it.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');

const PERIOD = businessDate().slice(0, 7);
const month = (n) => { const [y, m] = PERIOD.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
let app, staff, n = 0;
const as = (who) => (m, url, body) => app.request(m, `/api${url}`, { token: staff.tokens[who], body });
const hr = as('owner');
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });

const line = async (p, period = PERIOD) => ok(await hr('GET', `/hr/payroll/${period}`), 'payroll').lines.find((l) => l.staff_sync_id === p.sync_id);
const debts = async (p, period = PERIOD) => ok(await hr('GET', `/hr/debts/${p.sync_id}?period=${period}`), 'debts');
const pay = (p, amount, more = {}) => hr('POST', '/hr/debt-payments', { staff_sync_id: p.sync_id, period: PERIOD, amount, paid_into: 'Cash', ...more });
const receipts = (p) => app.db.prepare('SELECT * FROM cash_receipts WHERE received_from = ? AND deleted_at IS NULL ORDER BY id').all(`Staff repayment / ${p.name}`);
const approve = async (p, period = PERIOD) => ok(await hr('POST', `/hr/payroll/${period}/approve`, { staff_sync_ids: [p.sync_id], paid_from: 'Cash', force_overdraw: true }), 'approve');

// A new cashier on K5,000 with these shortages this month.
async function cashier(...short) {
  n += 1;
  const email = `payback${n}`, sync = randomUUID();
  const id = app.db.prepare(`INSERT INTO users (email, first_name, last_name, role, status, permissions, sync_id, created_at, updated_at, password)
    VALUES (?, 'Pay', ?, 'Cashier', 'Active', '[]', ?, datetime('now'), datetime('now'), 'x')`).run(email, `Back${n}`, sync).lastInsertRowid;
  short.forEach((s, i) => app.db.prepare(`INSERT INTO cash_reports (date, difference, cashier_id, status, sync_id, created_at, updated_at, total, expected)
    VALUES (?, ?, ?, 'Short', ?, datetime('now'), datetime('now'), 0, 0)`).run(`${PERIOD}-0${i + 1}`, -s, id, randomUUID()));
  const p = ok(await hr('GET', '/hr/staff'), 'staff').find((s) => s.login_email === email);
  return ok(await hr('PUT', `/hr/staff/${p.sync_id}`, { basic_salary: 5000, napsa_exempt: 1, nhima_exempt: 1, paye_exempt: 1 }), 'salary');
}
async function plan(p, total, instalments = 4) {
  const key = (await line(p)).details.shortages[0].source_key;
  return ok(await hr('POST', '/hr/shortage-plans', { staff_sync_id: p.sync_id, source_key: key, total, instalments, start_period: PERIOD }), 'plan');
}
const planned = async (p) => { const out = []; for (const i of [0, 1, 2, 3]) out.push((await line(p, month(i))).shortage_plan); return out; };

test('paying the whole shortage in cash clears it: nothing comes off pay, the money is in the Cash Book', async () => {
  const p = await cashier(120, 80);
  assert.equal((await line(p)).net, 4800);
  const before = ok(await hr('GET', '/cash-book'), 'book');
  const r = ok(await pay(p, 200), 'pay');
  assert.equal(r.total, 0);
  const l = await line(p);
  assert.deepEqual([l.shortages, l.net], [0, 5000]);
  assert.equal(l.additions, 0, 'it is not extra pay, so no tax on it');
  const [cr] = receipts(p);
  assert.deepEqual([cr.amount, cr.cash_amount, cr.bank_amount, cr.momo_amount], [200, 200, 0, 0]);
  const after = ok(await hr('GET', '/cash-book'), 'book');
  assert.equal(JSON.stringify(after).includes(cr.receipt_number), true, 'listed in the Cash Book');
  assert.equal(JSON.stringify(before).includes(cr.receipt_number), false);
  assert.equal((await pay(p, 10)).status, 409, 'nothing left to pay');
});

test('part of it: the rest still comes off pay, oldest first; never more than is owed', async () => {
  const p = await cashier(120, 80);
  assert.equal((await pay(p, 200.01)).status, 400);
  assert.equal((await pay(p, 0)).status, 400);
  assert.equal((await pay(p, -5)).status, 400);
  assert.equal(receipts(p).length, 0, 'a refused payment leaves nothing behind');
  ok(await pay(p, 150, { paid_into: 'Mobile money' }), 'pay');
  const l = await line(p);
  assert.equal(l.shortages, 50);
  assert.deepEqual(l.details.shortages.map((s) => s.deducted), [0, 50]);
  assert.equal(receipts(p)[0].momo_amount, 150);
  const key = l.details.shortages[1].source_key;
  assert.equal((await hr('POST', '/hr/waivers', { staff_sync_id: p.sync_id, source_key: key, period: PERIOD, amount: 60, reason: 'x' })).status, 400, 'only what is left can be waived');
});

test('a shortage spread over 4 months can be cleared on the spot, or made shorter', async () => {
  const p = await cashier(1200);
  await plan(p, 1200);
  assert.deepEqual(await planned(p), [300, 300, 300, 300]);
  ok(await pay(p, 500), 'part');
  assert.deepEqual(await planned(p), [300, 300, 100, 0], 'the plan ends sooner');
  assert.equal((await debts(p)).total, 700);
  ok(await pay(p, 700), 'the rest');
  assert.deepEqual(await planned(p), [0, 0, 0, 0]);
  assert.equal((await line(p)).net, 5000);
});

test('what pay already took is not asked for again, also when it is with Accounts', async () => {
  const p = await cashier(1200);
  await plan(p, 1200);
  await approve(p);
  assert.equal((await debts(p, month(1))).total, 900);
  assert.equal((await pay(p, 1200, { period: month(1) })).status, 400);
  ok(await pay(p, 900, { period: month(1) }), 'clear');
  assert.deepEqual(await planned(p), [300, 0, 0, 0], 'the paid month keeps what it took');

  const q = await cashier(1200);
  await plan(q, 1200);
  // Sent to Accounts, not paid yet: this month's K300 will come off that pay.
  const snap = { lines: [await line(q)] };
  app.db.prepare(`INSERT INTO hr_payroll_submissions (period, status, submitted_at, snapshot_json, sync_id) VALUES (?, 'ToPay', ?, ?, 'sub-1')`).run(PERIOD, new Date().toISOString(), JSON.stringify(snap));
  const d = await debts(q);
  assert.deepEqual([d.total, d.debts[0].waiting], [900, 300]);
  ok(await pay(q, 900), 'clear');
  app.db.prepare("DELETE FROM hr_payroll_submissions WHERE sync_id = 'sub-1'").run();
  assert.deepEqual((await planned(q)).reduce((a, b) => a + b), 300, 'only what was not paid in cash');
});

test('an advance and another deduction can be paid back too', async () => {
  const p = await cashier();
  app.db.prepare(`INSERT INTO hr_advances (staff_sync_id, date, kind, amount, instalments, start_period, status, sync_id) VALUES (?, ?, 'Loan', 400, 4, ?, 'Approved', ?)`)
    .run(p.sync_id, `${PERIOD}-01`, PERIOD, `adv-${p.sync_id}`);
  const adj = ok(await hr('POST', '/hr/adjustments', { staff_sync_id: p.sync_id, period: PERIOD, kind: 'Deduction', amount: 60, note: 'Uniform' }), 'deduction');
  assert.equal((await line(p)).net, 4840);
  ok(await pay(p, 350, { key: `advance:adv-${p.sync_id}` }), 'loan');
  ok(await pay(p, 60, { key: `adjustment:${adj.sync_id}` }), 'uniform');
  const l = await line(p);
  assert.deepEqual([l.advance, l.other_deductions, l.net], [50, 0, 4950]);
  const a = ok(await hr('GET', '/hr/advances'), 'advances').find((x) => x.staff_sync_id === p.sync_id);
  assert.deepEqual([a.repaid, a.remaining], [350, 50]);
  assert.equal((await hr('DELETE', `/hr/advances/${a.sync_id}`)).status, 409);
  assert.equal((await hr('DELETE', `/hr/adjustments/${adj.sync_id}`)).status, 409);
});

test('the HR right is enough to receive the money; nobody without it can', async () => {
  const p = await cashier(100);
  app.db.prepare("UPDATE users SET permissions = '[\"HR\"]' WHERE id = ?").run(staff.users.supervisor.id);
  const body = { staff_sync_id: p.sync_id, period: PERIOD, amount: 40, paid_into: 'Cash' };
  assert.equal(ok(await as('supervisor')('GET', `/hr/debts/${p.sync_id}?period=${PERIOD}`), 'debts').total, 100);
  assert.equal((await as('cashier')('POST', '/hr/debt-payments', body)).status, 403);
  assert.equal(ok(await as('supervisor')('POST', '/hr/debt-payments', body), 'pay').total, 60);
});

test('shortages are listed like loans: amount, repaid, left and each receipt', async () => {
  const list = async (p, period = PERIOD) => ok(await hr('GET', `/hr/shortages?period=${period}`), 'list').filter((x) => x.staff_sync_id === p.sync_id);
  const p = await cashier(1200);
  let [x] = await list(p);
  assert.deepEqual([x.amount, x.repaid, x.left, x.payments.length], [1200, 0, 1200, 0]);
  ok(await pay(p, 500), 'pay');
  [x] = await list(p);
  assert.deepEqual([x.amount, x.repaid, x.left], [1200, 500, 700]);
  assert.equal(x.payments[0].cr_number, receipts(p)[0].receipt_number);
  await approve(p);
  [x] = await list(p);
  assert.deepEqual([x.repaid, x.left], [1200, 0], 'the rest came off pay');
  assert.equal((await list(p, month(1))).length, 1, 'what was paid in cash stays on the list');

  const q = await cashier(1200);
  await plan(q, 1200);
  await approve(q);
  ok(await pay(q, 400, { period: month(1) }), 'pay');
  [x] = await list(q, month(1));
  assert.deepEqual([x.amount, x.repaid, x.left, x.plan.instalments], [1200, 700, 500, 4]);
  assert.equal((await debts(q, month(1))).total, x.left, 'the same figure as the Pay back window');
});

test('a mistake: only an Administrator cancels, in HR, and not once pay counts on it', async () => {
  const p = await cashier(100);
  ok(await pay(p, 100), 'pay');
  const [cr] = receipts(p);
  assert.equal((await hr('DELETE', `/cash-receipts/${cr.id}`)).status, 409, 'not from the Cash Receipts page');
  assert.equal((await hr('PUT', `/cash-receipts/${cr.id}`, { amount: 5 })).status, 409);
  app.db.prepare("UPDATE users SET permissions = '[\"HR\"]' WHERE id = ?").run(staff.users.supervisor.id);
  assert.equal((await as('supervisor')('DELETE', `/hr/debt-payments/${cr.sync_id}`)).status, 403);
  assert.equal((await as('cashier')('POST', '/hr/debt-payments', { staff_sync_id: p.sync_id, amount: 1 })).status, 403);

  await approve(p);
  assert.equal((await hr('DELETE', `/hr/debt-payments/${cr.sync_id}`)).status, 409);
  ok(await hr('POST', `/hr/payroll/${PERIOD}/undo/${p.sync_id}`), 'undo');
  ok(await hr('DELETE', `/hr/debt-payments/${cr.sync_id}`), 'cancel');
  assert.equal(receipts(p).length, 0);
  assert.equal((await line(p)).shortages, 100, 'owed again');
});

test('payments travel with sync', () => {
  for (const f of ['routes/sync.js', 'services/syncService.js']) {
    assert.ok(require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8').includes("'hr_debt_payments'"), f);
  }
});
