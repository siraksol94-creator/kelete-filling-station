// 2026-12-28 — the pay shown step by step must be the pay the server works out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payWorking, additionBody, overtimePay } from '../../src/ux/hrModel';

import { statutoryFor } from '../../../backend/services/hrPayroll';
const rates = { napsa_rate: 0.05, napsa_cap: 1221.8, nhima_rate: 0.01, paye_bands: [{ upto: 5100, rate: 0 }, { upto: 7100, rate: 0.2 }, { upto: 9200, rate: 0.3 }, { upto: null, rate: 0.37 }] };
const r2 = (n) => Math.round(n * 100) / 100;
const lineOf = (basic, additions = 0) => { const gross = basic + additions, s = statutoryFor(gross, {}); return { basic, additions, absence: 0, gross, ...s, shortages: 0, shortage_plan: 0, advance: 0, other_deductions: 0, net: r2(gross - s.napsa - s.nhima - s.paye) }; };

test('typing an addition gives the same net as saving it', () => {
  for (const basic of [2500, 5000, 6500, 8800, 12000, 40000]) for (const add of [100, 733.33, 5000]) {
    assert.equal(payWorking(lineOf(basic), rates, { add }).net, lineOf(basic, add).net, `${basic}+${add}`);
  }
});
test('each deduction shows its formula', () => {
  const s = Object.fromEntries(payWorking(lineOf(6500, 800), rates).steps.map((x) => [x.key, x]));
  assert.match(s.napsa.how, /5% × gross 7,300\.00/); assert.match(s.paye.how, /20% × 1,835\.00/); assert.equal(s.paye.value, -367);
});
test('overtime from hours, or an amount typed over it', () => {
  assert.equal(overtimePay(3500, 6), 151.44);
  assert.deepEqual(additionBody({ what: 'Overtime', hours: '6', amount: '', note: '' }, 3500), { kind: 'Overtime', amount: 151.44, note: '6 hours' });
  assert.equal(additionBody({ what: 'Overtime', hours: '6', amount: '200', note: '' }, 3500).amount, 200);
  assert.deepEqual(additionBody({ what: 'Housing allowance', amount: '500', note: 'Dec' }, 1), { kind: 'Allowance', amount: 500, note: 'Housing, Dec' });
});
