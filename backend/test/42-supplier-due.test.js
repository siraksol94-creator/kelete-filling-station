// When supplier money is due (decision 2026-12-07): purchases are due on
// their date plus the supplier's terms; payments settle the oldest first.
// services/supplierDue.js, shown on GET /api/suppliers.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');
const { businessDate } = require('../config/businessTime');
const { termsDays, dueBuckets, addDays } = require('../services/supplierDue');

const TODAY = businessDate();

// ── the rules on their own ────────────────────────────────────────────────
test('terms: the usual ways of writing them', () => {
  assert.equal(termsDays('30 days'), 30);
  assert.equal(termsDays('14 Days'), 14);
  assert.equal(termsDays('7d'), 7);
  assert.equal(termsDays('Net 45'), 45);
  assert.equal(termsDays('60'), 60);
  assert.equal(termsDays('2 weeks'), 14);
  assert.equal(termsDays('one week'), 7);
  assert.equal(termsDays('1 month'), 30);
  assert.equal(termsDays('Cash on delivery'), 0);
  assert.equal(termsDays('COD'), 0);
  assert.equal(termsDays('Pay upfront'), 0);
  assert.equal(termsDays(''), null);
  assert.equal(termsDays(null), null);
  assert.equal(termsDays('when we can'), null);
});

test('buckets: overdue, due within 7 days, later; payments clear the oldest first', () => {
  const lines = [
    { date: addDays(TODAY, -40), owed: 1000, paid: 0 },   // due -10 → overdue
    { date: addDays(TODAY, -25), owed: 500, paid: 0 },    // due +5  → due soon
    { date: addDays(TODAY, -5), owed: 300, paid: 0 },     // due +25 → later
    { date: addDays(TODAY, -1), owed: 0, paid: 600 },     // clears 600 of the oldest
  ];
  const b = dueBuckets(lines, '30 days', TODAY);
  assert.deepEqual(
    { overdue: b.overdue, due_soon: b.due_soon, later: b.later, no_terms: b.no_terms, days: b.oldest_overdue_days, next: b.next_due_date },
    { overdue: 400, due_soon: 500, later: 300, no_terms: 0, days: 10, next: addDays(TODAY, 5) },
  );
});

test('buckets: paid in full or in credit → nothing due; unreadable terms → "no terms"', () => {
  const lines = [{ date: addDays(TODAY, -90), owed: 200, paid: 0 }, { date: TODAY, owed: 0, paid: 250 }];
  const b = dueBuckets(lines, '30 days', TODAY);
  assert.equal(b.overdue + b.due_soon + b.later + b.no_terms, 0);
  const n = dueBuckets([{ date: TODAY, owed: 120, paid: 0 }], 'when we can', TODAY);
  assert.equal(n.no_terms, 120);
  assert.equal(n.terms_days, null);
});

test('buckets: cash on delivery is due the day it arrives', () => {
  const b = dueBuckets([{ date: addDays(TODAY, -1), owed: 50, paid: 0 }, { date: TODAY, owed: 70, paid: 0 }], 'Cash on delivery', TODAY);
  assert.equal(b.overdue, 50);
  assert.equal(b.due_soon, 70);
});

// ── through the Suppliers list ────────────────────────────────────────────
let app, staff, fuel;
const T = () => staff.tokens.owner;
const req = (m, url, body) => app.request(m, url, { token: T(), body });
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
before(async () => { app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T()); });
after(async () => { await app.close(); });

test('the Suppliers list says what is overdue, due soon and due later — and it adds up to the balance', async () => {
  const sup = ok(await req('POST', '/api/suppliers', { name: 'Copperbelt Fuels Ltd', supplies: 'fuel', payment_terms: '30 days' }), 'supplier');
  const deliver = async (daysAgo, litres, inv) => ok(await req('POST', '/api/fuel-deliveries', {
    supplier_id: sup.id, tank_id: fuel.t1.id, delivery_date: addDays(TODAY, -daysAgo), litres_delivered: litres, cost_per_litre: 20, invoice_number: inv,
  }), 'delivery ' + inv);
  await deliver(45, 1000, 'A');   // K20,000, due 15 days ago
  await deliver(28, 500, 'B');    // K10,000, due in 2 days
  await deliver(3, 250, 'C');     // K5,000, due in 27 days
  // Money must be in the bank before it can be paid out.
  ok(await req('POST', '/api/cash-book/opening-balance', { bank: 20000, password: require('./helpers/fixtures').PASSWORD }), 'money in the bank');
  ok(await req('POST', '/api/ap-payments', { supplier_id: sup.id, supplier_name: sup.name, bank_amount: 15000, date: TODAY }), 'payment');

  const row = ok(await req('GET', '/api/suppliers'), 'list').find((s) => s.id === sup.id);
  assert.equal(row.outstanding, 20000);
  assert.equal(row.overdue, 5000, 'K20,000 less the K15,000 paid');
  assert.equal(row.due_soon, 10000);
  assert.equal(row.later, 5000);
  assert.equal(row.no_terms, 0);
  assert.equal(row.oldest_overdue_days, 15);
  assert.equal(row.next_due_date, addDays(TODAY, 2));
  assert.equal(row.terms_days, 30);
  assert.equal(row.overdue + row.due_soon + row.later + row.no_terms, row.outstanding);
});

test('a supplier we owe nothing has nothing due', async () => {
  const s = ok(await req('POST', '/api/suppliers', { name: 'Kafue Drinks', supplies: 'shop', payment_terms: '7 days' }), 'supplier');
  const row = ok(await req('GET', '/api/suppliers'), 'list').find((x) => x.id === s.id);
  assert.equal(row.overdue + row.due_soon + row.later + row.no_terms, 0);
  assert.equal(row.terms_days, 7);
});
