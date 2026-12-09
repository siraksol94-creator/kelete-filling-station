// 2026-12-09 — phone, account number, username and email rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPhone, normalisePhone, isAccountNumber, isEmail, isLogin, phoneTyping } from '../../src/ux/contactRules';

test('a phone number is 10 digits; +260 is turned into 0', () => {
  assert.ok(isPhone('0977123456'));
  assert.ok(isPhone('+260 977 123 456'));
  assert.equal(normalisePhone('+260977123456'), '0977123456');
  assert.equal(normalisePhone('260977123456'), '0977123456');
  assert.ok(!isPhone('0977'));
  assert.ok(!isPhone('09771234567'));
  assert.ok(!isPhone('097712345a'));
  assert.equal(phoneTyping('097-712-34567'), '0977123456');
});

test('an account number is digits only', () => {
  assert.ok(isAccountNumber('0123456789012'));
  assert.ok(!isAccountNumber('ACC-1234'));
  assert.ok(!isAccountNumber(''));
});

test('the sign-in name is a username or an email address', () => {
  assert.ok(isLogin('mary.phiri'));
  assert.ok(isLogin('att1'));
  assert.ok(isLogin('mary@kelete.co.zm'));
  assert.ok(!isLogin('ma'));
  assert.ok(!isLogin('mary phiri'));
  assert.ok(!isLogin('mary@kelete'));
  assert.ok(isEmail('accounts@puma.co.zm'));
  assert.ok(!isEmail('accounts@'));
});
