// 2026-12-09 — a brand-new master.db (a new HQ install) gets every column the
// HQ code writes. hq_grn_items' invoice columns used to be added before the
// table existed, so Generate GRN failed on a fresh HQ ("no column named
// base_price"); the credit-note tables had the same ordering.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test } = require('node:test');
const assert = require('node:assert/strict');

test('a fresh master.db has the GRN-line and credit-note columns', () => {
  const { masterDb } = require('../config/masterDb');
  const cols = (t) => masterDb.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const c of ['base_price', 'vat_amount', 'discount_amount']) assert.ok(cols('hq_grn_items').includes(c), `hq_grn_items.${c}`);
  assert.ok(cols('hq_receipt_credit_notes').includes('vat_amount'));
  assert.ok(cols('hq_receipt_credit_note_items').includes('discount'));
  assert.ok(cols('hq_supplier_credit_notes').includes('vat_amount'));
  assert.ok(cols('hq_supplier_credit_note_items').includes('discount'));
});
