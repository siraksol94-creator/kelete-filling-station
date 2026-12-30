// What HQ owes each supplier, with the stations' 1Card tickets taken off
// (decision 2026-12-30: each 1Card ticket pays down that supplier's balance).
//
// A 1Card ticket is recorded at a station, but fuel HQ bought for that station is
// a GRN in HQ's own book. So the ticket lowers HQ's balance too, for a station
// whose fuel from that supplier HQ bought. A station that takes deliveries
// straight from the supplier carries that debt in its own book ("Owed by
// stations" at HQ), and its tickets lower it there only.
const db = require('../config/database');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { ledgerRows, supplierStatement, settle, byBalance, hasColumn } = require('./supplierLedger');

const HQ_TENANT_ID = 'local-only';
const norm = (v) => String(v || '').trim().toLowerCase();

// The open books of the active stations. One that cannot be read is left out.
function stationBooks() {
  const out = [];
  for (const t of listTenants()) {
    if (Number(t.is_active ?? 1) === 0) continue;
    try { out.push({ slug: t.slug, name: t.name || t.slug, bdb: getTenantDb(t.slug) }); } catch (_) { /* no book */ }
  }
  return out;
}

// The suppliers (sync_ids and names) HQ bought this station's fuel from.
function boughtByHq(bdb) {
  if (!hasColumn(bdb, 'fuel_deliveries', 'hq_purchase_item_id')) return new Set();
  const rows = bdb.prepare(`SELECT DISTINCT s.sync_id, s.name FROM fuel_deliveries d JOIN suppliers s ON s.id = d.supplier_id
    WHERE d.hq_purchase_item_id IS NOT NULL AND COALESCE(d.status, 'Received') NOT IN ('Cancelled', 'Void')`).all();
  return new Set(rows.flatMap((r) => [r.sync_id, norm(r.name)]).filter(Boolean));
}
const isBought = (set, supplier) => set.has(supplier.sync_id) || set.has(norm(supplier.name));

const cardPayments = (bdb) => bdb.prepare(`SELECT payment_number, date, amount, description, supplier_sync_id, supplier_name
  FROM ap_payments WHERE paid_from = '1Card' AND deleted_at IS NULL`).all();

// HQ supplier sync_id -> { amount, n }: the 1Card tickets that lower HQ's balance.
function stationOffsets({ from, to } = {}) {
  const out = new Map();
  const suppliers = (db.defaultDb || db).prepare('SELECT sync_id, name FROM suppliers WHERE deleted_at IS NULL').all();
  const bySync = new Map(suppliers.map((s) => [s.sync_id, s]));
  const byName = new Map(suppliers.map((s) => [norm(s.name), s]));
  for (const { slug, bdb } of stationBooks()) {
    try {
      const bought = boughtByHq(bdb);
      if (!bought.size) continue;
      for (const p of cardPayments(bdb)) {
        if ((from && p.date < from) || (to && p.date > to)) continue;
        const s = bySync.get(p.supplier_sync_id) || byName.get(norm(p.supplier_name));
        if (!s || !isBought(bought, s)) continue;
        const o = out.get(s.sync_id) || { amount: 0, n: 0 };
        o.amount += Number(p.amount) || 0; o.n += 1;
        out.set(s.sync_id, o);
      }
    } catch (e) { console.error(`[hq-supplier-ledger] ${slug}: 1Card tickets not read: ${e.message}`); }
  }
  return out;
}

// ledgerRows, and at HQ the stations' 1Card tickets as well.
function payableRows(book, tenantId, opts = {}) {
  const rows = ledgerRows(book, tenantId, opts);
  if (tenantId !== HQ_TENANT_ID) return rows;
  const offsets = stationOffsets(opts);
  return rows.map((r) => {
    const o = offsets.get(r.sync_id);
    return o ? settle({ ...r, total_paid: r.total_paid + o.amount, offset_1card: r.offset_1card + o.amount, pv_count: r.pv_count + o.n }) : r;
  }).sort(byBalance);
}

// The stations' part of HQ's statement for one supplier. Fuel HQ bought is
// already there as HQ's GRNs, so only the 1Card tickets and what HQ paid for the
// station are added; otherwise the station's whole statement is.
function stationLines(supplier) {
  const out = [];
  for (const { slug, name, bdb } of stationBooks()) {
    try {
      const own = bdb.prepare('SELECT id, tenant_id FROM suppliers WHERE sync_id = ? AND deleted_at IS NULL').get(supplier.sync_id)
        || bdb.prepare('SELECT id, tenant_id FROM suppliers WHERE LOWER(TRIM(name)) = ? AND deleted_at IS NULL LIMIT 1').get(norm(supplier.name));
      const st = own && supplierStatement(bdb, own.tenant_id, own.id);
      let lines = st ? st.lines : cardPayments(bdb)
        .filter((p) => p.supplier_sync_id === supplier.sync_id || norm(p.supplier_name) === norm(supplier.name))
        .map((p) => ({ date: p.date, kind: 'offset', ref: p.payment_number, what: '1Card offset', owed: 0, paid: p.amount }));
      if (isBought(boughtByHq(bdb), supplier)) lines = lines.filter((l) => l.kind === 'offset' || l.paid_from === 'HQ');
      for (const l of lines) out.push({ branch: slug, branch_name: name, date: l.date, kind: l.kind, ref: l.ref, what: l.what, owed: l.owed, paid: l.paid });
    } catch (e) { console.error(`[hq-supplier-ledger] ${slug}: statement not read: ${e.message}`); }
  }
  return out;
}

module.exports = { payableRows, stationOffsets, stationLines, HQ_TENANT_ID };
