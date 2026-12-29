// 2026-12-28 — the details a payslip prints: what is missing and what is wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingDetails, detailProblem, nrcFormat } from '../../src/ux/hrModel';

const full = { sync_id: 'a', name: 'Ann', nrc: '123456/78/1', napsa_no: '100', tpin: '1002003004', bank_name: 'Zanaco', bank_account: '55' };
test('payslip details: gaps, cash and exemptions', () => {
  assert.deepEqual(missingDetails(full), []);
  assert.deepEqual(missingDetails({}), ['nrc', 'napsa_no', 'tpin', 'bank_name', 'bank_account']);
  assert.deepEqual(missingDetails({ ...full, bank_name: 'Cash', bank_account: '', napsa_no: '', napsa_exempt: 1 }), []);
});
test('payslip details: wrong or shared numbers', () => {
  assert.equal(nrcFormat('123456781'), '123456/78/1');
  assert.equal(detailProblem('tpin', { ...full, tpin: '123' }).stop, true);
  const twin = { ...full, sync_id: 'b', name: 'Ben' };
  assert.equal(detailProblem('nrc', twin, [full, twin]).stop, true);
  assert.equal(detailProblem('bank_account', twin, [full, twin]).stop, false);
  assert.equal(detailProblem('bank_account', { ...twin, bank_name: 'FNB' }, [full]), null);
});
