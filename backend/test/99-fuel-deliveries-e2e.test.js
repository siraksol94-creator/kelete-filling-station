// End-to-end verification of the Kelete fuel-delivery flow:
// HQ PO → branch "Pending from HQ" → Receive → HQ Generate GRN → AP posting.
//
// Six scenarios (one per acceptance question in the brief). All tests run in
// the same process against a single fresh harness DB — each test seeds its
// own HQ PO so lines don't collide.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');

let app, db, staff, fuel;
let TENANT_ID;
const T = () => staff.tokens.owner;
const SLUG = 'lumumba';
const hdr = { 'x-tenant': SLUG };

// Insert a HQ PO + fuel line on master.db targeting SLUG. Identical pattern
// to backend/test/99-fuel-deliveries-pending.test.js so we stay aligned.
function seedMasterPo({
  fuelProductName = 'Petrol',
  fuelSyncId = randomUUID(),
  litres = 20000,
  cpl = 20,
  supplierName = 'Test Supplier',
  invoiceNumber = 'INV-TEST',
} = {}) {
  const { masterDb } = require('../config/masterDb');
  const purchaseSyncId = randomUUID();
  const purchaseNumber = 'HQP-TEST-' + Math.floor(Math.random() * 1e8);
  const info = masterDb.prepare(`
    INSERT INTO hq_purchases (purchase_number, sync_id, supplier_name, invoice_number, date, total_amount, status)
    VALUES (?, ?, ?, ?, DATE('now'), ?, 'OPEN')
  `).run(purchaseNumber, purchaseSyncId, supplierName, invoiceNumber, litres * cpl);
  const purchaseId = info.lastInsertRowid;
  const itemInfo = masterDb.prepare(`
    INSERT INTO hq_purchase_items (
      purchase_id, purchase_sync_id, sync_id, product_sync_id, product_name,
      unit, dispatched_qty, cost_price, line_total, destination_slug,
      destination_name, status
    ) VALUES (?, ?, ?, ?, ?, 'LITRE', ?, ?, ?, ?, 'Lumumba', 'AWAITING_GRN')
  `).run(purchaseId, purchaseSyncId, randomUUID(), fuelSyncId, fuelProductName,
         litres, cpl, litres * cpl, SLUG);
  return { purchaseId, purchaseSyncId, purchaseNumber, itemId: itemInfo.lastInsertRowid };
}

before(async () => {
  app = await startApp();
  db = app.db;
  // The branch supplier auto-create reads sync_config.tenant_id to stamp
  // suppliers.tenant_id — without a value the ledger (WHERE s.tenant_id=?)
  // cannot find the new supplier. Set one up-front; the production VPS
  // always has this row after central registration.
  try {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tenant_id', ?)").run('test-tenant');
  } catch (_) { /* some older schemas lack sync_config */ }
  TENANT_ID = db.prepare("SELECT value FROM sync_config WHERE key = 'tenant_id'").get()?.value;

  // Register the branch in masterDb.tenants so hqGrns endpoints that gate on
  // isRegistered() will accept it. Also used by Q5 below.
  const { masterDb } = require('../config/masterDb');
  masterDb.prepare('INSERT OR IGNORE INTO tenants (slug, business_name, is_active) VALUES (?, ?, 1)').run(SLUG, 'Lumumba');

  staff = await seedStaff(app);
  fuel = await seedFuel(app, T(), { opening: 0 });

  // Mount /api/hq/grns onto the live server — server.js skips this prefix by
  // design (it's an HQ-only route, normally only reached via server-tenant.js).
  // We re-require after startApp so masterDb is in place.
  app.module.app.use('/api/hq/grns', require('../routes/hqGrns'));
});
after(async () => { await app.close(); });

// ────────────────────────────────────────────────────────────────────
// Q1 — POST /api/fuel-deliveries/receive end-to-end.
// ────────────────────────────────────────────────────────────────────
test('Q1 receive: creates fuel_delivery, posts tank_movements, flips status, stamps header', async () => {
  const po = seedMasterPo({ litres: 10000, cpl: 22, invoiceNumber: 'INV-Q1' });

  const r = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: {
      hq_purchase_item_id: po.itemId,
      tank_id: fuel.t1.id,
      dip_before: 0,
      dip_after: 10000,
      invoice_number: 'SUP-INV-Q1',
    },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.actual_litres, 10000);
  assert.ok(r.body.delivery?.delivery_number?.startsWith('FD-'));

  // Tank movement posted
  const mv = db.prepare(`SELECT type, litres FROM tank_movements WHERE ref_table = 'fuel_deliveries' AND ref_id = ?`).get(r.body.delivery.id);
  assert.equal(mv.type, 'delivery');
  assert.equal(Number(mv.litres), 10000);

  // Status flip on master.db
  const { masterDb } = require('../config/masterDb');
  const aft = masterDb.prepare('SELECT status, received_qty FROM hq_purchase_items WHERE id = ?').get(po.itemId);
  assert.equal(aft.status, 'RECEIPT_REPORTED');

  // Header stamps
  const hdrRow = masterDb.prepare(`
    SELECT confirmed_at_branch, confirmed_by_branch, confirmed_branch_slug, supplier_invoice_number
      FROM hq_purchases WHERE sync_id = ?
  `).get(po.purchaseSyncId);
  assert.ok(hdrRow.confirmed_at_branch, 'confirmed_at_branch must be set');
  assert.equal(hdrRow.confirmed_branch_slug, SLUG);
  assert.equal(hdrRow.supplier_invoice_number, 'SUP-INV-Q1');
});

// ────────────────────────────────────────────────────────────────────
// Q2 — GET /api/fuel-deliveries/pending — right rows, right shape.
// ────────────────────────────────────────────────────────────────────
test('Q2 pending: returns only AWAITING_GRN fuel lines for this branch with expected keys', async () => {
  const po = seedMasterPo({ litres: 12345, cpl: 19, invoiceNumber: 'INV-Q2' });
  const r = await app.request('GET', '/api/fuel-deliveries/pending', { token: T(), headers: hdr });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.body.items));
  const mine = r.body.items.find((x) => x.purchase_number === po.purchaseNumber);
  assert.ok(mine, 'our PO should be in /pending');
  // Shape the frontend consumes: ids + display fields.
  for (const key of ['hq_purchase_item_id', 'purchase_sync_id', 'product_name', 'ordered_litres', 'cost_price', 'supplier_name', 'purchase_number', 'purchase_date']) {
    assert.ok(key in mine, `pending item is missing "${key}"`);
  }
  assert.equal(Number(mine.ordered_litres), 12345);

  // Negative: the confirmed Q1 line should be gone; a non-matching destination should not appear.
  const otherSlug = 'otherbranch';
  const { masterDb } = require('../config/masterDb');
  const psId = randomUUID();
  const info = masterDb.prepare(`INSERT INTO hq_purchases (purchase_number, sync_id, supplier_name, date, total_amount, status) VALUES (?, ?, 'X', DATE('now'), 100, 'OPEN')`)
    .run('HQP-OTHER-' + Math.floor(Math.random() * 1e8), psId);
  masterDb.prepare(`INSERT INTO hq_purchase_items (purchase_id, purchase_sync_id, sync_id, product_sync_id, product_name, unit, dispatched_qty, cost_price, line_total, destination_slug, status) VALUES (?, ?, ?, ?, 'Petrol', 'LITRE', 100, 1, 100, ?, 'AWAITING_GRN')`)
    .run(info.lastInsertRowid, psId, randomUUID(), randomUUID(), otherSlug);
  const r2 = await app.request('GET', '/api/fuel-deliveries/pending', { token: T(), headers: hdr });
  assert.equal(r2.body.items.filter((x) => x.purchase_number.startsWith('HQP-OTHER-')).length, 0, 'other branches must not leak into /pending');
});

// ────────────────────────────────────────────────────────────────────
// Q3 — Group-tank capacity guard (plumbed tanks share fluid).
// ────────────────────────────────────────────────────────────────────
test('Q3 group capacity: sums across group_code for the won\'t-fit guard', async () => {
  // Two 10,000 L tanks sharing group 'GRPA', same Petrol grade. Opening 0.
  const mkTank = async (code) => {
    const r = await app.request('POST', '/api/tanks', {
      token: T(),
      body: { code, name: `${code} (grouped)`, fuel_grade_id: fuel.petrol.id,
              capacity_litres: 10000, current_volume: 0, group_code: 'GRPA', vessel_count: 1 },
    });
    assert.equal(r.status, 201, r.text);
    return r.body;
  };
  const ga = await mkTank('GRPA-1');
  await mkTank('GRPA-2');

  // Sub-A: 15,000 L > single (10k) but ≤ group (20k) — must SUCCEED.
  const poA = seedMasterPo({ litres: 15000, cpl: 10, invoiceNumber: 'INV-Q3A' });
  const ra = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: { hq_purchase_item_id: poA.itemId, tank_id: ga.id, dip_before: 0, dip_after: 15000, invoice_number: 'SUP-Q3A' },
  });
  assert.equal(ra.status, 201, `sub-A should succeed: ${ra.text}`);
  assert.equal(ra.body.actual_litres, 15000);

  // Sub-B: 25,000 L > group (20k) — must REFUSE.
  const poB = seedMasterPo({ litres: 25000, cpl: 10, invoiceNumber: 'INV-Q3B' });
  const rb = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: { hq_purchase_item_id: poB.itemId, tank_id: ga.id, dip_before: 0, dip_after: 25000, invoice_number: 'SUP-Q3B' },
  });
  assert.equal(rb.status, 400, `sub-B should refuse: ${rb.text}`);
  assert.match(rb.body.error, /more than|holds/i);
  // The refusal should mention the group's combined capacity, not a single tank's.
  assert.match(rb.body.error, /20,000/);
});

// ────────────────────────────────────────────────────────────────────
// Q4 — Auto-create branch supplier when name doesn't match.
// ────────────────────────────────────────────────────────────────────
test('Q4 auto-create supplier: fills name/type/supplies/status/tenant_id/sync_id with PRAGMA-safety', async () => {
  const uniqueSupplierName = 'BrandNewFuelCo-' + Math.floor(Math.random() * 1e6);
  const po = seedMasterPo({ litres: 1000, cpl: 15, supplierName: uniqueSupplierName, invoiceNumber: 'INV-Q4' });

  const r = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: { hq_purchase_item_id: po.itemId, tank_id: fuel.t2.id, dip_before: 0, dip_after: 1000, invoice_number: 'SUP-Q4' },
  });
  assert.equal(r.status, 201, r.text);

  const fd = db.prepare('SELECT supplier_id FROM fuel_deliveries WHERE delivery_number = ?').get(r.body.delivery.delivery_number);
  assert.ok(fd.supplier_id, 'fuel_deliveries.supplier_id was set to auto-created supplier');

  const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(fd.supplier_id);
  assert.equal(sup.name, uniqueSupplierName);
  assert.equal(sup.type, 'Supplier');
  assert.equal(sup.supplies, 'fuel');
  assert.equal(sup.status, 'Active');
  assert.ok(sup.sync_id && /[0-9a-f-]{36}/.test(sup.sync_id), 'sync_id should be a UUID');
  assert.equal(sup.tenant_id, TENANT_ID, 'tenant_id should come from sync_config');
  assert.equal(sup.synced, 0);
});

// ────────────────────────────────────────────────────────────────────
// Q5 — HQ Generate GRN queue (/api/hq/grns/awaiting-generation).
// ────────────────────────────────────────────────────────────────────
test('Q5 awaiting-generation: endpoint lists PO after branch receives (confirmed + RECEIPT_REPORTED)', async () => {
  // Seed + receive a dedicated PO to be sure.
  const po = seedMasterPo({ litres: 500, cpl: 10, invoiceNumber: 'INV-Q5', supplierName: 'Q5 Supplier' });
  const rec = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: { hq_purchase_item_id: po.itemId, tank_id: fuel.t2.id, dip_before: 0, dip_after: 500, invoice_number: 'SUP-Q5' },
  });
  assert.equal(rec.status, 201, rec.text);

  const r = await app.request('GET', '/api/hq/grns/awaiting-generation', { token: T() });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.body.purchases));
  const row = r.body.purchases.find((p) => p.purchase_number === po.purchaseNumber);
  assert.ok(row, 'our PO should appear in awaiting-generation');
  assert.ok(row.confirmed_at_branch, 'confirmed_at_branch must be stamped');
  assert.equal(row.confirmed_branch_slug, SLUG);
  assert.equal(row.supplier_invoice_number, 'SUP-Q5');
  assert.ok(row.reported_count >= 1, 'at least one RECEIPT_REPORTED line');
});

// ────────────────────────────────────────────────────────────────────
// Q6 — Supplier AP / Payables after receive (and after Generate GRN).
// ────────────────────────────────────────────────────────────────────
test('Q6 payables: fuel_delivery posts to supplier ledger; Generate GRN posts to HQ book', async () => {
  const supplierName = 'PayablesSupplier-' + Math.floor(Math.random() * 1e6);
  const po = seedMasterPo({ litres: 300, cpl: 50, supplierName, invoiceNumber: 'INV-Q6' });

  const rec = await app.request('POST', '/api/fuel-deliveries/receive', {
    token: T(), headers: hdr,
    body: { hq_purchase_item_id: po.itemId, tank_id: fuel.t1.id, dip_before: 0, dip_after: 300, invoice_number: 'SUP-Q6' },
  });
  assert.equal(rec.status, 201, rec.text);
  const expected = 300 * 50; // 15,000

  // 6a — branch supplier ledger (what /api/hq/station-payables consumes).
  const { ledgerRows, supplierStatement } = require('../services/supplierLedger');
  const rows = ledgerRows(db, TENANT_ID);
  const row = rows.find((x) => x.supplier_name === supplierName);
  assert.ok(row, 'supplier appears on the ledger after fuel delivery');
  assert.equal(Math.round(row.fuel_purchases), expected, `fuel_purchases == total_cost (${expected})`);
  assert.equal(Math.round(row.balance), expected, 'full amount owed — no payment yet');

  // 6b — statement includes the FD row with the right ref + amount.
  const stmt = supplierStatement(db, TENANT_ID, row.id, {});
  const fdLine = stmt.lines.find((l) => l.kind === 'fuel');
  assert.ok(fdLine, 'fuel delivery visible on supplier statement');
  assert.equal(Math.round(fdLine.owed), expected);
  assert.equal(Math.round(stmt.closing), expected);

  // 6c — HQ Generate GRN. /generate writes a mirror into the HQ "book" db
  // (defaultDb, our test db) at table `grn` + an hq_confirmed_grn_totals row
  // on master. That row drives the AP Approval chain / payment voucher flow.
  const gen = await app.request('POST', '/api/hq/grns/generate', {
    token: T(),
    body: {
      purchase_sync_id: po.purchaseSyncId,
      date: null,
      notes: 'Q6 generate',
      items: [{
        product_name: 'Petrol',
        unit: 'LITRE',
        quantity: 300,
        unit_price: 50,
        base_price: 50,
        vat_amount: 0,
        discount_amount: 0,
      }],
    },
  });
  assert.ok(gen.status === 200 || gen.status === 201, `generate ok: ${gen.status} ${gen.text}`);

  // HQ confirmed totals row (master.db) — the AP queue reads this.
  const { masterDb } = require('../config/masterDb');
  const totals = masterDb.prepare(`SELECT * FROM hq_confirmed_grn_totals WHERE po_sync_id = ?`).get(po.purchaseSyncId);
  assert.ok(totals, 'hq_confirmed_grn_totals row created');
  assert.equal(Math.round(totals.final_payable), expected);
  assert.ok(['UNCONFIRMED', 'PENDING'].includes(totals.ap_status), `ap_status is UNCONFIRMED/PENDING, got ${totals.ap_status}`);

  // PO line flipped to CONFIRMED after generate.
  const line = masterDb.prepare('SELECT status FROM hq_purchase_items WHERE id = ?').get(po.itemId);
  assert.equal(line.status, 'CONFIRMED', 'PO line moved to CONFIRMED');

  // HQ book mirror (`grn` row in the test db).
  const grnRow = db.prepare('SELECT total_amount FROM grn WHERE linked_purchase_sync_id = ?').get(po.purchaseSyncId);
  assert.ok(grnRow, 'HQ book `grn` mirror row written');
  assert.equal(Math.round(grnRow.total_amount), expected);
});
