// 2026-12-09 — HQ Overview's group takings by kind of branch: a fuel
// station's whole takings (fuel + lubricants & other) and the shops'.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const businessTime = require('../config/businessTime');

let app, staff;
before(async () => {
  app = await startApp({ which: 'tenant' }); staff = await seedStaff(app);
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  registerTenant('lumumba', 'Lumumba Road', null);
  registerTenant('minimart', 'Mini Mart', null);
  const today = businessTime.businessDate();
  for (const [slug, type, orders] of [['lumumba', 'fuel', [['FUEL-1', 900], ['INV-1', 150]]], ['minimart', 'grocery', [['INV-2', 400]]]]) {
    const db = getTenantDb(slug);
    if (!db.prepare('SELECT id FROM business_settings LIMIT 1').get()) db.prepare('INSERT INTO business_settings (business_name) VALUES (?)').run(slug);
    db.prepare('UPDATE business_settings SET business_type = ?').run(type);
    for (const [num, amt] of orders) {
      db.prepare("INSERT INTO orders (order_number, customer_name, subtotal, total_amount, amount_received, sync_id, tenant_id, created_at, business_date) VALUES (?, 'Walk-in', ?, ?, ?, lower(hex(randomblob(16))), 't', datetime('now'), ?)").run(num, amt, amt, amt, today);
    }
  }
});
after(async () => { await app.close(); });

test('group takings: fuel stations (fuel + lubricants & other) and shops', async () => {
  const r = await app.request('GET', '/api/hq/overview', { token: staff.tokens.owner });
  assert.equal(r.status, 200, r.text);
  const g = r.body.rollup;
  assert.equal(g.takings_stations, 1050, 'fuel 900 + lubricants 150 at the station');
  assert.equal(g.takings_shops, 400);
  assert.equal(g.takings_total, 1450);
  assert.equal(g.takings_fuel, 900, 'the fuel-only figure is still there');
  const today = r.body.rollup.week.find((w) => w.date === businessTime.businessDate());
  assert.deepEqual([today.stations, today.shops], [1050, 400]);
});
