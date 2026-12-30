#!/usr/bin/env node
// A try-out of payroll between a branch and Head Office, on this PC only.
// Started by START-KELETE-HR-DEMO.bat. One server plays both sides, told
// apart by the address in the browser, as on the VPS:
//   http://lumumba.localhost:3000   the branch (its HR prepares the payroll)
//   http://localhost:3000           Head Office (approves and pays)
//
//   node ops/hr-demo/hr-demo.js            start; makes the data the first time
//   node ops/hr-demo/hr-demo.js --reset    make the data again, then start
//
// Everything is in test-data/hr-demo (git-ignored). Invented people. It opens
// no other database and cannot reach the live VPS.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { randomBytes, randomUUID } = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const BACKEND = path.join(ROOT, 'backend');
const DIR = path.join(ROOT, 'test-data', 'hr-demo');
const PORT = 5303;                       // where the screens (npm start) look
const PASSWORD = 'Test1234!';
const SLUG = 'lumumba';

function portFree() {
  return new Promise((resolve) => {
    const s = http.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
    s.listen(PORT);
  });
}

(async () => {
  if (!(await portFree())) {
    console.error('\n[X] Another Kelete backend is running. Close its window (the one titled "Kelete BACKEND" or "Kelete TEST BACKEND"), then run this again.\n');
    process.exit(2);
  }
  if (process.argv.includes('--reset')) fs.rmSync(DIR, { recursive: true, force: true });
  // Demo data made by an older version is made again.
  const DATA_VERSION = 'gratuity-1', ready = path.join(DIR, 'ready');
  const fresh = !fs.existsSync(ready) || fs.readFileSync(ready, 'utf8') !== DATA_VERSION;
  if (fresh) fs.rmSync(DIR, { recursive: true, force: true });   // half-made last time
  fs.mkdirSync(DIR, { recursive: true });
  const secret = path.join(DIR, 'jwt-secret');
  if (!fs.existsSync(secret)) fs.writeFileSync(secret, randomBytes(48).toString('hex'));
  for (const k of ['ELECTRON_USER_DATA', 'KELETE_BOOK']) delete process.env[k];
  Object.assign(process.env, {
    KELETE_NO_AUTOSTART: '1',
    DB_PATH: path.join(DIR, 'hq.db'), MASTER_DB_PATH: path.join(DIR, 'master.db'), TENANTS_DIR: path.join(DIR, 'tenants'),
    UPLOADS_DIR: path.join(DIR, 'uploads'), CHAT_FILES_DIR: path.join(DIR, 'chat-files'), KELETE_BACKUP_DIR: path.join(DIR, 'backups'),
    JWT_SECRET: fs.readFileSync(secret, 'utf8').trim(), VPS_URL: 'http://127.0.0.1:9', CB_ACTIVATE_URL: 'http://127.0.0.1:9/activate',
  });

  const { app } = require(path.join(BACKEND, 'server-tenant.js'));
  const hq = require(path.join(BACKEND, 'config/database')).defaultDb;
  const { registerTenant, isRegistered } = require(path.join(BACKEND, 'config/masterDb'));
  if (!isRegistered(SLUG)) registerTenant(SLUG, 'Kelete Lumumba Road', 'demo@test.local');
  const branch = require(path.join(BACKEND, 'config/tenantDb')).getTenantDb(SLUG);
  if (fresh) { await seed(hq, branch); fs.writeFileSync(ready, DATA_VERSION); }

  http.createServer((req, res) => {
    // The screens pass on the address the person typed; anything.localhost is that branch.
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase().split(':')[0];
    const m = /^([a-z0-9-]+)\.localhost$/.exec(host);
    req.headers['x-tenant'] = m ? `${m[1]}.keletezm.com` : 'keletezm.com';
    app(req, res);
  }).listen(PORT, '127.0.0.1', () => {
    console.log(`\n  *** PAYROLL DEMO, invented data: ${DIR} ***\n`);
    console.log('  1. Branch HR    http://lumumba.localhost:3000   hr@test.local');
    console.log('  2. Head Office  http://localhost:3000           hq@test.local');
    console.log('  3. Accounts     http://localhost:3000           accounts@test.local');
    console.log('  4. HQ\'s own HR   http://localhost:3000           hqhr@test.local');
    console.log(`     Password for all four: ${PASSWORD}\n`);
    console.log('  Close this window to stop the demo.\n');
  });
})().catch((e) => { console.error(e); process.exit(1); });

async function seed(hq, branch) {
  const bcrypt = require(path.join(BACKEND, 'node_modules/bcrypt'));
  const { businessDate } = require(path.join(BACKEND, 'config/businessTime'));
  const hash = await bcrypt.hash(PASSWORD, 10);
  const setup = (db, name, tenant) => {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', ?)").run(tenant);
    if (db.prepare('SELECT 1 FROM business_settings').get()) db.prepare('UPDATE business_settings SET business_name = ?').run(name);
    else db.prepare('INSERT INTO business_settings (business_name) VALUES (?)').run(name);
    return (email, first, last, role, permissions) => {
      const sync = randomUUID();
      const id = db.prepare(`INSERT INTO users (first_name, last_name, email, password, role, status, permissions, sync_id, tenant_id, synced)
        VALUES (?,?,?,?,?,'Active',?,?,?,0)`).run(first, last, email, hash, role, JSON.stringify(permissions), sync, tenant).lastInsertRowid;
      return { id, sync };
    };
  };
  const hqUser = setup(hq, 'Kelete Investment HQ', 'demo-hq');
  hqUser('hq@test.local', 'Head Office', 'Administrator', 'Administrator', ['All']);
  hqUser('accounts@test.local', 'Alice', 'Tembo', 'Staff', ['HRPay:View', 'HRPay:Add', 'HRPay:Edit']);
  const ruth = hqUser('hqhr@test.local', 'Ruth', 'Zimba', 'Staff', ['HR:View', 'HR:Add', 'HR:Edit', 'HR:Delete']);
  [[ruth, 'Ruth Zimba', 'HR officer', 7000], [null, 'Moses Tembo', 'Driver', 4000]].forEach(([u, name, job, basic], i) => {
    hq.prepare(`INSERT INTO hr_staff (user_sync_id, employee_code, name, job_title, basic_salary, status, start_date, sync_id, tenant_id, synced, created_at, updated_at)
      VALUES (?,?,?,?,?,'Active','2026-01-05',?, 'demo-hq', 0, datetime('now'), datetime('now'))`).run(u ? u.sync : null, `EMP000${i + 1}`, name, job, basic, randomUUID());
  });
  // HQ has money to pay from.
  hq.prepare(`INSERT INTO capital_account (entry_number, date, type, amount, bank_amount, description, sync_id, tenant_id, synced, created_at, updated_at)
    VALUES ('CAP-DEMO-1', ?, 'Injection', 200000, 200000, 'Demo opening money', ?, 'demo-hq', 0, datetime('now'), datetime('now'))`).run(businessDate(), randomUUID());

  const user = setup(branch, 'Kelete Lumumba Road', 'demo-lumumba');
  const today = businessDate(), period = today.slice(0, 7);
  const staff = (u, name, job, basic, allowance) => {
    const sync = randomUUID();
    const stamp = `sync_id, tenant_id, synced, created_at, updated_at`;
    branch.prepare(`INSERT INTO hr_staff (user_sync_id, employee_code, name, job_title, basic_salary, status, start_date, ${stamp})
      VALUES (?,?,?,?,?,'Active','2026-01-05',?, 'demo-lumumba', 0, datetime('now'), datetime('now'))`)
      .run(u ? u.sync : null, `EMP${String(branch.prepare('SELECT COUNT(*) AS n FROM hr_staff').get().n + 1).padStart(4, '0')}`, name, job, basic, sync);
    branch.prepare(`INSERT INTO hr_adjustments (staff_sync_id, period, kind, amount, note, created_by, ${stamp})
      VALUES (?, ?, 'Allowance', ?, 'Housing and transport', 'Demo', ?, 'demo-lumumba', 0, datetime('now'), datetime('now'))`).run(sync, period, allowance, randomUUID());
    return sync;
  };
  const mary = user('hr@test.local', 'Mary', 'Phiri', 'Staff', ['HR:View', 'HR:Add', 'HR:Edit', 'HR:Delete']);
  const joseph = user('joseph@test.local', 'Joseph', 'Banda', 'Attendant', ['Fuel:View']);
  const grace = user('grace@test.local', 'Grace', 'Mwale', 'Attendant', ['Fuel:View']);
  const peter = user('peter@test.local', 'Peter', 'Zulu', 'Cashier', ['POS', 'Sales']);
  const s = {
    mary: staff(mary, 'Mary Phiri', 'Branch HR', 6500, 800), joseph: staff(joseph, 'Joseph Banda', 'Pump attendant', 3500, 600),
    grace: staff(grace, 'Grace Mwale', 'Pump attendant', 3500, 600), peter: staff(peter, 'Peter Zulu', 'Cashier', 4200, 500), daniel: staff(null, 'Daniel Sakala', 'Guard', 2500, 300),
  };
  // Fixed contracts: Daniel's 2 years ended last month, so his gratuity is due;
  // Peter's is paid every year and still building up.
  const month = (n) => { const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
  const lastDay = (n) => new Date(Date.parse(`${month(n + 1)}-01T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const contract = branch.prepare(`UPDATE hr_staff SET contract_type = 'Fixed', start_date = ?, contract_start = ?, contract_end = ?, gratuity_when = ?, gratuity_basic_before = ?, gratuity_before_to = ? WHERE sync_id = ?`);
  contract.run(`${month(-24)}-01`, `${month(-24)}-01`, lastDay(-1), 'End', 60000, month(-1), s.daniel);
  contract.run(`${month(-5)}-01`, `${month(-5)}-01`, lastDay(18), 'Yearly', 21000, month(-1), s.peter);
  // Up to yesterday: pump shifts for the attendants, hand marks for the rest,
  // Sundays off. Today is left for you to mark.
  const mark = branch.prepare(`INSERT INTO hr_attendance (staff_sync_id, date, status, marked_by, sync_id, tenant_id, synced, created_at, updated_at) VALUES (?,?,?,'Mary Phiri',?, 'demo-lumumba', 0, datetime('now'), datetime('now'))`);
  const shift = branch.prepare(`INSERT INTO attendant_shifts (attendant_user_id, opened_at, closed_at, status, shift_type, shift_date, variance, sync_id) VALUES (?,?,?,'Closed','DAY',?,?,?)`);
  branch.transaction(() => {
    for (let d = 1; d < Number(today.slice(8)); d += 1) {
      const day = `${period}-${String(d).padStart(2, '0')}`;
      const sunday = new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
      const put = (who, status) => mark.run(s[who], day, status, randomUUID());
      if (sunday) { Object.keys(s).forEach((w) => put(w, 'O')); continue; }
      put('mary', 'P'); put('peter', d === 9 ? 'S' : 'P'); put('daniel', d === 4 ? 'A' : 'P');
      if (d === 10 || d === 11) put('joseph', 'A');
      else shift.run(joseph.id, `${day} 04:02:00`, `${day} 16:05:00`, day, d === 3 ? -120 : 0, randomUUID());
      shift.run(grace.id, `${day} 04:04:00`, `${day} 16:01:00`, day, 0, randomUUID());
    }
  })();
  // Something to look at on the Leave and Advances pages.
  const tail = "'demo-lumumba', 0, datetime('now'), datetime('now')";
  branch.prepare(`INSERT INTO hr_leave (staff_sync_id, kind, from_date, to_date, days, note, created_by, sync_id, tenant_id, synced, created_at, updated_at)
    VALUES (?, 'Annual', ?, ?, 3, 'Family visit', 'Mary Phiri', ?, ${tail})`).run(s.grace, `${today.slice(0, 4)}-06-15`, `${today.slice(0, 4)}-06-17`, randomUUID());
  branch.prepare(`INSERT INTO hr_advances (staff_sync_id, date, kind, amount, instalments, start_period, reason, created_by, status, sync_id, tenant_id, synced, created_at, updated_at)
    VALUES (?, ?, 'Advance', 1000, 2, ?, 'School fees', 'Mary Phiri', 'Requested', ?, ${tail})`).run(s.joseph, today, period, randomUUID());
  console.log('Demo data made.');
}
