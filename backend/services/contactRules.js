// 2026-12-09 — phone numbers, account numbers, usernames and emails, checked
// the same way on Suppliers and Users. Keep in step with
// frontend/src/ux/contactRules.js.
//
// Phone: 10 digits, the Zambian way it is dialled at home (0977 123 456).
// "+260 977 123 456" and "260977123456" are accepted and stored as 0977123456.
function normalisePhone(v) {
  let d = String(v ?? '').replace(/[\s\-().]/g, '');
  if (d.startsWith('+260')) d = '0' + d.slice(4);
  else if (/^260\d{9}$/.test(d)) d = '0' + d.slice(3);
  return d;
}
const isPhone = (v) => /^\d{10}$/.test(normalisePhone(v));
const isAccountNumber = (v) => /^\d+$/.test(String(v ?? '').replace(/\s/g, ''));
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v ?? '').trim());
// A username: 3–40 letters, digits, dot, dash or underscore (no spaces).
const isUsername = (v) => /^[A-Za-z0-9._-]{3,40}$/.test(String(v ?? '').trim());
// The Users "Username" box takes a username or an email address.
const isLogin = (v) => (String(v ?? '').includes('@') ? isEmail(v) : isUsername(v));

module.exports = { normalisePhone, isPhone, isAccountNumber, isEmail, isUsername, isLogin };
