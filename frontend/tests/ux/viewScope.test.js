// Fuel | Shop | Whole station (decision 2026-12-07): a shop never sees fuel;
// a fuel station keeps the two apart unless it asks for the whole station.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scopesFor, pickScope, showsPart } from '../../src/ux/viewScope';
import { stationPL, stationMonth, scopeView } from '../../src/ux/profitModel';
import { trayTiles } from '../../src/ux/dashTrayModel';
import { cashFilters } from '../../src/ux/cashBookModel';

test('views: a shop only has Shop; a fuel station picks Fuel (default), Shop or Whole station', () => {
  assert.deepEqual(scopesFor('shop'), ['shop']);
  assert.deepEqual(scopesFor('fuel'), ['fuel', 'shop', 'station']);
  assert.deepEqual(scopesFor('hq'), ['station']);
  assert.equal(pickScope('fuel', null), 'fuel');
  assert.equal(pickScope('fuel', 'shop'), 'shop');
  assert.equal(pickScope('shop', 'fuel'), 'shop', 'a remembered Fuel view never shows at a shop');
  assert.equal(showsPart('fuel', 'shop'), false);
  assert.equal(showsPart('shop', 'fuel'), false);
  assert.equal(showsPart('station', 'fuel'), true);
});

// A day with shop and fuel trade.
const range = { revenue: 1000, cogs: 700, gross_profit: 300, net_profit: 250, damages: 0, supplier_rebates: 0, diff_value: -10, cash_difference: -5 };
const fuel = { credit_in_shop: 0, totals: { revenue: 5000, cost: 4500, gross_profit: 500, cash_variance: -20, litres: 200, margin_per_litre: 2.5 }, shifts: 2 };
const monthly = { total_revenue: 20000, gross_profit: 6000, net_profit: 5000, total_difference: -40 };
const fuelMonth = { totals: { revenue: 90000, gross_profit: 9000, litres: 3600 } };
const pl = stationPL(range, fuel);
const month = stationMonth(monthly, fuelMonth);
const ft = fuel.totals;
const text = (v) => JSON.stringify(v);

test('profit, shop branch: no fuel anywhere — no Fuel column, no litres, no grades — and net profit is the shop\'s', () => {
  const v = scopeView({ pl: stationPL(range, {}), month: stationMonth(monthly, {}), fuelTotals: {}, scope: 'shop', kind: 'shop' });
  assert.deepEqual(v.columns, ['shop']);
  assert.equal(v.showGrades, false);
  assert.ok(!/fuel|litre/i.test(text(v.kpis) + text(v.month) + text(v.rows.map((r) => r.label))), 'no fuel wording');
  assert.equal(v.rows.find((r) => r.key === 'net').values.shop, 250);
  assert.equal(v.kpis[0].label, 'Net profit');
});

test('profit, fuel station → Fuel: fuel figures only, stops at gross profit', () => {
  const v = scopeView({ pl, month, fuelTotals: ft, fuelShifts: 2, scope: 'fuel', kind: 'fuel' });
  assert.deepEqual(v.columns, ['fuel']);
  assert.deepEqual(v.rows.map((r) => r.key), ['sales', 'cost', 'cash', 'gross']);
  // gross is the server's fuel gross profit, as on the Whole station view
  assert.equal(v.rows.find((r) => r.key === 'gross').values.fuel, 500);
  assert.equal(v.showGrades, true);
  assert.ok(!/shop|stock/i.test(text(v.kpis) + text(v.month)), 'no shop wording');
  assert.deepEqual(v.month.map((m) => m.value), [90000, 9000, 3600]);
});

test('profit, fuel station → Shop: shop figures only, no fuel, stops at gross profit', () => {
  const v = scopeView({ pl, month, fuelTotals: ft, scope: 'shop', kind: 'fuel' });
  assert.deepEqual(v.columns, ['shop']);
  assert.ok(!v.rows.some((r) => r.key === 'net' || r.key === 'expenses'));
  assert.equal(v.showGrades, false);
  assert.ok(!/fuel|litre/i.test(text(v.kpis.map((k) => k.label)) + text(v.month.map((m) => m.label))));
  assert.equal(v.kpis[0].value, 300);
});

test('profit, Whole station: the three columns as before', () => {
  const v = scopeView({ pl, month, fuelTotals: ft, scope: 'station', kind: 'fuel' });
  assert.deepEqual(v.columns, ['shop', 'fuel', 'station']);
  assert.equal(v.rows.find((r) => r.key === 'net').values.station, pl.net);
});

test('dashboard shortcuts follow the view', () => {
  const base = { kind: 'fuel', canPos: true, canVouchers: true };
  assert.deepEqual(trayTiles({ ...base, scope: 'fuel' }), ['fuel']);
  assert.deepEqual(trayTiles({ ...base, scope: 'shop' }), ['pos', 'vouchers']);
  assert.deepEqual(trayTiles({ ...base, scope: 'station' }), ['fuel', 'pos', 'vouchers']);
  assert.deepEqual(trayTiles(base), ['fuel', 'pos', 'vouchers'], 'no scope = everything, as before');
});

test('cash book: a shop has no "Fuel takings" filter', () => {
  assert.ok(!cashFilters('shop').some((f) => f.key === 'fuel'));
  assert.ok(cashFilters('fuel').some((f) => f.key === 'fuel'));
});

// Who works where (2026-12-07).
import { sidesFor, scopesForUser } from '../../src/ux/viewScope';
const has = (...pages) => (p) => pages.includes(p);

test('rights: a shop cashier sees only the shop; a fuel attendant only fuel; both or admin see all three views', () => {
  const cashier = sidesFor({ kind: 'fuel', hasPage: has('POS', 'CashReport') });
  assert.deepEqual(cashier, { fuel: false, shop: true });
  assert.deepEqual(scopesForUser('fuel', cashier), ['shop']);
  const attendant = sidesFor({ kind: 'fuel', hasPage: has('FuelShifts') });
  assert.deepEqual(attendant, { fuel: true, shop: false });
  assert.deepEqual(scopesForUser('fuel', attendant), ['fuel']);
  assert.deepEqual(scopesForUser('fuel', sidesFor({ kind: 'fuel', hasPage: has('FuelShifts', 'POS') })), ['fuel', 'shop', 'station']);
  assert.deepEqual(scopesForUser('fuel', sidesFor({ kind: 'fuel', allAccess: true })), ['fuel', 'shop', 'station']);
});

test('rights: a Fuel right means nothing at a shop; someone with neither keeps the whole picture', () => {
  assert.deepEqual(sidesFor({ kind: 'shop', hasPage: has('FuelShifts') }), { fuel: false, shop: false });
  assert.deepEqual(scopesForUser('shop', { fuel: false, shop: false }), ['shop']);
  assert.deepEqual(scopesForUser('fuel', sidesFor({ kind: 'fuel', hasPage: has('AccountPayables') })), ['station']);
});

import { badgeKindFor } from '../../src/ux/viewScope';
test('menu label: a shop cashier at a fuel station reads Shop; everyone else the branch', () => {
  assert.equal(badgeKindFor('fuel', { fuel: false, shop: true }), 'shop');
  assert.equal(badgeKindFor('fuel', { fuel: true, shop: false }), 'fuel');
  assert.equal(badgeKindFor('fuel', { fuel: true, shop: true }), 'fuel');
  assert.equal(badgeKindFor('fuel', { fuel: false, shop: false }), 'fuel');
  assert.equal(badgeKindFor('shop', { fuel: false, shop: true }), 'shop');
  assert.equal(badgeKindFor('hq', { fuel: false, shop: true }), 'hq');
});
