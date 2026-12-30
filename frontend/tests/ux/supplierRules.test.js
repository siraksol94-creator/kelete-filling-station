// Suppliers rebuild (decision 2026-11-28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suppliesOf, fuelSuppliers, supplierFilter, balanceWords, supplierKinds, contactLine, tpinTerms, dueTotals, dueLine, branchesForSupplier } from '../../src/ux/supplierRules';

const list = [
  { id: 1, name: 'Puma Energy', supplies: 'fuel', outstanding: 0 },
  { id: 2, name: "Mama's Bakery", supplies: 'shop', outstanding: 960 },
  { id: 3, name: 'Engen Zambia', supplies: 'fuel', outstanding: 197500 },
  { id: 4, name: 'Varun Beverages', outstanding: -50 },
  { id: 5, name: 'Old Oil Co', supplies: 'fuel', status: 'Inactive', outstanding: 0 },
];

test('supplies: unset reads as both', () => {
  assert.equal(suppliesOf({}), 'both');
  assert.equal(suppliesOf({ supplies: 'FUEL' }), 'fuel');
});

test('fuel pickers: fuel suppliers first, no shop-only, no inactive', () => {
  assert.deepEqual(fuelSuppliers(list).map((s) => s.id), [3, 1, 4]);
});

test('Suppliers filters', () => {
  assert.deepEqual(supplierFilter(list, 'all').map((s) => s.id), [1, 2, 3, 4]);
  assert.deepEqual(supplierFilter(list, 'shop').map((s) => s.id), [2, 4]);
  assert.deepEqual(supplierFilter(list, 'owe').map((s) => s.id), [2, 3]);
  assert.deepEqual(supplierFilter(list, 'inactive').map((s) => s.id), [5]);
});

test('balance in words, never a bare minus', () => {
  assert.deepEqual(balanceWords(960), { tone: 'owe', label: 'We owe', amount: 'K960.00' });
  assert.equal(balanceWords(-2500).label, 'In credit');
  assert.equal(balanceWords(-2500).amount.includes('-'), false);
  assert.equal(balanceWords(0).label, 'Settled');
});

// List wording (cleanup 2026-12-07).
test('kinds: fuel only, shop only and both are counted apart (unset reads as both)', () => {
  const list = [{ supplies: 'fuel' }, { supplies: 'fuel' }, { supplies: 'shop' }, { supplies: 'both' }, {}];
  assert.deepEqual(supplierKinds(list), { fuel: 2, shop: 1, both: 2 });
  assert.deepEqual(supplierKinds(null), { fuel: 0, shop: 0, both: 0 });
});

test('contact line: only what is filled in, nothing when empty', () => {
  assert.equal(contactLine({ contact_person: 'Mary', phone: '+260 97 1', address: '' }), 'Mary · +260 97 1');
  assert.equal(contactLine({ contact_person: '  ', phone: null }), '');
  assert.equal(contactLine(null), '');
});

test('TPIN and terms: labelled, no dangling dash', () => {
  assert.equal(tpinTerms({ tpin: '1000000001', payment_terms: '30 days' }), 'TPIN 1000000001 · 30 days');
  assert.equal(tpinTerms({ payment_terms: '7 days' }), '7 days');
  assert.equal(tpinTerms({ tpin: '1000000003' }), 'TPIN 1000000003');
  assert.equal(tpinTerms({}), '—');
});

// When money is due (2026-12-07).
const money = (n) => 'K' + Number(n).toFixed(2);
const day = (d) => d;
test('due: totals and the Overdue filter', () => {
  const list = [
    { name: 'A', status: 'Active', outstanding: 900, overdue: 400, due_soon: 500 },
    { name: 'B', status: 'Active', outstanding: 300, overdue: 0, due_soon: 300 },
    { name: 'C', status: 'Active', outstanding: 0, overdue: 0, due_soon: 0 },
  ];
  assert.deepEqual(dueTotals(list), { overdue: 400, overdueCount: 1, dueSoon: 800, dueSoonCount: 2 });
  assert.deepEqual(supplierFilter(list, 'overdue').map((s) => s.name), ['A']);
});

test('due: the line under the balance', () => {
  assert.deepEqual(dueLine({ outstanding: 900, overdue: 400, oldest_overdue_days: 12 }, money, day), { text: 'K400.00 overdue · 12 days late', tone: 'late' });
  assert.deepEqual(dueLine({ outstanding: 300, due_soon: 300, next_due_date: '2026-12-09' }, money, day), { text: 'K300.00 due by 2026-12-09', tone: 'soon' });
  assert.deepEqual(dueLine({ outstanding: 120, no_terms: 120 }, money, day), { text: 'No payment terms set', tone: 'none' });
  assert.deepEqual(dueLine({ outstanding: 50, later: 50, next_due_date: '2027-01-05' }, money, day), { text: 'Next due 2027-01-05', tone: 'ok' });
  assert.equal(dueLine({ outstanding: 0 }, money, day), null);
});

test('1Card offers only the suppliers ticked for the station; a delivery any fuel supplier', () => {
  const list = [{ name: 'ENGEN', supplies: 'fuel', supplies_here: true }, { name: 'TOTAL', supplies: 'fuel', supplies_here: false }, { name: 'OLD', supplies: 'fuel' }];
  assert.deepEqual(fuelSuppliers(list).map((s) => s.name), ['ENGEN', 'OLD'], 'OLD: an older server sends no mark');
  assert.deepEqual(fuelSuppliers(list, { anyStation: true }).map((s) => s.name), ['ENGEN', 'OLD', 'TOTAL']);
});

test('a supplier\'s branches: the ticked ones, or all while none is ticked', () => {
  const all = [{ slug: 'lumumba' }, { slug: 'manda' }];
  assert.deepEqual(branchesForSupplier(all, { branches: ['manda'] }), [{ slug: 'manda' }]);
  assert.deepEqual(branchesForSupplier(all, { branches: [] }), all);
  assert.deepEqual(branchesForSupplier(all, null), all);
});
