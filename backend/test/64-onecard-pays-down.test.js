// 2026-12-30 — a 1Card ticket pays down what is owed to its supplier: at the
// station, and at HQ when HQ bought that station's fuel. Throwaway databases.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');

let app, staff, engen;
const st = {};
const HQ = { 'X-Tenant': 'www.keletezm.com' };
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
const hq = (m, p, body) => app.request(m, p, { token: staff.tokens.owner, body, headers: HQ });
const at = (slug) => (m, p, body) => app.request(m, p, { token: staff.tokens.owner, body, headers: { ...HQ, 'X-Branch': slug } });

before(async () => {
  app = await startApp({ which: 'tenant' }); staff = await seedStaff(app);
  const { registerTenant, masterDb } = require('../config/masterDb');
  const { getTenantDb } = require('../config/tenantDb');
  for (const slug of ['lumumba', 'manda']) {
    registerTenant(slug, slug, null);
    const db = getTenantDb(slug);
    if (!db.prepare('SELECT id FROM business_settings LIMIT 1').get()) db.prepare('INSERT INTO business_settings (business_name) VALUES (?)').run(slug);
    db.prepare("UPDATE business_settings SET business_type = 'fuel', business_name = ?").run(slug);
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', ?)").run(`t-${slug}`);
    const cols = masterDb.prepare('PRAGMA table_info(branches)').all().map((c) => c.name);
    const row = { slug, tenant_id: `t-${slug}`, branch_name: slug, name: slug, branch_id: `b-${slug}` };
    const use = Object.keys(row).filter((c) => cols.includes(c));
    masterDb.prepare(`INSERT INTO branches (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(...use.map((c) => row[c]));
    db.prepare("INSERT OR REPLACE INTO users (id, first_name, last_name, email, password, role, status, permissions, sync_id, tenant_id) VALUES (?, 'Own', 'Er', 'owner', 'x', 'Administrator', 'Active', '[\"All\"]', 'u-own', ?)").run(staff.users.owner.id, `t-${slug}`);
    st[slug] = { db, call: at(slug) };
  }
  await hq('GET', '/api/hq/suppliers').catch(() => {});
  engen = ok(await hq('POST', '/api/hq/suppliers', { name: 'ENGEN', supplies: 'fuel' }), 'engen');
  for (const slug of ['lumumba', 'manda']) {
    const s = st[slug];
    s.fuel = await seedFuel({ request: (m, p, o) => app.request(m, p, { ...o, headers: { ...HQ, 'X-Branch': slug } }) }, staff.tokens.owner);
    const att = s.db.prepare("INSERT INTO users (first_name, last_name, email, password, role, status, sync_id, tenant_id) VALUES ('At', 'One', 'at1', 'x', 'Attendant', 'Active', ?, ?)").run(`u-at-${slug}`, `t-${slug}`).lastInsertRowid;
    s.shift = ok(await s.call('POST', '/api/attendant-shifts/open', { attendant_user_id: att, nozzle_ids: [s.fuel.n1.id], shift_type: 'DAY' }), 'open');
  }
});
after(async () => { await app.close(); });

// Drawn on HQ's record of ENGEN, before or after the station has its own.
const ticket = async (slug, litres) => ok(await st[slug].call('POST', `/api/attendant-shifts/${st[slug].shift.id}/credit-sales`, { payment_method: '1Card', supplier_id: engen.id, supplier_sync_id: engen.sync_id, customer_name: 'Truck', card_number: '7001', fuel_grade_id: st[slug].fuel.petrol.id, litres, price_per_litre: 25 }), 'ticket');
// The station's own ENGEN, as made when a delivery is received (another sync_id).
const delivery = (slug, hqItem) => {
  const { db, fuel } = st[slug];
  const id = db.prepare("INSERT INTO suppliers (name, supplies, status, sync_id, tenant_id) VALUES ('Engen', 'fuel', 'Active', ?, ?)").run(`own-${slug}`, `t-${slug}`).lastInsertRowid;
  db.prepare("INSERT INTO fuel_deliveries (delivery_number, supplier_id, tank_id, fuel_grade_id, delivery_date, litres_delivered, cost_per_litre, total_cost, status, hq_purchase_item_id) VALUES ('FD-1', ?, ?, ?, '2026-12-29', 10000, 20, 200000, 'Received', ?)").run(id, fuel.t1.id, fuel.petrol.id, hqItem);
};
const atStation = async (slug) => ok(await st[slug].call('GET', '/api/account-payables'), 'ap').find((r) => r.supplier_name === 'Engen');
const atHq = async () => {
  const row = ok(await hq('GET', '/api/account-payables'), 'hq ap').find((r) => r.id === engen.id);
  const b = ok(await hq('GET', `/api/account-payables/breakdown/${engen.id}`), 'statement');
  const closing = b.grns.reduce((t, g) => t + g.total_amount, 0) + b.station_lines.reduce((t, l) => t + l.owed - l.paid, 0);
  const page = ok(await hq('GET', '/api/hq/suppliers'), 'hq suppliers').suppliers.find((s) => s.id === engen.id);
  const cards = ok(await hq('GET', '/api/account-payables/stats'), 'cards');
  return { list: row.balance, closing, page: page.balance, cards: cards.outstanding, lines: b.station_lines };
};

test('the station: K2,500 on ENGEN\'s card takes 200,000 to 197,500, whichever record of ENGEN it was drawn on', async () => {
  await ticket('lumumba', 60);                 // before the station has its own ENGEN
  delivery('lumumba', null);
  await ticket('lumumba', 40);                 // and after
  const row = await atStation('lumumba');
  assert.deepEqual([row.total_purchases, row.offset_1card, row.balance], [200000, 2500, 197500]);
  const s = ok(await st.lumumba.call('GET', `/api/suppliers/${row.id}/statement`), 'statement');
  assert.deepEqual(s.lines.map((l) => l.kind), ['fuel', 'offset', 'offset']);
  assert.equal(s.closing, 197500);
  const b = ok(await st.lumumba.call('GET', `/api/account-payables/breakdown/${row.id}`), 'breakdown');
  assert.equal(b.payments.reduce((t, p) => t + p.amount, 0), 2500);
});

test('HQ, fuel the station bought itself: HQ\'s own balance is untouched, the statement shows the station\'s', async () => {
  const h = await atHq();
  assert.deepEqual([h.list, h.page, h.cards], [0, 0, 0], 'not in credit');
  assert.equal(h.closing, 197500);
  const owed = ok(await hq('GET', '/api/hq/station-payables'), 'owed by stations');
  assert.equal(owed.totals.owed, 197500);
});

test('HQ, fuel HQ bought: the list, cards, statement and HQ Suppliers all go down by the ticket', async () => {
  st.lumumba.db.prepare('UPDATE fuel_deliveries SET hq_purchase_item_id = 5').run();
  require('../config/database').defaultDb.prepare("INSERT INTO grn (grn_number, date, supplier_id, supplier_sync_id, supplier_name, total_amount, sync_id, tenant_id) VALUES ('GRN-1', '2026-12-29', ?, ?, 'ENGEN', 200000, 'g1', 'local-only')").run(engen.id, engen.sync_id);
  const h = await atHq();
  assert.deepEqual([h.list, h.closing, h.page, h.cards], [197500, 197500, 197500, 197500]);
  assert.deepEqual(h.lines.map((l) => l.kind), ['offset', 'offset'], 'the delivery is not counted twice');
});

test('another station that buys for itself does not lower HQ\'s balance', async () => {
  delivery('manda', null);
  await ticket('manda', 10);
  assert.equal((await atStation('manda')).balance, 199750);
  const h = await atHq();
  assert.deepEqual([h.list, h.page], [197500, 197500]);
});

test('a period counts only its own tickets, and a deleted ticket puts the money back', async () => {
  const before2026 = ok(await hq('GET', '/api/account-payables?to=2026-01-01'), 'period').find((r) => r.id === engen.id);
  assert.equal(before2026.balance, 0);
  const t = st.lumumba.db.prepare('SELECT id FROM shift_credit_sales ORDER BY id LIMIT 1').get();
  ok(await st.lumumba.call('DELETE', `/api/attendant-shifts/credit-sales/${t.id}`), 'delete');
  assert.equal((await atStation('lumumba')).balance, 199000);
  assert.equal((await atHq()).list, 199000);
});
