// The System Settings / Cloud Sync passcode is set by an Administrator and
// checked by the server; 108120 no longer opens anything (decision 2026-12-09).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff;
before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });
const req = (m, url, token, body) => app.request(m, url, { token, body });

test('no passcode set: anything goes, and the screen says it is not set', async () => {
  assert.equal((await req('GET', '/api/settings/settings-passcode', staff.tokens.owner)).body.isSet, false);
  const v = await req('POST', '/api/settings/settings-passcode/verify', staff.tokens.owner, { code: '' });
  assert.equal(v.status, 200);
  assert.equal(v.body.notSet, true);
});

test('an Administrator sets it; the right code opens, 108120 and wrong ones do not; stored scrambled', async () => {
  assert.equal((await req('PUT', '/api/settings/settings-passcode', staff.tokens.owner, { code: '12' })).status, 400);
  assert.equal((await req('PUT', '/api/settings/settings-passcode', staff.tokens.owner, { code: '4417x' })).body.isSet, true);
  assert.equal((await req('POST', '/api/settings/settings-passcode/verify', staff.tokens.owner, { code: '4417x' })).status, 200);
  assert.equal((await req('POST', '/api/settings/settings-passcode/verify', staff.tokens.owner, { code: '108120' })).status, 403);
  const raw = app.db.prepare("SELECT value FROM sync_config WHERE key = 'settings_passcode'").get().value;
  assert.ok(raw.startsWith('scrypt$') && !raw.includes('4417x'));
});

test('only an Administrator can change it; removing it opens the screens again', async () => {
  const other = Object.entries(staff.tokens).find(([k]) => k !== 'owner')[1];
  assert.equal((await req('PUT', '/api/settings/settings-passcode', other, { code: '9999' })).status, 403);
  assert.equal((await req('PUT', '/api/settings/settings-passcode', staff.tokens.owner, { code: '' })).body.isSet, false);
  assert.equal((await req('GET', '/api/settings/settings-passcode', staff.tokens.owner)).body.isSet, false);
});
