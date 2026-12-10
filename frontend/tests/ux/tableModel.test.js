// Uniform tables: which columns are numbers (right aligned everywhere).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNumericText, numericColumns } from '../../src/ux/tableModel';

test('numbers and money count; codes, dates, phones and words do not', () => {
  for (const s of ['K2,500.00', '−K500.00', '-12', '20.0%', '1,234 L', '$10.50', '0.21', 'K0', '7']) assert.equal(isNumericText(s), true, s);
  for (const s of ['RS9001', '2026-12-04', 'Nov 27, 2026', '+260 97 0000000', '1000000002 · 14 days', 'Case', '0 · 1', '0.21 Case', '—', '', 'Paid']) {
    assert.equal(isNumericText(s), false, s);
  }
});

test('a column is numeric when every filled cell is a number; blanks and second lines are ignored', () => {
  const rows = [
    ['Lusaka Petroleum', '—', 'K127,500.00\nwe owe', '27 Nov 2026', 'K10.00'],
    ['Copperbelt Fuels', '+260 97 1', 'K116,000.00\nwe owe', '7 Dec 2026', 'mixed'],
    ['General Supplies', '—', 'K0.00\nsettled', '—', 'K5.00'],
  ];
  assert.deepEqual(numericColumns(rows), [2]);
});

test('the first column is never numbers; an all-blank column is not numbers', () => {
  assert.deepEqual(numericColumns([['1', '—', 'K1.00'], ['2', '—', 'K2.00']]), [2]);
  assert.deepEqual(numericColumns([]), []);
});
