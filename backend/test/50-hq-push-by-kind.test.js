// 2026-12-09 — HQ's catalogue reaches the branches as it is saved, and each
// kind of branch gets only its own: a "Fuel stations" category (and its items
// and main category) goes to fuel stations, a "Shops" one to shops. Before,
// nothing saved at keletezm.com / www.keletezm.com was pushed at all (only the
// start-up sweep did it), and the sweep put every item in every branch.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff, lum, mm;
const HQ = { 'X-Tenant': 'www.keletezm.com' };
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const hq = (m, p, body) => app.request(m, p, { token: staff.tokens.owner, body, headers: HQ });
const has = (db, table, name) => !!db.prepare(`SELECT 1 FROM ${table} WHERE name = ? AND deleted_at IS NULL`).get(name);

before(async () => {
  app = await startApp({ which: 'tenant' }); staff = await seedStaff(app);
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  registerTenant('lumumba', 'Lumumba Road', null);
  registerTenant('minimart', 'Mini Mart', null);
  lum = getTenantDb('lumumba'); mm = getTenantDb('minimart');
  for (const [db, type] of [[lum, 'fuel'], [mm, 'grocery']]) {
    if (!db.prepare('SELECT id FROM business_settings LIMIT 1').get()) db.prepare("INSERT INTO business_settings (business_name) VALUES ('b')").run();
    db.prepare('UPDATE business_settings SET business_type = ?').run(type);
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', ?)").run(`t-${type}`);
  }
});
after(async () => { await app.close(); });

test('www.keletezm.com is HQ: a category saved there reaches its kind of branch at once', async () => {
  const mainG = ok(await hq('POST', '/api/main-categories', { name: 'Groceries', color: '#000' }), 'main');
  ok(await hq('POST', '/api/categories', { name: 'Drinks', color: '#111', sold_at: 'shop', main_category_id: mainG.id }), 'shop cat');
  ok(await hq('POST', '/api/categories', { name: 'Lubricants', color: '#222', sold_at: 'fuel' }), 'fuel cat');
  assert.ok(has(mm, 'categories', 'Drinks'), 'shop category at the shop');
  assert.ok(!has(lum, 'categories', 'Drinks'), 'not at the fuel station');
  assert.ok(has(lum, 'categories', 'Lubricants'));
  assert.ok(!has(mm, 'categories', 'Lubricants'));
  assert.ok(has(mm, 'main_categories', 'Groceries'), 'the main category follows its category');
  assert.ok(!has(lum, 'main_categories', 'Groceries'));
});

test('items follow their category', async () => {
  const cats = ok(await hq('GET', '/api/categories'), 'cats');
  const list = Array.isArray(cats) ? cats : (cats.categories || []);
  const drinks = list.find((c) => c.name === 'Drinks');
  ok(await hq('POST', '/api/products', { code: 'DR9', name: 'Coca-Cola 2L', category_id: drinks.id, cost_price: 20, selling_price: 30 }), 'item');
  assert.ok(has(mm, 'products', 'Coca-Cola 2L'));
  assert.ok(!has(lum, 'products', 'Coca-Cola 2L'));
});

test('moved to the other kind: the old copy is kept up to date and its unused items hidden there', async () => {
  const cats = ok(await hq('GET', '/api/categories'), 'cats');
  const drinks = (Array.isArray(cats) ? cats : cats.categories).find((c) => c.name === 'Drinks');
  ok(await hq('PUT', `/api/categories/${drinks.id}`, { name: 'Drinks', color: '#111', sold_at: 'fuel' }), 'to fuel');
  assert.ok(has(lum, 'categories', 'Drinks'), 'now at the fuel station');
  assert.equal(mm.prepare("SELECT sold_at FROM categories WHERE name = 'Drinks'").get().sold_at, 'fuel', 'the shop copy is updated');
  assert.equal(mm.prepare("SELECT status FROM products WHERE name = 'Coca-Cola 2L'").get().status, 'Inactive', 'never stocked or sold at the shop: hidden there');
});

test('a change made while HQ views a branch stays in that branch', async () => {
  ok(await app.request('POST', '/api/categories', { token: staff.tokens.owner, body: { name: 'Local Only', color: '#333', sold_at: 'shop' }, headers: { ...HQ, 'X-Branch': 'minimart' } }), 'branch cat');
  assert.ok(has(mm, 'categories', 'Local Only'));
  assert.ok(!has(lum, 'categories', 'Local Only'));
  assert.ok(!app.db.prepare("SELECT 1 FROM categories WHERE name = 'Local Only'").get(), 'not in HQ\'s own books');
});
