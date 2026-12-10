// 2026-12-09 — New Fuel Delivery: cost per litre suggested from the tank's grade only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costSuggestions } from '../../src/ux/deliveryCost';

const deliveries = [
  { id: 1, fuel_grade_id: 1, supplier_id: 10, supplier_name: 'Puma', cost_per_litre: 26.5, delivery_date: '2026-12-01', delivery_number: 'FD-1' },
  { id: 2, fuel_grade_id: 1, supplier_id: 11, supplier_name: 'Engen', cost_per_litre: 26.9, delivery_date: '2026-12-05', delivery_number: 'FD-2' },
  { id: 3, fuel_grade_id: 2, supplier_id: 10, supplier_name: 'Puma', cost_per_litre: 25.4, delivery_date: '2026-12-07', delivery_number: 'FD-3' },
];
const grades = [{ id: 1, name: 'Petrol', cost_price: 26.7 }, { id: 2, name: 'Diesel 50', cost_price: 25.4 }];
const suppliers = [{ id: 10, name: 'Puma' }, { id: 11, name: 'Engen' }];

test('the supplier\'s last price for this grade first, then the last delivery, then the average', () => {
  const s = costSuggestions({ tank: { fuel_grade_id: 1 }, supplierId: 10, deliveries, grades, suppliers });
  assert.deepEqual(s.map((x) => [x.key, x.value]), [['supplier', 26.5], ['last', 26.9], ['average', 26.7]]);
});

test('never a price from another grade; repeats are shown once', () => {
  const s = costSuggestions({ tank: { fuel_grade_id: 2 }, supplierId: 11, deliveries, grades, suppliers });
  assert.deepEqual(s.map((x) => [x.key, x.value]), [['last', 25.4]]);
  assert.ok(s.every((x) => x.value !== 26.5 && x.value !== 26.9));
});

test('no tank, nothing suggested', () => {
  assert.deepEqual(costSuggestions({ tank: null, deliveries, grades }), []);
});
