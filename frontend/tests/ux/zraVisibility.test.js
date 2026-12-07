// ZRA Smart Invoice is hidden unless switched on to show, or already in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zraShown, zraAdmin } from '../../src/ux/zraVisibility';

test('hidden by default (new installs, and settings from before the switch)', () => {
  assert.equal(zraShown({}), false);
  assert.equal(zraShown(null), false);
  assert.equal(zraShown({ show_zra: 0, zra_enabled: 0 }), false);
});

test('shown when the switch is on', () => {
  assert.equal(zraShown({ show_zra: 1 }), true);
  assert.equal(zraShown({ show_zra: '1' }), true);
  assert.equal(zraShown({ show_zra: true }), true);
});

test('never hidden on a branch where ZRA is already switched on', () => {
  assert.equal(zraShown({ show_zra: 0, zra_enabled: 1 }), true);
});

test('ZRA details are for the Administrator only', () => {
  assert.equal(zraAdmin({ role: 'Administrator' }), true);
  assert.equal(zraAdmin({ role: 'Cashier' }), false);
  assert.equal(zraAdmin({ role: 'Manager' }), false);
  assert.equal(zraAdmin(null), false);
});
