// Barcodes per unit (2026-12): each unit of an item (bottle, case of 24) may
// carry its own barcode inside units_json. Saved by Item Details; one barcode
// can only belong to one item and unit. See utils/unitBarcodes.js.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const { cleanBarcode, checkOwnBarcodes, findBarcodeClash, unitBarcodes } = require('../utils/unitBarcodes');

let app, tok, drinks;
before(async () => {
  app = await startApp();
  tok = (await seedStaff(app)).tokens.owner;
  drinks = (await post('/api/categories', { name: 'Drinks', color: '#0e7490', sold_at: 'shop' })).body;
});
after(async () => { await app.close(); });

function post(url, body) { return app.request('POST', url, { token: tok, body }); }
function put(url, body) { return app.request('PUT', url, { token: tok, body }); }
const unitsOf = (id) => JSON.parse(app.db.prepare('SELECT units_json FROM products WHERE id = ?').get(id).units_json);
const idOf = (r) => r.body.id || (r.body.product && r.body.product.id);

const coke = (code, extra = {}) => ({
  code, name: 'COCA-COLA 500ML ' + code, category_id: drinks.id, cost_price: 8,
  units: [
    { name: 'Bottle', conv: 1, price: 10, is_base: true, barcode: ' 5449 0000 00996 ' },
    { name: 'Case', conv: 24, price: 220, is_base: false, barcode: '5449000131805' },
  ],
  ...extra,
});

// ── the helper on its own ─────────────────────────────────────────────────
test('helper: spaces are removed, blanks mean no barcode', () => {
  assert.equal(cleanBarcode(' 5449 0000 00996 '), '5449000000996');
  assert.equal(cleanBarcode('   '), null);
  assert.equal(cleanBarcode(null), null);
  const units = [{ name: 'Bottle', barcode: '' }, { name: 'Case', barcode: ' 12 34 ' }];
  assert.equal(checkOwnBarcodes(units), null);
  assert.equal('barcode' in units[0], false);
  assert.equal(units[1].barcode, '1234');
});

test('helper: the same barcode on two units of one item is refused', () => {
  const err = checkOwnBarcodes([{ name: 'Bottle', barcode: 'ABC1' }, { name: 'Case', barcode: 'abc1' }]);
  assert.match(err, /on both "Bottle" and "Case"/);
});

test('helper: too long or unscannable barcodes are refused', () => {
  assert.match(checkOwnBarcodes([{ name: 'x', barcode: '9'.repeat(65) }]), /too long/);
  assert.match(checkOwnBarcodes([{ name: 'x', barcode: 'é123' }]), /characters a scanner cannot produce/);
});

test('helper: a clash with another item\'s unit barcode or item code is found; the item itself is skipped', () => {
  const rows = [
    { sync_id: 'a', name: 'Fanta', code: 'RS0001', units_json: JSON.stringify([{ name: 'Can', barcode: '111' }]) },
    { sync_id: 'b', name: 'Sprite', code: 'RS0002', units_json: '[]' },
  ];
  assert.deepEqual(findBarcodeClash(rows, [{ name: 'Bottle', barcode: '111' }]), { barcode: '111', name: 'Fanta', unit: 'Can' });
  assert.deepEqual(findBarcodeClash(rows, [{ name: 'Bottle', barcode: 'rs0002' }]), { barcode: 'rs0002', name: 'Sprite', unit: null });
  assert.equal(findBarcodeClash(rows, [{ name: 'Can', barcode: '111' }], { excludeSyncId: 'a' }), null);
  assert.equal(findBarcodeClash(rows, [{ name: 'Can' }]), null);
  assert.deepEqual(unitBarcodes('not json'), []);
});

// ── through the Item Details routes ───────────────────────────────────────
test('create: each unit keeps its own barcode (spaces removed)', async () => {
  const r = await post('/api/products', coke('RS0101'));
  assert.ok(r.status === 200 || r.status === 201, r.text);
  const units = unitsOf(idOf(r));
  assert.equal(units.find(u => u.name === 'Bottle').barcode, '5449000000996');
  assert.equal(units.find(u => u.name === 'Case').barcode, '5449000131805');
  assert.equal(units.find(u => u.name === 'Case').conv, 24);
});

test('create: an item without barcodes saves as before (no barcode key)', async () => {
  const r = await post('/api/products', {
    code: 'RS0102', name: 'BREAD LOAF', category_id: drinks.id, cost_price: 12,
    units: [{ name: 'pcs', conv: 1, price: 16, is_base: true, barcode: '' }],
  });
  assert.ok(r.status === 200 || r.status === 201, r.text);
  assert.deepEqual(Object.keys(unitsOf(idOf(r))[0]).sort(), ['conv', 'is_base', 'name', 'price']);
});

test('create: a barcode another item already uses is refused, naming that item and unit', async () => {
  const r = await post('/api/products', {
    code: 'RS0103', name: 'PEPSI 500ML', category_id: drinks.id, cost_price: 7,
    units: [{ name: 'Bottle', conv: 1, price: 9, is_base: true, barcode: '5449000131805' }],
  });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'BARCODE_TAKEN');
  assert.match(r.body.error, /COCA-COLA 500ML RS0101.*\(Case\)/);
});

test('create: another item\'s code cannot be used as a barcode', async () => {
  const r = await post('/api/products', {
    code: 'RS0104', name: 'WATER 1L', category_id: drinks.id, cost_price: 4,
    units: [{ name: 'Bottle', conv: 1, price: 6, is_base: true, barcode: 'RS0102' }],
  });
  assert.equal(r.status, 409, r.text);
  assert.match(r.body.error, /item code of "BREAD LOAF"/);
});

test('create: the same barcode on two units of one item is refused', async () => {
  const r = await post('/api/products', coke('RS0105', {
    units: [
      { name: 'Bottle', conv: 1, price: 10, is_base: true, barcode: '777' },
      { name: 'Case', conv: 24, price: 220, is_base: false, barcode: '777' },
    ],
  }));
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, 'BARCODE_INVALID');
});

test('edit: an item can keep its own barcodes, change them, and remove one', async () => {
  const id = app.db.prepare("SELECT id FROM products WHERE code = 'RS0101'").get().id;
  const base = { code: 'RS0101', name: 'COCA-COLA 500ML RS0101', category_id: drinks.id, cost_price: 8, current_stock: 0, min_stock: 0, status: 'Active' };
  const same = await put(`/api/products/${id}`, { ...base, units: unitsOf(id) });
  assert.equal(same.status, 200, 'saving unchanged barcodes must not clash with itself: ' + same.text);

  const changed = await put(`/api/products/${id}`, { ...base, units: [
    { name: 'Bottle', conv: 1, price: 10, is_base: true, barcode: '' },
    { name: 'Case', conv: 24, price: 220, is_base: false, barcode: '5449000131806' },
  ] });
  assert.equal(changed.status, 200, changed.text);
  const units = unitsOf(id);
  assert.equal(units.find(u => u.name === 'Bottle').barcode, undefined);
  assert.equal(units.find(u => u.name === 'Case').barcode, '5449000131806');
});

test('edit: a freed barcode can be given to another item', async () => {
  const r = await post('/api/products', {
    code: 'RS0106', name: 'COKE ZERO 500ML', category_id: drinks.id, cost_price: 8,
    units: [{ name: 'Bottle', conv: 1, price: 10, is_base: true, barcode: '5449000000996' }],
  });
  assert.ok(r.status === 200 || r.status === 201, r.text);
});

test('a deleted item\'s barcode is free again', async () => {
  const id = app.db.prepare("SELECT id FROM products WHERE code = 'RS0106'").get().id;
  app.db.prepare("UPDATE products SET deleted_at = datetime('now') WHERE id = ?").run(id);
  const r = await post('/api/products', {
    code: 'RS0107', name: 'COKE LIGHT 500ML', category_id: drinks.id, cost_price: 8,
    units: [{ name: 'Bottle', conv: 1, price: 10, is_base: true, barcode: '5449000000996' }],
  });
  assert.ok(r.status === 200 || r.status === 201, r.text);
});

test('the till inventory carries the barcodes (units_json) to the POS', async () => {
  // The POS loads its catalogue from /api/inventory (services/api.js getInventory).
  const r = await app.request('GET', '/api/inventory', { token: tok });
  assert.equal(r.status, 200, r.text);
  const list = Array.isArray(r.body) ? r.body : r.body.products || r.body.items || [];
  const row = list.find(p => p.code === 'RS0101');
  assert.ok(row && row.units_json, 'units_json is sent to the till');
  assert.equal(JSON.parse(row.units_json).find(u => u.name === 'Case').barcode, '5449000131806');
});
