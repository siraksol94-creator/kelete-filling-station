const router = require('express').Router();
const db = require('../config/database');
const { auth, readOnlyGuard } = require('../middleware/auth');
const syncConfig = require('../config/syncConfig');
const { randomUUID } = require('crypto');

const { normalisePhone, isPhone, isAccountNumber, isEmail } = require('../services/contactRules');
const { ledgerRows, ledgerTotals, supplierStatement, hasTable } = require('../services/supplierLedger');
const { termsDays, dueBuckets } = require('../services/supplierDue');
const { businessDate } = require('../config/businessTime');
const { slugFromTenantId } = require('../services/customerPool');
const { branchKindBySlug, listHqSuppliersForKind, suppliersOfBranch, suppliesBranch, sameName } = require('../services/supplierPool');

// 2026-11-28 — Suppliers rebuild. One cleaner for create and edit: name is
// required and unique (ignoring case and spaces) among living suppliers;
// "supplies" is fuel / shop / both; status Active or Inactive. A field left
// out of an edit keeps what the supplier had, so older screens can't wipe it.
const SUPPLIES = new Set(['fuel', 'shop', 'both']);
const FIELDS = ['name', 'type', 'phone', 'email', 'address', 'contact_person', 'supplies', 'tpin', 'bank_name', 'bank_account', 'payment_terms', 'status'];
function cleanSupplier(body, existing, tenantId) {
  const out = {};
  for (const f of FIELDS) {
    const v = body[f] === undefined ? (existing ? existing[f] : null) : body[f];
    out[f] = v === null || v === undefined ? null : String(v).trim() || null;
  }
  if (!out.name) return { error: 'Give the supplier a name.' };
  if (out.supplies) {
    out.supplies = out.supplies.toLowerCase();
    if (!SUPPLIES.has(out.supplies)) return { error: 'Supplies must be fuel or shop goods.' };
    // 2026-12-09 — a supplier is a fuel supplier or a shop-goods supplier. A
    // supplier already saved as "both" keeps it until someone picks one; no
    // new "both" is made.
    if (out.supplies === 'both' && String(existing?.supplies || '').toLowerCase() !== 'both') {
      return { error: 'Pick Fuel or Shop goods.' };
    }
  } else if (!existing) {
    return { error: 'Pick Fuel or Shop goods.' };
  }
  out.status = out.status === 'Inactive' ? 'Inactive' : 'Active';
  if (out.tpin && !/^\d{10}$/.test(out.tpin)) return { error: 'A TPIN is 10 digits.' };
  // 2026-12-09 — phone: 10 digits (+260… is turned into 0…); account number:
  // digits only; email: a real address. Checked when typed or changed, so an
  // older record can still be saved for something else.
  const changed = (f) => !existing || String(existing[f] ?? '') !== String(out[f] ?? '');
  if (out.phone && changed('phone')) {
    if (!isPhone(out.phone)) return { error: 'The phone number must be 10 digits, e.g. 0977123456.' };
    out.phone = normalisePhone(out.phone);
  }
  if (out.bank_account && changed('bank_account')) {
    if (!isAccountNumber(out.bank_account)) return { error: 'The account number can only have digits.' };
    out.bank_account = out.bank_account.replace(/\s/g, '');
  }
  if (out.email && changed('email') && !isEmail(out.email)) return { error: 'That email address does not look right.' };
  const clash = db.prepare(`SELECT id, name FROM suppliers WHERE deleted_at IS NULL AND tenant_id = ?
                               AND LOWER(TRIM(name)) = LOWER(?) AND id != ?`).get(tenantId, out.name, existing ? existing.id : -1);
  if (clash) return { error: `There is already a supplier called "${clash.name}".`, code: 'DUPLICATE_NAME' };
  return { row: out };
}

// 2026-11-28 — balances come from the same ledger as Account Payables
// (services/supplierLedger.js): GRNs + fuel deliveries - payments (incl. 1Card
// offsets) - credit notes. `outstanding` > 0: we owe them; < 0: in credit.
//
// 2026-12-17 — Live HQ-supplier pool. Branches now read HQ suppliers directly
// from the HQ tenant DB on each request, filtered by `supplies` matching this
// branch's kind (shop vs fuel). The union is deduped by sync_id so a legacy
// local row and its HQ twin collapse into one. No mirrors.
router.get('/', auth, readOnlyGuard, (req, res) => {
  try {
    const ledger = new Map(ledgerRows(db, req.user.tenantId, { activeOnly: false }).map((r) => [r.id, r]));
    const rows = db.prepare('SELECT * FROM suppliers WHERE deleted_at IS NULL AND tenant_id = ? ORDER BY name').all(req.user.tenantId);
    const today = businessDate();
    const local = rows.map((s) => {
      const l = ledger.get(s.id) || {};
      let due = { terms_days: termsDays(s.payment_terms), overdue: 0, due_soon: 0, later: 0, no_terms: 0, oldest_overdue_days: 0, next_due_date: null };
      if ((l.balance || 0) > 0.004) {
        const st = supplierStatement(db, req.user.tenantId, s.id);
        if (st) due = dueBuckets(st.lines, s.payment_terms, today);
      }
      return {
        ...due,
        ...s,
        total_purchases: l.total_purchases || 0,
        fuel_purchases: l.fuel_purchases || 0,
        total_paid: l.total_paid || 0,
        offset_1card: l.offset_1card || 0,
        total_credits: l.total_credits || 0,
        outstanding: l.balance || 0,
        last_purchase_date: l.last_purchase_date || null,
        _source: 'local',
      };
    });
    // Union with HQ suppliers of a matching kind.
    const mySlug = slugFromTenantId(req.user.tenantId);
    const myKind = mySlug ? branchKindBySlug(mySlug) : null;
    const seenSync = new Set(local.map((s) => s.sync_id).filter(Boolean));
    const hqExtras = myKind ? listHqSuppliersForKind(myKind).filter((s) => !seenSync.has(s.sync_id)).map((s) => ({
      ...s,
      terms_days: termsDays(s.payment_terms),
      overdue: 0, due_soon: 0, later: 0, no_terms: 0, oldest_overdue_days: 0, next_due_date: null,
      total_purchases: 0, fuel_purchases: 0, total_paid: 0, offset_1card: 0, total_credits: 0,
      outstanding: 0, last_purchase_date: null,
      _source: 'hq',
    })) : [];
    // supplies_here — for the 1Card picker: only the suppliers HQ ticked for this
    // branch. When the branch has its own record of one, that record is used (its
    // deliveries are on it) and HQ's copy is not offered a second time, unless the
    // branch's own is switched off or marked shop only.
    const ticked = suppliersOfBranch(mySlug);
    for (const s of local) s.supplies_here = suppliesBranch(mySlug, s, ticked);
    for (const s of hqExtras) s.supplies_here = suppliesBranch(mySlug, s, ticked) && !(ticked.length && local.some((l) => sameName(l.name, s.name) && l.status !== 'Inactive' && l.supplies !== 'shop'));
    const all = [...local, ...hqExtras].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    res.json(all);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/stats', auth, readOnlyGuard, (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const t = ledgerTotals(ledgerRows(db, tenantId, { activeOnly: false }));
    const active = db.prepare("SELECT COUNT(*) AS cnt FROM suppliers WHERE deleted_at IS NULL AND tenant_id = ? AND status = 'Active'").get(tenantId);
    res.json({ totalSuppliers: t.suppliers, activeAccounts: active.cnt, outstanding: t.outstanding, owed: t.owed, inCredit: t.inCredit });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Statement: every purchase, payment, 1Card offset and credit note, with a
// running balance. ?from / ?to (YYYY-MM-DD) give an opening balance.
router.get('/:id/statement', auth, readOnlyGuard, (req, res) => {
  try {
    const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : undefined);
    const st = supplierStatement(db, req.user.tenantId, parseInt(req.params.id, 10), { from: ymd(req.query.from), to: ymd(req.query.to) });
    if (!st) return res.status(404).json({ error: 'Supplier not found.' });
    res.json(st);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', auth, (req, res) => {
  try {
    const tenantId = syncConfig.getTenantId(req);
    const { branchId, deviceId } = syncConfig.getConfig();
    const c = cleanSupplier(req.body || {}, null, tenantId);
    if (c.error) return res.status(c.code ? 409 : 400).json({ error: c.error, code: c.code });
    const r = c.row;
    const info = db.prepare(
      "INSERT INTO suppliers (name, type, phone, email, address, contact_person, supplies, tpin, bank_name, bank_account, payment_terms, status, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))"
    ).run(r.name, r.type, r.phone, r.email, r.address, r.contact_person, r.supplies, r.tpin, r.bank_name, r.bank_account, r.payment_terms, r.status, randomUUID(), tenantId, branchId, deviceId);
    const row = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json(row);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:id', auth, (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM suppliers WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Supplier not found.' });
    const c = cleanSupplier(req.body || {}, existing, existing.tenant_id);
    if (c.error) return res.status(c.code ? 409 : 400).json({ error: c.error, code: c.code });
    const r = c.row;
    db.prepare(
      "UPDATE suppliers SET name=?, type=?, phone=?, email=?, address=?, contact_person=?, supplies=?, tpin=?, bank_name=?, bank_account=?, payment_terms=?, status=?, updated_at=datetime('now'), synced=0 WHERE id=?"
    ).run(r.name, r.type, r.phone, r.email, r.address, r.contact_person, r.supplies, r.tpin, r.bank_name, r.bank_account, r.payment_terms, r.status, req.params.id);
    const row = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
    res.json(row);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', auth, (req, res) => {
  try {
    const supplier = db.prepare('SELECT sync_id FROM suppliers WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!supplier) return res.status(404).json({ error: 'Supplier not found.' });

    const grnCount = db.prepare('SELECT COUNT(*) AS cnt FROM grn WHERE supplier_sync_id = ? AND deleted_at IS NULL').get(supplier.sync_id);
    const apCount  = db.prepare('SELECT COUNT(*) AS cnt FROM ap_payments WHERE supplier_sync_id = ? AND deleted_at IS NULL').get(supplier.sync_id);

    let fuelCount = { cnt: 0 };
    if (hasTable(db, 'fuel_deliveries')) {
      try { fuelCount = db.prepare('SELECT COUNT(*) AS cnt FROM fuel_deliveries WHERE supplier_id = ?').get(req.params.id); } catch (_) { /* older schema */ }
    }
    if (grnCount.cnt > 0 || apCount.cnt > 0 || fuelCount.cnt > 0) {
      return res.status(400).json({ error: 'This supplier has GRNs, fuel deliveries or payments, so it can\'t be deleted. Mark it Inactive instead.' });
    }

    db.prepare("UPDATE suppliers SET deleted_at=datetime('now'), updated_at=datetime('now'), synced=0 WHERE id=?").run(req.params.id);
    res.json({ message: 'Supplier deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
