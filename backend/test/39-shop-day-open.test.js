// A shop cashier is blocked from selling on a new day while an earlier
// day's Cash Report is unsaved (decision 2026-12-12 — replaces the earlier
// "absorb into open day" rule from 2026-12-09, which silently back-dated
// today's sales onto yesterday and left operators wondering why Sales
// Report → Today was empty).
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

test("yesterday not reported: today's sale is refused with code CASH_REPORT_DUE", async () => {
  const first = ok(await sale(20), 'sale 1');
  app.db.prepare('UPDATE orders SET business_date = ? WHERE id = ?').run(yesterday(), first.id);
  const blocked = await sale(30);
  assert.equal(blocked.status, 400, blocked.text);
  assert.equal(blocked.body.code, 'CASH_REPORT_DUE');
  assert.equal(blocked.body.due.date, yesterday());
  assert.equal(blocked.body.due.count, 1);
  assert.equal(blocked.body.due.total, 20);
  // The refused sale leaves no order behind.
  const count = app.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE created_by = ?").get(staff.users.owner.id).n;
  assert.equal(count, 1, 'only the first sale is on the books');
});

test("once yesterday's cash report is saved, today's sale goes through under today", async () => {
  app.db.prepare('INSERT INTO cash_reports (date, cashier_id) VALUES (?, ?)').run(yesterday(), staff.users.owner.id);
  const next = ok(await sale(40), 'sale after save');
  assert.equal(app.db.prepare('SELECT business_date FROM orders WHERE id = ?').get(next.id).business_date, today());
  const open = ok(await app.request('GET', '/api/cash-reports/open-days', { token: T() }), 'open');
  assert.deepEqual(open.map((d) => d.date), [today()]);
});
