// The weather forecast card is hidden unless switched on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weatherShown } from '../../src/ux/weatherVisibility';

test('hidden by default (new installs, and settings from before the switch)', () => {
  assert.equal(weatherShown({}), false);
  assert.equal(weatherShown(null), false);
  assert.equal(weatherShown({ show_weather: 0 }), false);
});

test('shown when the switch is on', () => {
  assert.equal(weatherShown({ show_weather: 1 }), true);
  assert.equal(weatherShown({ show_weather: '1' }), true);
  assert.equal(weatherShown({ show_weather: true }), true);
});
