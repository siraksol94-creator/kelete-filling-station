// Barcodes per unit at HQ (2026-12): HQ Products owns an item's units, so it
// owns their barcodes too. Same rules as Item Details (utils/unitBarcodes.js),
// checked against the HQ master list.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, tok;
before(async () => {
  app = await startApp({ which: 'tenant' });
  tok = (await seedStaff(app)).tokens.owner;
});
after(async () => { await app.close(); });

const post = (body) => app.request('POST', '/api/hq/products', { token: tok, body });
const put = (id, body) => app.request('PUT', `/api/hq/products/${id}`, { token: tok, body });
const units = (...rows) => JSON.stringify(rows);

test('HQ: units keep their barcodes, cleaned of spaces', async () => {
  const r = await post({
    code: 'RS0201', name: 'MAZOE ORANGE 2L', category_name: 'Drinks', unit: 'Bottle',
    units_json: units({ name: 'Bottle', conv: 1, factor: 1, is_base: true, barcode: '600 1234 000017' },
                      { name: 'Case', conv: 6, factor: 6, barcode: '6001234000024' }),
  });
  assert.equal(r.status, 201, r.text);
  const saved = JSON.parse(r.body.product.units_json);
  assert.equal(saved[0].barcode, '6001234000017');
  assert.equal(saved[1].barcode, '6001234000024');
});

test('HQ: a barcode another HQ item uses is refused', async () => {
  const r = await post({
    code: 'RS0202', name: 'MAZOE RASPBERRY 2L', category_name: 'Drinks', unit: 'Bottle',
    units_json: units({ name: 'Bottle', conv: 1, factor: 1, is_base: true, barcode: '6001234000024' }),
  });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'BARCODE_TAKEN');
  assert.match(r.body.error, /MAZOE ORANGE 2L.*\(Case\)/);
});

test('HQ: one barcode on two units of the same item is refused', async () => {
  const r = await post({
    code: 'RS0203', name: 'MAZOE CREAM SODA 2L', category_name: 'Drinks', unit: 'Bottle',
    units_json: units({ name: 'Bottle', conv: 1, is_base: true, barcode: '42' }, { name: 'Case', conv: 6, barcode: '42' }),
  });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, 'BARCODE_INVALID');
});

test('HQ: editing an item with its own barcodes does not clash with itself', async () => {
  const body = (await app.request('GET', '/api/hq/products', { token: tok })).body;
  const list = Array.isArray(body) ? body : body.products || [];
  const p = list.find(x => x.name === 'MAZOE ORANGE 2L');
  assert.ok(p, 'item listed');
  const r = await put(p.id, { code: p.code, name: p.name, category_name: 'Drinks', unit: 'Bottle', units_json: p.units_json });
  assert.equal(r.status, 200, r.text);
});

test('HQ: an item without barcodes saves exactly as before', async () => {
  const json = units({ name: 'pcs', conv: 1, factor: 1, is_base: true });
  const r = await post({ code: 'RS0204', name: 'MATCHES', category_name: 'Household', unit: 'pcs', units_json: json });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.product.units_json, json);
});
