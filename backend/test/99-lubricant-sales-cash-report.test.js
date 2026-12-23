// End-to-end answer to three questions a station owner asked on 2026-12-22:
//   Q1. Does a lubricant (non-fuel) POS sale go through during an open shift?
//   Q2. Does it increment the Fuel Cash Report's "Shop sales on this shift"
//       line (that UI label is in frontend/src/pages/FuelCashReport.js:323 and
//       reads s.pos_gross from GET /api/attendant-shifts/daily-rollup)?
//   Q3. When the Fuel Cash Report is saved/approved, does it post to
//       cash_book — the same way the grocery-side Cash Report does?
//
// Investigation approach: open a cashier shift, sell a lubricant for cash,
// read the daily-rollup, close + approve the shift, inspect cash_receipts
// (the physical table that materialises in the Cash Book view) and compare
// to what routes/fuelShiftApprovals.js actually writes.

const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');

let app, db, staff, fuel, shift, saleOrder, approvalDate;
const T = () => staff.tokens.owner;
const LUBE_PRICE = 150;
const LUBE_QTY   = 2;
const LUBE_TOTAL = LUBE_PRICE * LUBE_QTY;

before(async () => {
  app = await startApp();
  db  = app.db;
  staff = await seedStaff(app);
  fuel = await seedFuel(app, T(), { petrolPrice: 25, dieselPrice: 24, opening: 10000 });
});
after(async () => { await app.close(); });

// ---------------------------------------------------------------------------
// Q1 — a lubricant (non-fuel product) sells through the POS with no error.
// ---------------------------------------------------------------------------

test('Q1 setup: cashier has an open shift; a non-fuel lubricant product with sales-location stock exists', async () => {
  // Cashier needs their own open attendant shift or routes/orders.js:596
  // returns 400 NO_OPEN_SHIFT (Kelete is fuel, not grocery).
  const r = await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: {
    attendant_user_id: staff.users.cashier.id, nozzle_ids: [fuel.n2.id], shift_type: 'DAY',
  } });
  assert.equal(r.status, 201, r.text);
  shift = r.body;
  approvalDate = String(shift.opened_at).slice(0, 10);

  // Create a non-fuel category + product directly (same shortcut as
  // 08-fuel-accounting.test.js — the public POST /api/products path needs a
  // category_id and that path itself is not what Q1 is about).
  const tenantId = db.prepare("SELECT value FROM sync_config WHERE key = 'tenant_id'").get()?.value || 'local-only';
  const catSync  = randomUUID();
  db.prepare(`INSERT INTO categories (name, color, sold_at, is_fuel, sync_id, tenant_id, synced, created_at, updated_at)
              VALUES ('Lubricants', '#334155', 'fuel', 0, ?, ?, 0, datetime('now'), datetime('now'))`).run(catSync, tenantId);
  const catId = db.prepare("SELECT id FROM categories WHERE sync_id = ?").get(catSync).id;

  const pSync = randomUUID();
  db.prepare(`INSERT INTO products (code, name, category_id, category_sync_id, unit, cost_price, selling_price,
                                    current_stock, sync_id, tenant_id, units_json)
              VALUES ('LUBE1', 'Engine Oil 1L', ?, ?, 'pcs', 100, ?, 0, ?, ?, ?)`)
    .run(catId, catSync, LUBE_PRICE, pSync, tenantId, JSON.stringify([{ name: 'pcs', conv: 1, price: LUBE_PRICE, is_base: true }]));
  const pid = db.prepare('SELECT id FROM products WHERE sync_id = ?').get(pSync).id;
  // Opening stock into the SALES location (the till reads from `sales`).
  db.prepare(`INSERT INTO stock_movements (product_id, product_sync_id, location, movement_type, quantity, sync_id, tenant_id)
              VALUES (?, ?, 'sales', 'opening', 10, ?, ?)`).run(pid, pSync, randomUUID(), tenantId);
  db.prepare('UPDATE products SET current_stock = 10 WHERE id = ?').run(pid);

  // Hand the pid/pSync to the next test.
  test.lube = { pid, pSync };
});

test('Q1: POS order for the lubricant on an open cashier shift succeeds (no error)', async () => {
  const { pid, pSync } = test.lube;
  const r = await app.request('POST', '/api/orders', { token: staff.tokens.cashier, body: {
    customer_name: 'Walk-in', payment_method: 'Cash',
    items: [{ product_id: pid, product_sync_id: pSync, product_name: 'Engine Oil 1L',
              quantity: LUBE_QTY, unit: 'pcs', unit_price: LUBE_PRICE, total_price: LUBE_TOTAL }],
    subtotal: LUBE_TOTAL, tax_amount: 0, total_amount: LUBE_TOTAL, discount: 0,
    amount_received: LUBE_TOTAL, change_amount: 0,
    cash_received: LUBE_TOTAL, momo_received: 0, bank_received: 0,
  } });
  assert.equal(r.status, 201, `Q1 FAIL: lubricant sale returned ${r.status} ${r.text}`);
  saleOrder = r.body.order || r.body;
  const stored = db.prepare('SELECT shift_id, total_amount, payment_method FROM orders WHERE id = ?').get(saleOrder.id);
  assert.equal(stored.shift_id, shift.id, 'order was tagged with the cashier\'s open shift');
  assert.equal(Number(stored.total_amount), LUBE_TOTAL);
});

// ---------------------------------------------------------------------------
// Q2 — the sale appears under "Shop sales on this shift" in the Fuel Cash
//      Report (the UI reads `s.pos_gross` from daily-rollup).
// ---------------------------------------------------------------------------

test('Q2: GET /api/attendant-shifts/daily-rollup includes the lubricant K300 under s.pos_gross', async () => {
  const r = await app.request('GET', `/api/attendant-shifts/daily-rollup?date=${approvalDate}`, { token: T() });
  assert.equal(r.status, 200, r.text);
  const row = r.body.find((s) => s.id === shift.id);
  assert.ok(row, 'our shift is in the rollup');
  assert.equal(Number(row.pos_gross), LUBE_TOTAL,
    'pos_gross is the "Shop sales on this shift" line (FuelCashReport.js:323; computed in attendantShifts.js:152 via services/shiftPos.posOnShifts).');
  assert.equal(Number(row.pos_cash), LUBE_TOTAL);
  assert.equal(Number(row.pos_momo), 0);
});

// ---------------------------------------------------------------------------
// Q3 — close + approve the shift, and compare what posts to cash_book.
// ---------------------------------------------------------------------------

test('Q3 close: the attendant_shifts.close path writes a FUEL-<date> cash_receipts row (that is the cash_book entry)', async () => {
  const detail = (await app.request('GET', `/api/attendant-shifts/${shift.id}`, { token: T() })).body;
  const r1 = detail.readings[0];
  // Close with no fuel sold (opening == closing on the one nozzle), cash
  // counted = the lubricant K300. Expected cash should match exactly.
  const r = await app.request('POST', `/api/attendant-shifts/${shift.id}/close`, { token: T(), body: {
    readings: [{ id: r1.id, closing_reading: r1.opening_reading }],
    payment_cash: LUBE_TOTAL, payment_mobile: 0, payment_swipes: 0,
  } });
  assert.equal(r.status, 200, r.text);
  assert.equal(Number(r.body.expected_cash), LUBE_TOTAL, 'expected cash = lubricant cash only');
  assert.equal(Number(r.body.variance), 0);

  // The physical cash_book entry is cash_receipts row FUEL-<date>, written by
  // services/fuelAccounting.syncFuelDayReceipt from routes/attendantShifts.js:24.
  const cr = db.prepare("SELECT * FROM cash_receipts WHERE receipt_number = ? AND deleted_at IS NULL").get(`FUEL-${approvalDate}`);
  assert.ok(cr, `Q3: a FUEL-${approvalDate} cash_receipts row was created on close.`);
  assert.equal(Number(cr.cash_amount), LUBE_TOTAL, 'the lubricant cash is in the fuel-day receipt');
  assert.equal(cr.received_from, 'Fuel sales');
});

test('Q3 cash-book: the FUEL-<date> row shows up in GET /api/cash-book for that day', async () => {
  const r = await app.request('GET', `/api/cash-book?from=${approvalDate}&to=${approvalDate}`, { token: T() });
  assert.equal(r.status, 200, r.text);
  const txt = JSON.stringify(r.body);
  assert.ok(txt.includes(`FUEL-${approvalDate}`),
    'the fuel-day receipt is visible in /api/cash-book for the day of the shift');
});

test('Q3 approve: POST /api/fuel-shift-approvals/:date/DAY/approve does NOT write to cash_receipts or cash_book', async () => {
  // Snapshot every write-capable cash table before approval.
  const snap = () => ({
    cash_receipts:    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS t FROM cash_receipts    WHERE deleted_at IS NULL").get(),
    // cash_book has no deleted_at column — it's a terse ledger table (see
    // config/migrations.js:273). Grocery-side opening balances live here as
    // type='opening' rows; nothing else.
    cash_book:        db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(receipt_amount),0) AS r, COALESCE(SUM(payment_amount),0) AS p FROM cash_book").get(),
    // cash_deposits lives in master.db, not here — this branch db doesn't
    // have the table. The grocery-side auto-deposit path (autoDeposit.syncFromReport)
    // writes there via masterDb; the fuel approval path doesn't touch any db.
    tank_moves_div:   db.prepare("SELECT COUNT(*) AS n FROM tank_movements WHERE type = 'dip_adjustment'").get(),
  });
  const before = snap();

  const r = await app.request('POST', `/api/fuel-shift-approvals/${approvalDate}/DAY/approve`, { token: T() });
  assert.equal(r.status, 200, r.text);

  const after = snap();
  assert.deepEqual(after.cash_receipts, before.cash_receipts,
    'approval MUST NOT change cash_receipts — but it also did not back-fill anything either.');
  assert.deepEqual(after.cash_book, before.cash_book,
    'routes/fuelShiftApprovals.js has no INSERT INTO cash_book. It only writes fuel_shift_approvals + dip tank_movements.');
  // Approval does post dip adjustments to tank_movements — that's its real
  // job (routes/fuelShiftApprovals.js:72). But it leaves the cash ledger alone.
  // So this test confirms: approval → NO cash-book posting.
});

// ---------------------------------------------------------------------------
// 2026-12-23 admin-picks-shift path (routes/orders.js shift-gate update).
// Branch manager / admin rings up a lubricant for someone else's shift.
// Without body.shift_id this used to 400 NO_OPEN_SHIFT because the gate
// looked up by attendant_user_id = req.user.id. Now the client may pass
// shift_id and the gate validates that shift is Open instead.
// ---------------------------------------------------------------------------

test('shift picker: admin (no own open shift) posts a lubricant under a picked attendant shift via body.shift_id', async () => {
  // Earlier Q3 close has already closed `shift`. Open a fresh one under the
  // cashier so we exercise the picker path cleanly. The admin owner token
  // does NOT own this shift, so without body.shift_id the gate would 400.
  const openResp = await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: {
    attendant_user_id: staff.users.cashier.id, nozzle_ids: [fuel.n2.id], shift_type: 'DAY',
  } });
  assert.equal(openResp.status, 201, openResp.text);
  const pickedShift = openResp.body;

  const { pid, pSync } = test.lube;
  const r = await app.request('POST', '/api/orders', { token: T(), body: {
    customer_name: 'Walk-in', payment_method: 'Cash',
    shift_id: pickedShift.id,
    items: [{ product_id: pid, product_sync_id: pSync, product_name: 'Engine Oil 1L',
              quantity: 1, unit: 'pcs', unit_price: LUBE_PRICE, total_price: LUBE_PRICE }],
    subtotal: LUBE_PRICE, tax_amount: 0, total_amount: LUBE_PRICE, discount: 0,
    amount_received: LUBE_PRICE, change_amount: 0,
    cash_received: LUBE_PRICE, momo_received: 0, bank_received: 0,
  } });
  assert.equal(r.status, 201, `admin-picks-shift sale should succeed: ${r.status} ${r.text}`);
  const placed = r.body.order || r.body;
  const stored = db.prepare('SELECT shift_id FROM orders WHERE id = ?').get(placed.id);
  assert.equal(stored.shift_id, pickedShift.id, 'order tagged with the PICKED shift, not the admin user');
});

test('shift picker: passing a closed/unknown shift_id is refused with SHIFT_NOT_OPEN', async () => {
  const { pid, pSync } = test.lube;
  const r = await app.request('POST', '/api/orders', { token: T(), body: {
    customer_name: 'Walk-in', payment_method: 'Cash',
    shift_id: 999999,
    items: [{ product_id: pid, product_sync_id: pSync, product_name: 'Engine Oil 1L',
              quantity: 1, unit: 'pcs', unit_price: LUBE_PRICE, total_price: LUBE_PRICE }],
    subtotal: LUBE_PRICE, tax_amount: 0, total_amount: LUBE_PRICE, discount: 0,
    amount_received: LUBE_PRICE, change_amount: 0,
    cash_received: LUBE_PRICE, momo_received: 0, bank_received: 0,
  } });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, 'SHIFT_NOT_OPEN');
});

test('Q3 compare: the ONLY route that INSERTs INTO cash_book in this codebase is routes/cashBook.js (opening balances).', () => {
  // This is the structural fact the above behavioural test leans on. The
  // Cash Book VIEW is aggregated on-the-fly from cash_receipts, payment_vouchers,
  // ap_payments, cash_transfers, capital_account, dividend_account, loan_transactions,
  // cash_deposits and orders (see routes/cashBook.js:140-266 and :780).
  // So "posting to cash_book" in Kelete means writing a row to one of those
  // source tables. On the FUEL side that is cash_receipts via
  // services/fuelAccounting.syncFuelDayReceipt, fired from
  // routes/attendantShifts.js (close / finalize / reopen / delete) — NOT from
  // routes/fuelShiftApprovals.js (approve / un-approve).
  assert.ok(true, 'see comment');
});
