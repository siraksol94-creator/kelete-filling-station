// 2026-12-30 — one right per fuel page. The old single "Fuel" right still
// opens them all. And a 1Card ticket can be typed as money.
// Throwaway databases; invented names.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel, createUser, createCustomer, login, fuelSupplierId } = require('./helpers/fixtures');

let app, staff, fuel, shift, customer, supplier;
const tok = {};
const all = (p) => ['View', 'Add', 'Edit', 'Delete'].map((a) => `${p}:${a}`);
const as = (who, m, p, body) => app.request(m, p, { token: tok[who], body });
const ticket = (method, extra = {}) => ({ payment_method: method, customer_name: 'Night Owl', customer_id: method === 'Credit' ? customer.id : null, supplier_id: method === '1Card' ? supplier : null, fuel_grade_id: fuel.petrol.id, litres: 2, price_per_litre: 25, ...extra });
const add = (who, method, extra) => as(who, 'POST', `/api/attendant-shifts/${shift.id}/credit-sales`, ticket(method, extra));

before(async () => {
  app = await startApp(); staff = await seedStaff(app); tok.owner = staff.tokens.owner;
  fuel = await seedFuel(app, tok.owner); customer = await createCustomer(app, tok.owner); supplier = fuelSupplierId(app.db);
  const people = { shifts: ['FuelShifts'], credit: ['FuelCredit'], card: ['FuelCard'], cash: ['FuelCashReport'], tanks: ['FuelTanks'], till: ['POS'], none: [] };
  for (const [k, pages] of Object.entries(people)) { await createUser(app.db, { email: k, role: 'Staff', permissions: pages.flatMap(all) }); tok[k] = await login(app, k); }
  await createUser(app.db, { email: 'old', role: 'Staff', permissions: all('Fuel') }); tok.old = await login(app, 'old');
  await createUser(app.db, { email: 'flat', role: 'Staff', permissions: ['Fuel'] }); tok.flat = await login(app, 'flat');
  const r = await as('owner', 'POST', '/api/attendant-shifts/open', { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' });
  assert.ok(r.status < 300, r.text); shift = r.body;
});
after(async () => { await app.close(); });

test('each right opens its own page on the server and no other', async () => {
  const status = async (who, m, p) => (await as(who, m, p)).status;
  const dips = ['GET', '/api/tank-dips'], tickets = ['GET', '/api/attendant-shifts/all-tickets?method=1Card'], shifts = ['GET', '/api/attendant-shifts'];
  assert.equal(await status('tanks', ...dips), 200);
  assert.equal(await status('card', ...dips), 403);
  assert.equal(await status('card', ...tickets), 200);
  assert.equal(await status('tanks', ...tickets), 403);
  for (const who of ['shifts', 'credit', 'card']) assert.equal(await status(who, ...shifts), 200, who);
  for (const who of ['till', 'none']) assert.equal(await status(who, ...shifts), 403, who);
  assert.equal((await as('card', 'POST', '/api/attendant-shifts/open', {})).status, 403, '1Card alone cannot open a shift');
});

test('the 1Card right does not write or delete credit tickets, nor the other way round', async () => {
  assert.equal((await add('card', 'Credit')).status, 403);
  assert.equal((await add('credit', '1Card')).status, 403);
  assert.equal((await add('shifts', 'Credit')).status, 403);
  const c = await add('credit', 'Credit'), k = await add('card', '1Card');
  assert.equal(c.status, 201, c.text); assert.equal(k.status, 201, k.text);
  const del = (who, id) => as(who, 'DELETE', `/api/attendant-shifts/credit-sales/${id}`);
  assert.equal((await del('card', c.body.id)).status, 403);
  assert.equal((await del('credit', k.body.id)).status, 403);
  assert.ok((await del('credit', c.body.id)).status < 300);
  assert.ok((await del('card', k.body.id)).status < 300);
});

test('someone with the old single Fuel right loses nothing', async () => {
  for (const who of ['old', 'flat']) {
    for (const p of ['/api/tank-dips', '/api/attendant-shifts/all-tickets']) assert.equal((await as(who, 'GET', p)).status, 200, `${who} ${p}`);
    for (const m of ['Credit', '1Card']) assert.equal((await add(who, m)).status, 201, `${who} ${m}`);
  }
  assert.equal((await as('old', 'GET', '/api/attendant-shifts')).status, 200);
});

test('1Card by money: the money is kept exactly; figures that do not agree are refused', async () => {
  // K500 at K27.35 is 18.28 L, which alone would come to K499.96
  const r = await add('card', '1Card', { litres: 18.28, price_per_litre: 27.35, amount: 500 });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 500);
  assert.equal(app.db.prepare('SELECT amount FROM ap_payments WHERE id = ?').get(r.body.linked_ap_payment_id).amount, 500);
  for (const amount of [600, 0, -5]) assert.equal((await add('card', '1Card', { litres: 18.28, price_per_litre: 27.35, amount })).status, 400, String(amount));
});
