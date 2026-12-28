// HR & Payroll: month labels and the payslip lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { periodLabel, shiftPeriod, payslipRows, payslipsHtml, fullPayrollHtml } from '../../src/ux/hrModel';

test('months', () => {
  assert.equal(periodLabel('2026-12'), 'December 2026');
  assert.equal(shiftPeriod('2026-12', 1), '2027-01');
  assert.equal(shiftPeriod('2026-01', -1), '2025-12');
});

const line = {
  name: 'Mary Phiri', job_title: 'Cashier', basic: 3000, additions: 300, gross: 3300, shortages: 100, advance: 500, other_deductions: 50, net: 2650,
  details: {
    additions: [{ kind: 'Overtime', amount: 300, note: '6 hours' }],
    shortages: [{ kind: 'Shop cash report', date: '2026-12-01', amount: 120, waived: 20, deducted: 100 }, { kind: 'Fuel shift', date: '2026-12-03', amount: 10, waived: 10, deducted: 0 }],
    advances: [{ kind: 'Advance', reason: 'School fees', instalment: 500 }],
    other_deductions: [{ amount: 50, note: 'Uniform' }],
  },
};

test('payslip lines: basic, additions, gross, each deduction, net — a fully waived shortage is left off', () => {
  const rows = payslipRows(line);
  assert.deepEqual(rows.map((r) => r[0]), [
    'Basic salary', 'Overtime — 6 hours', 'Gross pay',
    'Shop cash report shortage 2026-12-01 (K20.00 waived)', 'Advance repayment — School fees', 'Deduction — Uniform', 'Net pay',
  ]);
  assert.equal(rows[rows.length - 1][1], 2650);
});

test('payslip print: names escaped, draft marked', () => {
  const html = payslipsHtml([{ ...line, name: 'A <b>' }], { business: 'Kelete', period: '2026-12', final: false });
  assert.ok(html.includes('A &lt;b&gt;'));
  assert.ok(html.includes('DRAFT'));
  assert.ok(!payslipsHtml([line], { period: '2026-12', final: true }).includes('DRAFT'));
});

test('View payroll: the sheet once, then a payslip for every person', () => {
  const lines = [{ ...line, name: 'Ann' }, { ...line, name: 'Ben <i>' }];
  const html = fullPayrollHtml({ lines, totals: {} }, { business: 'Kelete', period: '2026-12' });
  assert.equal(html.match(/class="sheet-part"/g).length, 1);
  assert.equal(html.match(/class="slip"/g).length, 2);
  assert.ok(html.includes('Payroll for December 2026') && html.includes('Ben &lt;i&gt;') && !html.includes('Ben <i>'));
});
