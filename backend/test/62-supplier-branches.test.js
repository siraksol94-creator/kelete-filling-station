// 2026-12-30 — a supplier supplies named branches (ticked on HQ Suppliers).
// New HQ Purchase takes only those, and a station's 1Card only its suppliers.
// Throwaway databases; invented names.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');

let app, staff, lum, engen, total;
const HQ = { 'X-Tenant': 'www.keletezm.com' };
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const hq = (m, p, body) => app.request(m, p, { token: staff.tokens.owner, body, headers: HQ });
const at = (slug) => (m, p, body) => app.request(m, p, { token: staff.tokens.owner, body, headers: { ...HQ, 'X-Branch': slug } });
const list = async () => ok(await hq('GET', '/api/hq/suppliers'), 'list').suppliers;
const line = (slug) => ({ product_sync_id: 'no-such-item', product_name: 'Test item', unit: 'pcs', dispatched_qty: 1, base_price: 10, cost_price: 10, vat_amount: 0, discount_amount: 0, destination_slug: slug });
const buy = (s, slug) => hq('POST', '/api/hq/purchases', { supplier_id: s.id, supplier_name: s.name, date: '2026-12-30', items: [line(slug)] });
const oneCard = async (slug) => ok(await at(slug)('GET', '/api/suppliers'), 'suppliers').filter((s) => s.supplies_here && s.supplies !== 'shop').map((s) => s.name);

before(async () => {
  app = await startApp({ which: 'tenant' }); staff = await seedStaff(app);
  const { registerTenant, masterDb } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  for (const [slug, type] of [['lumumba', 'fuel'], ['manda', 'fuel'], ['minimart', 'grocery']]) {
    registerTenant(slug, slug, null);
    const db = getTenantDb(slug);
    if (!db.prepare('SELECT id FROM business_settings LIMIT 1').get()) db.prepare("INSERT INTO business_settings (business_name) VALUES (?)").run(slug);
    db.prepare('UPDATE business_settings SET business_type = ?, business_name = ?').run(type, slug);
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', ?)").run(`t-${slug}`);
    const cols = masterDb.prepare('PRAGMA table_info(branches)').all().map((c) => c.name);
    const row = { slug, tenant_id: `t-${slug}`, branch_name: slug, name: slug, branch_id: `b-${slug}` };
    const use = Object.keys(row).filter((c) => cols.includes(c));
    masterDb.prepare(`INSERT INTO branches (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(...use.map((c) => row[c]));
  }
  lum = getTenantDb('lumumba');
  // The person signed in exists at the station too.
  const o = staff.users.owner;
  lum.prepare("INSERT OR REPLACE INTO users (id, first_name, last_name, email, password, role, status, permissions, sync_id, tenant_id) VALUES (?, 'Own', 'Er', 'owner', 'x', 'Administrator', 'Active', '[\"All\"]', 'u-own', 't-lumumba')").run(o.id);
  // The first request can lose a connection left idle during the set-up above.
  await hq('GET', '/api/hq/suppliers').catch(() => {});
});
after(async () => { await app.close(); });

test('nothing ticked: every supplier is offered everywhere, as before', async () => {
  engen = ok(await hq('POST', '/api/hq/suppliers', { name: 'ENGEN', supplies: 'fuel' }), 'engen');
  total = ok(await hq('POST', '/api/hq/suppliers', { name: 'TOTAL', supplies: 'fuel' }), 'total');
  assert.deepEqual(await oneCard('lumumba'), ['ENGEN', 'TOTAL']);
  ok(await buy(engen, 'manda'), 'any station');
  assert.deepEqual((await list()).find((s) => s.name === 'ENGEN').past_branches, ['manda'], 'suggested from its purchases');
});

test('ENGEN ticked for Lumumba: only ENGEN on Lumumba\'s 1Card; other stations keep their list', async () => {
  const saved = ok(await hq('PUT', `/api/hq/suppliers/${engen.id}`, { name: 'ENGEN', branches: ['lumumba'] }), 'tick');
  assert.deepEqual(saved.branches, ['lumumba']);
  assert.deepEqual(await oneCard('lumumba'), ['ENGEN']);
  assert.deepEqual((await oneCard('manda')).sort(), ['ENGEN', 'TOTAL'], 'nobody ticked for Manda yet');
  ok(await hq('PUT', `/api/hq/suppliers/${total.id}`, { name: 'TOTAL', branches: ['manda'] }), 'tick');
  assert.deepEqual(await oneCard('manda'), ['TOTAL']);
});

test('the station\'s own record of the supplier is used, once', async () => {
  lum.prepare("INSERT INTO suppliers (name, supplies, sync_id, tenant_id) VALUES ('Engen', 'fuel', 'local-engen', 't-lumumba'), ('Old Oil', 'fuel', 'local-old', 't-lumumba')").run();
  const rows = ok(await at('lumumba')('GET', '/api/suppliers'), 'suppliers');
  assert.deepEqual(rows.filter((s) => s.supplies_here).map((s) => [s.name, s._source]), [['Engen', 'local']]);
  assert.ok(rows.some((s) => s.name === 'Old Oil'), 'still on the Suppliers list');
});

test('a purchase goes only to a branch the supplier supplies', async () => {
  const r = await buy(engen, 'manda');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /ENGEN does not supply manda/i);
  ok(await buy(engen, 'lumumba'), 'its own station');
});

test('a 1Card ticket for another supplier is refused by the server too', async () => {
  const call = at('lumumba');
  const seeded = { request: (m, p, o) => app.request(m, p, { ...o, headers: { ...HQ, 'X-Branch': 'lumumba' } }) };
  const fuel = await seedFuel(seeded, staff.tokens.owner);
  const att = lum.prepare("INSERT INTO users (first_name, last_name, email, password, role, status, sync_id, tenant_id) VALUES ('At', 'One', 'at1', 'x', 'Attendant', 'Active', 'u-at1', 't-lumumba')").run().lastInsertRowid;
  const shift = ok(await call('POST', '/api/attendant-shifts/open', { attendant_user_id: att, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' }), 'open');
  const id = (n) => lum.prepare('SELECT id FROM suppliers WHERE name = ?').get(n).id;
  const ticket = (supplier_id) => call('POST', `/api/attendant-shifts/${shift.id}/credit-sales`, { payment_method: '1Card', supplier_id, customer_name: 'Card', card_number: '7001', fuel_grade_id: fuel.petrol.id, litres: 2, price_per_litre: 25 });
  const bad = await ticket(id('Old Oil'));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Old Oil does not supply this station. Pick ENGEN/);
  const good = await ticket(id('Engen'));
  assert.ok(!/does not supply/.test(good.text), good.text);
});

test('a draft for another station cannot be turned into a real purchase', async () => {
  const body = (status) => ({ supplier_id: engen.id, supplier_name: 'ENGEN', date: '2026-12-30', status, items: [line('manda')] });
  const d = ok(await hq('POST', '/api/hq/purchases', body('DRAFT')), 'a draft is not checked');
  const id = d.id || d.purchase?.id;
  const r = await hq('PUT', `/api/hq/purchases/${id}`, body('OPEN'));
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.error, /ENGEN does not supply manda/i);
  ok(await hq('PUT', `/api/hq/purchases/${id}`, { ...body('OPEN'), items: [line('lumumba')] }), 'its own station');
});

test('two suppliers with the same number: the one picked is the one saved', async () => {
  // Manda's own first supplier has the same id as HQ's TOTAL.
  const { getTenantDb } = require('../config/tenantDb');
  const db = getTenantDb('manda');
  db.prepare("INSERT INTO suppliers (id, name, supplies, sync_id, tenant_id) VALUES (?, 'Corner Oil', 'fuel', 'local-corner', 't-manda')").run(total.id);
  const o = staff.users.owner;
  db.prepare("INSERT OR REPLACE INTO users (id, first_name, last_name, email, password, role, status, permissions, sync_id, tenant_id) VALUES (?, 'Own', 'Er', 'owner', 'x', 'Administrator', 'Active', '[\"All\"]', 'u-own', 't-manda')").run(o.id);
  const att = db.prepare("INSERT INTO users (first_name, last_name, email, password, role, status, sync_id, tenant_id) VALUES ('At', 'Two', 'at2', 'x', 'Attendant', 'Active', 'u-at2', 't-manda')").run().lastInsertRowid;
  const call = at('manda');
  const fuel = await seedFuel({ request: (m, p, x) => app.request(m, p, { ...x, headers: { ...HQ, 'X-Branch': 'manda' } }) }, staff.tokens.owner);
  const shift = ok(await call('POST', '/api/attendant-shifts/open', { attendant_user_id: att, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' }), 'open');
  const picked = ok(await call('GET', '/api/suppliers'), 'list').find((s) => s.supplies_here);
  assert.equal(picked.name, 'TOTAL');
  ok(await call('POST', `/api/attendant-shifts/${shift.id}/credit-sales`, { payment_method: '1Card', supplier_id: picked.id, supplier_sync_id: picked.sync_id, customer_name: 'Card', card_number: '7002', fuel_grade_id: fuel.petrol.id, litres: 2, price_per_litre: 25 }), 'ticket');
  assert.equal(db.prepare('SELECT supplier_sync_id AS s FROM shift_credit_sales ORDER BY id DESC').get().s, picked.sync_id);
  assert.equal(db.prepare('SELECT supplier_name AS n FROM ap_payments ORDER BY id DESC').get().n, 'TOTAL');
  const shown = ok(await call('GET', '/api/attendant-shifts/all-tickets?payment_method=1Card'), 'list');
  assert.equal((shown.rows || shown)[0].supplier_name, 'TOTAL', 'the right name in the list');

  // A supplier only HQ has: no supplier at the station carries its number.
  let far;
  for (const n of ['FAR 1', 'FAR 2', 'FAR 3']) far = ok(await hq('POST', '/api/hq/suppliers', { name: n, supplies: 'fuel', branches: n === 'FAR 3' ? ['manda'] : undefined }), n);
  assert.equal(db.prepare('SELECT id FROM suppliers WHERE id = ?').get(far.id), undefined);
  const row = ok(await call('POST', `/api/attendant-shifts/${shift.id}/credit-sales`, { payment_method: '1Card', supplier_id: far.id, supplier_sync_id: far.sync_id, customer_name: 'Card', card_number: '7003', fuel_grade_id: fuel.petrol.id, litres: 3, price_per_litre: 25 }), 'HQ-only supplier');
  const saved = db.prepare('SELECT * FROM shift_credit_sales ORDER BY id DESC').get();
  assert.deepEqual([saved.supplier_id, saved.supplier_sync_id], [null, far.sync_id]);
  assert.ok(ok(await call('GET', '/api/attendant-shifts/all-tickets?payment_method=1Card'), 'list').some((x) => x.supplier_name === 'FAR 3'));
  assert.ok(row);
  for (const s of await list()) if (/^FAR/.test(s.name)) ok(await hq('DELETE', `/api/hq/suppliers/${s.id}`, { password: require('./helpers/fixtures').PASSWORD }), 'tidy');
});

test('a switched-off local record does not hide the supplier HQ ticked', async () => {
  lum.prepare("UPDATE suppliers SET status = 'Inactive' WHERE name = 'Engen'").run();
  const rows = ok(await at('lumumba')('GET', '/api/suppliers'), 'suppliers').filter((s) => s.supplies_here && s.status !== 'Inactive');
  assert.deepEqual(rows.map((s) => [s.name, s._source]), [['ENGEN', 'hq']]);
  lum.prepare("UPDATE suppliers SET status = 'Active' WHERE name = 'Engen'").run();
});

test('two suppliers can share a station; removing the last tick offers all again', async () => {
  ok(await hq('PUT', `/api/hq/suppliers/${total.id}`, { name: 'TOTAL', branches: ['manda', 'lumumba'] }), 'both');
  assert.deepEqual((await oneCard('lumumba')).sort(), ['Engen', 'TOTAL']);
  assert.deepEqual(await oneCard('manda'), ['TOTAL']);
  ok(await buy(total, 'lumumba'), 'second station');
  ok(await hq('PUT', `/api/hq/suppliers/${total.id}`, { name: 'TOTAL', branches: [] }), 'none');
  assert.ok((await oneCard('manda')).includes('ENGEN'));
  assert.deepEqual(await oneCard('lumumba'), ['Engen'], 'Lumumba still has ENGEN ticked');
});

test('a renamed or deleted supplier', async () => {
  ok(await hq('PUT', `/api/hq/suppliers/${engen.id}`, { name: 'ENGEN Zambia' }), 'rename');
  assert.deepEqual(await oneCard('lumumba'), ['ENGEN Zambia'], 'still the one ticked');
  ok(await hq('PUT', `/api/hq/suppliers/${engen.id}`, { name: 'ENGEN' }), 'name back');
  const p = ok(await hq('POST', '/api/hq/suppliers', { name: 'GONE', supplies: 'fuel', branches: ['manda'] }), 'new');
  assert.deepEqual(await oneCard('manda'), ['GONE']);
  ok(await hq('DELETE', `/api/hq/suppliers/${p.id}`, { password: require('./helpers/fixtures').PASSWORD }), 'delete');
  assert.ok(!(await oneCard('manda')).includes('GONE'));
  assert.ok((await oneCard('manda')).length > 1, 'not left with nobody');
});

test('only real branches of its kind can be ticked; an edit that sends none keeps them', async () => {
  const put = (body) => hq('PUT', `/api/hq/suppliers/${engen.id}`, { name: 'ENGEN', ...body });
  assert.equal((await put({ branches: ['nowhere'] })).status, 400);
  assert.match((await put({ branches: ['minimart'] })).body.error, /is a shop/);
  assert.deepEqual(ok(await put({ phone: '' }), 'edit').branches, ['lumumba']);
  assert.deepEqual(ok(await put({ supplies: 'shop' }), 'other kind').branches, [], 'fuel stations dropped');
});
