// What a scan means at the till (barcodes per unit, 2026-12): weighed-item
// barcode first, then a unit's own barcode, then the item code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchScan, barcodeText, unitForSearch } from '../../src/ux/scanMatch';

const coke = {
  id: 1, code: 'RS0101', name: 'COCA-COLA 500ML', unit: 'Bottle', selling_price: 10,
  units_json: JSON.stringify([
    { name: 'Bottle', conv: 1, price: 10, is_base: true, barcode: '5449000000996' },
    { name: 'Case', conv: 24, price: 220, is_base: false, barcode: '5449000131805' },
  ]),
};
const bread = { id: 2, code: 'RS0102', name: 'BREAD LOAF', unit: 'pcs', selling_price: 16,
  units_json: JSON.stringify([{ name: 'pcs', conv: 1, price: 16, is_base: true }]) };
// Weighed item: code at positions 1-6, weight in grams-style digits at 7-11.
const beef = { id: 3, code: '000006', name: 'BEEF MINCE', unit: 'kg', selling_price: 120,
  ub_number_start: 1, ub_number_length: 6, ub_quantity_start: 7, ub_quantity_length: 5, ub_decimal_start: 2,
  units_json: JSON.stringify([{ name: 'kg', conv: 1, price: 120, is_base: true }]) };
const legacy = { id: 4, code: 'RS0050', name: 'OLD ITEM', unit: 'pcs', selling_price: 5 }; // no units_json
const products = [coke, bread, beef, legacy];

test('the case barcode sells 1 case; the bottle barcode sells 1 bottle', () => {
  assert.deepEqual(matchScan(products, '5449000131805'), { product: coke, unit: 'Case', qty: 1, weight: null });
  assert.deepEqual(matchScan(products, '5449000000996'), { product: coke, unit: 'Bottle', qty: 1, weight: null });
});

test('scanner noise: surrounding spaces and letter case do not matter', () => {
  assert.equal(matchScan(products, '  5449000131805 ').unit, 'Case');
  assert.equal(matchScan(products, 'rs0102').product, bread);
});

test('the item code still works, in the item\'s usual unit', () => {
  assert.deepEqual(matchScan(products, 'RS0102'), { product: bread, unit: null, qty: 1, weight: null });
  assert.deepEqual(matchScan(products, 'RS0050'), { product: legacy, unit: null, qty: 1, weight: null });
});

test('weighed-item barcodes are read first, as before', () => {
  const hit = matchScan(products, '2000006009982');
  assert.equal(hit.product, beef);
  assert.equal(hit.unit, null);
  assert.equal(hit.weight, 0.998);
  assert.equal(hit.qty, 0.998);
});

test('nothing found, or nothing scanned', () => {
  assert.equal(matchScan(products, '0000000000000'), null);
  assert.equal(matchScan(products, '   '), null);
  assert.equal(matchScan(null, '5449000131805'), null);
});

test('tapping an item while the search box holds its bottle barcode sells a bottle, not the case', () => {
  assert.equal(unitForSearch(coke, '5449000000996'), 'Bottle');
  assert.equal(unitForSearch(coke, ' 5449000131805 '), 'Case');
  // Not a barcode (a name search, or another item's barcode): the usual unit.
  assert.equal(unitForSearch(coke, 'coca'), null);
  assert.equal(unitForSearch(coke, ''), null);
  assert.equal(unitForSearch(bread, '5449000000996'), null);
  assert.equal(unitForSearch(legacy, 'RS0050'), null);
});

test('the search box finds an item by any of its unit barcodes', () => {
  assert.equal(barcodeText(coke), '5449000000996 5449000131805');
  assert.equal(barcodeText(bread), '');
  assert.equal(barcodeText(legacy), '');
});
