#!/usr/bin/env node
// Builds a throw-away TEST database for trying features by hand, separate from
// the real one. Everything goes into <repo>/test-data/ (git-ignored):
//   kelete.db, master.db, tenants/, uploads/, backups/, chat-files/,
//   jwt-secret (its own sign-in key) and LOGINS.txt.
//
//   node ops/test-db/make-test-db.js                  a fuel station (refuses if test-data exists)
//   node ops/test-db/make-test-db.js --reset          delete test-data/ and rebuild
//   node ops/test-db/make-test-db.js --reset --shop   the same, but as a SHOP
//   … --demo  (with either)  adds a week of history for demonstrating:
//             closed pump shifts and till sales for each of the last 6 days,
//             cash reports (one more short), an attendant shortage, HR extras.
//
// Then start the app on it with START-KELETE-TEST.bat (repo root).
//
// The data is created through the app's own routes (sign-up, categories,
// items, opening stock, store → sales transfer, a sale), exactly as a person
// would, so it obeys every rule the app applies. Nothing here can reach the
// live VPS: sync is off and its address points at a closed local port.
//
// Contents, both kinds: drinks, snacks, lubricants (sold at fuel stations
// only) and bread (shops only), each with a barcode on the unit AND on the
// case/pack — plus one item with no barcode.
//   Fuel station: a small forecourt and an open attendant shift per login
//                 (the till refuses every sale without one).
//   Shop:         no forecourt, no shifts. The test cashier has one sale from
//                 YESTERDAY with no cash report, so the cash-report rule shows
//                 at once: the cashier is blocked until it is saved, and Cash
//                 Report lists it for the manager.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const BACKEND = path.join(ROOT, 'backend');
const DIR = path.join(ROOT, 'test-data');
const SHOP = process.argv.includes('--shop');
const DEMO = process.argv.includes('--demo');

const ADMIN = { email: 'admin@test.local', password: 'Test1234!' };
const CASHIER = { email: 'cashier@test.local', password: 'Test1234!' };
// A fuel attendant: the Fuel station right only, no shop rights (fuel stations only).
const ATTENDANT = { email: 'attendant@test.local', password: 'Test1234!' };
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
const db = require(path.join(BACKEND, 'config', 'database'));
const { businessDate } = require(path.join(BACKEND, 'config', 'businessTime'));

function makeClient(base) {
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
  call.as = (t) => { token = t; };
  return call;
}

// Fuel station: a small forecourt and an open attendant shift for each login.
// The till refuses every fuel-station sale without one (routes/orders.js
// NO_OPEN_SHIFT), and a shift needs a nozzle of its own.
async function forecourt(call, adminId, cashierId, attendantId) {
  const petrol = await call('POST', '/api/fuel-grades', { code: 'ULP', name: 'Petrol', selling_price: 31.5, cost_price: 27 });
  const diesel = await call('POST', '/api/fuel-grades', { code: 'DSL', name: 'Diesel', selling_price: 29.8, cost_price: 25.5 });
  const t1 = await call('POST', '/api/tanks', { code: 'T1', name: 'Tank 1', fuel_grade_id: petrol.id, capacity_litres: 30000, current_volume: 12000 });
  const t2 = await call('POST', '/api/tanks', { code: 'T2', name: 'Tank 2', fuel_grade_id: diesel.id, capacity_litres: 30000, current_volume: 15000 });
  const pump = await call('POST', '/api/pumps', { code: 'P1', name: 'Pump 1' });
  const n1 = await call('POST', '/api/pumps/nozzles', { pump_id: pump.id, tank_id: t1.id, code: 'P1-ULP', current_meter_reading: 100000 });
  const n2 = await call('POST', '/api/pumps/nozzles', { pump_id: pump.id, tank_id: t2.id, code: 'P1-DSL', current_meter_reading: 50000 });
  if (DEMO) await fuelHistory(call, attendantId, [n1.id, n2.id]);
  await call('POST', '/api/attendant-shifts/open', { attendant_user_id: adminId, nozzle_ids: [n1.id] });
  await call('POST', '/api/attendant-shifts/open', { attendant_user_id: cashierId, nozzle_ids: [n2.id] });
  // Where the station is, for the weather card on the Station Dashboard.
  await call('PUT', '/api/weather/location', { town: 'Lusaka', lat: -15.4167, lon: 28.2833 });
  return { t1, t2 };
}

// Suppliers (made-up names), so the Suppliers screen has something to show.
// At a fuel station two fuel suppliers deliver into the tanks (that is what
// Account Payables owes them) and one is partly paid.
async function suppliers(call, tanks) {
  const today = businessDate();
  const mk = (b) => call('POST', '/api/suppliers', b);
  const cfl = await mk({ name: 'Copperbelt Fuels Ltd', supplies: 'fuel', tpin: '1000000001', bank_name: 'Zanaco', bank_account: '0011223344', payment_terms: '30 days' });
  const lpl = await mk({ name: 'Lusaka Petroleum Ltd', supplies: 'fuel', tpin: '1000000002', payment_terms: '14 days' });
  await mk({ name: 'Kafue Drinks Distributors', supplies: 'shop', tpin: '1000000003', bank_name: 'Stanbic', bank_account: '9988776655', payment_terms: 'Cash on delivery' });
  await mk({ name: 'Zed Snacks Wholesale', supplies: 'shop', payment_terms: '7 days' });
  // 2026-12-16 — a new supplier is Fuel or Shop goods; "both" is refused
  // since 2026-12-09 (routes/suppliers.js), which broke this script.
  await mk({ name: 'General Supplies Co', supplies: 'shop' });
  if (tanks) {
    // Spread over time so Suppliers shows every case of "when is it due":
    //   Copperbelt (30 days): K108,000 45 days ago, part paid → OVERDUE;
    //                         K108,000 today → due in 30 days.
    //   Lusaka (14 days):     K127,500 10 days ago → due in 4 days.
    const ago = (n) => { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    await call('POST', '/api/fuel-deliveries', { supplier_id: cfl.id, tank_id: tanks.t1.id, delivery_date: ago(45), litres_delivered: 4000, cost_per_litre: 27, invoice_number: 'CFL-0990' });
    await call('POST', '/api/fuel-deliveries', { supplier_id: cfl.id, tank_id: tanks.t1.id, delivery_date: today, litres_delivered: 4000, cost_per_litre: 27, invoice_number: 'CFL-1001' });
    await call('POST', '/api/fuel-deliveries', { supplier_id: lpl.id, tank_id: tanks.t2.id, delivery_date: ago(10), litres_delivered: 5000, cost_per_litre: 25.5, invoice_number: 'LPL-2001' });
    await call('POST', '/api/ap-payments', { supplier_id: cfl.id, supplier_name: 'Copperbelt Fuels Ltd', bank_amount: 100000, date: today });
  }
}

// Shop: one sale by the test cashier, moved to yesterday, with no cash report.
async function yesterdaysUnreportedSale(call) {
  const login = await call('POST', '/api/auth/login', { email: CASHIER.email, password: CASHIER.password });
  call.as(login.token);
  const inv = await call('GET', '/api/inventory');
  const cola = inv.find((p) => p.name === 'COLA 500ML');
  const order = await call('POST', '/api/orders', {
    customer_name: 'Walk-in', subtotal: 20, tax_amount: 0, total_amount: 20, discount: 0,
    amount_received: 20, cash_received: 20, momo_received: 0, bank_received: 0, change_amount: 0,
    payment_method: 'Cash', currency: 'K', k_received: 20,
    items: [{ product_id: cola.id, product_name: cola.name, unit_price: 10, quantity: 2, discount: 0, total_price: 20, unit: 'Bottle' }],
  });
  const orderId = order.id || (order.order && order.order.id);
  const d = new Date(businessDate() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
  const yesterday = d.toISOString().slice(0, 10);
  // Every date the screens read, not only the business day: Cash Report finds
  // a day's cashiers and Expected sales by the order's timestamps.
  db.prepare(`UPDATE orders SET business_date = ?,
      created_at = datetime(created_at, '-1 day'),
      sales_at   = CASE WHEN sales_at IS NULL THEN NULL ELSE datetime(sales_at, '-1 day') END,
      paid_at    = CASE WHEN paid_at  IS NULL THEN NULL ELSE datetime(paid_at,  '-1 day') END
    WHERE id = ?`).run(yesterday, orderId);
  // …and the stock it took out of sales stock (stock cards, bin cards).
  db.prepare("UPDATE stock_movements SET created_at = datetime(created_at, '-1 day'), updated_at = datetime(updated_at, '-1 day') WHERE reference_id = ? AND quantity < 0 AND location = 'sales'").run(orderId);
  return yesterday;
}

// HR & Payroll: salaries, a guard without a login, a cash report where the
// cashier was K150 short (3 days ago), and an advance for the guard.
async function hrSeed(call, cashierId) {
  const staff = await call('GET', '/api/hr/staff');
  const byEmail = (e) => staff.find((s) => s.login_email === e);
  await call('PUT', `/api/hr/staff/${byEmail(ADMIN.email).sync_id}`, { job_title: 'Station Manager', basic_salary: 6500, start_date: '2025-01-06' });
  await call('PUT', `/api/hr/staff/${byEmail(CASHIER.email).sync_id}`, { job_title: 'Cashier', basic_salary: 3500, start_date: '2025-03-01', nrc: '234567/11/1' });
  const guard = await call('POST', '/api/hr/staff', { name: 'Joseph Banda', job_title: 'Guard', basic_salary: 2500, start_date: '2025-05-12', phone: '+260 97 0000000' });
  const d = new Date(businessDate() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 3);
  await call('POST', '/api/cash-reports', {
    // kept inside this month, so it shows on this month's payroll
    date: [d.toISOString().slice(0, 10), businessDate().slice(0, 8) + '01'].sort().pop(), cashier_id: cashierId, initial_change: 0, expenses: 0, pending: 0,
    // Saved the way Cash Report saves a counted drawer: Cash → usd_received + cash.
    total: 850, after_change: 850, expected: 1000, k_expected: 1000, difference: -150, status: 'Short', usd_received: 850, cash: 850, k_received: 0, comment: 'Test data: K150 short',
  });
  await call('POST', '/api/hr/advances', { staff_sync_id: guard.sync_id, kind: 'Advance', amount: 1000, instalments: 2, reason: 'School fees' });
  return guard;
}

// ── Demo week (--demo) ───────────────────────────────────────────────────
const ago = (n) => { const d = new Date(businessDate() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
// The same "random" numbers every build, so the demo always looks the same.
let seed = 7;
const rnd = (lo, hi) => { seed = (seed * 9301 + 49297) % 233280; return lo + Math.floor((seed / 233280) * (hi - lo + 1)); };

// One closed pump shift per day (Test Attendant, both nozzles), opened and
// closed through the app's own routes, then given that day's date and times.
async function fuelHistory(call, attendantId, nozzleIds) {
  for (let n = 6; n >= 1; n--) {
    const day = ago(n);
    await call('POST', '/api/attendant-shifts/open', { attendant_user_id: attendantId, nozzle_ids: nozzleIds });
    const shift = db.prepare("SELECT id FROM attendant_shifts WHERE attendant_user_id = ? AND status = 'Open'").get(attendantId);
    // Before closing: the close books the tank movements on the shift's day.
    db.prepare('UPDATE attendant_shifts SET shift_date = ?, opened_at = ? WHERE id = ?').run(day, day + ' 04:00:00', shift.id);
    const readings = db.prepare('SELECT id, opening_reading, price_per_litre FROM shift_nozzle_readings WHERE shift_id = ? ORDER BY nozzle_id').all(shift.id);
    const litres = [rnd(520, 820), rnd(650, 1000)];
    const gross = readings.reduce((a, r, i) => a + Number((litres[i] * r.price_per_litre).toFixed(2)), 0);
    const mobile = rnd(2, 6) * 500;
    const short = n === 2 ? 200 : 0;   // one day K200 short: shows on HR & Payroll
    await call('POST', '/api/attendant-shifts/' + shift.id + '/close', {
      readings: readings.map((r, i) => ({ id: r.id, closing_reading: r.opening_reading + litres[i] })),
      payment_mobile: mobile, payment_cash: Number((gross - mobile - short).toFixed(2)),
      notes: short ? 'Demo: K200 short' : '',
    });
    db.prepare('UPDATE attendant_shifts SET closed_at = ? WHERE id = ?').run(day + ' 16:00:00', shift.id);
  }
}

// Moves an order (and the stock it took) back n days: every date the screens read.
function backdate(orderId, n, day) {
  const by = '-' + n + ' day';
  db.prepare(`UPDATE orders SET business_date = ?,
      created_at = datetime(created_at, ?),
      sales_at   = CASE WHEN sales_at IS NULL THEN NULL ELSE datetime(sales_at, ?) END,
      paid_at    = CASE WHEN paid_at  IS NULL THEN NULL ELSE datetime(paid_at,  ?) END
    WHERE id = ?`).run(day, by, by, by, orderId);
  db.prepare("UPDATE stock_movements SET created_at = datetime(created_at, ?), updated_at = datetime(updated_at, ?) WHERE reference_id = ? AND quantity < 0 AND location = 'sales'").run(by, by, orderId);
}

// Till sales by Test Cashier for each of the last 6 days and today, and a
// saved cash report for each past day (one K40 short). Only items sold here.
async function shopHistory(call, cashierId) {
  const login = await call('POST', '/api/auth/login', { email: CASHIER.email, password: CASHIER.password });
  call.as(login.token);
  const inv = await call('GET', '/api/inventory');
  const here = ITEMS.filter((it) => it.cat !== (SHOP ? 'lube' : 'bakery'));
  const reported = new Set(db.prepare('SELECT date FROM cash_reports WHERE cashier_id = ? AND deleted_at IS NULL').all(cashierId).map((r) => r.date));
  let casesLeft = 2;
  // A shop stops at yesterday and leaves it unreported, so the cash-report
  // rule shows (the cashier cannot sell today until it is saved).
  for (let n = 6; n >= (SHOP ? 1 : 0); n--) {
    const day = ago(n);
    let dayTotal = 0;
    const dayIds = [];
    const orders = rnd(4, 7);
    for (let o = 0; o < orders; o++) {
      const lines = [];
      for (let l = rnd(1, 3); l > 0; l--) {
        const it = here[rnd(0, here.length - 1)];
        const p = inv.find((x) => x.name === it.name);
        if (!p || lines.some((x) => x.product_id === p.id)) continue;
        const big = !!it.units[1] && casesLeft > 0 && rnd(1, 10) === 1;
        if (big) casesLeft--;
        const [unit, , price] = big ? it.units[1] : it.units[0];
        const qty = big ? 1 : (it.cat === 'lube' ? 1 : rnd(1, 4));
        lines.push({ product_id: p.id, product_name: p.name, unit_price: price, quantity: qty, discount: 0, total_price: price * qty, unit });
      }
      if (!lines.length) continue;
      const total = lines.reduce((a, x) => a + x.total_price, 0);
      const order = await call('POST', '/api/orders', {
        customer_name: 'Walk-in', subtotal: total, tax_amount: 0, total_amount: total, discount: 0,
        amount_received: total, cash_received: total, momo_received: 0, bank_received: 0, change_amount: 0,
        payment_method: 'Cash', currency: 'K', k_received: total, items: lines,
      });
      dayIds.push(order.id || (order.order && order.order.id));
      dayTotal += total;
    }
    // Moved back only once the whole day is sold: at a shop, a past day with
    // sales and no cash report blocks the till.
    if (n > 0) for (const oid of dayIds) backdate(oid, n, day);
    // Save the day's cash report straight away: at a shop the till refuses
    // the next day's sales until it is saved.
    if (n > 0 && !reported.has(day) && !(SHOP && n === 1)) {
      const short = n === 6 ? 40 : 0;
      const counted = dayTotal - short;
      await call('POST', '/api/cash-reports', {
        date: day, cashier_id: cashierId, initial_change: 0, expenses: 0, pending: 0,
        total: counted, after_change: counted, expected: dayTotal, k_expected: dayTotal, difference: -short,
        status: short ? 'Short' : 'OK', usd_received: counted, cash: counted, k_received: 0,
        comment: short ? 'Demo: K40 short' : '',
      });
    }
  }
}

// Shop stock bought on credit from the three shop suppliers (GRNs, dated in
// the past), so their rows show what we owe and when:
//   Kafue Drinks (cash on delivery): one delivery paid, one 3 days ago unpaid → overdue;
//   Zed Snacks (7 days): 12 days ago → overdue; 2 days ago → due in 5 days;
//   General Supplies (no terms): 5 days ago → owed, no due date.
async function shopDeliveries(call) {
  const sup = await call('GET', '/api/suppliers');
  const id = (name) => sup.find((x) => x.name === name).id;
  const inv = await call('GET', '/api/inventory');
  const line = (name, unitIx, qty) => {
    const it = ITEMS.find((x) => x.name === name);
    const p = inv.find((x) => x.name === name);
    const [unit, conv] = it.units[unitIx];
    return { product_id: p.id, product_sync_id: p.sync_id, unit, quantity: qty, unit_price: it.cost * conv };
  };
  const grn = (supplier, days, invoice, items) => call('POST', '/api/grn', {
    supplier_id: id(supplier), date: ago(days), supplier_invoice_number: invoice, notes: 'Demo delivery', items,
  });
  await grn('Kafue Drinks Distributors', 9, 'KDD-3301', [line('COLA 500ML', 1, 5), line('ORANGE SODA 500ML', 1, 3)]);
  await call('POST', '/api/ap-payments', { supplier_id: id('Kafue Drinks Distributors'), supplier_name: 'Kafue Drinks Distributors', cash_amount: 1536, date: ago(9) });
  await grn('Kafue Drinks Distributors', 3, 'KDD-3342', [line('COLA 500ML', 1, 4), line('WATER 750ML', 1, 6)]);
  await grn('Zed Snacks Wholesale', 12, 'ZS-0418', [line('POTATO CHIPS 125G', 1, 2)]);
  await grn('Zed Snacks Wholesale', 2, 'ZS-0431', [line('POTATO CHIPS 125G', 1, 1)]);
  await grn('General Supplies Co', 5, 'GSC-77', [line('ENGINE OIL 15W40 5L', 1, 2), line('WATER 750ML', 1, 10)]);
}

// HR extras: the attendant's salary and an allowance, overtime, leave.
async function hrDemo(call, guard) {
  const staff = await call('GET', '/api/hr/staff');
  const period = businessDate().slice(0, 7);
  const att = staff.find((s) => s.login_email === ATTENDANT.email);
  if (att) {
    await call('PUT', '/api/hr/staff/' + att.sync_id, { job_title: 'Pump Attendant', basic_salary: 3200, start_date: '2025-06-02', nrc: '345678/11/1' });
    await call('POST', '/api/hr/adjustments', { staff_sync_id: att.sync_id, period, kind: 'Allowance', amount: 250, note: 'Transport' });
  }
  const cashier = staff.find((s) => s.login_email === CASHIER.email);
  await call('POST', '/api/hr/adjustments', { staff_sync_id: guard.sync_id, period, kind: 'Overtime', amount: 300, note: 'Night cover, 6 hours' });
  await call('POST', '/api/hr/leave', { staff_sync_id: guard.sync_id, kind: 'Sick', from_date: ago(5), to_date: ago(5), note: 'Clinic' });
  await call('POST', '/api/hr/leave', { staff_sync_id: cashier.sync_id, kind: 'Annual', from_date: ago(-8), to_date: ago(-10), note: 'Family visit' });
}

async function main() {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const call = makeClient(`http://127.0.0.1:${server.address().port}`);

  // Administrator (the first-account setup screen does exactly this).
  const first = await call('POST', '/api/auth/register-first', { firstName: 'Test', lastName: 'Admin', email: ADMIN.email, password: ADMIN.password });
  call.as(first.token);
  await call('PUT', '/api/settings/business', { business_name: BUSINESS, business_type: SHOP ? 'grocery' : 'fuel' });
  const cashier = await call('POST', '/api/users', { firstName: 'Test', lastName: 'Cashier', email: CASHIER.email, password: CASHIER.password, role: 'Cashier', permissions: ['POS', 'CashReport:View', 'CashReport:Add'] });
  const cashierId = cashier.id || (cashier.user && cashier.user.id);
  const attendant = SHOP ? null : await call('POST', '/api/users', { firstName: 'Test', lastName: 'Attendant', email: ATTENDANT.email, password: ATTENDANT.password, role: 'Cashier', permissions: ['Fuel:View', 'Fuel:Add', 'Fuel:Edit', 'Fuel:Delete'] });
  const attendantId = attendant && (attendant.id || (attendant.user && attendant.user.id));
  const tanks = SHOP ? null : await forecourt(call, first.user.id, cashierId, attendantId);
  await suppliers(call, tanks);

  const catId = {};
  // 2026-12-16 — a new category is sold at fuel stations OR shops; "both" is
  // refused since 2026-12-09 (routes/categories.js). Drinks and snacks go to
  // whichever kind of place this test database is.
  for (const c of CATEGORIES) {
    const soldAt = c.sold_at === 'both' ? (SHOP ? 'shop' : 'fuel') : c.sold_at;
    catId[c.key] = (await call('POST', '/api/categories', { name: c.name, color: c.color, sold_at: soldAt })).id;
  }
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
  const guard = await hrSeed(call, cashierId);
  const inv = await call('GET', '/api/inventory');
  const sellable = inv.filter((p) => parseFloat(p.sales_balance) > 0).length;
  if (DEMO) { await shopDeliveries(call); await shopHistory(call, cashierId); call.as(first.token); await hrDemo(call, guard); }
  const owed = SHOP ? (DEMO ? ago(1) : await yesterdaysUnreportedSale(call)) : null;
  server.close();

  const lines = [
    `KELETE TEST DATABASE (${SHOP ? 'SHOP' : 'FUEL STATION'}${DEMO ? ', DEMO WEEK' : ''}) — built ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    `Folder: ${DIR}`,
    '',
    'Open the app at:',
    '  http://shop.localhost:3000   as a branch till (use this to test the till)',
    '  http://localhost:3000        as head office (HQ screens; the till filters nothing there)',
    '',
    'Logins',
    `  Administrator  ${ADMIN.email}  /  ${ADMIN.password}`,
    `  Cashier        ${CASHIER.email}  /  ${CASHIER.password}   (shop cashier: till rights, no fuel)`,
    ...(SHOP ? [] : [`  Attendant      ${ATTENDANT.email}  /  ${ATTENDANT.password}   (fuel attendant: Fuel station right, no shop)`]),
    ...(SHOP ? [
      '  Shop: no attendant shifts needed.',
      `  The cashier sold on ${owed} and no cash report was saved, so the`,
      '  cashier cannot sell until it is: Cash Report shows it under "Cash reports not',
      '  saved yet" — press Open, then Save. The administrator is not blocked.',
      '  At this shop the till hides ENGINE OIL (Lubricants = fuel stations only).',
    ] : [
      '  Both have an attendant shift open (Pump 1), so the till accepts sales.',
      '  If you close one, open a new shift on Attendant Shifts before selling again.',
      '  At this fuel station the till hides BREAD LOAF (Bakery = shops only).',
    ]),
    '',
    'HR & Payroll (menu: HR & Payroll, Administrator only): salaries set; Test Cashier was K150 short',
    '  on a cash report 3 days ago (comes off this month\'s pay); guard Joseph Banda has a K1,000 advance.',
    '',
    ...(DEMO ? [
      'Demo week: the last 6 days have till sales and saved cash reports' + (SHOP ? ' (yesterday left unreported on purpose).' : ','),
      ...(SHOP ? [] : ['  and a closed pump shift each day by Test Attendant (one K200 short, which comes off his pay).']),
      '  Dashboard and Profit show a full week: try the Fuel / Shop / Whole station switch.',
      '',
    ] : []),
    'Items and barcodes (type a barcode into the till search box and press Enter, or scan it)',
    ...ITEMS.flatMap((it) => [
      `  ${it.name}  (stock ${it.stock} ${it.units[0][0]}; ${CATEGORIES.find((c) => c.key === it.cat).name})`,
      ...it.units.map(([u, conv, price, bc]) => `      ${bc || '(no barcode)'.padEnd(13)}  1 ${u}${conv > 1 ? ` = ${conv} ${it.units[0][0]}` : ''}  K${price.toFixed(2)}`),
    ]),
    '',
    `Items with stock: ${sellable} of ${ITEMS.length}`,
    'Rebuild: node ops/test-db/make-test-db.js --reset [--shop]   (close the TEST BACKEND window first)',
  ];
  fs.writeFileSync(path.join(DIR, 'LOGINS.txt'), lines.join('\r\n') + '\r\n');
  console.log('\n' + lines.join('\n') + '\n\n✓ Test database ready. Start it with START-KELETE-TEST.bat\n');
  process.exit(0);
}

main().catch((e) => die(e.message));
