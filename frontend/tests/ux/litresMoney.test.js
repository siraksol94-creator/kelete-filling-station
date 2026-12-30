import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typeLitres, typeAmount, setPrice, setGrade } from '../../src/ux/litresMoney';

const at = (price) => ({ fuel_grade_id: '', price_per_litre: price, litres: '', amount: '', typed: 'litres', customer_name: 'Kept' });

test('money typed gives the litres, litres typed give the money', () => {
  assert.equal(typeAmount(at('27.35'), '500').litres, '18.28');
  assert.equal(typeLitres(at('27.35'), '10').amount, '273.50');
  assert.equal(typeAmount(at('27.35'), '500').customer_name, 'Kept');
});

test('what was typed stays when the price or grade changes; the other follows', () => {
  const money = typeAmount(at(''), '500');
  assert.equal(money.litres, '', 'no price yet');
  const graded = setGrade(money, '1', 25);
  assert.deepEqual([graded.amount, graded.litres, graded.price_per_litre], ['500', '20.00', '25']);
  const litres = setPrice(typeLitres(at('25'), '10'), '30');
  assert.deepEqual([litres.litres, litres.amount], ['10', '300.00']);
  assert.equal(typeAmount(graded, '').litres, '');
});
