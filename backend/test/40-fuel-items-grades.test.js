// Fuel grades come from Item Details (decision 2026-12-09): an item in
// category Fuel is a grade; a grade has its item; tickets use that item.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff, fuelCat;
const T = () => staff.tokens.owner;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };

before(async () => {
  app = await startApp(); staff = await seedStaff(app);
  fuelCat = ok(await app.request('POST', '/api/categories', { token: T(), body: { name: 'Fuel', color: '#0e7490', sold_at: 'fuel', is_fuel: 1 } }), 'cat');
});
after(async () => { await app.close(); });

test('saving "Diesel 95" in category Fuel creates the grade DSL95', async () => {
  const item = ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'DSL95', name: 'Diesel 95', unit: 'L', cost_price: 20, selling_price: 27.5, category_id: fuelCat.id } }), 'item');
  assert.equal(item.fuel_grade.code, 'DSL95');
  const g = app.db.prepare("SELECT * FROM fuel_grades WHERE code = 'DSL95'").get();
  assert.equal(g.name, 'Diesel 95');
  assert.equal(g.selling_price, 27.5);
  // A price change in Item Details reaches the grade.
  ok(await app.request('PUT', `/api/products/${(item.product || item).id}`, { token: T(), body: { code: 'DSL95', name: 'Diesel 95', unit: 'L', cost_price: 20, selling_price: 28, current_stock: 0, min_stock: 0, status: 'Active', category_id: fuelCat.id } }), 'edit');
  assert.equal(app.db.prepare("SELECT selling_price FROM fuel_grades WHERE code = 'DSL95'").get().selling_price, 28);
});

test('a grade added on Fuel Grades gets its item, and a price change follows', async () => {
  const g = ok(await app.request('POST', '/api/fuel-grades', { token: T(), body: { code: 'dsl50', name: 'Diesel 50', selling_price: 26 } }), 'grade');
  const item = app.db.prepare("SELECT p.*, c.name AS cat FROM products p JOIN categories c ON c.id = p.category_id WHERE p.code = 'DSL50'").get();
  assert.equal(item.cat, 'Fuel');
  assert.equal(item.selling_price, 26);
  ok(await app.request('PUT', `/api/fuel-grades/${g.id}`, { token: T(), body: { selling_price: 26.5 } }), 'reprice');
  assert.equal(app.db.prepare("SELECT selling_price FROM products WHERE code = 'DSL50'").get().selling_price, 26.5);
});

test('items not in category Fuel never become grades', async () => {
  const cat = ok(await app.request('POST', '/api/categories', { token: T(), body: { name: 'Lubricants', color: '#000', sold_at: 'fuel' } }), 'cat');
  ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'LUB1', name: 'Engine Oil', unit: 'pcs', cost_price: 90, selling_price: 150, category_id: cat.id } }), 'oil');
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM fuel_grades WHERE code = 'LUB1'").get().n, 0);
});

test('an item named like an existing grade updates that grade instead of adding a second one', async () => {
  ok(await app.request('POST', '/api/fuel-grades', { token: T(), body: { code: 'ULP', name: 'Petrol', selling_price: 25 } }), 'grade');
  app.db.prepare("DELETE FROM products WHERE code = 'ULP'").run();   // an older book: grade with no item
  ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'PETROL', name: 'Petrol', unit: 'L', cost_price: 20, selling_price: 25.75, category_id: fuelCat.id } }), 'item');
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM fuel_grades WHERE LOWER(name) = 'petrol'").get().n, 1);
  assert.equal(app.db.prepare("SELECT selling_price FROM fuel_grades WHERE code = 'ULP'").get().selling_price, 25.75);
});
