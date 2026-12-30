// 2026-12-30 — gratuity for staff on fixed contracts: HR asks, HQ approves,
// Accounts enters the tax and pays.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { createUser, seedStaff, PASSWORD } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');
const { partsOf, gratuityFor } = require('../services/hrGratuity');

const TODAY = businessDate();
const PERIOD = TODAY.slice(0, 7);
const back = (n) => { const [y, m] = PERIOD.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7); };
const lastDay = (p) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
let app, bdb, branch, hq, approver, accounts, own;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const at = (host, token) => (m, url, body) => app.request(m, `/api${url}`, { token, body, headers: { 'X-Tenant': host } });
const vouchers = () => app.db.prepare("SELECT category, paid_to, amount FROM payment_vouchers WHERE deleted_at IS NULL ORDER BY id").all().map((v) => [v.category, v.paid_to, v.amount]);
const paid = (db, staff, period, basic, absence = 0) => db.prepare(`INSERT INTO hr_payroll_lines (run_sync_id, staff_sync_id, period, basic, absence, additions, gross, net, approved_at, sync_id)
  VALUES ('', ?, ?, ?, ?, 500, ?, ?, '2026-01-01', ?)`).run(staff, period, basic, absence, basic + 500, basic, `l-${staff}-${period}`);
const person = async (who, body) => ok(await who('POST', '/hr/staff', body), 'staff');
const mine = async (who, sync) => ok(await who('GET', '/hr/gratuity'), 'gratuity').people.find((p) => p.staff_sync_id === sync);

before(async () => {
  app = await startApp({ which: 'tenant' });
  const hqStaff = await seedStaff(app);
  require('../config/masterDb').registerTenant('lumumba', 'Lumumba Road', null);
  bdb = require('../config/tenantDb').getTenantDb('lumumba');
  bdb.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', 'tenant-lumumba')").run();
  const HR = ['HR:View', 'HR:Add', 'HR:Edit', 'HR:Delete'];
  await createUser(bdb, { email: 'mary', role: 'Staff', first: 'Mary', last: 'Phiri', permissions: HR });
  await createUser(app.db, { email: 'finance', role: 'Staff', permissions: ['HRApprove:View', 'HRApprove:Edit'] });
  await createUser(app.db, { email: 'accounts', role: 'Staff', first: 'Alice', last: 'Accounts', permissions: ['HRPay:View', 'HRPay:Edit'] });
  await createUser(app.db, { email: 'both', role: 'Staff', first: 'Ruth', last: 'Zimba', permissions: [...HR, 'HRPay:View', 'HRPay:Edit'] });
  const login = async (host, email) => ok(await at(host)('POST', '/auth/login', { email, password: PASSWORD }), `login ${email}`).token;
  branch = at('lumumba.keletezm.com', await login('lumumba.keletezm.com', 'mary'));
  approver = at('keletezm.com', await login('keletezm.com', 'finance'));
  accounts = at('keletezm.com', await login('keletezm.com', 'accounts'));
  own = at('keletezm.com', await login('keletezm.com', 'both'));
  hq = at('keletezm.com', hqStaff.tokens.owner);
});
after(async () => { await app.close(); });

test('parts of a contract: once at the end, or every 12 months; every month in one part only', () => {
  const c = { contract_type: 'Fixed', contract_start: '2025-01-15', contract_end: '2027-06-30', status: 'Active' };
  assert.deepEqual(partsOf(c).map((p) => [p.from, p.to, p.months.length]), [['2025-01-15', '2027-06-30', 30]]);
  const y = partsOf({ ...c, gratuity_when: 'Yearly' });
  assert.deepEqual(y.map((p) => [p.from, p.to, p.months.length]), [['2025-01-15', '2026-01-14', 12], ['2026-01-15', '2027-01-14', 12], ['2027-01-15', '2027-06-30', 6]]);
  const all = y.flatMap((p) => p.months);
  assert.equal(new Set(all).size, all.length);
  assert.equal(partsOf({ ...c, contract_end: '2026-01-14', gratuity_when: 'Yearly' }).flatMap((p) => p.months).length, 13, 'the closing month is not lost');
  assert.deepEqual(partsOf({ ...c, status: 'Left', end_date: '2025-09-10' }).map((p) => p.to), ['2025-09-10'], 'left early');
  assert.deepEqual(partsOf({ ...c, contract_type: null }), []);
});

test('the contract is checked, and permanent staff get no gratuity', async () => {
  const base = { name: 'Check Person', basic_salary: 1000, contract_type: 'Fixed' };
  assert.equal((await branch('POST', '/hr/staff', base)).status, 400);
  assert.equal((await branch('POST', '/hr/staff', { ...base, contract_start: '2026-05-01', contract_end: '2026-04-01' })).status, 400);
  assert.equal((await branch('POST', '/hr/staff', { ...base, contract_start: '2026-01-01', contract_end: '2026-12-31', gratuity_percent: 0 })).status, 400);
  assert.equal((await branch('POST', '/hr/staff', { ...base, contract_start: '2026-01-01', contract_end: '2026-12-31', gratuity_basic_before: 500 })).status, 400, 'up to which month?');
  const p = await person(branch, { name: 'Permanent Person', basic_salary: 1000 });
  assert.equal(await mine(branch, p.sync_id), undefined);
  assert.equal((await branch('POST', '/hr/gratuity', { staff_sync_id: p.sync_id, from: '2026-01-01', amount: 1 })).status, 400);
  ok(await branch('PUT', `/hr/staff/${p.sync_id}`, { phone: '0971234567' }), 'other edits still work');
});

let g, daniel;
test('24 months at K4,000 and 25% is K24,000: basic only, less approved absence, plus earlier pay', async () => {
  const start = `${back(24)}-01`, end = lastDay(back(1));
  daniel = await person(branch, { name: 'Daniel Sakala', basic_salary: 4000, contract_type: 'Fixed', contract_start: start, contract_end: end });
  assert.equal(daniel.gratuity_percent, 25);
  for (let i = 1; i <= 12; i += 1) paid(bdb, daniel.sync_id, back(i), 4000);
  let part = (await mine(branch, daniel.sync_id)).parts[0];
  assert.equal(part.state, 'due'); assert.equal(part.missing.length, 12); assert.equal(part.amount, 12000);
  const ask = (x) => branch('POST', '/hr/gratuity', { staff_sync_id: daniel.sync_id, from: start, ...x });
  const r = await ask({ amount: 12000 });
  assert.equal(r.status, 409); assert.match(r.body.error, /No paid payroll for/);
  // The earlier figure replaces any payroll line in the same months, never adds to it.
  paid(bdb, daniel.sync_id, back(13), 4000);
  ok(await branch('PUT', `/hr/staff/${daniel.sync_id}`, { gratuity_basic_before: 48000, gratuity_before_to: back(13) }), 'before');
  part = (await mine(branch, daniel.sync_id)).parts[0];
  assert.deepEqual([part.basic, part.amount, part.missing.length], [96000, 24000, 0]);
  bdb.prepare('UPDATE hr_payroll_lines SET absence = 400 WHERE sync_id = ?').run(`l-${daniel.sync_id}-${back(3)}`);
  assert.equal((await mine(branch, daniel.sync_id)).parts[0].amount, 23900);
  bdb.prepare('UPDATE hr_payroll_lines SET absence = 0 WHERE sync_id = ?').run(`l-${daniel.sync_id}-${back(3)}`);
  assert.equal((await ask({ amount: 23900 })).status, 409, 'not an amount that has changed');
  g = ok(await ask({ amount: 24000 }), 'ask');
  assert.equal(g.status, 'Requested');
  assert.equal((await ask({ amount: 24000 })).status, 409, 'not twice');
  assert.deepEqual((await mine(branch, daniel.sync_id)).parts, []);
});

const url = (row, what, slug = 'lumumba') => `/hq/payroll/gratuities/${slug}/${row.sync_id}/${what}`;
test('HQ approves, Accounts must enter the tax and pays the rest; the tax is paid over on its own', async () => {
  assert.equal(ok(await approver('GET', `/hq/payroll/${PERIOD}`), 'list').gratuities.length, 1);
  assert.equal((await accounts('POST', url(g, 'approve'), {})).status, 403);
  assert.equal((await accounts('POST', url(g, 'pay'), { tax: 0, force_overdraw: true })).status, 409, 'not before approval');
  bdb.prepare('UPDATE hr_payroll_lines SET basic = 1 WHERE sync_id = ?').run(`l-${daniel.sync_id}-${back(2)}`);
  assert.equal((await approver('POST', url(g, 'approve'), {})).status, 409, 'its payroll changed');
  bdb.prepare('UPDATE hr_payroll_lines SET basic = 4000 WHERE sync_id = ?').run(`l-${daniel.sync_id}-${back(2)}`);
  ok(await approver('POST', url(g, 'approve'), {}), 'approve');
  assert.deepEqual(vouchers(), [], 'approving moves no money');
  assert.equal((await branch('DELETE', `/hr/gratuity/${g.sync_id}`)).status, 403);
  assert.equal((await approver('POST', url(g, 'pay'), { tax: 0, force_overdraw: true })).status, 403);
  for (const tax of [undefined, '', -1, 24000, 'x']) assert.equal((await accounts('POST', url(g, 'pay'), { tax, force_overdraw: true })).status, 400, `tax ${tax}`);
  assert.equal((await accounts('POST', url(g, 'pay'), { tax: 1500, paid_from: 'Bank' })).status, 409, 'HQ has no money: warned first');
  assert.equal((await accounts('POST', url(g, 'tax'), {})).status, 409);
  ok(await accounts('POST', url(g, 'pay'), { tax: 1500, paid_from: 'Bank', force_overdraw: true }), 'pay');
  assert.deepEqual(vouchers(), [['Gratuity', 'Daniel Sakala', 22500]]);
  assert.equal(bdb.prepare('SELECT COUNT(*) AS n FROM payment_vouchers WHERE deleted_at IS NULL').get().n, 0, "HQ's expense, not the branch's");
  ok(await accounts('POST', url(g, 'tax'), { paid_from: 'Bank', force_overdraw: true }), 'tax');
  assert.equal((await accounts('POST', url(g, 'tax'), { force_overdraw: true })).status, 409, 'not twice');
  assert.deepEqual(vouchers()[1], ['PAYE', 'Zambia Revenue Authority', 1500]);
  const seen = ok(await branch('GET', '/hr/gratuity'), 'seen').requests[0];
  assert.deepEqual([seen.status, seen.amount, seen.tax, seen.net], ['Paid', 24000, 1500, 22500]);
  assert.equal((await branch('DELETE', `/hr/gratuity/${g.sync_id}`)).status, 409);
});

test('an Administrator can undo it: both payments go and it waits for approval again; a declined one can be asked again', async () => {
  assert.equal((await accounts('POST', url(g, 'undo'), {})).status, 403);
  ok(await hq('POST', url(g, 'undo'), {}), 'undo');
  assert.deepEqual(vouchers(), []);
  assert.equal((await approver('POST', url(g, 'decline'), {})).status, 400);
  ok(await approver('POST', url(g, 'decline'), { reason: 'Check the dates' }), 'decline');
  assert.equal((await mine(branch, daniel.sync_id)).parts[0].amount, 24000);
});

test('yearly: a finished year is due, the next builds up; changing to the end later never counts a month twice', async () => {
  const start = `${back(15)}-01`;
  const p = await person(branch, { name: 'Grace Mwale', basic_salary: 2000, contract_type: 'Fixed', contract_start: start, contract_end: lastDay(back(-8)), gratuity_when: 'Yearly' });
  for (let i = 1; i <= 15; i += 1) paid(bdb, p.sync_id, back(i), 2000);
  let parts = (await mine(branch, p.sync_id)).parts;
  assert.deepEqual(parts.map((x) => [x.state, x.amount]), [['due', 6000], ['building', 1500]]);
  assert.equal((await branch('POST', '/hr/gratuity', { staff_sync_id: p.sync_id, from: parts[1].from, amount: 1500 })).status, 409, 'not due yet');
  ok(await branch('POST', '/hr/gratuity', { staff_sync_id: p.sync_id, from: start, amount: 6000 }), 'year 1');
  ok(await branch('PUT', `/hr/staff/${p.sync_id}`, { gratuity_when: 'End' }), 'change');
  parts = (await mine(branch, p.sync_id)).parts;
  assert.deepEqual(parts.map((x) => [x.state, x.amount]), [['building', 1500]]);
  // Leaves early: what was built up since is due.
  ok(await branch('PUT', `/hr/staff/${p.sync_id}`, { status: 'Left', end_date: lastDay(back(1)) }), 'left');
  parts = (await mine(branch, p.sync_id)).parts;
  assert.deepEqual(parts.map((x) => [x.state, x.amount, x.to]), [['due', 1500, lastDay(back(1))]]);
});

test("Head Office's own staff: straight to Accounts, and whoever asked does not pay it", async () => {
  const p = await person(own, { name: 'Moses Tembo', basic_salary: 3000, contract_type: 'Fixed', contract_start: `${back(2)}-01`, contract_end: lastDay(back(1)), gratuity_percent: 30 });
  paid(app.db, p.sync_id, back(1), 3000); paid(app.db, p.sync_id, back(2), 3000);
  const r = ok(await own('POST', '/hr/gratuity', { staff_sync_id: p.sync_id, from: `${back(2)}-01`, amount: 1800 }), 'ask');
  assert.equal(r.status, 'ToPay');
  assert.equal((await own('POST', url(r, 'pay', 'hq'), { tax: 0, force_overdraw: true })).status, 403);
  assert.equal((await approver('GET', `/hq/payroll/${PERIOD}`)).body.gratuities.some((x) => x.branch_slug === 'hq'), false, 'only Accounts sees it');
  ok(await accounts('POST', url(r, 'pay', 'hq'), { tax: 0, paid_from: 'Cash', force_overdraw: true }), 'pay');
  assert.deepEqual(vouchers(), [['Gratuity', 'Moses Tembo', 1800]]);
});

// ── Found by testing on 2026-12-30 ──────────────────────────────────────────
test('real payrolls, sent, approved and paid, give the right gratuity; a paid one holds its months', async () => {
  bdb.prepare("UPDATE hr_staff SET status = 'Left', end_date = '2020-01-01' WHERE contract_type IS NULL OR contract_type <> 'Fixed'").run();
  bdb.prepare("UPDATE hr_staff SET deleted_at = datetime('now') WHERE contract_type = 'Fixed'").run();
  const p = await person(branch, { name: 'Real Pay', basic_salary: 4000, start_date: `${back(3)}-01`, contract_type: 'Fixed', contract_start: `${back(3)}-01`, contract_end: lastDay(back(1)) });
  ok(await branch('POST', '/hr/adjustments', { staff_sync_id: p.sync_id, period: back(2), kind: 'Allowance', amount: 900 }), 'allowance');
  ok(await branch('POST', '/hr/adjustments', { staff_sync_id: p.sync_id, period: back(2), kind: 'Absence', amount: 300, note: 'away' }), 'absence');
  for (const m of [back(3), back(2), back(1)]) {
    if (m === back(1)) ok(await branch('PUT', `/hr/staff/${p.sync_id}`, { basic_salary: 5000 }), 'raise');
    ok(await branch('POST', `/hr/payroll/${m}/submit`, {}), 'submit');
    const d = ok(await hq('GET', `/hq/payroll/lumumba/${m}`), 'detail');
    ok(await hq('POST', `/hq/payroll/lumumba/${m}/approve`, { submission: d.submission.sync_id, net: d.totals.net }), 'approve');
    ok(await hq('POST', `/hq/payroll/lumumba/${m}/pay`, { net: Math.round(d.lines.filter((l) => !l.paid).reduce((t, l) => t + Math.max(0, l.net), 0) * 100) / 100, force_overdraw: true }), 'pay');
  }
  const part = (await mine(branch, p.sync_id)).parts[0];
  assert.deepEqual([part.basic, part.amount, part.missing.length], [12700, 3175, 0], '4000 + (4000 − 300) + 5000, allowance left out');
  const r = ok(await branch('POST', '/hr/gratuity', { staff_sync_id: p.sync_id, from: part.from, amount: 3175 }), 'ask');
  ok(await hq('POST', url(r, 'approve'), {}), 'approve');
  const clicks = await Promise.all([1, 2, 3].map(() => accounts('POST', url(r, 'pay'), { tax: '175.50', force_overdraw: true })));
  assert.deepEqual(clicks.map((x) => x.status).sort(), [200, 409, 409], 'three clicks pay once');
  const undo = () => hq('POST', `/hq/payroll/lumumba/${back(2)}/undo`, { reason: 'mistake' });
  const no = await undo();
  assert.equal(no.status, 409); assert.match(no.body.error, /Undo that gratuity first/);
  ok(await hq('POST', url(r, 'undo'), {}), 'undo the gratuity');
  ok(await undo(), 'then the month');
  assert.equal((await hq('POST', url(r, 'approve'), {})).status, 409, 'the gratuity no longer matches its pay');
});

test('changing or renewing a contract never drops gratuity by accident', async () => {
  const p = await person(branch, { name: 'Renewal', basic_salary: 3000, contract_type: 'Fixed', contract_start: `${back(4)}-01`, contract_end: lastDay(back(3)), gratuity_basic_before: 6000, gratuity_before_to: back(3) });
  const renew = { contract_start: `${back(2)}-01`, contract_end: lastDay(back(-10)), gratuity_basic_before: 0, gratuity_before_to: '' };
  const put = (b) => branch('PUT', `/hr/staff/${p.sync_id}`, b);
  for (const b of [renew, { contract_type: '' }]) { const r = await put(b); assert.equal(r.status, 409); assert.deepEqual([r.body.code, r.body.amount], ['GRATUITY_LOST', 1500]); }
  ok(await put({ contract_end: lastDay(back(-3)) }), 'making it longer loses nothing');
  ok(await put({ contract_end: lastDay(back(3)) }), 'and back');
  const g2 = ok(await branch('POST', '/hr/gratuity', { staff_sync_id: p.sync_id, from: `${back(4)}-01`, amount: 1500 }), 'ask');
  assert.equal((await put({ ...renew, drop_gratuity: true })).status, 409, 'not while it is being decided');
  ok(await hq('POST', url(g2, 'approve'), {}), 'approve'); ok(await accounts('POST', url(g2, 'pay'), { tax: 0, force_overdraw: true }), 'pay');
  ok(await put(renew), 'renewed once it is paid');
  assert.equal((await mine(branch, p.sync_id)).parts[0].state, 'building');
  const w = await person(branch, { name: 'Typing Slip', basic_salary: 3000, contract_type: 'Fixed', contract_start: `${back(4)}-01`, contract_end: lastDay(back(3)), gratuity_basic_before: 60000, gratuity_before_to: back(3) });
  ok(await branch('PUT', `/hr/staff/${w.sync_id}`, { contract_type: '', drop_gratuity: true }), 'a mistake can still be corrected');
});

test('impossible or absurd contract dates are refused, so one slip cannot break the page', async () => {
  const bad = (contract_start, contract_end) => branch('POST', '/hr/staff', { name: 'Bad Dates', basic_salary: 1, contract_type: 'Fixed', gratuity_when: 'Yearly', contract_start, contract_end });
  for (const [a, b] of [['2026-01-01', '2026-02-30'], ['0001-01-01', '9999-12-31'], ['0202-01-01', '2026-12-31'], ['2026-01-01', '2062-12-31']]) assert.equal((await bad(a, b)).status, 400, `${a} to ${b}`);
  assert.equal((await branch('GET', '/hr/gratuity')).status, 200);
});

test('gratuity rows and contract details are shared between devices', () => {
  const fs = require('fs'), path = require('path');
  for (const f of ['routes/sync.js', 'services/syncService.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /'hr_gratuities'/);
  assert.equal(typeof gratuityFor, 'function');
});
