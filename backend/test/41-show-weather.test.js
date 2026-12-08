// The weather forecast card is hidden unless switched on (decision 2026-12-07):
// migration 20 adds business_settings.show_weather (default 0); only an
// Administrator can switch it. The Dashboard reads it (ux/weatherVisibility.js).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff;
before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });

const business = async () => (await app.request('GET', '/api/settings', { token: staff.tokens.owner })).body.business;
const save = (who, body) => app.request('PUT', '/api/settings/business', { token: staff.tokens[who], body });

test('migration 20 adds show_weather, off by default', async () => {
  const col = app.db.prepare('PRAGMA table_info(business_settings)').all().find((c) => c.name === 'show_weather');
  assert.ok(col);
  assert.equal(String(col.dflt_value), '0');
  assert.equal((await save('owner', { business_name: 'Test' })).status, 200);
  assert.equal((await business()).show_weather, 0);
});

test('only an Administrator can switch it; other saves leave it alone', async () => {
  await save('supervisor', { show_weather: 1 });
  assert.equal((await business()).show_weather, 0);
  await save('owner', { show_weather: 1 });
  assert.equal((await business()).show_weather, 1);
  await save('owner', { business_name: 'Renamed', show_zra: 0 });
  assert.equal((await business()).show_weather, 1);
  await save('owner', { show_weather: 0 });
  assert.equal((await business()).show_weather, 0);
});
