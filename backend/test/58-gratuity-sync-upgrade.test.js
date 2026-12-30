// 2026-12-30 — gratuity on real installations: a till and the VPS share it, and
// a database from before the feature is upgraded with its staff intact.
const { setupEnv, makeTempDir } = require('./helpers/harness');
setupEnv();
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Database = require('better-sqlite3');
const { startPair } = require('./helpers/syncPair');

let pair;
after(async () => { if (pair) await pair.stop(); });

test('a contract and its gratuity request travel from a till to the VPS, and the decision travels back', async () => {
  pair = await startPair({ tenant: 'T-GRAT' });
  const { till, vps } = pair;
  const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
  const s = ok(await till.api('POST', '/api/hr/staff', { body: { name: 'Sync Person', basic_salary: 2000, contract_type: 'Fixed', contract_start: '2026-01-01', contract_end: '2026-10-31', gratuity_when: 'Yearly', gratuity_basic_before: 20000, gratuity_before_to: '2026-10' } }), 'staff');
  const g = ok(await till.api('POST', '/api/hr/gratuity', { body: { staff_sync_id: s.sync_id, from: '2026-01-01', amount: 5000 } }), 'ask');
  await pair.syncNow();
  const [st] = await vps.sql('SELECT contract_type, contract_end, gratuity_percent, gratuity_when, gratuity_basic_before FROM hr_staff WHERE sync_id = ?', [s.sync_id]);
  assert.deepEqual(st, { contract_type: 'Fixed', contract_end: '2026-10-31', gratuity_percent: 25, gratuity_when: 'Yearly', gratuity_basic_before: 20000 });
  const [row] = await vps.sql('SELECT amount, status FROM hr_gratuities WHERE sync_id = ?', [g.sync_id]);
  assert.deepEqual(row, { amount: 5000, status: g.status });
  await new Promise((r) => setTimeout(r, 1100));
  await vps.sql("UPDATE hr_gratuities SET status = 'Declined', decision_note = 'Check', synced = 0, updated_at = datetime('now') WHERE sync_id = ?", [g.sync_id]);
  await pair.syncNow();
  assert.equal((await till.sql('SELECT status FROM hr_gratuities WHERE sync_id = ?', [g.sync_id]))[0].status, 'Declined');
  assert.equal(ok(await till.api('GET', '/api/hr/gratuity'), 'list').people[0].parts[0].amount, 5000, 'and it can be asked for again');
});

test('an existing database is upgraded: staff keep everything, nobody is on a contract, and running it twice is harmless', () => {
  const all = require('../config/versionedMigrations');
  const db = new Database(path.join(makeTempDir('gratuity-upgrade'), 'old.db'));
  const upTo = (v) => all.filter((m) => m.version >= 21 && m.version <= v && m.name.startsWith('hr_')).forEach((m) => m.up(db));
  upTo(32);
  db.prepare("INSERT INTO hr_staff (name, basic_salary, sync_id) VALUES ('Old Hand', 3500, 'old-1')").run();
  const m = all.find((x) => x.name === 'hr_gratuity');
  m.up(db); m.up(db);
  assert.deepEqual(db.prepare('SELECT name, basic_salary, contract_type, gratuity_percent, gratuity_basic_before FROM hr_staff').get(), { name: 'Old Hand', basic_salary: 3500, contract_type: null, gratuity_percent: 25, gratuity_basic_before: 0 });
  assert.deepEqual(require('../services/hrGratuity').gratuityFor(db, db.prepare('SELECT * FROM hr_staff').get(), '2026-12-30'), []);
  db.close();
});
