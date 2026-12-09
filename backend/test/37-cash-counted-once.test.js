// Cash is counted once (decision 2026-12-09): a POS sale made during a pump
// shift is the Fuel Cash Report's, a fuel credit ticket is fuel on account;
// the shop Cash Report counts the rest. A shop sells without a pump shift.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel, createCustomer } = require('./helpers/fixtures');
const businessTime = require('../config/businessTime');

let app, staff, fuel, product, shiftId;
const T = () => staff.tokens.owner;
const today = () => businessTime.businessDate();
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const sale = (token, amount) => app.request('POST', '/api/orders', { token, body: {
  items: [{ product_id: product.id, product_name: product.name, quantity: 1, unit_price: amount, total_price: amount }],
  payment_method: 'Cash', customer_name: 'Walk-in', tax_rate: 0, tax_amount: 0, discount: 0,
  subtotal: amount, total_amount: amount, amount_received: amount, k_received: amount } });
const setType = (t) => { app.db.prepare('UPDATE business_settings SET business_type = ?').run(t); };
const daily = async () => ok(await app.request('GET', `/api/cash-reports/daily?date=${today()}`, { token: T() }), 'daily');

before(async () => {
  app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T());
  if (!app.db.prepare('SELECT id FROM business_settings LIMIT 1').get()) app.db.prepare("INSERT INTO business_settings (business_name) VALUES ('Test')").run();
  const cat = ok(await app.request('POST', '/api/categories', { token: T(), body: { name: 'Drinks', color: '#000', sold_at: 'both' } }), 'cat');
  product = ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'DR1', name: 'Water', unit: 'pcs', cost_price: 5, selling_price: 10, category_id: cat.id } }), 'product');
  product = product.product || product;
  app.db.prepare('UPDATE products SET current_stock = 100 WHERE id = ?').run(product.id);
  try { app.db.prepare('UPDATE products SET sales_stock = 100 WHERE id = ?').run(product.id); } catch (_) {}
});
after(async () => { await app.close(); });

test('fuel station: a POS sale during a pump shift is counted in the Fuel Cash Report only', async () => {
  setType('fuel');
  const shift = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'shift');
  shiftId = shift.id;
  app.db.prepare(`UPDATE users SET permissions = '["POS","Sales"]' WHERE id = ?`).run(staff.users.att1.id);
  const att = (await app.request('POST', '/api/auth/login', { body: { email: 'att1', password: 'Test-Pass-123' } })).body.token;
  const r = await sale(att, 40);
  assert.ok(r.status < 300, r.text);
  const d = await daily();
  assert.equal(d.total_revenue, 0, 'not expected in the shop drawer');
  assert.equal(d.pump_shift_sales, 40);
  assert.equal(d.pump_shift_count, 1);
  const roll = ok(await app.request('GET', `/api/attendant-shifts/daily-rollup?date=${today()}`, { token: T() }), 'rollup');
  const s = (roll.shifts || roll).find((x) => x.id === shiftId);
  assert.equal(s.pos_gross, 40, 'still expected in the pump shift');
});

test('fuel credit tickets stay out of the shop Cash Report', async () => {
  const cust = await createCustomer(app, T(), 'Zambeef');
  ok(await app.request('POST', `/api/attendant-shifts/${shiftId}/credit-sales`, { token: T(), body: { payment_method: 'Credit', customer_id: (cust.customer || cust).id, customer_name: 'Zambeef', fuel_grade_id: fuel.petrol.id, litres: 10, price_per_litre: 25 } }), 'ticket');
  const d = await daily();
  assert.equal(d.credit_sales, 0);
  assert.equal(d.fuel_tickets, 250);
});

test('shop: a sale needs no pump shift and is counted in the shop Cash Report', async () => {
  setType('grocery');
  const r = await sale(T(), 25);
  assert.ok(r.status < 300, `shop sale: ${r.status} ${r.text}`);
  const d = await daily();
  assert.equal(d.total_revenue, 25);
  setType('fuel');
  const blocked = await sale(T(), 25);
  assert.equal(blocked.status, 400, 'a fuel station still needs a shift');
  assert.equal(blocked.body.code, 'NO_OPEN_SHIFT');
});
