// Every HQ page's calls need that page's right (they used to be open to anyone
// signed in at HQ), and /auth/me gives a person's rights as they are now.
// Throwaway database; invented users.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, createUser, login } = require('./helpers/fixtures');

const PAGES = [
  ['HQSalesReport', 'GET', '/api/hq/sales-report'],
  ['HQInventoryReport', 'GET', '/api/hq/inventory-report'],
  ['HQCashPosition', 'GET', '/api/hq/cash-position'],
  ['HQPurchases', 'POST', '/api/hq/purchases'],
  ['HQPurchases', 'DELETE', '/api/hq/purchases/1'],
  ['HQConfirmGrn', 'POST', '/api/hq/grns/generate'],
  ['HQGrnArchive', 'GET', '/api/hq/grns/archive'],
  ['HQVariances', 'GET', '/api/hq/variances'],
  ['HQConfirmDamages', 'PUT', '/api/hq/damages/x/1/confirm'],
  ['HQSuppliers', 'POST', '/api/hq/suppliers/1/payments'],
];

let app;
const denied = (r) => r.status === 403 && r.body && r.body.code === 'PERMISSION_DENIED';

before(async () => { app = await startApp(); await seedStaff(app); });
after(async () => { await app.close(); });

test('HQ pages: refused without the tick, let through with it, refused again once it is taken away', async () => {
  await createUser(app.db, { email: 'clerk', role: 'Staff', permissions: [] });
  const token = await login(app, 'clerk');
  const give = (list) => app.db.prepare("UPDATE users SET permissions = ? WHERE email = 'clerk'").run(JSON.stringify(list));
  for (const [page, method, path] of PAGES) {
    const call = () => app.request(method, path, { token, ...(method === 'GET' ? {} : { body: {} }) });
    give([]);
    assert.ok(denied(await call()), `${method} ${path} without a tick`);
    give([`${page}:View`]);
    assert.ok(!denied(await call()), `${method} ${path} with ${page}`);
    give([]);
    assert.ok(denied(await call()), `${method} ${path} after it is taken away`);
  }
});

test('/auth/me gives the rights as they are now, and nothing to a stopped account', async () => {
  await createUser(app.db, { email: 'mover', role: 'Staff', permissions: ['Fuel:View'] });
  const token = await login(app, 'mover');
  const me = () => app.request('GET', '/api/auth/me', { token });
  assert.deepEqual((await me()).body, { role: 'Staff', permissions: ['Fuel:View'] });
  app.db.prepare("UPDATE users SET permissions = '[\"HR:View\"]' WHERE email = 'mover'").run();
  assert.deepEqual((await me()).body.permissions, ['HR:View']);
  app.db.prepare("UPDATE users SET status = 'Inactive' WHERE email = 'mover'").run();
  assert.equal((await me()).status, 403);
  assert.equal((await app.request('GET', '/api/auth/me')).status, 401);
});
