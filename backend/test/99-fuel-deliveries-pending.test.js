// Phase 2 fuel-delivery receive flow — /pending + /receive against masterDB PO.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');

let app, db, staff, fuel;
const T = () => staff.tokens.owner;
const SLUG = 'lumumba';
// hostSlug reads req.headers['x-tenant'] || req.hostname; sending the header
// mirrors how nginx tags the request on the real VPS.
const hdr = { 'x-tenant': SLUG };

before(async () => {
  app = await startApp();
  db = app.db;
  staff = await seedStaff(app);
  fuel = await seedFuel(app, T(), { opening: 10000 });
});
after(async () => { await app.close(); });

// Build a masterDB PO targeted at this branch with ONE fuel line + ONE
// non-fuel line. The pending endpoint must return only the fuel line.
function seedMasterPo({ fuelProductName = 'Petrol', fuelSyncId, nonFuelSyncId, litres = 20000, cpl = 20 }) {
  const { masterDb } = require('../config/masterDb');
  const purchaseSyncId = randomUUID();
  const purchaseNumber = 'HQP-TEST-' + Math.floor(Math.random() * 1e6);
  const info = masterDb.prepare(`
    INSERT INTO hq_purchases (purchase_number, sync_id, supplier_name, invoice_number, date, total_amount, status)
    VALUES (?, ?, 'Test Supplier', 'INV-TEST', DATE('now'), ?, 'OPEN')
  `).run(purchaseNumber, purchaseSyncId, litres * cpl);
  const purchaseId = info.lastInsertRowid;
  masterDb.prepare(`
    INSERT INTO hq_purchase_items (
      purchase_id, purchase_sync_id, sync_id, product_sync_id, product_name,
      unit, dispatched_qty, cost_price, line_total, destination_slug,
      destination_name, status
    ) VALUES (?, ?, ?, ?, ?, 'LITRE', ?, ?, ?, ?, 'Lumumba', 'AWAITING_GRN')
  `).run(purchaseId, purchaseSyncId, randomUUID(), fuelSyncId, fuelProductName,
         litres, cpl, litres * cpl, SLUG);
  masterDb.prepare(`
    INSERT INTO hq_purchase_items (
      purchase_id, purchase_sync_id, sync_id, product_sync_id, product_name,
      unit, dispatched_qty, cost_price, line_total, destination_slug,
      destination_name, status
    ) VALUES (?, ?, ?, ?, 'Some Oil Can', 'PCS', 5, 10, 50, ?, 'Lumumba', 'AWAITING_GRN')
  `).run(purchaseId, purchaseSyncId, randomUUID(), nonFuelSyncId, SLUG);
  return { purchaseId, purchaseSyncId, purchaseNumber };
}

test('/pending returns ONLY fuel lines (by product_name match to fuel_grades)', async () => {
  // The seed uses Petrol/Diesel as grade names — a line with product_name 'Petrol'
  // must match even when no branch product row exists for it.
  const po = seedMasterPo({ fuelSyncId: randomUUID(), nonFuelSyncId: randomUUID() });
  const r = await app.request('GET', '/api/fuel-deliveries/pending', { token: T(), headers: hdr });
  assert.equal(r.status, 200, r.text);
  const mine = r.body.items.filter(i => i.purchase_number === po.purchaseNumber);
  assert.equal(mine.length, 1, 'exactly one fuel line should come back');
  assert.equal(mine[0].product_name, 'Petrol');
  assert.equal(Number(mine[0].ordered_litres), 20000);
});

test('/pending?debug=1 reports slug, raw count, match counts', async () => {
  const r = await app.request('GET', '/api/fuel-deliveries/pending?debug=1', { token: T(), headers: hdr });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.diag.slug, SLUG);
  assert.ok(r.body.diag.raw >= 1, `raw should be >=1 (saw ${r.body.diag.raw})`);
  assert.ok(r.body.diag.fuelNames >= 1, `fuel_grades should have at least Petrol+Diesel (saw ${r.body.diag.fuelNames})`);
});

test('/receive records the delivery as Pending (Option B — tank fires on HQ GRN, not here)', async () => {
  const po = seedMasterPo({ fuelSyncId: randomUUID(), nonFuelSyncId: randomUUID(), litres: 10000, cpl: 22 });
  const pending = await app.request('GET', '/api/fuel-deliveries/pending', { token: T(), headers: hdr });
  const line = pending.body.items.find(i => i.purchase_number === po.purchaseNumber);
  assert.ok(line, 'fuel line should be pending');

  const r = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: {
      hq_purchase_item_id: line.hq_purchase_item_id,
      tank_id: fuel.t1.id,   // Petrol tank
      dip_before: 10000,
      dip_after: 19950,       // 50 L short of the ordered 10,000 → variance -50
      invoice_number: 'SUP-INV-1',
    },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.actual_litres, 9950);
  assert.equal(r.body.variance_litres, -50);
  assert.ok(r.body.delivery?.delivery_number?.startsWith('FD-'));

  // Phase 3 (Option B): tank volume stays at opening (10,000) because the
  // tank_movement is posted at HQ Generate GRN, not here. The fuel_delivery
  // row is saved with status='Pending' and a link back to the HQ PO item.
  const vol = db.prepare('SELECT current_volume AS v FROM tanks WHERE id = ?').get(fuel.t1.id).v;
  assert.equal(vol, 10000, 'tank volume must NOT move at branch Receive (HQ GRN posts the tank_movement)');
  const fdRow = db.prepare('SELECT status, hq_purchase_item_id FROM fuel_deliveries WHERE delivery_number = ?').get(r.body.delivery.delivery_number);
  assert.equal(String(fdRow.status).toLowerCase(), 'pending', 'fuel_delivery should be Pending until HQ GRN');
  assert.equal(Number(fdRow.hq_purchase_item_id), Number(line.hq_purchase_item_id));

  // PO line is RECEIPT_REPORTED on masterDB so it appears on HQ Generate GRN
  // (same status the normal branch Confirm Received flow writes).
  const { masterDb } = require('../config/masterDb');
  const after = masterDb.prepare('SELECT status, received_qty, reason FROM hq_purchase_items WHERE id = ?').get(line.hq_purchase_item_id);
  assert.equal(after.status, 'RECEIPT_REPORTED');
  assert.equal(Number(after.received_qty), 9950);
  assert.equal(after.reason, 'Short');

  // The PO header must also be stamped with confirmed_at_branch so HQ's
  // Generate GRN query (/api/hq/grns/awaiting-generation) finds it.
  const header = masterDb.prepare('SELECT confirmed_at_branch, confirmed_branch_slug FROM hq_purchases WHERE sync_id = ?').get(line.purchase_sync_id);
  assert.ok(header.confirmed_at_branch, 'hq_purchases.confirmed_at_branch must be set after fuel receive');
  assert.equal(header.confirmed_branch_slug, SLUG);

  // The branch supplier was auto-created from the HQ PO's supplier_name
  // ("Test Supplier" in seedMasterPo) and linked to the fuel_delivery row.
  const fd = db.prepare('SELECT supplier_id FROM fuel_deliveries WHERE delivery_number = ?').get(r.body.delivery.delivery_number);
  assert.ok(fd.supplier_id, 'fuel_deliveries.supplier_id must be set (needed for AP)');
  const sup = db.prepare('SELECT name FROM suppliers WHERE id = ?').get(fd.supplier_id);
  assert.equal(String(sup.name).toLowerCase(), 'test supplier');

  // Line no longer shows up on /pending
  const pending2 = await app.request('GET', '/api/fuel-deliveries/pending', { token: T(), headers: hdr });
  const stillThere = pending2.body.items.find(i => i.hq_purchase_item_id === line.hq_purchase_item_id);
  assert.equal(stillThere, undefined, 'the received line should drop off /pending');
});

test('/receive refuses dip_after <= dip_before', async () => {
  const po = seedMasterPo({ fuelSyncId: randomUUID(), nonFuelSyncId: randomUUID() });
  const pending = await app.request('GET', '/api/fuel-deliveries/pending', { token: T(), headers: hdr });
  const line = pending.body.items.find(i => i.purchase_number === po.purchaseNumber);
  const r = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: { hq_purchase_item_id: line.hq_purchase_item_id, tank_id: fuel.t1.id, dip_before: 500, dip_after: 400 },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /dip_after must be greater/i);
});

// 2026-12-19 — Phase 3: the notifications/incoming endpoint must not crash
// when the branch has fuel grades. The harness opens one DB file while the
// notifications endpoint goes through getTenantDb(slug), which points at a
// different file, so we don't assert on the filtered line count here (the
// real filter is exercised on the live VPS, where the two paths resolve to
// the same tenant file). This test just guards against a SQL error path.
test('/notifications/incoming responds 200 with a stock array', async () => {
  seedMasterPo({ fuelSyncId: randomUUID(), nonFuelSyncId: randomUUID() });
  const r = await app.request('GET', `/api/notifications/incoming?slug=${SLUG}`, { token: T(), headers: hdr });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.body.stock), 'stock should always be an array');
});
