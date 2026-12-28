// 2026-12-28 — a login belongs to the site it was made at. One branch must
// never read or change another branch's records, nor Head Office's.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { createUser, seedStaff, PASSWORD } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');

const PERIOD = businessDate().slice(0, 7);
let app, hqToken, lumAdmin, lumHr, garStaff;
const at = (host, token, extra) => (m, url, body) => app.request(m, `/api${url}`, { token, body, headers: { 'X-Tenant': host, ...extra } });
const LUM = 'lumumba.keletezm.com', GAR = 'garden.keletezm.com', HQ = 'keletezm.com';

before(async () => {
  app = await startApp({ which: 'tenant' });
  hqToken = (await seedStaff(app)).tokens.owner;
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  for (const slug of ['lumumba', 'garden']) {
    registerTenant(slug, slug, null);
    const bdb = getTenantDb(slug);
    bdb.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', ?)").run(`tenant-${slug}`);
    // The same ids and usernames at both branches: the hardest case.
    await createUser(bdb, { email: 'boss', role: 'Administrator', first: slug, last: 'Boss', permissions: ['All'] });
    await createUser(bdb, { email: 'mary', role: 'Staff', first: slug, last: 'Hr', permissions: ['HR:View', 'HR:Add', 'HR:Edit', 'HR:Delete'] });
  }
  const login = async (host, email) => (await at(host)('POST', '/auth/login', { email, password: PASSWORD })).body.token;
  lumAdmin = await login(LUM, 'boss'); lumHr = await login(LUM, 'mary');
  garStaff = (await at(GAR, await login(GAR, 'mary'))('GET', '/hr/staff')).body;
});
after(async () => { await app.close(); });

test('each branch sees its own people', async () => {
  const r = await at(LUM, lumHr)('GET', '/hr/staff');
  assert.equal(r.status, 200);
  assert.ok(r.body.every((s) => s.name.startsWith('lumumba')), r.text);
  assert.ok(garStaff.length && garStaff.every((s) => s.name.startsWith('garden')));
});

for (const [who, tok] of [['administrator', () => lumAdmin], ['HR', () => lumHr]]) {
  test(`a Lumumba ${who} login opens nothing at Garden or Head Office`, async () => {
    const urls = ['/hr/staff', `/hr/attendance/${PERIOD}`, `/hr/payroll/${PERIOD}`, '/users', '/cash-book', '/products', '/customers'];
    for (const url of urls) {
      assert.equal((await at(GAR, tok())('GET', url)).status, 401, `garden ${url}`);
      assert.equal((await at(HQ, tok())('GET', url)).status, 401, `hq ${url}`);
      assert.equal((await at(HQ, tok(), { 'X-Branch': 'garden' })('GET', url)).status, 401, `X-Branch garden ${url}`);
    }
    assert.equal((await at(HQ, tok())('GET', `/hq/payroll/${PERIOD}`)).status, 401);
  });
}

test('X-Branch on a branch address changes nothing', async () => {
  const r = await at(LUM, lumHr, { 'X-Branch': 'garden' })('GET', '/hr/staff');
  assert.ok(r.body.every((s) => s.name.startsWith('lumumba')));
});

test("a branch cannot mark another branch's person", async () => {
  const r = await at(LUM, lumHr)('POST', '/hr/attendance', { date: businessDate(), marks: [{ staff_sync_id: garStaff[0].sync_id, status: 'A' }] });
  assert.equal(r.status, 400);
});

test("uploaded files: a branch opens only its own, Head Office opens any", async () => {
  const fs = require('fs'), path = require('path');
  for (const slug of ['lumumba', 'garden']) {
    const dir = path.join(process.env.TENANTS_DIR, slug, 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${slug}.pdf`), '%PDF-1.4 test');
  }
  const cookie = async (host, token) => (await at(host, token)('GET', '/products')).headers.get('set-cookie').split(';')[0];
  const get = async (host, c, url) => (await app.request('GET', url, { headers: { 'X-Tenant': host, Cookie: c } })).status;
  const lum = await cookie(LUM, lumAdmin), head = await cookie(HQ, hqToken);
  assert.equal(await get(LUM, lum, '/uploads/lumumba.pdf'), 200);
  assert.equal(await get(LUM, lum, '/uploads/_x/lumumba/lumumba.pdf'), 200);
  assert.equal(await get(LUM, lum, '/uploads/_x/garden/garden.pdf'), 401);
  assert.equal(await get(GAR, lum, '/uploads/garden.pdf'), 401);
  assert.equal(await get(HQ, lum, '/uploads/_x/garden/garden.pdf'), 401);
  assert.equal(await get(HQ, head, '/uploads/_x/garden/garden.pdf'), 200);
});

test("a branch login cannot be exchanged for a login at another branch", async () => {
  const r = await at(GAR)('POST', '/auth/handoff', { token: lumAdmin });
  assert.equal(r.status, 401);
  assert.equal((await at(GAR)('POST', '/auth/handoff', { token: hqToken })).status, 200, 'View a branch still works for HQ');
});

test('attendance: a note is kept, and nobody is marked before they started', async () => {
  const mary = (await at(LUM, lumHr)('GET', '/hr/staff')).body.find((s) => s.name === 'lumumba Hr');
  const today = businessDate();
  const mark = (date, status, note) => at(LUM, lumHr)('POST', '/hr/attendance', { date, marks: [{ staff_sync_id: mary.sync_id, status, note }] });
  const r = await mark(today, 'A', 'Funeral');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.rows.find((x) => x.staff_sync_id === mary.sync_id).cells.find((c) => c.date === today).note, 'Funeral');
  assert.equal((await at(LUM, lumHr)('PUT', `/hr/staff/${mary.sync_id}`, { start_date: today })).status, 200);
  assert.equal((await mark('2020-01-01', 'P')).status, 400);
});

test('leave marked in the register comes off annual leave, and is not counted twice', async () => {
  const hr = at(LUM, lumHr), today = businessDate();
  const me = async () => (await hr('GET', '/hr/staff')).body.find((s) => s.name === 'lumumba Boss');
  const s = await me();
  const mark = (status) => hr('POST', '/hr/attendance', { date: today, marks: [{ staff_sync_id: s.sync_id, status }] });
  assert.equal((await mark('L')).status, 200);
  assert.equal((await me()).annual_taken, 1);
  const l = await hr('POST', '/hr/leave', { staff_sync_id: s.sync_id, kind: 'Annual', from_date: today, to_date: today });
  assert.equal(l.status, 201);
  assert.equal((await me()).annual_taken, 1, 'the same day once');
  await hr('DELETE', `/hr/leave/${l.body.sync_id}`);
  await mark('S');
  assert.equal((await me()).annual_taken, 0, 'sick is not annual leave');
});

test('Head Office still works, and may still view a branch', async () => {
  assert.equal((await at(HQ, hqToken)('GET', `/hq/payroll/${PERIOD}`)).status, 200);
  const r = await at(HQ, hqToken, { 'X-Branch': 'garden' })('GET', '/hr/staff');
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.some((s) => s.name.startsWith('garden')));
});
