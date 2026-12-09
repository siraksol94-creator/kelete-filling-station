// 2026-12-09 — Customers at Head Office: every branch's customers with what
// each owes that branch (same sum as the branch Customers screen).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff;
before(async () => {
  app = await startApp({ which: 'tenant' }); staff = await seedStaff(app);
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  registerTenant('lumumba', 'Lumumba Road', null);
  registerTenant('minimart', 'Mini Mart', null);
  const lum = getTenantDb('lumumba');
  const mm = getTenantDb('minimart');
  if (!mm.prepare('SELECT id FROM business_settings LIMIT 1').get()) mm.prepare("INSERT INTO business_settings (business_name) VALUES ('Kelete Mini Mart')").run();
  mm.prepare("UPDATE business_settings SET business_type = 'grocery', business_name = 'Kelete Mini Mart'").run();
  lum.prepare("INSERT INTO customers (name, type, credit_limit, payment_terms_days, credit_status, opening_balance, sync_id, tenant_id) VALUES ('Zambeef Transport', 'Credit', 1000, 30, 'Active', 0, 'c-zam', 't-lum')").run();
  // K1,500 on credit 40 days ago, K200 paid since: owes K1,300 — over the K1,000 limit and overdue on 30-day terms
  lum.prepare("INSERT INTO orders (order_number, customer_name, customer_sync_id, subtotal, total_amount, amount_received, status, sync_id, tenant_id, created_at, business_date) VALUES ('INV-1', 'Zambeef Transport', 'c-zam', 1500, 1500, 0, 'Completed', 'o-1', 't-lum', datetime('now','-40 days'), date('now','-40 days'))").run();
  lum.prepare("INSERT INTO customer_payments (customer_id, customer_sync_id, amount, payment_date, sync_id, tenant_id) VALUES (1, 'c-zam', 200, date('now'), 'p-1', 't-lum')").run();
  mm.prepare("INSERT INTO customers (name, type, credit_limit, payment_terms_days, credit_status, opening_balance, sync_id, tenant_id) VALUES ('St Mary''s School', 'Credit', 0, 30, 'Active', 250, 'c-stm', 't-mm')").run();
});
after(async () => { await app.close(); });

test('HQ lists every branch\'s customers with what they owe, overdue and over the limit', async () => {
  const r = await app.request('GET', '/api/hq/customers', { token: staff.tokens.owner });
  assert.equal(r.status, 200, r.text);
  const zam = r.body.customers.find((c) => c.name === 'Zambeef Transport');
  assert.equal(zam.branch_slug, 'lumumba');
  assert.equal(zam.outstanding, 1300);
  assert.equal(zam.over_limit, true);
  assert.equal(zam.overdue, true);
  const stm = r.body.customers.find((c) => c.name === "St Mary's School");
  assert.deepEqual([stm.branch_name, stm.branch_kind, stm.outstanding, stm.over_limit], ['Kelete Mini Mart', 'shop', 250, false]);
  assert.equal(r.body.totals.owed, 1550);
  assert.equal((await app.request('GET', '/api/hq/customers')).status, 401, 'needs a login');
});
