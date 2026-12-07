// The "Fuel station" right (decision 2026-12-07): fuel screens and their API
// need it, so a shop cashier sees no fuel; a fuel attendant has it. Migration
// 22 gives it once to every existing non-Administrator at a fuel station, so
// nobody is locked out by the upgrade.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers/app');
const { seedStaff, createUser, login } = require('./helpers/fixtures');
const migrations = require('../config/versionedMigrations');

const FUEL = ['Fuel:View', 'Fuel:Add', 'Fuel:Edit', 'Fuel:Delete'];
let app, staff;
before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });

test('a shop cashier (till rights, no Fuel) is refused the fuel screens\' data; a fuel attendant is not', async () => {
  await createUser(app.db, { email: 'shopcash', role: 'Cashier', permissions: ['POS', 'CashReport:View'] });
  await createUser(app.db, { email: 'attendant', role: 'Cashier', permissions: FUEL });
  const shop = await login(app, 'shopcash');
  const fuel = await login(app, 'attendant');
  for (const url of ['/api/attendant-shifts', '/api/tanks', '/api/fuel-grades']) {
    assert.equal((await app.request('GET', url, { token: shop })).status, 403, `shop cashier ${url}`);
    assert.equal((await app.request('GET', url, { token: fuel })).status, 200, `attendant ${url}`);
  }
  // The shop cashier still has the till's own data.
  assert.equal((await app.request('GET', '/api/inventory', { token: shop })).status, 200);
});

// Migration 22 on its own, on small databases.
const m22 = migrations.find((m) => m.version === 22);
function db(type, users) {
  const d = new Database(':memory:');
  d.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, permissions TEXT, deleted_at TEXT, synced INTEGER DEFAULT 1, updated_at TEXT);
          CREATE TABLE business_settings (id INTEGER PRIMARY KEY, business_type TEXT);`);
  if (type) d.prepare('INSERT INTO business_settings (business_type) VALUES (?)').run(type);
  for (const u of users) d.prepare('INSERT INTO users (role, permissions, deleted_at) VALUES (?, ?, ?)').run(u.role, JSON.stringify(u.perms || []), u.deleted || null);
  return d;
}
const permsOf = (d) => d.prepare('SELECT role, permissions, synced FROM users ORDER BY id').all().map((r) => ({ role: r.role, perms: JSON.parse(r.permissions), synced: r.synced }));

test('migration 22: at a fuel station every existing non-admin keeps fuel access; admins and All are untouched', () => {
  const d = db('fuel', [
    { role: 'Cashier', perms: ['POS'] }, { role: 'Manager' }, { role: 'Administrator' },
    { role: 'Staff', perms: ['All'] }, { role: 'Cashier', perms: ['POS'], deleted: '2026-01-01' },
  ]);
  m22.up(d);
  const p = permsOf(d);
  assert.deepEqual(p[0].perms, ['POS', ...FUEL]);
  assert.equal(p[0].synced, 0, 'the change syncs');
  assert.deepEqual(p[1].perms, FUEL);
  assert.deepEqual(p[2].perms, []);
  assert.deepEqual(p[3].perms, ['All']);
  assert.deepEqual(p[4].perms, ['POS'], 'deleted accounts are left alone');
  m22.up(d); // running twice adds nothing
  assert.deepEqual(permsOf(d)[0].perms, ['POS', ...FUEL]);
});

test('migration 22: at a shop nobody is given fuel', () => {
  const d = db('grocery', [{ role: 'Cashier', perms: ['POS'] }]);
  m22.up(d);
  assert.deepEqual(permsOf(d)[0].perms, ['POS']);
});
