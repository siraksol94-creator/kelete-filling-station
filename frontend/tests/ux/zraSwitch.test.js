// ZRA & Smart Invoicing is hidden everywhere (decision 2026-12-09).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHOW_ZRA } from '../../src/ux/zraSwitch';

test('the ZRA switch is off', () => {
  assert.equal(SHOW_ZRA, false);
});
