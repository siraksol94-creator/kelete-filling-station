// 2026-12-09 deep test on two weeks of demo data — what it found:
//  • till sales on a pump shift: the Fuel Cash Report counted them, the
//    server's saved expected cash / variance, the shift report and the day's
//    fuel receipt (Cash Book) did not;
//  • fuel credit tickets skipped the credit limit and On Hold rule the till has;
//  • a delivery of more litres than the whole tank holds was accepted;
//  • the Sales Report put a sale made into a cashier's still-open day on the
//    clock day, while the Profit and Cash Reports use the trading day;
//  • fuel items counted as low stock on the shop dashboard.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel, createCustomer, fuelSupplierId } = require('./helpers/fixtures');
const businessTime = require('../config/businessTime');

let app, staff, fuel, product, att;
const T = () => staff.tokens.owner;
const today = () => businessTime.businessDate();
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const sale = (token, amount, method = 'Cash') => app.request('POST', '/api/orders', { token, body: {
  items: [{ product_id: product.id, product_name: product.name, quantity: 1, unit_price: amount, total_price: amount }],
  payment_method: method, customer_name: 'Walk-in', tax_rate: 0, tax_amount: 0, discount: 0,
  subtotal: amount, total_amount: amount, amount_received: amount } });

before(async () => {
  app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T());
  if (!app.db.prepare('SELECT id FROM business_settings LIMIT 1').get()) app.db.prepare("INSERT INTO business_settings (business_name) VALUES ('Test')").run();
  app.db.prepare("UPDATE business_settings SET business_type = 'fuel'").run();
  const cat = ok(await app.request('POST', '/api/categories', { token: T(), body: { name: 'Lubricants', color: '#000', sold_at: 'fuel' } }), 'cat');
  product = ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'LUB1', name: 'Oil 1L', unit: 'pcs', cost_price: 90, selling_price: 150, category_id: cat.id } }), 'product');
  product = product.product || product;
  app.db.prepare('UPDATE products SET current_stock = 100 WHERE id = ?').run(product.id);
  app.db.prepare(`UPDATE users SET permissions = '["POS","Sales"]' WHERE id = ?`).run(staff.users.att1.id);
  att = (await app.request('POST', '/api/auth/login', { body: { email: 'att1', password: 'Test-Pass-123' } })).body.token;
});
after(async () => { await app.close(); });

test('a shift with till sales: close, cash entry, report and fuel receipt all count them', async () => {
  const sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open');
  ok(await sale(att, 300, 'Cash'), 'cash sale');
  ok(await sale(att, 150, 'Mobile Money'), 'momo sale');
  const detail = ok(await app.request('GET', `/api/attendant-shifts/${sh.id}`, { token: T() }), 'detail');
  const rd = detail.readings[0];
  // 100 L petrol @25 = 2,500 fuel; till 450 (300 cash + 150 mobile money)
  // the attendant hands in 2,500 + 300 = 2,800 cash, 0 typed mobile money
  const closed = ok(await app.request('POST', `/api/attendant-shifts/${sh.id}/close`, { token: T(), body: { readings: [{ id: rd.id, closing_reading: Number(rd.opening_reading) + 100 }], payment_cash: 2800 } }), 'close');
  assert.equal(closed.expected_cash, 2800, 'fuel 2,500 + till 450 − till mobile money 150');
  assert.equal(closed.variance, 0);
  const fin = ok(await app.request('POST', `/api/attendant-shifts/${sh.id}/finalize`, { token: T(), body: { payment_cash: 2790, payment_mobile: 0, payment_swipes: 0 } }), 'finalize');
  assert.equal(fin.expected_cash, 2800);
  assert.equal(fin.variance, -10);
  const list = ok(await app.request('GET', '/api/attendant-shifts', { token: T() }), 'list');
  assert.equal(list.find((s) => s.id === sh.id).gross_total, 2950, 'fuel 2,500 + till 450');
  const roll = ok(await app.request('GET', `/api/attendant-shifts/daily-rollup?date=${today()}`, { token: T() }), 'rollup');
  const r = (roll.shifts || roll).find((x) => x.id === sh.id);
  const screenExpected = Number(r.gross_from_nozzles) + r.pos_gross - (Number(r.payment_mobile) + r.pos_momo + Number(r.payment_swipes) + r.pos_bank + Number(r.credit_total) + r.pos_credit + Number(r.onecard_total));
  assert.equal(Number(screenExpected.toFixed(2)), fin.expected_cash, 'the Fuel Cash Report and the saved figure agree');
  // the day's fuel receipt: cash counted + the till's mobile money
  const receipt = app.db.prepare("SELECT cash_amount, momo_amount, amount FROM cash_receipts WHERE receipt_number = ? AND deleted_at IS NULL").get(`FUEL-${today()}`);
  assert.ok(receipt, 'fuel receipt written');
  assert.equal(receipt.cash_amount, 2790);
  assert.equal(receipt.momo_amount, 150, 'till mobile money reaches the Cash Book');
});

test('fuel credit tickets: On Hold and the credit limit apply, as on the till', async () => {
  const sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att2.id, nozzle_ids: [fuel.n2.id], shift_type: 'DAY' } }), 'open');
  const c = await createCustomer(app, T(), 'Mwila Haulage');
  const cust = c.customer || c;
  app.db.prepare('UPDATE customers SET credit_limit = 1000 WHERE id = ?').run(cust.id);
  const ticket = (litres) => app.request('POST', `/api/attendant-shifts/${sh.id}/credit-sales`, { token: T(), body: { payment_method: 'Credit', customer_id: cust.id, customer_name: cust.name, fuel_grade_id: fuel.diesel.id, litres, price_per_litre: 24 } });
  ok(await ticket(40), 'within the limit (960)');
  const over = await ticket(2);
  assert.equal(over.status, 400);
  assert.match(over.body.error, /credit limit of K1,000\.00/);
  app.db.prepare("UPDATE customers SET credit_limit = 0, credit_status = 'OnHold' WHERE id = ?").run(cust.id);
  const held = await ticket(1);
  assert.equal(held.status, 400);
  assert.match(held.body.error, /on hold/);
  app.db.prepare("UPDATE customers SET credit_status = 'Active' WHERE id = ?").run(cust.id);
  ok(await ticket(100), 'no limit (0) and active: allowed');
});

test('a delivery of more litres than the tank holds is refused', async () => {
  const r = await app.request('POST', '/api/fuel-deliveries', { token: T(), body: { supplier_id: fuelSupplierId(app.db), tank_id: fuel.t1.id, litres_delivered: 100000, cost_per_litre: 20 } });
  assert.equal(r.status >= 400, true, r.text);
  assert.match(r.body.error, /more than .* holds \(30,000 L\)/);
  ok(await app.request('POST', '/api/fuel-deliveries', { token: T(), body: { supplier_id: fuelSupplierId(app.db), tank_id: fuel.t1.id, litres_delivered: 5000, cost_per_litre: 20 } }), 'a normal delivery');
});

test('Sales Report: an order is found under its trading day', async () => {
  // a sale made today into yesterday's still-open day
  const y = new Date(Date.now() + 120 * 60000 - 86400000).toISOString().slice(0, 10);
  app.db.prepare("UPDATE business_settings SET business_type = 'grocery'").run();
  const o = ok(await sale(staff.tokens.owner, 75), 'sale');
  const id = (o.order || o).id;
  app.db.prepare('UPDATE orders SET business_date = ? WHERE id = ?').run(y, id);
  const list = ok(await app.request('GET', `/api/orders?from=${y}&to=${y}`, { token: T() }), 'list');
  const rows = Array.isArray(list) ? list : (list.orders || list.rows || []);
  assert.ok(rows.find((r) => r.id === id), 'in yesterday\'s list');
  const sum = ok(await app.request('GET', `/api/orders/product-summary?day_from=${y}&day_to=${y}&shop=1`, { token: T() }), 'summary');
  assert.equal(sum.find((r) => r.product_name === product.name)?.total_revenue, 75, 'By Item: yesterday');
  const sumToday = ok(await app.request('GET', `/api/orders/product-summary?day_from=${today()}&day_to=${today()}&shop=1`, { token: T() }), 'summary today');
  assert.equal(sumToday.find((r) => r.product_name === product.name && r.total_revenue === 75), undefined, 'not today');
  app.db.prepare("UPDATE business_settings SET business_type = 'fuel'").run();
});

test('fuel items are not low stock on the dashboard', async () => {
  const fc = app.db.prepare("SELECT id FROM categories WHERE LOWER(name) = 'fuel'").get()
    || { id: app.db.prepare("INSERT INTO categories (name, sync_id, tenant_id) VALUES ('Fuel', lower(hex(randomblob(16))), (SELECT tenant_id FROM products LIMIT 1))").run().lastInsertRowid };
  app.db.prepare("UPDATE products SET category_id = ?, current_stock = 0, min_stock = 5 WHERE code IN ('ULP','DSL','FUEL-ULP','FUEL-DSL')").run(fc.id);
  const n = app.db.prepare("INSERT INTO products (code, name, unit, current_stock, min_stock, category_id, sync_id, tenant_id) VALUES ('D95','Diesel 95','L',0,5,?,lower(hex(randomblob(16))),(SELECT tenant_id FROM products LIMIT 1))").run(fc.id);
  const d = ok(await app.request('GET', '/api/dashboard', { token: T() }), 'stats');
  const low = d.lowStock || d.low_stock || [];
  assert.equal(low.find((p) => p.name === 'Diesel 95'), undefined);
  app.db.prepare('DELETE FROM products WHERE id = ?').run(n.lastInsertRowid);
});

test('a fuel station does not count the shops\' items (placed there by HQ at 0) as low stock', async () => {
  app.db.prepare("UPDATE business_settings SET business_type = 'fuel'").run();
  const c = app.db.prepare("INSERT INTO categories (name, sold_at, sync_id, tenant_id) VALUES ('Groceries', 'shop', lower(hex(randomblob(16))), (SELECT tenant_id FROM products LIMIT 1))").run().lastInsertRowid;
  const p = app.db.prepare("INSERT INTO products (code, name, unit, current_stock, min_stock, category_id, sync_id, tenant_id) VALUES ('ST9','Mealie Meal 25kg','pcs',0,5,?,lower(hex(randomblob(16))),(SELECT tenant_id FROM products LIMIT 1))").run(c).lastInsertRowid;
  const d = ok(await app.request('GET', '/api/dashboard', { token: T() }), 'stats');
  assert.equal((d.lowStock || d.low_stock || []).find((x) => x.name === 'Mealie Meal 25kg'), undefined);
  app.db.prepare('DELETE FROM products WHERE id = ?').run(p);
});
