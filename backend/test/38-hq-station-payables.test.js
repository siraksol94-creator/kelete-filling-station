// HQ pays the fuel suppliers (decision 2026-12-09): HQ sees what each station
// owes (deliveries less 1Card offsets and payments) and records a payment that
// lowers the station's balance, stays out of the station's Cash Book and goes
// out of HQ's Cash Book as a payment voucher.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff, bdb, engenId;
const T = () => staff.tokens.owner;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };

before(async () => {
  app = await startApp(); staff = await seedStaff(app);
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  registerTenant('lumumba', 'Lumumba Road', null);
  bdb = getTenantDb('lumumba');
  const tid = 'tenant-lumumba';
  engenId = bdb.prepare(`INSERT INTO suppliers (name, supplies, status, sync_id, tenant_id, synced, created_at, updated_at)
                         VALUES ('Engen Zambia','fuel','Active','sup-engen',?,0,datetime('now'),datetime('now'))`).run(tid).lastInsertRowid;
  bdb.prepare(`INSERT INTO grn (grn_number, supplier_sync_id, supplier_name, total_amount, date, sync_id, tenant_id, synced, created_at, updated_at)
               VALUES ('GRN-1','sup-engen','Engen Zambia',200000,date('now'),'grn-1',?,0,datetime('now'),datetime('now'))`).run(tid);
  bdb.prepare(`INSERT INTO ap_payments (payment_number, supplier_id, supplier_sync_id, supplier_name, amount, description, date, paid_from, sync_id, tenant_id, synced, created_at, updated_at)
               VALUES ('APR-1',?, 'sup-engen','Engen Zambia',2500,'1Card Sale — Truck',date('now'),'1Card','ap-1',?,0,datetime('now'),datetime('now'))`).run(engenId, tid);
});
after(async () => { await app.close(); });

test('HQ sees what each station owes each supplier, with 1Card offsets', async () => {
  const r = ok(await app.request('GET', '/api/hq/station-payables', { token: T() }), 'list');
  const st = r.stations.find((s) => s.slug === 'lumumba');
  assert.ok(st, JSON.stringify(r));
  const e = st.suppliers.find((s) => s.name === 'Engen Zambia');
  assert.equal(e.balance, 197500);
  assert.equal(e.offset_1card, 2500);
  assert.equal(r.totals.owed, 197500);
});

test('HQ pays: the station owes less, the station Cash Book is untouched, HQ has a voucher', async () => {
  const p = ok(await app.request('POST', `/api/hq/station-payables/lumumba/${engenId}/pay`, { token: T(), body: { amount: 100000, paid_from: 'Bank', reference: 'EFT 123' } }), 'pay');
  assert.match(p.payment_number, /^HQP-/);
  const r = ok(await app.request('GET', '/api/hq/station-payables', { token: T() }), 'list');
  assert.equal(r.stations[0].suppliers[0].balance, 97500);
  const row = bdb.prepare("SELECT paid_from, amount FROM ap_payments WHERE payment_number = ?").get(p.payment_number);
  assert.deepEqual({ ...row }, { paid_from: 'HQ', amount: 100000 });
  const pv = app.db.prepare('SELECT paid_from, k_amount, category FROM payment_vouchers WHERE voucher_number = ?').get(p.voucher_number);
  assert.equal(pv.paid_from, 'Bank');
  assert.equal(pv.k_amount, 100000);
  const st = ok(await app.request('GET', `/api/hq/station-payables/lumumba/${engenId}/statement`, { token: T() }), 'statement');
  assert.equal(st.closing, 97500);
  assert.deepEqual(st.lines.map((l) => l.kind), ['grn', 'offset', 'payment']);
});

test('bad payments are refused', async () => {
  assert.equal((await app.request('POST', `/api/hq/station-payables/lumumba/${engenId}/pay`, { token: T(), body: { amount: 0 } })).status, 400);
  assert.equal((await app.request('POST', `/api/hq/station-payables/lumumba/${engenId}/pay`, { token: T(), body: { amount: 5, paid_from: 'Gold' } })).status, 400);
  assert.equal((await app.request('POST', '/api/hq/station-payables/nowhere/1/pay', { token: T(), body: { amount: 5 } })).status, 404);
});

test('only Administrators or Account Payables users can record a payment', async () => {
  const other = Object.entries(staff.tokens).find(([k]) => k !== 'owner')[1];
  const r = await app.request('POST', `/api/hq/station-payables/lumumba/${engenId}/pay`, { token: other, body: { amount: 5, paid_from: 'Bank' } });
  assert.equal(r.status, 403);
});

test('a shop-goods supplier is the branch\'s own to pay: not listed at HQ, and HQ Pay refuses it', async () => {
  const tid = 'tenant-lumumba';
  const millersId = bdb.prepare(`INSERT INTO suppliers (name, supplies, status, sync_id, tenant_id, synced, created_at, updated_at)
                                 VALUES ('Lusaka Millers','shop','Active','sup-millers',?,0,datetime('now'),datetime('now'))`).run(tid).lastInsertRowid;
  bdb.prepare(`INSERT INTO grn (grn_number, supplier_sync_id, supplier_name, total_amount, date, sync_id, tenant_id, synced, created_at, updated_at)
               VALUES ('GRN-2','sup-millers','Lusaka Millers',5000,date('now'),'grn-2',?,0,datetime('now'),datetime('now'))`).run(tid);
  const r = ok(await app.request('GET', '/api/hq/station-payables', { token: T() }), 'list');
  const st = r.stations.find((s) => s.slug === 'lumumba');
  assert.equal(st.suppliers.find((s) => s.name === 'Lusaka Millers'), undefined);
  const pay = await app.request('POST', `/api/hq/station-payables/lumumba/${millersId}/pay`, { token: T(), body: { amount: 100, paid_from: 'Bank' } });
  assert.equal(pay.status, 400);
  assert.equal(pay.body.code, 'NOT_FUEL_SUPPLIER');
});
