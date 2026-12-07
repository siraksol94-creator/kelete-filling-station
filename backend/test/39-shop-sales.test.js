// Shop tills (decision 2026-12-07): a shop has no pumps, so it cannot open an
// attendant shift, and the shift rule made every shop sale fail. Shops sell
// without a shift; instead a cashier must save the cash report for the last
// earlier day they sold on before selling again. services/shopTill.js.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');

let app, staff, product;
const TODAY = businessDate();
const dayBefore = (n) => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const YESTERDAY = dayBefore(1);

before(async () => {
  app = await startApp();
  staff = await seedStaff(app);
  const own = staff.tokens.owner;
  const cat = (await app.request('POST', '/api/categories', { token: own, body: { name: 'Drinks', color: '#0e7490', sold_at: 'both' } })).body;
  const p = await app.request('POST', '/api/products', { token: own, body: {
    code: 'RS0301', name: 'COLA 500ML', category_id: cat.id, cost_price: 8, current_stock: 500,
    units: [{ name: 'Bottle', conv: 1, price: 10, is_base: true }],
  } });
  product = p.body.id ? p.body : p.body.product;
  await app.request('POST', '/api/products/bulk-siv-store-to-sales', { token: own, body: { password: '108120' } });
});
after(async () => { await app.close(); });

const sell = (who = 'cashier') => app.request('POST', '/api/orders', { token: staff.tokens[who], body: {
  customer_name: 'Walk-in', subtotal: 10, tax_amount: 0, total_amount: 10, discount: 0,
  amount_received: 10, cash_received: 10, momo_received: 0, bank_received: 0, change_amount: 0,
  payment_method: 'Cash', currency: 'K', k_received: 10,
  items: [{ product_id: product.id, product_name: 'COLA 500ML', unit_price: 10, quantity: 1, discount: 0, total_price: 10, unit: 'Bottle' }],
} });
const setType = (t) => app.request('PUT', '/api/settings/business', { token: staff.tokens.owner, body: { business_name: 'Test', business_type: t } });
const cashierId = () => staff.users.cashier.id;
const moveSalesTo = (date) => app.db.prepare('UPDATE orders SET business_date = ? WHERE created_by = ? AND business_date = ?').run(date, cashierId(), TODAY);
const missing = async () => (await app.request('GET', '/api/cash-reports/missing', { token: staff.tokens.owner })).body;
const saveReport = (date, cashier_id) => app.request('POST', '/api/cash-reports', { token: staff.tokens.owner, body: {
  date, cashier_id, initial_change: 0, expenses: 0, pending: 0, total: 10, after_change: 10, expected: 10, difference: 0, status: 'Balanced', k_received: 10,
} });

test('a fuel station still needs an open attendant shift (unchanged)', async () => {
  await setType('fuel');
  const r = await sell();
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, 'NO_OPEN_SHIFT');
  assert.deepEqual(await missing(), { shop: false, missing: [] });
});

test('a shop sells without any shift', async () => {
  await setType('grocery');
  const r = await sell();
  assert.equal(r.status, 201, r.text);
  const row = app.db.prepare('SELECT shift_id, business_date FROM orders WHERE id = ?').get(r.body.id || r.body.order?.id);
  assert.equal(row.shift_id, null);
  // Same day, more sales: nothing owed yet.
  assert.equal((await sell()).status, 201);
});

test('next day: no sale until the cash report for the last sales day is saved', async () => {
  moveSalesTo(YESTERDAY);
  const r = await sell();
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, 'CASH_REPORT_DUE');
  assert.equal(r.body.date, YESTERDAY);
  assert.match(r.body.error, new RegExp(`${YESTERDAY} first \\(2 sales, K20\\.00\\)`));
  // Another cashier is not blocked by this one's report.
  assert.equal((await sell('owner')).status, 201);
});

test('managers see who still owes a cash report, and for which day', async () => {
  const m = await missing();
  assert.equal(m.shop, true);
  const row = m.missing.find((x) => x.cashier_id === cashierId());
  assert.ok(row, JSON.stringify(m));
  assert.equal(row.date, YESTERDAY);
  assert.equal(row.count, 2);
  assert.equal(row.total, 20);
  // Today's sales are never "missing" — the day is not over.
  assert.equal(m.missing.some((x) => x.date === TODAY), false);
});

test('saving the cashier\'s own report for that day unblocks the till', async () => {
  const s = await saveReport(YESTERDAY, cashierId());
  assert.ok(s.status === 200 || s.status === 201, s.text);
  assert.equal((await sell()).status, 201);
  assert.equal((await missing()).missing.some((x) => x.cashier_id === cashierId()), false);
});

test('an "All cashiers" report for the day also counts', async () => {
  moveSalesTo(dayBefore(2)); // today's sale from the last test becomes an older day…
  app.db.prepare('UPDATE orders SET business_date = ? WHERE created_by = ? AND business_date = ?').run(dayBefore(2), cashierId(), YESTERDAY);
  // …so now the last sales day is dayBefore(2), with no report of its own.
  // (Yesterday's saved report is for an emptier day now; it does not matter.)
  const blocked = await sell();
  assert.equal(blocked.body.code, 'CASH_REPORT_DUE');
  assert.equal(blocked.body.date, dayBefore(2));
  const s = await saveReport(dayBefore(2), 0);
  assert.ok(s.status === 200 || s.status === 201, s.text);
  assert.equal((await sell()).status, 201);
});

test('only the last earlier sales day counts: old unreported history never locks a till', async () => {
  // A month-old day with sales and no report, but the last day is reported.
  const old = dayBefore(30);
  app.db.prepare("UPDATE orders SET business_date = ? WHERE id = (SELECT MIN(id) FROM orders WHERE created_by = ?)").run(old, cashierId());
  assert.equal((await sell()).status, 201);
});

test('reversed and deleted sales do not count as sales', async () => {
  // Move everything of this cashier to a fresh day, then reverse/delete it all.
  const d = dayBefore(3);
  app.db.prepare('UPDATE orders SET business_date = ? WHERE created_by = ?').run(d, cashierId());
  app.db.prepare("UPDATE orders SET status = 'Reversed' WHERE created_by = ? AND id % 2 = 0").run(cashierId());
  app.db.prepare("UPDATE orders SET deleted_at = datetime('now') WHERE created_by = ? AND id % 2 = 1").run(cashierId());
  // dayBefore(3) has no live sales; the last LIVE sales day is none at all.
  assert.equal((await sell()).status, 201);
});

test('the till\'s item list says where each item\'s category is sold', async () => {
  const r = await app.request('GET', '/api/inventory', { token: staff.tokens.cashier });
  assert.equal(r.status, 200, r.text);
  const cola = r.body.find((p) => p.code === 'RS0301');
  assert.equal(cola.category_sold_at, 'both');
});
