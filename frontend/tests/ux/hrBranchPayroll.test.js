// 2026-12-28 — payroll sheet before and after approval, absence suggestion, register.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payrollSheetHtml, payrollState, suggestAbsence, stamp, attendanceHtml, payslipRows, paySteps } from '../../src/ux/hrModel';

const line = { staff_sync_id: 'a', name: 'Joseph <b>', job_title: 'Attendant', basic: 3500, additions: 600, absence: 0, gross: 4100, napsa: 205, nhima: 41, paye: 0, shortages: 120, shortage_plan: 0, advance: 0, other_deductions: 0, net: 3734, details: { attendance: { worked: 23, absent: 2, leave: 0 } } };
const pay = (submission) => ({ status: 'draft', submission, lines: [line], totals: { people: 1, gross: 4100, napsa: 205, nhima: 41, paye: 0, shortages: 120, absence: 0, net: 3734, attendance: { worked: 23, absent: 2, leave: 0, unmarked: 0 } } });

test('an absence deduction is suggested over 26 working days, never more than the salary', () => {
  assert.equal(suggestAbsence(3500, 2), 269.23);
  assert.equal(suggestAbsence(3500, 0), 0);
  assert.equal(suggestAbsence(2600, 40), 2600);
});
test('times are Zambian, 24-hour', () => assert.equal(stamp('2026-12-01T22:30:00.000Z'), '2 December 2026, 00:30'));
test('the sheet says draft before approval, and who and when after it', () => {
  const draft = payrollSheetHtml(pay(null), { period: '2026-11' });
  assert.match(draft, /Draft, not approved/); assert.match(draft, /3,734\.00/); assert.ok(!draft.includes('Joseph <b>'), 'names are escaped');
  const done = payrollSheetHtml(pay({ status: 'Approved', submitted_by: 'Mary', submitted_at: '2026-11-30T10:00:00Z', decided_by: 'Finance', decided_at: '2026-12-01T08:15:00Z', paid_from: 'Bank', pay_date: '2026-12-01' }), { period: '2026-11' });
  assert.match(done, /Approved and paid by HQ/); assert.match(done, /1 December 2026, 10:15/); assert.match(done, /Finance/); assert.ok(!done.includes('Draft'));
});
test('the states a branch sees', () => {
  assert.equal(payrollState(pay({ status: 'Submitted' })).key, 'waiting');
  assert.equal(payrollState(pay({ status: 'Returned' })).key, 'returned');
  assert.equal(payrollState(pay({ status: 'Withdrawn' })).key, 'draft');
});
test('absence is on the payslip; the register marks open days', () => {
  assert.ok(payslipRows({ ...line, absence: 100 }).some(([l, v]) => /Absence/.test(l) && v === 100));
  assert.match(attendanceHtml({ period: '2026-11', days: ['2026-11-01'], rows: [{ name: 'A', cells: [{ code: '', source: 'none' }], totals: { worked: 0, absent: 0, leave: 0 } }] }), />\?</);
});
test('the branch can follow its payroll: HQ, Accounts, paid', () => {
  const steps = (submission, more = {}) => { const p = pay(submission); return paySteps({ ...p, totals: { ...p.totals, ...more } }).map((s) => s.state).join(' '); };
  assert.equal(steps(null), 'now next next next');
  assert.equal(steps({ status: 'Returned' }), 'now next next next');
  assert.equal(steps({ status: 'Submitted' }), 'done now next next');
  assert.equal(steps({ status: 'ToPay' }), 'done done now next');
  assert.equal(steps({ status: 'Approved' }), 'done done done done');
  assert.equal(payrollState({ ...pay({ status: 'ToPay' }), totals: { people: 5, paid_people: 2 } }).label, 'With Accounts, 2 of 5 paid');
  const sheet = payrollSheetHtml(pay({ status: 'ToPay', decided_by: 'Finance', decided_at: '2026-12-01T08:15:00Z' }), { period: '2026-11' });
  assert.match(sheet, /Finance/); assert.match(sheet, /Not paid/);
});
test('Head Office\'s own staff: no approval step, Accounts still pays', () => {
  const p = (submission) => ({ ...pay(submission), book: 'hq' });
  const steps = (submission) => paySteps(p(submission)).map((s) => `${s.key}:${s.state}`).join(' ');
  assert.equal(steps(null), 'hr:now accounts:next paid:next');
  assert.equal(steps({ status: 'ToPay' }), 'hr:done accounts:now paid:next');
  assert.equal(steps({ status: 'Approved' }), 'hr:done accounts:done paid:done');
  assert.equal(payrollState(p({ status: 'ToPay' })).label, 'Sent to Accounts');
});
