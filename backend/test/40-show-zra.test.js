// ZRA Smart Invoice kept off for now (decision 2026-12-07): migration 19 adds
// business_settings.show_zra (default 0 = hidden); only an Administrator can
// switch it. The screens read it with zra_enabled (frontend ux/zraVisibility.js).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff;
before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });

const business = async (who = 'owner') => (await app.request('GET', '/api/settings', { token: staff.tokens[who] })).body.business;
const save = (who, body) => app.request('PUT', '/api/settings/business', { token: staff.tokens[who], body });

test('migration 19 adds show_zra, off by default', async () => {
  const col = app.db.prepare('PRAGMA table_info(business_settings)').all().find((c) => c.name === 'show_zra');
  assert.ok(col, 'show_zra column exists');
  assert.equal(String(col.dflt_value), '0');
  const r = await save('owner', { business_name: 'Test' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await business()).show_zra, 0);
});

test('an Administrator can switch it on and off', async () => {
  assert.equal((await save('owner', { show_zra: 1 })).status, 200);
  assert.equal((await business()).show_zra, 1);
  assert.equal((await save('owner', { show_zra: false })).status, 200);
  assert.equal((await business()).show_zra, 0);
});

test('nobody else can switch it', async () => {
  await save('supervisor', { show_zra: 1 });
  assert.equal((await business()).show_zra, 0);
});

test('a save that does not mention it leaves it as it is', async () => {
  await save('owner', { show_zra: 1 });
  await save('owner', { business_name: 'Renamed' });
  assert.equal((await business()).show_zra, 1);
});
