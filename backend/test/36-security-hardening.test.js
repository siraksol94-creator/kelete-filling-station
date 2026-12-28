// SEC-1 … SEC-8 (pre-deploy security pass, 2026-11-30).
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp } = require('./helpers/app');
const { seedStaff } = require('./helpers/fixtures');
const { looksLike, cookieDomain } = require('../utils/uploadSafety');

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const PDF = Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1');

let app, staff;
before(async () => { app = await startApp(); staff = await seedStaff(app); });
after(async () => { await app.close(); });

async function upload(token, bytes, name, type) {
  const fd = new FormData();
  fd.append('kind', 'invoice');
  fd.append('file', new Blob([bytes], { type }), name);
  const res = await fetch(`${app.base}/api/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function filesCookie(token) {
  const res = await fetch(`${app.base}/api/settings/business/public`, { headers: { Authorization: `Bearer ${token}` } });
  const sc = res.headers.get('set-cookie') || '';
  return sc.split(';')[0];
}

describe('SEC-1 — uploads are what they claim to be', () => {
  test('a web page sent as image/png is refused', async () => {
    const r = await upload(staff.tokens.owner, '<script>alert(localStorage.token)</script>', 'x.html', 'image/png');
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });
  test('a real PNG named x.html is stored as .png', async () => {
    const r = await upload(staff.tokens.owner, PNG, 'x.html', 'image/png');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.path, /\.png$/);
  });
  test('a PDF is accepted and stored as .pdf', async () => {
    const r = await upload(staff.tokens.owner, PDF, 'invoice.PDF', 'application/pdf');
    assert.equal(r.status, 201);
    assert.match(r.body.path, /\.pdf$/);
  });
  test('content checks', () => {
    assert.ok(looksLike(PNG, 'image/png'));
    assert.ok(!looksLike(PNG, 'application/pdf'));
    assert.ok(!looksLike(Buffer.from('<html>'), 'image/jpeg'));
    assert.ok(looksLike(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'));
    assert.ok(!looksLike(PNG, 'text/html'));
  });
});

describe('SEC-3 — /uploads needs a login', () => {
  let rel;
  before(async () => { rel = (await upload(staff.tokens.owner, PNG, 'a.png', 'image/png')).body.path; });
  test('no cookie → 401', async () => {
    const res = await fetch(`${app.base}/uploads/${rel}`);
    assert.equal(res.status, 401);
  });
  test('a logged-in API call hands out the files cookie, and the file opens with it', async () => {
    const cookie = await filesCookie(staff.tokens.cashier);
    assert.match(cookie, /^kelete_files_[a-z0-9-]+=/);
    const res = await fetch(`${app.base}/uploads/${rel}`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-type'), 'image/png');
  });
  test('a forged cookie is refused', async () => {
    const res = await fetch(`${app.base}/uploads/${rel}`, { headers: { Cookie: 'kelete_files=abc.def.ghi' } });
    assert.equal(res.status, 401);
  });
  test('a web page left in uploads from before is not served at all', async () => {
    fs.writeFileSync(path.join(process.env.UPLOADS_DIR, 'invoices', 'old.html'), '<script>1</script>');
    const cookie = await filesCookie(staff.tokens.cashier);
    const res = await fetch(`${app.base}/uploads/invoices/old.html`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 404);
  });
  test('cookie domain covers the branch subdomains', () => {
    assert.equal(cookieDomain('hq.keletezm.com'), 'keletezm.com');
    assert.equal(cookieDomain('keletezm.com'), 'keletezm.com');
    assert.equal(cookieDomain('localhost'), null);
    assert.equal(cookieDomain('127.0.0.1'), null);
  });
});

describe('SEC-4 — drawer and printer need a login', () => {
  for (const p of ['open-drawer', 'print-receipt', 'print-report', 'print-count-worksheet']) {
    test(`POST /api/settings/${p} without a login → 401`, async () => {
      const r = await app.request('POST', `/api/settings/${p}`, { body: {} });
      assert.equal(r.status, 401);
    });
  }
  test('GET drawer-port stays open (the Electron shell reads it before login)', async () => {
    const r = await app.request('GET', '/api/settings/drawer-port');
    assert.equal(r.status, 200);
  });
});

describe('SEC-5 — licence panel', () => {
  test('a token in the address is not accepted', async () => {
    const login = await app.request('POST', '/admin/login', { body: { password: process.env.ADMIN_PASSWORD } });
    assert.equal(login.status, 200);
    assert.equal((await app.request('GET', `/admin/stats?token=${encodeURIComponent(login.body.token)}`)).status, 401);
    assert.equal((await app.request('GET', '/admin/stats', { headers: { 'x-admin-token': login.body.token } })).status, 200);
  });
  test('after 10 wrong passwords the panel stops accepting tries', async () => {
    for (let i = 0; i < 10; i++) {
      assert.equal((await app.request('POST', '/admin/login', { body: { password: `wrong-${i}` } })).status, 401);
    }
    const r = await app.request('POST', '/admin/login', { body: { password: process.env.ADMIN_PASSWORD } });
    assert.equal(r.status, 429, 'even the right password waits');
  });
});

describe('SEC-8 — first-account setup', () => {
  test('closed on the VPS web server', async () => {
    process.env.KELETE_TENANT_SERVER = '1';
    try {
      const r = await app.request('POST', '/api/auth/register-first', { body: { firstName: 'a', lastName: 'b', email: 'grab', password: 'x' } });
      assert.equal(r.status, 403);
      assert.ok(!app.db.prepare("SELECT 1 FROM users WHERE email = 'grab'").get());
    } finally { delete process.env.KELETE_TENANT_SERVER; }
  });
});
