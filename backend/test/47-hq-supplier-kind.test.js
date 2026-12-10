// 2026-12-09 — HQ suppliers supply fuel stations or shops. New HQ Purchase
// offers only the ones that fit; an unmarked supplier's kind is worked out
// from where its purchases went; the server refuses a purchase that pairs a
// shop supplier with a fuel station (or the other way round).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');

let app, staff;
const T = () => staff.tokens.owner;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const call = (m, p, body) => app.request(m, p, { token: T(), body });

before(async () => {
  app = await startApp({ which: 'tenant' }); staff = await seedStaff(app);
  const { registerTenant } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  registerTenant('lumumba', 'Lumumba Road', null);
  registerTenant('minimart', 'Mini Mart', null);
  for (const [slug, type] of [['lumumba', 'fuel'], ['minimart', 'grocery']]) {
    const db = getTenantDb(slug);
    if (!db.prepare('SELECT id FROM business_settings LIMIT 1').get()) db.prepare("INSERT INTO business_settings (business_name) VALUES (?)").run(slug);
    db.prepare('UPDATE business_settings SET business_type = ?').run(type);
  }
});
after(async () => { await app.close(); });

const line = (slug) => ({ product_sync_id: 'no-such-item', product_name: 'Test item', unit: 'pcs', dispatched_qty: 1, base_price: 10, cost_price: 10, vat_amount: 0, discount_amount: 0, destination_slug: slug });

test('an HQ supplier is marked for fuel stations or shops; "both" or nonsense is refused', async () => {
  const sh = ok(await call('POST', '/api/hq/suppliers', { name: 'National Milling', supplies: 'shop' }), 'shop supplier');
  assert.equal(sh.kind, 'shop');
  assert.equal((await call('POST', '/api/hq/suppliers', { name: 'Both Ways', supplies: 'both' })).status, 400);
  const fu = ok(await call('POST', '/api/hq/suppliers', { name: 'Total Lubricants' }), 'unmarked');
  const ed = ok(await call('PUT', `/api/hq/suppliers/${fu.id}`, { name: 'Total Lubricants', supplies: 'fuel' }), 'mark');
  assert.equal(ed.supplies, 'fuel');
  const keep = ok(await call('PUT', `/api/hq/suppliers/${fu.id}`, { name: 'Total Lubricants' }), 'edit without supplies');
  assert.equal(keep.supplies, 'fuel', 'an edit that does not send it keeps it');
});

test('a shop supplier cannot be used for a fuel station\'s purchase', async () => {
  const list = ok(await call('GET', '/api/hq/suppliers'), 'list').suppliers;
  const shop = list.find((s) => s.name === 'National Milling');
  const r = await call('POST', '/api/hq/purchases', { supplier_id: shop.id, supplier_name: shop.name, date: '2026-12-09', items: [line('lumumba')] });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /supplies shops; .* is a fuel station/);
  ok(await call('POST', '/api/hq/purchases', { supplier_id: shop.id, supplier_name: shop.name, date: '2026-12-09', items: [line('minimart')] }), 'shop purchase');
});

test('an unmarked supplier is worked out from where its purchases went', async () => {
  const un = ok(await call('POST', '/api/hq/suppliers', { name: 'Old Supplier' }), 'unmarked');
  ok(await call('POST', '/api/hq/purchases', { supplier_id: un.id, supplier_name: un.name, date: '2026-12-09', items: [line('minimart')] }), 'purchase');
  const s = ok(await call('GET', '/api/hq/suppliers'), 'list').suppliers.find((x) => x.id === un.id);
  assert.deepEqual([s.kind, s.kind_from], ['shop', 'history']);
  const fresh = ok(await call('POST', '/api/hq/suppliers', { name: 'Brand New' }), 'no history');
  assert.equal(ok(await call('GET', '/api/hq/suppliers'), 'list').suppliers.find((x) => x.id === fresh.id).kind, null);
});
