#!/usr/bin/env node
// Builds a throw-away TEST database for trying features by hand, separate from
// the real one. Everything goes into <repo>/test-data/ (git-ignored):
//   kelete.db, master.db, tenants/, uploads/, backups/, chat-files/,
//   jwt-secret (its own sign-in key) and LOGINS.txt.
//
//   node ops/test-db/make-test-db.js           build it (refuses if it exists)
//   node ops/test-db/make-test-db.js --reset   delete test-data/ and rebuild
//
// Then start the app on it with START-KELETE-TEST.bat (repo root).
//
// The data is created through the app's own routes (sign-up, categories,
// items, opening stock, store → sales transfer), exactly as a person would,
// so it obeys every rule the app applies. Nothing here can reach the live
// VPS: sync is off and its address points at a closed local port.
//
// Contents: a fuel station (the default type) with a small forecourt and an
// open shift per login, and a shop side with drinks, snacks and lubricants —
// each with a barcode on the unit AND on the case/pack, for the
// barcode-per-unit feature — plus one item with no barcode.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const BACKEND = path.join(ROOT, 'backend');
const DIR = path.join(ROOT, 'test-data');

const ADMIN = { email: 'admin@test.local', password: 'Test1234!' };
const CASHIER = { email: 'cashier@test.local', password: 'Test1234!' };
const BUSINESS = 'KELETE TEST DATA';
const SIV_PASSWORD = '108120'; // the store → sales bulk transfer's built-in password (routes/products.js)

// Barcodes use the 200–299 "in-store" EAN range, which no manufacturer is
// given, so they can never be mistaken for a real product's barcode.
const CATEGORIES = [
  { key: 'drinks', name: 'Drinks', color: '#0e7490', sold_at: 'both' },
  { key: 'snacks', name: 'Snacks', color: '#b45309', sold_at: 'both' },
  { key: 'lube', name: 'Lubricants', color: '#4338ca', sold_at: 'fuel' },
  { key: 'bakery', name: 'Bakery', color: '#6d28d9', sold_at: 'shop' },
];
const ITEMS = [
  { name: 'COLA 500ML', cat: 'drinks', cost: 8, stock: 240,
    units: [['Bottle', 1, 10, '2000000000015'], ['Case', 24, 220, '2000000000022']] },
  { name: 'ORANGE SODA 500ML', cat: 'drinks', cost: 8, stock: 120,
    units: [['Bottle', 1, 10, '2000000000039'], ['Case', 24, 220, '2000000000046']] },
  { name: 'WATER 750ML', cat: 'drinks', cost: 4, stock: 144,
    units: [['Bottle', 1, 6, '2000000000053'], ['Pack', 12, 66, '2000000000060']] },
  { name: 'POTATO CHIPS 125G', cat: 'snacks', cost: 9, stock: 96,
    units: [['pcs', 1, 13, '2000000000077'], ['Box', 48, 600, '2000000000084']] },
  { name: 'ENGINE OIL 15W40 5L', cat: 'lube', cost: 380, stock: 16,
    units: [['Can', 1, 480, '2000000000091'], ['Box', 4, 1880, '2000000000107']] },
  // No barcode at all: still sold by tapping it, or by scanning its item code.
  { name: 'BREAD LOAF', cat: 'bakery', cost: 12, stock: 30,
    units: [['pcs', 1, 16, null]] },
];

function die(msg) { console.error('\n✖ ' + msg + '\n'); process.exit(1); }

// ── 1. a fresh, empty test-data folder ───────────────────────────────────
if (!fs.existsSync(path.join(BACKEND, 'node_modules'))) die('Backend packages are missing. Run START-KELETE.bat once first (or: cd backend && npm install).');
if (fs.existsSync(DIR)) {
  if (!process.argv.includes('--reset')) die(`${DIR} already exists. Use --reset to delete it and build a fresh one.`);
  if (path.basename(DIR) !== 'test-data' || path.dirname(DIR) !== ROOT) die('Refusing to delete an unexpected folder: ' + DIR);
  fs.rmSync(DIR, { recursive: true, force: true });
}
fs.mkdirSync(DIR, { recursive: true });
const jwtSecret = crypto.randomBytes(48).toString('hex');
fs.writeFileSync(path.join(DIR, 'jwt-secret'), jwtSecret);

// ── 2. point the app at it, with nothing able to phone home ─────────────
Object.assign(process.env, {
  KELETE_NO_AUTOSTART: '1',
  DB_PATH: path.join(DIR, 'kelete.db'),
  MASTER_DB_PATH: path.join(DIR, 'master.db'),
  TENANTS_DIR: path.join(DIR, 'tenants'),
  UPLOADS_DIR: path.join(DIR, 'uploads'),
  CHAT_FILES_DIR: path.join(DIR, 'chat-files'),
  KELETE_BACKUP_DIR: path.join(DIR, 'backups'),
  JWT_SECRET: jwtSecret,
  VPS_URL: 'http://127.0.0.1:9',
  CB_ACTIVATE_URL: 'http://127.0.0.1:9/activate',
  KELETE_FUEL_SYNC: 'off',
});
for (const k of ['ELECTRON_USER_DATA', 'PORT', 'TENANT_PORT']) delete process.env[k];
// An empty master.db up front: otherwise config/masterDb.js's one-time
// "rescue" copies the REAL <repo>/master.db (HQ data) into a new location.
fs.writeFileSync(process.env.MASTER_DB_PATH, '');
// backend/.env must not override the paths above.
require(path.join(BACKEND, 'node_modules', 'dotenv')).config = () => ({ parsed: {} });

const { app } = require(path.join(BACKEND, 'server.js'));

async function main() {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let token = null;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status}: ${text.slice(0, 300)}`);
    return json;
  };

  // Administrator (the first-account setup screen does exactly this).
  const first = await call('POST', '/api/auth/register-first', { firstName: 'Test', lastName: 'Admin', email: ADMIN.email, password: ADMIN.password });
  token = first.token;
  await call('PUT', '/api/settings/business', { business_name: BUSINESS });
  const cashier = await call('POST', '/api/users', { firstName: 'Test', lastName: 'Cashier', email: CASHIER.email, password: CASHIER.password, role: 'Cashier', permissions: ['POS'] });

  // A small forecourt, and an open attendant shift for each login: the till
  // refuses every sale without one (routes/orders.js NO_OPEN_SHIFT), and a
  // shift needs a nozzle of its own. Same setup as test/helpers/fixtures.js.
  const petrol = await call('POST', '/api/fuel-grades', { code: 'ULP', name: 'Petrol', selling_price: 31.5, cost_price: 27 });
  const diesel = await call('POST', '/api/fuel-grades', { code: 'DSL', name: 'Diesel', selling_price: 29.8, cost_price: 25.5 });
  const t1 = await call('POST', '/api/tanks', { code: 'T1', name: 'Tank 1', fuel_grade_id: petrol.id, capacity_litres: 30000, current_volume: 12000 });
  const t2 = await call('POST', '/api/tanks', { code: 'T2', name: 'Tank 2', fuel_grade_id: diesel.id, capacity_litres: 30000, current_volume: 15000 });
  const pump = await call('POST', '/api/pumps', { code: 'P1', name: 'Pump 1' });
  const n1 = await call('POST', '/api/pumps/nozzles', { pump_id: pump.id, tank_id: t1.id, code: 'P1-ULP', current_meter_reading: 100000 });
  const n2 = await call('POST', '/api/pumps/nozzles', { pump_id: pump.id, tank_id: t2.id, code: 'P1-DSL', current_meter_reading: 50000 });
  const adminId = first.user.id;
  const cashierId = cashier.id || (cashier.user && cashier.user.id);
  await call('POST', '/api/attendant-shifts/open', { attendant_user_id: adminId, nozzle_ids: [n1.id] });
  await call('POST', '/api/attendant-shifts/open', { attendant_user_id: cashierId, nozzle_ids: [n2.id] });

  const catId = {};
  for (const c of CATEGORIES) catId[c.key] = (await call('POST', '/api/categories', { name: c.name, color: c.color, sold_at: c.sold_at })).id;

  let n = 1;
  for (const it of ITEMS) {
    const [base] = it.units;
    await call('POST', '/api/products', {
      code: `RS${String(9000 + n++)}`, name: it.name, category_id: catId[it.cat],
      cost_price: it.cost, current_stock: it.stock, min_stock: 5,
      units: it.units.map(([name, conv, price, barcode], i) => ({ name, conv, price, is_base: i === 0, ...(barcode ? { barcode } : {}) })),
      unit: base[0], selling_price: base[2],
    });
  }
  // Opening stock lands in the store; the till sells from sales stock.
  await call('POST', '/api/products/bulk-siv-store-to-sales', { password: SIV_PASSWORD });

  const inv = await call('GET', '/api/inventory');
  const sellable = (Array.isArray(inv) ? inv : []).filter((p) => parseFloat(p.sales_balance) > 0).length;
  server.close();

  const lines = [
    `KELETE TEST DATABASE — built ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    `Folder: ${DIR}`,
    '',
    'Logins',
    `  Administrator  ${ADMIN.email}  /  ${ADMIN.password}`,
    `  Cashier        ${CASHIER.email}  /  ${CASHIER.password}`,
    '  Both have an attendant shift open (Pump 1), so the till accepts sales.',
    '  If you close one, open a new shift on Attendant Shifts before selling again.',
    '',
    'Items and barcodes (type a barcode into the till and press Enter, or scan it)',
    ...ITEMS.flatMap((it) => [
      `  ${it.name}  (stock ${it.stock} ${it.units[0][0]})`,
      ...it.units.map(([u, conv, price, bc]) => `      ${bc || '(no barcode)'.padEnd(13)}  1 ${u}${conv > 1 ? ` = ${conv} ${it.units[0][0]}` : ''}  K${price.toFixed(2)}`),
    ]),
    '',
    `Items with stock at the till: ${sellable} of ${ITEMS.length}`,
  ];
  fs.writeFileSync(path.join(DIR, 'LOGINS.txt'), lines.join('\r\n') + '\r\n');
  console.log('\n' + lines.join('\n') + '\n\n✓ Test database ready. Start it with START-KELETE-TEST.bat\n');
  process.exit(0);
}

main().catch((e) => die(e.message));
