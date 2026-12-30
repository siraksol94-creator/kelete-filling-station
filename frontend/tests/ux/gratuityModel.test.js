import test from 'node:test';
import assert from 'node:assert/strict';
import { netAfterTax, missingText, partRows, endsSoon, contractSummary } from '../../src/ux/gratuityModel';

test('Accounts must type the tax: empty, letters or too much cannot be paid', () => {
  assert.equal(netAfterTax(24000, '1500'), 22500);
  assert.equal(netAfterTax(24000, '0'), 24000);
  for (const bad of ['', ' ', 'x', '-5', '24000', '1,500', undefined]) assert.equal(netAfterTax(24000, bad), null, String(bad));
});
test('the staff form says what the contract comes to, and warns under 25%', () => {
  const f = { basic_salary: '4000', contract_start: '2026-01-01', contract_end: '2027-12-31', gratuity_percent: 25 };
  assert.match(contractSummary(f), /K24,000\.00.*24 months × 25%/);
  assert.doesNotMatch(contractSummary(f), /accountant/);
  assert.match(contractSummary({ ...f, gratuity_percent: '10' }), /accountant/);
  assert.match(contractSummary({ ...f, contract_start: '2026-01-15', contract_end: '2027-01-14' }), /12 months/);
  assert.equal(contractSummary({ ...f, contract_end: '' }), '');
});
test('what is due comes first; soon means within 60 days', () => {
  const part = (state, to) => ({ state, to, from: '2026-01-01' });
  const rows = partRows([{ name: 'B', parts: [part('building', '2026-12-31')] }, { name: 'A', parts: [part('later', '2027-12-31'), part('due', '2026-06-30')] }]);
  assert.deepEqual(rows.map((r) => r.state), ['due', 'building', 'later']);
  assert.equal(endsSoon(rows[1], '2026-11-15'), true);
  assert.equal(endsSoon(rows[1], '2026-06-15'), false);
});
test('missing months are named, not just counted', () => {
  assert.equal(missingText([]), '');
  assert.match(missingText(['2026-10', '2026-11']), /October 2026 and November 2026$/);
  assert.match(missingText(['2026-09', '2026-10', '2026-11', '2026-12']), /and 2 more$/);
});
