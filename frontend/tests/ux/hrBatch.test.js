// 2026-12-09 — batch salary payment: the picked people, their total, and the bank list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchTotals, bankListHtml } from '../../src/ux/hrModel';

const lines = [
  { staff_sync_id: 'a', name: 'John Banda', net: 3473.99 },
  { staff_sync_id: 'b', name: 'Mary Phiri', net: 3214.99 },
  { staff_sync_id: 'c', name: 'Paul Admin', net: 0 },
  { staff_sync_id: 'd', name: 'Ruth Mwale', net: 3477.99, paid: { pv_number: 'PV-1' } },
];

test('only picked people not yet paid are in the batch; nothing below 0 is paid out', () => {
  const b = batchTotals(lines, ['a', 'b', 'c', 'd']);
  assert.deepEqual(b.chosen.map((l) => l.name), ['John Banda', 'Mary Phiri', 'Paul Admin']);
  assert.equal(b.count, 3);
  assert.equal(b.total, 6688.98);
  assert.equal(batchTotals(lines, []).count, 0);
});

test('the bank list shows bank, account and total, and flags anyone with no account', () => {
  const staff = [{ sync_id: 'a', bank_name: 'Zanaco', bank_account: '0123456789', nrc: '111111/11/1' }, { sync_id: 'b' }];
  const html = bankListHtml(lines.slice(0, 2), staff, { business: 'Kelete Lumumba Road', period: '2026-12', paidFrom: 'Bank' });
  assert.match(html, /Zanaco/);
  assert.match(html, /0123456789/);
  assert.match(html, /none — pay by cash/);
  assert.match(html, /1 without a bank account/);
  assert.match(html, /K6,688\.98/);
  assert.doesNotMatch(bankListHtml([{ staff_sync_id: 'x', name: '<b>', net: 5 }], [], { period: '2026-12' }), /<b>/, 'names are escaped');
});
