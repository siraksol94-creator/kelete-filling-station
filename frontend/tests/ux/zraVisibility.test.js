// ZRA Smart Invoice is hidden unless switched on to show, or already in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zraShown } from '../../src/ux/zraVisibility';

test('ZRA always shows, whatever the old switch says (decision 2026-12-08)', () => {
  assert.equal(zraShown({}), true);
  assert.equal(zraShown(null), true);
  assert.equal(zraShown({ show_zra: 0, zra_enabled: 0 }), true);
});

test('shown when the switch is on', () => {
  assert.equal(zraShown({ show_zra: 1 }), true);
  assert.equal(zraShown({ show_zra: '1' }), true);
  assert.equal(zraShown({ show_zra: true }), true);
});

test('never hidden on a branch where ZRA is already switched on', () => {
  assert.equal(zraShown({ show_zra: 0, zra_enabled: 1 }), true);
});
