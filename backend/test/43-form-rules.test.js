// 2026-12-09 — form rules, kept by the server too:
//  • a supplier supplies fuel OR shop goods (no new "both"); phone 10 digits;
//    account number digits only; a real email;
//  • a user's sign-in name is a username or an email, used once; phone 10 digits;
//  • a tank's opening balance is not more than the tank holds;
//  • a fuel delivery names its supplier.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');

let app, staff, fuel;
const T = () => staff.tokens.owner;
const post = (p, body) => app.request('POST', p, { token: T(), body });
const put = (p, body) => app.request('PUT', p, { token: T(), body });

before(async () => { app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T()); });
after(async () => { await app.close(); });

test('suppliers: fuel or shop goods, 10-digit phone, digits-only account, real email', async () => {
  const both = await post('/api/suppliers', { name: 'Both Ways Ltd', supplies: 'both' });
  assert.equal(both.status, 400);
  assert.match(both.body.error, /Fuel or Shop goods/);
  assert.equal((await post('/api/suppliers', { name: 'Short Phone', supplies: 'fuel', phone: '0977' })).status, 400);
  assert.equal((await post('/api/suppliers', { name: 'Bad Account', supplies: 'shop', bank_account: '12-34A' })).status, 400);
  assert.equal((await post('/api/suppliers', { name: 'Bad Email', supplies: 'shop', email: 'accounts@' })).status, 400);
  const ok = await post('/api/suppliers', { name: 'Good Ltd', supplies: 'fuel', phone: '+260 977 123 456', bank_account: '0123 4567 89', email: 'a@good.co.zm' });
  assert.equal(ok.status, 201, ok.text);
  const row = app.db.prepare("SELECT phone, bank_account FROM suppliers WHERE name = 'Good Ltd'").get();
  assert.deepEqual([row.phone, row.bank_account], ['0977123456', '0123456789'], 'stored the plain way');
  // an older supplier saved as "both" with an old-style phone can still be edited for something else
  const id = app.db.prepare("INSERT INTO suppliers (name, supplies, phone, tenant_id, sync_id) VALUES ('Old Both', 'both', '+260 97 1', (SELECT tenant_id FROM users LIMIT 1), lower(hex(randomblob(16))))").run().lastInsertRowid;
  const edit = await put(`/api/suppliers/${id}`, { payment_terms: '30 days' });
  assert.equal(edit.status, 200, edit.text);
});

test('users: username or email, used once; phone 10 digits; password 6+', async () => {
  const base = { firstName: 'Mary', lastName: 'Phiri', password: 'Secret-1', role: 'Cashier' };
  assert.equal((await post('/api/users', { ...base, email: 'ma' })).status, 400);
  assert.equal((await post('/api/users', { ...base, email: 'mary phiri' })).status, 400);
  assert.equal((await post('/api/users', { ...base, email: 'mary@kelete' })).status, 400);
  assert.equal((await post('/api/users', { ...base, email: 'mary.phiri', phone: '12345' })).status, 400);
  assert.equal((await post('/api/users', { ...base, email: 'mary.phiri', password: '123' })).status, 400);
  const ok = await post('/api/users', { ...base, email: 'mary.phiri', phone: '0966123456' });
  assert.equal(ok.status, 201, ok.text);
  const dup = await post('/api/users', { ...base, email: 'MARY.PHIRI' });
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /already used/);
  assert.equal((await post('/api/users', { ...base, email: 'grace@kelete.co.zm' })).status, 201);
});

test('tanks: the opening balance is not more than the tank holds', async () => {
  const big = await post('/api/tanks', { code: 'T9', name: 'Tank 9', fuel_grade_id: fuel.petrol.id, capacity_litres: 20000, current_volume: 25000 });
  assert.equal(big.status, 400);
  assert.match(big.body.error, /more than the tank holds \(20,000 L\)/);
  const t = await post('/api/tanks', { code: 'T9', name: 'Tank 9', fuel_grade_id: fuel.petrol.id, capacity_litres: 20000, current_volume: 20000 });
  assert.equal(t.status, 201, t.text);
  const edit = await put(`/api/tanks/${t.body.id}`, { opening_litres: 20001 });
  assert.equal(edit.status, 400);
  const shrink = await put(`/api/tanks/${t.body.id}`, { capacity_litres: 0 });
  assert.equal(shrink.status, 400);
});

test('fuel deliveries name their supplier', async () => {
  const r = await post('/api/fuel-deliveries', { tank_id: fuel.t1.id, litres_delivered: 1000, cost_per_litre: 20 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /supplier/);
});
