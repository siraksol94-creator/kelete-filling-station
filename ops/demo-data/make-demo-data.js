#!/usr/bin/env node
// Demo data for trying Kelete on a PC — never for a live branch.
//
//   node ops/demo-data/make-demo-data.js
//
// Makes two NEW databases in the demo-data folder at the top of the project:
//   demo-data/fuel.db  — "Kelete Lumumba Road" filling station
//   demo-data/shop.db  — "Kelete Mini Mart" grocery shop
//   demo-data/hq/      — Head Office: its own book, plus COPIES of the two
//                        above as its branches "lumumba" and "minimart"
// each with two weeks of trading: staff, items, suppliers, customers, fuel
// grades, tanks, pumps, shifts, deliveries, goods received, sales, credit and
// 1Card tickets, expenses, payments and cash reports.
//
// Everything goes in through the app's own API, so the data is what the
// screens themselves would have saved. Each day is made "now" and then moved
// back to its own date and hour. The script refuses to touch a database that
// already exists, never connects to anything but this PC, and never reads or
// changes any other database. Start the app on one of them with
// ops\demo-data\RUN-DEMO.bat fuel   (or shop, or hq).
//
// Sign in as admin@kelete.test / Kelete2026!  (staff: see STAFF below).

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'demo-data');
const DAYS = 14;
const ADMIN = { email: 'admin@kelete.test', password: 'Kelete2026!' };
const STAFF_PASSWORD = 'Kelete2026!';

// ── parent: one child process per database (the app holds one DB per process)
if (!process.argv.includes('--one')) {
  fs.mkdirSync(OUT, { recursive: true });
  const replace = process.argv.includes('--replace');
  for (const kind of ['fuel', 'shop']) {
    const file = path.join(OUT, `${kind}.db`);
    if (fs.existsSync(file)) {
      if (!replace) { console.log(`• ${kind}.db already exists — kept as it is (add --replace to make it again).`); continue; }
      const keep = `${file}.old-${Date.now()}`;
      for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(file + ext)) fs.renameSync(file + ext, keep + ext);
      console.log(`• the old ${kind}.db was renamed to ${path.basename(keep)}`);
    }
    console.log(`• making ${kind}.db …`);
    const r = spawnSync(process.execPath, [__filename, '--one', kind, file], { stdio: 'inherit', cwd: path.join(ROOT, 'backend') });
    if (r.status !== 0) { console.error(`✗ ${kind}.db failed — nothing else was touched.`); process.exit(1); }
  }
  // Head Office: its own book + copies of the two branches (never the originals)
  const hqDir = path.join(OUT, 'hq');
  if (fs.existsSync(path.join(hqDir, 'hq.db')) && !replace) {
    console.log('• hq already exists — kept as it is (add --replace to make it again).');
  } else {
    if (fs.existsSync(hqDir)) {
      const keep = `${hqDir}.old-${Date.now()}`;
      fs.renameSync(hqDir, keep);
      console.log(`• the old hq folder was renamed to ${path.basename(keep)}`);
    }
    console.log('• making hq (Head Office with the two branches) …');
    const r = spawnSync(process.execPath, [__filename, '--one', 'hq', path.join(hqDir, 'hq.db')], { stdio: 'inherit', cwd: path.join(ROOT, 'backend') });
    if (r.status !== 0) { console.error('✗ hq failed — nothing else was touched.'); process.exit(1); }
  }
  console.log('\nDone. Start one with:  ops\\demo-data\\RUN-DEMO.bat fuel   (or shop, or hq)');
  console.log(`Sign in: ${ADMIN.email} / ${ADMIN.password}`);
  process.exit(0);
}

// ── child: build one database ────────────────────────────────────────────────
const KIND = process.argv[process.argv.indexOf('--one') + 1];
const FILE = process.argv[process.argv.indexOf('--one') + 2];
if (fs.existsSync(FILE)) { console.error('refusing: database already exists'); process.exit(1); }
const FILES = KIND === 'hq' ? path.dirname(FILE) : FILE.replace(/\.db$/, '-files');
const crypto = require('crypto');
Object.assign(process.env, {
  KELETE_NO_AUTOSTART: '1', NODE_ENV: 'production',
  DB_PATH: FILE,
  MASTER_DB_PATH: path.join(FILES, 'master.db'), TENANTS_DIR: path.join(FILES, 'tenants'),
  ...(KIND === 'hq' ? { UPLOADS_DIR: path.join(FILES, 'uploads') } : {}),
  UPLOADS_DIR: path.join(FILES, 'uploads'), CHAT_FILES_DIR: path.join(FILES, 'chat-files'),
  KELETE_BACKUP_DIR: path.join(FILES, 'backups'),
  JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  VPS_URL: 'http://127.0.0.1:9', CB_ACTIVATE_URL: 'http://127.0.0.1:9/activate',
});
for (const k of ['ELECTRON_USER_DATA', 'PORT', 'TENANT_PORT']) delete process.env[k];
fs.mkdirSync(FILES, { recursive: true });
// Only this PC: any outbound connection throws.
require(path.join(ROOT, 'backend/test/helpers/harness')).installNetworkGuard();

const http = require('http');
// Head Office runs on the multi-branch server (its HQ routes live only there);
// its first Administrator is made the way a fresh setup does it.
if (KIND === 'hq') process.env.KELETE_ALLOW_WEB_SETUP = '1';
const { app } = require(path.join(ROOT, KIND === 'hq' ? 'backend/server-tenant.js' : 'backend/server.js'));
const db = require(path.join(ROOT, 'backend/config/database'));

// deterministic "random" so every run gives the same data
let seed = KIND === 'fuel' ? 7 : 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + rnd() * (b - a);
const int = (a, b) => Math.floor(between(a, b + 1));
const r2 = (n) => Math.round(n * 100) / 100;

let base;
async function call(method, p, body, token) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) {}
  if (res.status >= 300) throw new Error(`${method} ${p} → ${res.status} ${text.slice(0, 300)}`);
  return json;
}
const login = async (email, password = STAFF_PASSWORD) => (await call('POST', '/api/auth/login', { email, password })).token;

// ── moving a day back in time ────────────────────────────────────────────────
// Every row written since `mark` gets its dates moved: date-and-time columns by
// the exact minutes, date-only columns by whole days. Nothing before `mark` is
// changed, so a later day never moves an earlier one.
const SKIP = new Set(['sync_config', 'schema_migrations', 'sqlite_sequence', 'business_settings', 'migrations', 'audit_log']);
function tables() {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
    .map((t) => t.name).filter((t) => !SKIP.has(t))
    .map((t) => {
      let cols = [];
      try { cols = db.prepare(`PRAGMA table_info("${t}")`).all(); } catch (_) {}
      const dateCols = cols.map((c) => c.name).filter((c) => /(^|_)(at|date|time|day|on)$|date/i.test(c) && !/expiry|expire|valid_until/i.test(c));
      return { t, dateCols };
    })
    .filter((x) => x.dateCols.length);
}
let TABLES = null;
function mark() {
  TABLES = TABLES || tables();
  const m = {};
  for (const { t } of TABLES) { try { m[t] = db.prepare(`SELECT COALESCE(MAX(rowid),0) AS m FROM "${t}"`).get().m; } catch (_) { m[t] = 0; } }
  return m;
}
// A date-only value is moved only when it says "today": a sale the app put on
// an earlier, still-open day already carries that (moved) day.
function moveSince(m, minutes, days) {
  if (!minutes && !days) return;
  const today = zambiaToday();
  TABLES = tables();
  const isDT = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][ T][0-9]*'";
  const isD = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'";
  db.transaction(() => {
    for (const { t, dateCols } of TABLES) {
      const sets = dateCols.map((c) => `"${c}" = CASE
          WHEN "${c}" ${isDT} AND instr("${c}", 'T') > 0 THEN strftime('%Y-%m-%dT%H:%M:%fZ', "${c}", '${minutes} minutes')
          WHEN "${c}" ${isDT} THEN datetime("${c}", '${minutes} minutes')
          WHEN "${c}" ${isD} AND "${c}" = '${today}' THEN date("${c}", '${days} days')
          ELSE "${c}" END`).join(', ');
      try { db.prepare(`UPDATE "${t}" SET ${sets} WHERE rowid > ?`).run(m[t] || 0); } catch (e) { /* views / odd tables */ }
    }
  })();
}
// Run fn as if it were `daysAgo` days back at hh:mm Zambian time.
const ZM = 120; // UTC+2
function zambiaToday() { return new Date(Date.now() + ZM * 60000).toISOString().slice(0, 10); }
function zambiaDay(daysAgo) { return new Date(Date.now() + ZM * 60000 - daysAgo * 86400000).toISOString().slice(0, 10); }
async function at(daysAgo, hh, mm, fn) {
  const m = mark();
  const now = new Date();
  const target = new Date(`${zambiaToday()}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  target.setUTCDate(target.getUTCDate() - daysAgo);
  let targetUtc = new Date(target.getTime() - ZM * 60000);
  if (targetUtc > now) targetUtc = now; // today: nothing in the future
  const out = await fn();
  moveSince(m, Math.round((targetUtc - now) / 60000), -daysAgo);
  return out;
}

// ── shared set-up ────────────────────────────────────────────────────────────
async function setup(businessName, businessType) {
  await call('POST', '/api/auth/register-first', { firstName: 'Paul', lastName: 'Admin', email: ADMIN.email, password: ADMIN.password });
  const T = await login(ADMIN.email, ADMIN.password);
  const biz = { business_name: businessName, business_type: businessType, currency_mode: 'K', payment_methods: 'cash_momo_bank', phone: '+260 211 000 000', address: businessType === 'fuel' ? 'Lumumba Road, Lusaka' : 'Cairo Road, Lusaka' };
  await call('PUT', '/api/settings/business', biz, T);
  await call('PUT', '/api/settings/business', biz, T); // the first save only creates the row
  return T;
}
async function user(T, firstName, lastName, email, role, permissions) {
  await call('POST', '/api/users', { firstName, lastName, email, password: STAFF_PASSWORD, phone: '', role, permissions }, T);
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  return { ...u, token: await login(email) };
}
async function mainCat(T, name) { const r = await call('POST', '/api/main-categories', { name, color: '#0b3d5c' }, T); return r.id; }
async function cat(T, name, mainId, soldAt, color = '#0e7490') { const r = await call('POST', '/api/categories', { name, color, main_category_id: mainId, sold_at: soldAt }, T); return r.id; }
async function item(T, code, name, categoryId, cost, sell, stock, unit = 'pcs') {
  const p = await call('POST', '/api/products', { code, name, category_id: categoryId, cost_price: cost, selling_price: sell, current_stock: stock, min_stock: Math.max(3, Math.round(stock / 8)), unit }, T);
  return db.prepare('SELECT * FROM products WHERE id = ?').get(p.id);
}
async function supplier(T, name, type, supplies, terms, tpin = '') {
  return call('POST', '/api/suppliers', { name, type, phone: '+260 97 ' + int(1000000, 9999999), email: '', address: 'Lusaka', contact_person: pick(['Mr Banda', 'Mrs Phiri', 'Mr Mwale', 'Ms Tembo']), supplies, tpin, payment_terms: terms }, T);
}
async function customer(T, name, limit) {
  return call('POST', '/api/customers', { name, type: 'Credit', phone: '+260 96 ' + int(1000000, 9999999), email: '', address: 'Lusaka', tpin: '', credit_limit: limit, payment_terms_days: 30, credit_status: 'Active' }, T);
}
async function sale(token, lines, method = 'Cash', customerName = 'Walk-in') {
  const items = lines.map(([p, q]) => ({ product_id: p.id, product_name: p.name, quantity: q, unit_price: p.selling_price, total_price: r2(q * p.selling_price) }));
  const total = r2(items.reduce((s, i) => s + i.total_price, 0));
  return call('POST', '/api/orders', { items, payment_method: method, customer_name: customerName, tax_rate: 0, tax_amount: 0, discount: 0, subtotal: total, total_amount: total, amount_received: total }, token);
}
async function expense(T, description, amount, category = 'Other', cashierId = 0) {
  return call('POST', '/api/payment-vouchers', { paid_to: description.split(' — ')[0], description, category, amount, date: zambiaToday(), paid_from: 'Cash Drawer', cashier_id: cashierId, usd_amount: amount }, T);
}
async function grn(T, supplierId, lines, notes = '') {
  return call('POST', '/api/grn', { supplier_id: supplierId, date: zambiaToday(), notes, items: lines.map(([p, q, cost]) => ({ product_id: p.id, quantity: q, unit_price: cost ?? p.cost_price, expiry_date: null })) }, T);
}

// ── the filling station ──────────────────────────────────────────────────────
async function fuelStation() {
  const T = await setup('Kelete Lumumba Road', 'fuel');
  const staff = {
    manager: await user(T, 'Grace', 'Mulenga', 'manager@kelete.test', 'Manager', ['All']),
    att: [
      await user(T, 'John', 'Banda', 'john@kelete.test', 'Cashier', ['POS', 'Sales']),
      await user(T, 'Mary', 'Phiri', 'mary@kelete.test', 'Cashier', ['POS', 'Sales']),
      await user(T, 'Peter', 'Zulu', 'peter@kelete.test', 'Cashier', ['POS', 'Sales']),
      await user(T, 'Ruth', 'Mwale', 'ruth@kelete.test', 'Cashier', ['POS', 'Sales']),
    ],
  };
  const out = {};
  await at(DAYS + 1, 8, 0, async () => {
    const mFs = await mainCat(T, 'Filling Station');
    const cFuel = await cat(T, 'Fuel', mFs, 'fuel', '#b45309');
    const cLub = await cat(T, 'Lubricants', mFs, 'fuel', '#0e7490');
    const cCar = await cat(T, 'Car care', mFs, 'fuel', '#475569');
    const cDrinks = await cat(T, 'Drinks & snacks', mFs, 'fuel', '#16a34a');
    // Petrol is set up on Fuel Grades; Diesel 50 in Item Details (both ways work).
    const petrol = await call('POST', '/api/fuel-grades', { code: 'ULP', name: 'Petrol', selling_price: 29.5, cost_price: 26.8 }, T);
    await item(T, 'D50', 'Diesel 50', cFuel, 25.4, 28.1, 0, 'L');
    const diesel = db.prepare("SELECT * FROM fuel_grades WHERE code = 'D50'").get();
    if (!diesel) throw new Error('Diesel 50 from Item Details did not become a fuel grade');
    const tank = async (code, name, g, vol) => call('POST', '/api/tanks', { code, name, fuel_grade_id: g.id, capacity_litres: 30000, current_volume: vol }, T);
    const t1 = await tank('T1', 'Tank 1 — Petrol', petrol, 18000);
    const t2 = await tank('T2', 'Tank 2 — Diesel 50', diesel, 21000);
    const nozzles = [];
    for (const [pc, pn] of [['P1', 'Pump 1'], ['P2', 'Pump 2']]) {
      const pump = await call('POST', '/api/pumps', { code: pc, name: pn }, T);
      nozzles.push(await call('POST', '/api/pumps/nozzles', { pump_id: pump.id, tank_id: t1.id, code: `${pc}-ULP`, current_meter_reading: pc === 'P1' ? 482113 : 391870 }, T));
      nozzles.push(await call('POST', '/api/pumps/nozzles', { pump_id: pump.id, tank_id: t2.id, code: `${pc}-D50`, current_meter_reading: pc === 'P1' ? 655402 : 517338 }, T));
    }
    const P = {
      oil: await item(T, 'LUB001', 'Engine Oil 15W-40 5L', cLub, 410, 550, 24),
      oil1: await item(T, 'LUB002', 'Engine Oil 5W-30 1L', cLub, 95, 145, 40),
      atf: await item(T, 'LUB003', 'ATF Gear Oil 1L', cLub, 88, 130, 18),
      coolant: await item(T, 'LUB004', 'Coolant 5L', cLub, 160, 230, 15),
      brake: await item(T, 'LUB005', 'Brake Fluid 500ml', cLub, 45, 75, 20),
      wiper: await item(T, 'CC001', 'Wiper Blades (pair)', cCar, 80, 140, 12),
      freshener: await item(T, 'CC002', 'Car Air Freshener', cCar, 18, 35, 30),
      water: await item(T, 'DS001', 'Water 500ml', cDrinks, 4, 8, 120),
      coke: await item(T, 'DS002', 'Coca-Cola 500ml', cDrinks, 9, 15, 96),
      chips: await item(T, 'DS003', 'Crisps 50g', cDrinks, 6, 10, 40),
    };
    const sup = {
      puma: await supplier(T, 'Puma Energy Zambia', 'Fuel', 'fuel', '30 days', '1001234567'),
      engen: await supplier(T, 'Engen Petroleum Zambia', 'Fuel', 'fuel', '30 days', '1002345678'),
      lub: await supplier(T, 'Lusaka Lubricants Ltd', 'Lubricants', 'shop', '14 days'),
      bev: await supplier(T, 'Varun Beverages Zambia', 'Drinks', 'shop', 'Cash on delivery'),
    };
    const cust = {
      zambeef: await customer(T, 'Zambeef Transport', 250000),
      council: await customer(T, 'Lusaka City Council Fleet', 150000),
      mwila: await customer(T, 'Mwila Haulage', 90000),
    };
    Object.assign(out, { petrol, diesel, t1, t2, nozzles, P, sup, cust });
  });
  const { petrol, diesel, t1, t2, nozzles, P, sup, cust } = out;
  const price = { [petrol.id]: 29.5, [diesel.id]: 28.1 };
  const pumps = [[nozzles[0], nozzles[1]], [nozzles[2], nozzles[3]]];
  let refused = 0;

  async function shift(daysAgo, hh, attendant, pumpNozzles, type, closeIt = true) {
    let sh;
    await at(daysAgo, hh, 2, async () => {
      sh = await call('POST', '/api/attendant-shifts/open', { attendant_user_id: attendant.id, nozzle_ids: pumpNozzles.map((n) => n.id), shift_type: type }, T);
    });
    // tickets and shop sales through the shift
    for (let k = 0; k < int(1, 3); k++) {
      await at(daysAgo, hh + 1 + k * 2, int(0, 59), async () => {
        const c = pick([cust.zambeef, cust.council, cust.mwila]);
        const g = rnd() < 0.7 ? diesel : petrol;
        await call('POST', `/api/attendant-shifts/${sh.id}/credit-sales`, { payment_method: 'Credit', customer_id: c.id, customer_name: c.name, fuel_grade_id: g.id, litres: int(40, 220), price_per_litre: price[g.id], vehicle_registration: pick(['ABK 2231', 'BAD 7714', 'ALB 552', 'BAZ 9081', 'ACD 3340']) }, T)
          // past its credit limit: the app refuses, and the truck pays cash instead
          .catch((e) => { if (!/credit limit|on hold/i.test(e.message)) throw e; refused += 1; });
      });
    }
    if (rnd() < 0.6) {
      await at(daysAgo, hh + 3, int(0, 59), async () => {
        const g = rnd() < 0.5 ? diesel : petrol;
        await call('POST', `/api/attendant-shifts/${sh.id}/credit-sales`, { payment_method: '1Card', supplier_id: pick([sup.puma, sup.engen]).id, customer_name: pick(['Truck BAD 1234', 'Bus ALT 900', 'Van ABZ 4410']), card_number: String(int(1000, 9999)), fuel_grade_id: g.id, litres: int(50, 150), price_per_litre: price[g.id] }, T);
      });
    }
    for (let k = 0; k < int(3, 7); k++) {
      await at(daysAgo, hh + int(0, 6), int(0, 59), async () => {
        const lines = [[pick([P.oil1, P.water, P.coke, P.chips, P.freshener, P.brake, P.atf]), int(1, 3)]];
        if (rnd() < 0.3) lines.push([pick([P.coke, P.water, P.chips]), 1]);
        if (rnd() < 0.1) lines.push([pick([P.oil, P.coolant, P.wiper]), 1]);
        await sale(attendant.token, lines, rnd() < 0.75 ? 'Cash' : 'Mobile Money');
      });
    }
    if (!closeIt) return sh;
    await at(daysAgo, hh + 7, 55, async () => {
      const detail = await call('GET', `/api/attendant-shifts/${sh.id}`, undefined, T);
      const readings = detail.readings.map((r) => ({ id: r.id, closing_reading: r2(Number(r.opening_reading) + between(r.fuel_grade_id === diesel.id ? 300 : 350, r.fuel_grade_id === diesel.id ? 650 : 700)) }));
      // what the attendant hands in: mostly right, sometimes a little short
      let gross = 0;
      for (const rd of readings) { const b = detail.readings.find((x) => x.id === rd.id); gross += (rd.closing_reading - b.opening_reading) * Number(b.price_per_litre); }
      const tickets = (detail.credit_sales || []).reduce((s, c) => s + Number(c.amount || 0), 0);
      const mobile = r2(gross * between(0.08, 0.18));
      const swipes = r2(gross * between(0.03, 0.08));
      const short = rnd() < 0.25 ? -int(20, 300) : rnd() < 0.1 ? int(5, 50) : 0;
      // plus the till sales made on the shift (lubricants, drinks): their cash is handed in too
      const pos = require(path.join(ROOT, 'backend/services/shiftPos')).posOnShifts(db, [sh.id]);
      const cash = r2(gross + pos.gross - pos.momo - pos.bank - pos.credit - tickets - mobile - swipes + short);
      await call('POST', `/api/attendant-shifts/${sh.id}/close`, { readings, payment_cash: cash, payment_mobile: mobile, payment_swipes: swipes }, T);
    });
    return sh;
  }

  for (let d = DAYS; d >= 0; d--) {
    // deliveries every few days, in the morning before the shift change
    if (d % 3 === 1 || d === DAYS) {
      await at(d, 9, 30, async () => {
        await call('POST', '/api/fuel-deliveries', { supplier_id: sup.puma.id, tank_id: t1.id, delivery_date: zambiaToday(), litres_delivered: 6500, cost_per_litre: 26.8, invoice_number: `PUMA-${int(40000, 49999)}` }, T);
      });
    }
    if (d % 4 === 2 || d === DAYS) {
      await at(d, 10, 15, async () => {
        await call('POST', '/api/fuel-deliveries', { supplier_id: sup.engen.id, tank_id: t2.id, delivery_date: zambiaToday(), litres_delivered: 8000, cost_per_litre: 25.4, invoice_number: `ENG-${int(10000, 19999)}` }, T);
      });
    }
    if (d % 4 === 3) {
      await at(d, 11, 0, () => grn(T, sup.lub.id, [[P.oil, 6], [P.oil1, 24], [P.atf, 18], [P.coolant, 6], [P.brake, 18]], 'Lubricants'));
      await at(d, 11, 20, () => grn(T, sup.bev.id, [[P.water, 48], [P.coke, 48], [P.chips, 24], [P.freshener, 20]], 'Drinks and snacks'));
    }
    const today = d === 0;
    // day shift 06:00–14:00, night shift 14:00–22:00, one attendant per pump
    await shift(d, 6, staff.att[0], pumps[0], 'DAY');
    // today: John closed early (a short shift), Mary's day shift is still open
    await shift(d, 6, staff.att[1], pumps[1], 'DAY', !today);
    if (!today) {
      await shift(d, 14, staff.att[2], pumps[0], 'NIGHT');
      await shift(d, 14, staff.att[3], pumps[1], 'NIGHT');
    }
    if (rnd() < 0.5) await at(d, 12, 30, () => expense(T, pick(['ZESCO — electricity tokens', 'Cleaning materials', 'Generator diesel top-up', 'Staff lunch', 'Forecourt repairs']), int(150, 900), 'Other'));
    if (d === 7) await at(d, 15, 0, () => call('POST', '/api/ap-payments', { supplier_id: sup.puma.id, supplier_name: 'Puma Energy Zambia', bank_amount: 250000, date: zambiaToday(), description: 'Part payment — November deliveries' }, T));
    // the fleets settle part of their account every week
    if (d % 7 === 5) {
      for (const [c, amt] of [[cust.zambeef, 60000], [cust.council, 35000], [cust.mwila, 25000]]) {
        await at(d, 15, 30, () => call('POST', '/api/customer-payments', { customer_id: c.id, payment_date: zambiaToday(), reference: `EFT ${int(80000, 89999)}`, notes: 'Fleet account', bank_amount: amt }, T));
      }
    }
    if (d === 0 && refused) console.log(`   (${refused} credit ticket(s) refused at the credit limit, as the app should)`);
    if (d >= 2 && d <= DAYS) await at(d, 23, 0, () => call('POST', `/api/fuel-day-approvals/${zambiaToday()}/approve`, { notes: 'Checked' }, T)).catch((e) => console.log('   (approval skipped: ' + e.message.slice(0, 120) + ')'));
  }
  await hrDemo(T, [['manager@kelete.test', 9000, 'Station Manager'], ['john@kelete.test', 3500, 'Pump Attendant'], ['mary@kelete.test', 3500, 'Pump Attendant'],
    ['peter@kelete.test', 3500, 'Pump Attendant'], ['ruth@kelete.test', 3500, 'Pump Attendant']],
  { advance: ['peter@kelete.test', 1500, 'School fees'], overtime: ['ruth@kelete.test', 400, 'Covered a night shift'], waive: 'john@kelete.test', leave: 'mary@kelete.test' });
}

// ── HR & Payroll ─────────────────────────────────────────────────────────────
// Salaries for everyone with a login, so this month's payroll has something to
// show: shortages come off automatically (short pump shifts, short cash
// reports); one advance, one overtime, one waived shortage, one leave.
async function hrDemo(T, salaries, extras) {
  const period = zambiaToday().slice(0, 7);
  const staff = await call('GET', '/api/hr/staff', undefined, T);
  const byLogin = (email) => staff.find((x) => x.login_email === email);
  for (const [email, salary, job] of salaries) {
    const st = byLogin(email);
    if (st) await call('PUT', `/api/hr/staff/${st.sync_id}`, { basic_salary: salary, job_title: job, start_date: '2025-03-01', annual_leave_days: 24 }, T);
  }
  if (extras.advance) {
    const st = byLogin(extras.advance[0]);
    await call('POST', '/api/hr/advances', { staff_sync_id: st.sync_id, date: zambiaToday(), kind: 'Advance', amount: extras.advance[1], instalments: 3, start_period: period, reason: extras.advance[2], paid_from: 'Cash' }, T);
  }
  if (extras.overtime) {
    const st = byLogin(extras.overtime[0]);
    await call('POST', '/api/hr/adjustments', { staff_sync_id: st.sync_id, period, kind: 'Overtime', amount: extras.overtime[1], note: extras.overtime[2] }, T);
  }
  if (extras.waive) {
    const st = byLogin(extras.waive);
    const line = (await call('GET', `/api/hr/payroll/${period}`, undefined, T)).lines.find((l) => l.staff_sync_id === st.sync_id);
    const sh = (line?.details?.shortages || []).find((x) => x.deducted > 0);
    if (sh) await call('POST', '/api/hr/waivers', { staff_sync_id: st.sync_id, source_key: sh.source_key, period, amount: Math.min(sh.deducted, 50), reason: 'Pump meter was re-read; the gap was a misread' }, T);
  }
  if (extras.leave) {
    const st = byLogin(extras.leave);
    await call('POST', '/api/hr/leave', { staff_sync_id: st.sync_id, kind: 'Annual', from_date: zambiaDay(6), to_date: zambiaDay(4), days: 3, note: 'Family visit' }, T);
  }
}

// ── the shop ─────────────────────────────────────────────────────────────────
async function shop() {
  const T = await setup('Kelete Mini Mart', 'grocery');
  const staff = {
    manager: await user(T, 'Agnes', 'Lungu', 'manager@kelete.test', 'Manager', ['All']),
    c1: await user(T, 'Esther', 'Daka', 'esther@kelete.test', 'Cashier', ['POS', 'Sales']),
    c2: await user(T, 'Moses', 'Ngoma', 'moses@kelete.test', 'Cashier', ['POS', 'Sales']),
  };
  const out = {};
  await at(DAYS + 1, 8, 0, async () => {
    const mG = await mainCat(T, 'Groceries');
    const c = {
      staples: await cat(T, 'Staples', mG, 'shop', '#b45309'),
      drinks: await cat(T, 'Drinks', mG, 'shop', '#16a34a'),
      bakery: await cat(T, 'Bakery', mG, 'shop', '#a16207'),
      dairy: await cat(T, 'Dairy', mG, 'shop', '#0284c7'),
      home: await cat(T, 'Household', mG, 'shop', '#475569'),
      snacks: await cat(T, 'Snacks', mG, 'shop', '#be185d'),
    };
    const P = [
      ['ST001', 'Mealie Meal Breakfast 25kg', c.staples, 255, 310, 40], ['ST002', 'Mealie Meal Roller 10kg', c.staples, 95, 125, 50],
      ['ST003', 'Rice 2kg', c.staples, 48, 65, 60], ['ST004', 'Sugar 2kg', c.staples, 52, 68, 70], ['ST005', 'Cooking Oil 2L', c.staples, 88, 115, 45],
      ['ST006', 'Salt 1kg', c.staples, 8, 12, 50], ['ST007', 'Kapenta 500g', c.staples, 60, 85, 25], ['ST008', 'Beans 1kg', c.staples, 32, 45, 40],
      ['DR001', 'Coca-Cola 2L', c.drinks, 22, 30, 80], ['DR002', 'Water 750ml', c.drinks, 5, 10, 150], ['DR003', 'Maheu 500ml', c.drinks, 7, 11, 90],
      ['DR004', 'Fruit Juice 1L', c.drinks, 18, 26, 40], ['BK001', 'Bread Loaf 700g', c.bakery, 18, 24, 40], ['BK002', 'Buns (6)', c.bakery, 12, 18, 30],
      ['DY001', 'Fresh Milk 1L', c.dairy, 18, 25, 40], ['DY002', 'Yoghurt 500ml', c.dairy, 16, 23, 25], ['DY003', 'Eggs Tray (30)', c.dairy, 75, 95, 30],
      ['HH001', 'Washing Powder 1kg', c.home, 38, 52, 35], ['HH002', 'Bath Soap', c.home, 9, 14, 80], ['HH003', 'Toilet Paper (4)', c.home, 22, 32, 45],
      ['HH004', 'Candles (6)', c.home, 15, 22, 30], ['SN001', 'Chips 125g', c.snacks, 12, 18, 60], ['SN002', 'Biscuits 200g', c.snacks, 10, 15, 70],
      ['SN003', 'Peanuts 250g', c.snacks, 14, 20, 40],
    ];
    out.items = [];
    for (const [code, name, cid, cost, sell, stock] of P) out.items.push(await item(T, code, name, cid, cost, sell, stock));
    out.sup = {
      millers: await supplier(T, 'Lusaka Millers', 'Staples', 'shop', '14 days'),
      bev: await supplier(T, 'Varun Beverages Zambia', 'Drinks', 'shop', 'Cash on delivery'),
      bakery: await supplier(T, 'Kabulonga Bakery', 'Bakery', 'shop', 'Cash on delivery'),
      dairy: await supplier(T, 'Parmalat Zambia', 'Dairy', 'shop', '7 days'),
      home: await supplier(T, 'Kafue Road Wholesalers', 'Household', 'shop', '14 days'),
    };
    out.cust = await customer(T, 'St Mary\'s School Kitchen', 30000);
  });
  const { items, sup } = out;
  const by = (prefix) => items.filter((p) => p.code.startsWith(prefix));
  // the cash report for a day already moved back: asked for and saved under that day
  async function cashReport(cashier, cid, daysAgo) {
    const date = zambiaDay(daysAgo);
    const daily = await call('GET', `/api/cash-reports/daily?date=${date}&cashier_id=${cid}`, undefined, T);
    // counted the way the screen does on a Kwacha branch: Cash / Mobile Money / Bank
    const expected = r2(Number(daily?.total_revenue || 0));
    const momo = r2(Number(daily?.momo_net || 0));
    const bank = r2(Number(daily?.bank_net || 0));
    const cash = r2(Number(daily?.cash_net || 0) - Number(daily?.expenses || 0) + (rnd() < 0.2 ? -int(5, 60) : 0));
    const exp = r2(Number(daily?.expenses || 0));
    const total = r2(cash + momo + bank + exp + 200);
    const after = r2(total - 200);
    await call('POST', '/api/cash-reports', { date, cashier_id: cid, initial_change: 200, usd_received: cash, fra_received: momo, k_received: bank, usd_expected: r2(Number(daily?.cash_net || 0)), fra_expected: momo, k_expected: bank, usd_expenses: exp, cash, mobile_money: momo, bank, expenses: exp, pending: 0, total, after_change: after, expected, difference: r2(after - expected), status: Math.abs(after - expected) < 0.01 ? 'Balanced' : (after < expected ? 'Short' : 'Over'), comment: '' }, T);
    // and its Cash Book entry, as the Cash Report screen writes it on save
    const inCash = r2(cash + exp);
    await call('POST', '/api/cash-receipts', { date, payment_method: 'Cash', received_from: `Sales / ${cashier.first_name}`, amount: r2(inCash + momo + bank), usd_amount: inCash, fra_amount: momo, k_amount: bank, cash_amount: inCash, momo_amount: momo, bank_amount: bank, description: 'Cash Report' }, T);
  }
  for (let d = DAYS; d >= 0; d--) {
    if (d % 7 === 6 || d === DAYS) await at(d, 7, 30, () => grn(T, sup.millers.id, by('ST').map((p) => [p, 20]), 'Weekly staples'));
    if (d % 2 === 0) await at(d, 7, 45, () => grn(T, sup.bakery.id, by('BK').map((p) => [p, 30]), 'Bread'));
    if (d % 3 === 0) await at(d, 8, 0, () => grn(T, sup.dairy.id, by('DY').map((p) => [p, 18]), 'Dairy'));
    if (d % 4 === 0) await at(d, 8, 10, () => grn(T, sup.bev.id, by('DR').map((p) => [p, 36]), 'Drinks'));
    if (d % 3 === 2 || d === DAYS) await at(d, 8, 20, () => grn(T, sup.home.id, [...by('HH'), ...by('SN')].map((p) => [p, 24]), 'Household and snacks'));
    for (const [cashier, startH] of [[staff.c1, 8], [staff.c2, 12]]) {
      const n = d === 0 ? int(4, 7) : int(10, 18);
      for (let k = 0; k < n; k++) {
        await at(d, startH + Math.floor(k * 9 / n), int(0, 59), async () => {
          const lines = [];
          for (let j = 0; j < int(1, 4); j++) { const p = pick(items); if (!lines.find((l) => l[0].id === p.id)) lines.push([p, int(1, 3)]); }
          await sale(cashier.token, lines, rnd() < 0.7 ? 'Cash' : 'Mobile Money');
        });
      }
      // every cashier counts up at night, except Moses yesterday (his day is still open)
      if (d > 0 && !(d === 1 && cashier === staff.c2)) await at(d, 21, 30, () => cashReport(cashier, cashier.id, d));
    }
    if (rnd() < 0.4) await at(d, 13, 0, () => expense(T, pick(['ZESCO — electricity tokens', 'Cleaning materials', 'Transport for stock', 'Staff lunch']), int(80, 500), 'Other'));
  }
  await hrDemo(T, [['manager@kelete.test', 7500, 'Shop Manager'], ['esther@kelete.test', 3200, 'Cashier'], ['moses@kelete.test', 3200, 'Cashier']],
    { advance: ['moses@kelete.test', 900, 'Medical bill'] });
}

// ── Head Office ──────────────────────────────────────────────────────────────
// HQ's own book (its Administrator, business name) and the two demo branches
// registered with it, as on the VPS. The branches are COPIES of fuel.db and
// shop.db, so trying HQ never changes the branch demos.
async function headOffice() {
  const T = await setup('Kelete Investment HQ', 'fuel');
  await user(T, 'Grace', 'Mulenga', 'accounts@kelete.test', 'Manager', ['All']);
  const tenants = path.join(FILES, 'tenants');
  fs.mkdirSync(tenants, { recursive: true });
  const Database = require(require.resolve('better-sqlite3', { paths: [path.join(ROOT, 'backend')] }));
  const master = require(path.join(ROOT, 'backend/config/masterDb'));
  for (const [kind, slug, name] of [['fuel', 'lumumba', 'Kelete Lumumba Road'], ['shop', 'minimart', 'Kelete Mini Mart']]) {
    const src = path.join(OUT, `${kind}.db`);
    if (!fs.existsSync(src)) throw new Error(`${kind}.db is missing — make the branch demos first`);
    // a clean single-file copy, even if the branch demo is open in the app
    const from = new Database(src, { readonly: true, fileMustExist: true });
    await from.backup(path.join(tenants, `${slug}.db`));
    from.close();
    if (!master.isRegistered(slug)) master.registerTenant(slug, name, ADMIN.email);
  }
  await hqCatalogue(tenants, Database);
  await hqPurchases(T);
}

// HQ's item list is the group's catalogue: on the VPS the branches get their
// items from HQ, with the same ids (sync_id). The demo branches were made on
// their own, so HQ takes its catalogue from them — main categories,
// categories and items, same sync_ids — and HQ's push finds them already
// there instead of adding look-alikes. Fuel itself is left out (it is not
// bought through HQ Purchase).
async function hqCatalogue(tenants, Database) {
  const cols = (t) => db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
  const copy = (src, table, where, fix) => {
    const have = new Set(cols(table));
    const rows = src.prepare(`SELECT * FROM "${table}" WHERE deleted_at IS NULL${where ? ` AND ${where}` : ''}`).all();
    for (const r of rows) {
      if (db.prepare(`SELECT 1 FROM "${table}" WHERE sync_id = ?`).get(r.sync_id)) continue;
      const row = { ...r };
      delete row.id;
      if (fix) fix(row);
      const keys = Object.keys(row).filter((k) => have.has(k));
      db.prepare(`INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k]));
    }
  };
  const idBySync = (table, sync) => (sync ? db.prepare(`SELECT id FROM "${table}" WHERE sync_id = ?`).get(sync)?.id ?? null : null);
  const hqTenant = db.prepare("SELECT value FROM sync_config WHERE key = 'tenant_id'").get()?.value || null;
  for (const slug of ['lumumba', 'minimart']) {
    const src = new Database(path.join(tenants, `${slug}.db`), { readonly: true, fileMustExist: true });
    const syncOf = (table, id) => (id ? src.prepare(`SELECT sync_id FROM "${table}" WHERE id = ?`).get(id)?.sync_id : null);
    copy(src, 'main_categories', null, (r) => { r.tenant_id = hqTenant; });
    copy(src, 'categories', "LOWER(TRIM(name)) != 'fuel'", (r) => {
      r.tenant_id = hqTenant;
      r.main_category_id = idBySync('main_categories', r.main_category_sync_id || syncOf('main_categories', r.main_category_id));
    });
    copy(src, 'products', "COALESCE(category_id, 0) NOT IN (SELECT id FROM categories WHERE LOWER(TRIM(name)) = 'fuel')", (r) => {
      r.tenant_id = hqTenant;
      r.category_id = idBySync('categories', r.category_sync_id || syncOf('categories', r.category_id));
      r.current_stock = 0;   // HQ has no warehouse: stock lives at the branches
    });
    src.close();
  }
}

// HQ Purchase: HQ buys from its suppliers for the branches; each branch counts
// what arrived (its GRN) and HQ confirms it, which puts the stock in the
// branch and makes what HQ owes the supplier. One purchase at every stage.
async function hqPurchases(T) {
  const sup = {};
  for (const [k, name, phone, supplies] of [['lub', 'Total Lubricants Zambia', '0977410022', 'fuel'], ['mill', 'National Milling Corporation', '0966330145', 'shop'],
    ['bev', 'Zambian Breweries (soft drinks)', '0955220913', 'shop'], ['home', 'Unilever Zambia', '0977884410', 'shop']]) {
    sup[k] = await call('POST', '/api/hq/suppliers', { name, phone, supplies, address: 'Lusaka', contact_person: pick(['Mr Banda', 'Mrs Phiri', 'Ms Tembo']) }, T);
  }
  const item = (name) => {
    const p = db.prepare('SELECT * FROM products WHERE name = ? AND deleted_at IS NULL').get(name);
    if (!p) throw new Error(`HQ item "${name}" missing`);
    return p;
  };
  const line = (name, qty, cost, slug, destName) => {
    const p = item(name);
    return { product_sync_id: p.sync_id, product_name: p.name, unit: p.unit || 'pcs', dispatched_qty: qty, base_price: cost, cost_price: cost, vat_amount: 0, discount_amount: 0, destination_slug: slug, destination_name: destName };
  };
  const LUM = ['lumumba', 'Kelete Lumumba Road'];
  const MM = ['minimart', 'Kelete Mini Mart'];
  const buy = (supplier, invoice, daysAgo, lines, extra = {}) => call('POST', '/api/hq/purchases', { supplier_id: supplier.id, supplier_name: supplier.name, invoice_number: invoice, date: zambiaDay(daysAgo), notes: null, items: lines, ...extra }, T);
  const linesOf = (po) => db.prepare('SELECT 1').get() && require(path.join(ROOT, 'backend/config/masterDb')).masterDb.prepare('SELECT * FROM hq_purchase_items WHERE purchase_sync_id = ? ORDER BY id').all(po.sync_id || po.purchase?.sync_id);
  const poOf = (r) => r.purchase || r;
  // The screens' own steps (Incoming Stock → Generate GRN): the branch
  // reports what arrived with the supplier's invoice number, then HQ
  // generates the GRN from it, which puts the stock in the branch and sends
  // the GRN to AP Approvals.
  const report = (po, slug, invoice, qty = (it) => it.dispatched_qty) => call('POST', `/api/branch/po-receipts/${po.sync_id}/confirm`, {
    branch_slug: slug, supplier_invoice_number: invoice, invoice_attachment: null, credit_notes: [], extras: [],
    lines: linesOf(po).map((it) => ({ purchase_item_sync_id: it.sync_id, received_qty: qty(it), reason: qty(it) === it.dispatched_qty ? 'OK' : 'Short', notes: qty(it) === it.dispatched_qty ? null : `${it.dispatched_qty - qty(it)} short on arrival` })),
  }, T);
  const generate = (po, daysAgo) => call('POST', '/api/hq/grns/generate', {
    purchase_sync_id: po.sync_id, date: zambiaDay(daysAgo), notes: null,
    items: linesOf(po).filter((it) => Number(it.received_qty) > 0).map((it) => ({ product_sync_id: it.product_sync_id, product_name: it.product_name, unit: it.unit, quantity: Number(it.received_qty), unit_price: Number(it.cost_price), expiry_date: null, is_extra: false, po_expected_qty: it.dispatched_qty })),
  }, T);

  // 1. Lubricants for the station, 12 days ago: arrived in full, GRN generated, part-paid.
  const p1 = poOf(await buy(sup.lub, 'TLZ-50211', 12, [line('Engine Oil 15W-40 5L', 12, 405, ...LUM), line('Engine Oil 5W-30 1L', 36, 92, ...LUM), line('Coolant 5L', 10, 158, ...LUM)]));
  await report(p1, 'lumumba', 'TLZ-50211');
  await generate(p1, 11);
  await call('POST', `/api/hq/suppliers/${sup.lub.id}/payments`, { amount: 5000, payment_date: zambiaDay(5), payment_method: 'Bank', reference: 'EFT 70311', notes: 'Part payment TLZ-50211' }, T);
  // 2. Staples for the shop, 8 days ago: 3 bags short on arrival; GRN generated for what came.
  const p2 = poOf(await buy(sup.mill, 'NMC-88120', 8, [line('Mealie Meal Breakfast 25kg', 30, 250, ...MM), line('Mealie Meal Roller 10kg', 40, 93, ...MM), line('Rice 2kg', 40, 47, ...MM)]));
  await report(p2, 'minimart', 'NMC-88120', (it) => (it.product_name === 'Mealie Meal Roller 10kg' ? 37 : it.dispatched_qty));
  await generate(p2, 7);
  // 3. Drinks for the shop, yesterday: on the way — the Mini Mart still has to count it (Incoming Stock).
  await buy(sup.bev, 'ZB-310045', 1, [line('Coca-Cola 2L', 48, 21.5, ...MM), line('Water 750ml', 96, 4.8, ...MM), line('Maheu 500ml', 72, 6.9, ...MM)]);
  // 4. Lubricants for the station, today: the station counted it; HQ still has to generate the GRN.
  const p4 = poOf(await buy(sup.lub, 'TLZ-50388', 0, [line('ATF Gear Oil 1L', 24, 86, ...LUM), line('Brake Fluid 500ml', 24, 44, ...LUM)]));
  await report(p4, 'lumumba', 'TLZ-50388');
  // 5. Household for the shop: parked as a draft at HQ, not sent yet.
  await buy(sup.home, '', 0, [line('Washing Powder 1kg', 24, 37, ...MM), line('Bath Soap', 48, 8.6, ...MM)], { status: 'DRAFT' });
}

(async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  try {
    if (KIND === 'fuel') await fuelStation(); else if (KIND === 'hq') await headOffice(); else await shop();
    const n = (t) => { try { return db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; } catch (_) { return 0; } };
    console.log(`  ✓ ${KIND}.db: ${n('users')} staff, ${n('products')} items, ${n('orders')} sales, ${n('attendant_shifts')} shifts, ${n('fuel_deliveries')} fuel deliveries, ${n('grn')} goods received`);
    server.close();
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (_) {}
    process.exit(0);
  } catch (e) {
    console.error('  ✗', e.message);
    server.close();
    // this run made the file, so a half-made one is removed again
    try { db.close(); } catch (_) {}
    for (const ext of ['', '-wal', '-shm']) { try { fs.unlinkSync(FILE + ext); } catch (_) {} }
    process.exit(1);
  }
})();
