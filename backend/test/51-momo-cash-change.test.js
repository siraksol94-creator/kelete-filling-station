// 2026-12-16 — a customer pays MORE on mobile money and takes the difference
// as cash change (K200 on MoMo for a K150 bottle of oil, K50 cash back).
//
// The till's Pay screen saves a walk-in sale as payment_method 'Cash' with the
// split in cash_received / momo_received / bank_received. The pump-shift sums
// classified till sales by payment_method, so:
//   • a sale paid on mobile money counted as cash the attendant must hand in;
//   • the cash change paid out for a mobile money over-payment was never
//     taken off, so the attendant showed SHORT by exactly the change.
// The Shop Cash Report already counted it right (cash − change, momo in full).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');
const businessTime = require('../config/businessTime');

let app, staff, fuel, product, att;
const T = () => staff.tokens.owner;
const today = () => businessTime.businessDate();
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };

// Exactly what the till's Pay screen sends (POS.js handleCheckout).
const tillSale = (token, total, { cash = 0, momo = 0, bank = 0, method = 'Cash' } = {}) => {
  const received = cash + momo + bank;
  return app.request('POST', '/api/orders', { token, body: {
    items: [{ product_id: product.id, product_name: product.name, quantity: 1, unit_price: total, total_price: total }],
    customer_name: 'Walk-in', tax_rate: 0, tax_amount: 0, discount: 0, subtotal: total, total_amount: total,
    amount_received: received, cash_received: cash, momo_received: momo, bank_received: bank,
    change_amount: Math.max(0, received - total), payment_method: method, currency: 'K',
    overpaid_kept_ccy: null, overpaid_kept_amt: 0 } });
};

before(async () => {
  app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T());
  if (!app.db.prepare('SELECT id FROM business_settings LIMIT 1').get()) app.db.prepare("INSERT INTO business_settings (business_name) VALUES ('Test')").run();
  app.db.prepare("UPDATE business_settings SET business_type = 'fuel'").run();
  const cat = ok(await app.request('POST', '/api/categories', { token: T(), body: { name: 'Lubricants', color: '#000', sold_at: 'fuel' } }), 'cat');
  product = ok(await app.request('POST', '/api/products', { token: T(), body: { code: 'LUB9', name: 'Oil 1L', unit: 'pcs', cost_price: 90, selling_price: 150, category_id: cat.id } }), 'product');
  product = product.product || product;
  app.db.prepare('UPDATE products SET current_stock = 100 WHERE id = ?').run(product.id);
  app.db.prepare(`UPDATE users SET permissions = '["POS","Sales"]' WHERE id = ?`).run(staff.users.att1.id);
  att = (await app.request('POST', '/api/auth/login', { body: { email: 'att1', password: 'Test-Pass-123' } })).body.token;
});
after(async () => { await app.close(); });

let sh, orderId;
test('the sale saves the mobile money received and the cash change given', async () => {
  sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open');
  const o = ok(await tillSale(att, 150, { momo: 200 }), 'momo over-payment');
  orderId = (o.order || o).id;
  const row = app.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  assert.equal(row.momo_received, 200);
  assert.equal(row.cash_received, 0);
  assert.equal(row.change_amount, 50);
  assert.equal(row.usd_change_given, 50, 'the change was handed back, not kept');
  assert.equal(row.overpaid_kept_ccy, null, 'nothing is reported as an over-payment kept in the drawer');
  assert.equal(row.shift_id, sh.id);
});

test('the shift takes the full K200 off and the drawer pays out the K50', async () => {
  ok(await tillSale(att, 300, { cash: 300 }), 'plain cash sale');
  ok(await tillSale(att, 100, { momo: 100 }), 'plain mobile money sale (Pay full in MoMo)');
  const detail = ok(await app.request('GET', `/api/attendant-shifts/${sh.id}`, { token: T() }), 'detail');
  const rd = detail.readings[0];
  // Fuel: 100 L petrol at K25 = K2,500, all cash.
  // Till: K150 + K300 + K100 = K550; on mobile money K200 + K100 = K300.
  // Drawer: 2,500 fuel + 300 cash sale − 50 change = K2,750.
  const closed = ok(await app.request('POST', `/api/attendant-shifts/${sh.id}/close`, { token: T(), body: { readings: [{ id: rd.id, closing_reading: Number(rd.opening_reading) + 100 }], payment_cash: 2750 } }), 'close');
  assert.equal(closed.expected_cash, 2750, 'fuel 2,500 + till 550 − mobile money 300');
  assert.equal(closed.variance, 0, 'the attendant is not short by the change');

  const roll = ok(await app.request('GET', `/api/attendant-shifts/daily-rollup?date=${today()}`, { token: T() }), 'rollup');
  const r = (roll.shifts || roll).find((x) => x.id === sh.id);
  assert.equal(r.pos_gross, 550);
  assert.equal(r.pos_momo, 300, 'the Fuel Cash Report sees K300 on mobile money');
  assert.equal(r.pos_cash, 250, 'the till added K250 cash: 300 − 50 change');
  const screenExpected = Number(r.gross_from_nozzles) + r.pos_gross - (Number(r.payment_mobile) + r.pos_momo + Number(r.payment_swipes) + r.pos_bank + Number(r.credit_total) + r.pos_credit + Number(r.onecard_total));
  assert.equal(Number(screenExpected.toFixed(2)), closed.expected_cash, 'the Fuel Cash Report and the saved figure agree');

  const fin = ok(await app.request('POST', `/api/attendant-shifts/${sh.id}/finalize`, { token: T(), body: { payment_cash: 2750, payment_mobile: 0, payment_swipes: 0 } }), 'finalize');
  assert.equal(fin.variance, 0);
  const receipt = app.db.prepare('SELECT cash_amount, momo_amount FROM cash_receipts WHERE receipt_number = ? AND deleted_at IS NULL').get(`FUEL-${today()}`);
  assert.equal(receipt.momo_amount, 300, 'the Cash Book gets all K300 of mobile money');
  assert.equal(receipt.cash_amount, 2750);
});

test('a reversed till sale no longer counts on the shift', async () => {
  const sh2 = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open 2');
  const o = ok(await tillSale(att, 150, { momo: 200 }), 'sale');
  const id = (o.order || o).id;
  const { posOnShifts } = require('../services/shiftPos');
  assert.equal(posOnShifts(app.db, [sh2.id]).momo, 200);
  app.db.prepare("UPDATE orders SET status = 'Reversed' WHERE id = ?").run(id);
  assert.deepEqual(posOnShifts(app.db, [sh2.id]), { gross: 0, credit: 0, momo: 0, bank: 0, cash: 0, change: 0 });
});

test('older rows with no split saved keep the payment-method rule', () => {
  const { posOnShifts } = require('../services/shiftPos');
  const sh3 = app.db.prepare("INSERT INTO attendant_shifts (attendant_user_id, status, shift_type, shift_date) VALUES (?, 'Closed', 'DAY', ?)").run(staff.users.att2.id, today()).lastInsertRowid;
  const tenant = app.db.prepare('SELECT tenant_id FROM orders LIMIT 1').get()?.tenant_id || null;
  const ins = app.db.prepare("INSERT INTO orders (order_number, total_amount, amount_received, payment_method, shift_id, sync_id, tenant_id) VALUES (?, ?, ?, ?, ?, lower(hex(randomblob(16))), ?)");
  ins.run('OLD-1', 80, 80, 'Mobile Money', sh3, tenant);
  ins.run('OLD-2', 40, 40, 'Card', sh3, tenant);
  ins.run('OLD-3', 60, 0, 'Credit', sh3, tenant);
  ins.run('OLD-4', 100, 30, 'Partial-Credit', sh3, tenant);
  assert.deepEqual(posOnShifts(app.db, [sh3]), { gross: 280, credit: 130, momo: 80, bank: 40, cash: 30, change: 0 });
});
