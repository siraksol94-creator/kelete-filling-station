// 2026-12-09 — fuel numbers are grouped as they are typed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanNumber, groupDigits, caretAfter, significantCount } from '../../src/ux/numberEntry';

test('typed text becomes a plain number string', () => {
  assert.equal(cleanNumber('1,000,000'), '1000000');
  assert.equal(cleanNumber('1 000 000.567'), '1000000.56');
  assert.equal(cleanNumber('12.5.3'), '12.53');
  assert.equal(cleanNumber('0007'), '7');
  assert.equal(cleanNumber('0.5'), '0.5');
  assert.equal(cleanNumber('26.80125', 4), '26.8012');
  assert.equal(cleanNumber('12.9', 0), '129');
  assert.equal(cleanNumber('abc'), '');
});

test('digits are grouped in threes, a trailing point is kept while typing', () => {
  assert.equal(groupDigits('1000000'), '1,000,000');
  assert.equal(groupDigits('1234567.5'), '1,234,567.5');
  assert.equal(groupDigits('999'), '999');
  assert.equal(groupDigits('12.'), '12.');
  assert.equal(groupDigits(''), '');
});

test('the caret stays after the same digit when commas appear', () => {
  // typed "1000|0" → "10,000": caret after the 4th digit = index 5
  assert.equal(caretAfter('10,000', significantCount('10000', 4)), 5);
  assert.equal(caretAfter('1,000,000', 7), 9);
  assert.equal(caretAfter('1,000', 0), 0);
});
