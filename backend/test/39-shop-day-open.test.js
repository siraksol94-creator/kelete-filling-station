// A shop cashier's day stays open until their cash report is saved
// (decision 2026-12-09): new sales go into it, even after midnight.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const businessTime = require('../config/businessTime');

let app, staff, product;
const T = () => staff.tokens.owner;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const today = () => businessTime.businessDate();
const yesterday = () => { const d = new Date(today() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const sale = (amount) => app.request('POST', '/api/orders', { token: T(), body: {
  items: [{ product_id: product.id, product_name: product.name, quantity: 1, unit_price: amount, total_price: amount }],
  payment_method: 'Cash', customer_name: 'Walk-in', tax_rate: 0, tax_amount: 0, discount: 0,
  subtotal: amount, total_amount: amount, amount_received: amount, k_received: amount } });

before(async () => {
  app = await startApp(); staff = await seedStaff(app);
  if (!app.db.prepare('SELECT id FROM business_settings LIMIT 1').get()) app.db.prepare("INSERT INTO business_settings (business_name) VALUES ('Shop')").run();
  app.db.prepare("UPDATE business_settings SET business_type = 'grocery'").run();
  const cat = ok(await app.request('POST', '/api/categories', { token: T(), body: { name: 'Bakery', color: '#000', sold_at: 'shop' } }), 'cat');
  product = ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'BK1', name: 'Bread', unit: 'pcs', cost_price: 12, selling_price: 20, category_id: cat.id } }), 'product');
  product = product.product || product;
  app.db.prepare('UPDATE products SET current_stock = 100 WHERE id = ?').run(product.id);
  try { app.db.prepare('UPDATE products SET sales_stock = 100 WHERE id = ?').run(product.id); } catch (_) {}
});
after(async () => { await app.close(); });

test("yesterday not reported: today's sale joins yesterday's open day", async () => {
  const first = ok(await sale(20), 'sale 1');
  app.db.prepare('UPDATE orders SET business_date = ? WHERE id = ?').run(yesterday(), first.id);
  const second = ok(await sale(30), 'sale 2');
  assert.equal(app.db.prepare('SELECT business_date FROM orders WHERE id = ?').get(second.id).business_date, yesterday());
  const open = ok(await app.request('GET', '/api/cash-reports/open-days', { token: T() }), 'open');
  assert.equal(open.length, 1);
  assert.equal(open[0].date, yesterday());
  assert.equal(open[0].sales, 2);
  assert.equal(open[0].amount, 50);
  // The Cash Report for yesterday counts both, even when the screen also
  // sends yesterday's clock-time range (the second sale was rung up today).
  const y = yesterday();
  const d = (await app.request('GET', `/api/cash-reports/daily?date=${y}&cashier_id=${staff.users.owner.id}&from_utc=${y}%2000:00:00&to_utc=${y}%2023:59:59`, { token: T() })).body;
  assert.equal(d.total_revenue, 50);
  const t = (await app.request('GET', `/api/cash-reports/daily?date=${today()}&cashier_id=${staff.users.owner.id}`, { token: T() })).body;
  assert.equal(t.total_revenue, 0, 'not counted again today');
});

test("once yesterday's cash report is saved, the next sale is today's", async () => {
  app.db.prepare('INSERT INTO cash_reports (date, cashier_id) VALUES (?, ?)').run(yesterday(), staff.users.owner.id);
  const third = ok(await sale(40), 'sale 3');
  assert.equal(app.db.prepare('SELECT business_date FROM orders WHERE id = ?').get(third.id).business_date, today());
  const open = ok(await app.request('GET', '/api/cash-reports/open-days', { token: T() }), 'open');
  assert.deepEqual(open.map((d) => d.date), [today()]);
});
