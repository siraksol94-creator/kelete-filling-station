// 2026-12-09 — phone numbers, account numbers, usernames and emails, checked
// the same way on Suppliers and Users. Keep in step with
// backend/services/contactRules.js. Kept free of React for the tests.
export function normalisePhone(v) {
  let d = String(v ?? '').replace(/[\s\-().]/g, '');
  if (d.startsWith('+260')) d = '0' + d.slice(4);
  else if (/^260\d{9}$/.test(d)) d = '0' + d.slice(3);
  return d;
}
export const isPhone = (v) => /^\d{10}$/.test(normalisePhone(v));
export const isAccountNumber = (v) => /^\d+$/.test(String(v ?? '').replace(/\s/g, ''));
export const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v ?? '').trim());
export const isUsername = (v) => /^[A-Za-z0-9._-]{3,40}$/.test(String(v ?? '').trim());
export const isLogin = (v) => (String(v ?? '').includes('@') ? isEmail(v) : isUsername(v));
// What may be typed into a phone box: digits only, at most 10.
export const phoneTyping = (v) => String(v ?? '').replace(/\D/g, '').slice(0, 10);
export const digitsOnly = (v) => String(v ?? '').replace(/\D/g, '');
