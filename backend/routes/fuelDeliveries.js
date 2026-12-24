const router = require('express').Router();
const { randomUUID } = require('crypto');
const db = require('../config/database');
const { auth, hasActiveRole, SUPERVISOR_ROLES } = require('../middleware/auth');
const { masterDb } = require('../config/masterDb');
const { hostSlug } = require('../middleware/hqHost');
const syncConfig = require('../config/syncConfig');
// Fuel Station access (business decision 2026-11-18): fuel deliveries are for
// Managers / Supervisors (and Administrators) only — viewing, recording and
// deleting. Cashiers have no access.
const supervisorsOnly = (req, res, next) => (hasActiveRole(req, SUPERVISOR_ROLES)
  ? next()
  : res.status(403).json({ error: 'Fuel deliveries are for Managers, Supervisors and Administrators only.' }));
const { recordTankMovement } = require('../config/fuelSchema');

// Numbering fix — was "FD-" + (row count + 1): deleting any delivery but the
// latest made the next number repeat an existing one (UNIQUE error, save
// refused), and two tills would mint the same numbers once fuel syncs. Now
// the system's standard document numbers (FD-<year>-<device>-<seq>): the
// per-device counter only moves forward and is never reused. Existing
// FD-000001-style numbers are left as they are.
function nextDeliveryNumber() {
  return require('../config/syncConfig').generateNumber('FD', 'fuel_deliveries');
}


router.get('/', auth, supervisorsOnly, (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT fd.*, t.code AS tank_code, t.name AS tank_name,
             fg.code AS grade_code, fg.name AS grade_name,
             fg.color AS grade_color, t.capacity_litres AS tank_capacity,   -- UX-8 (read-only extras)
             s.name AS supplier_name
        FROM fuel_deliveries fd
        LEFT JOIN tanks t ON t.id = fd.tank_id
        LEFT JOIN fuel_grades fg ON fg.id = fd.fuel_grade_id
        LEFT JOIN suppliers s ON s.id = fd.supplier_id
       ORDER BY fd.delivery_date DESC, fd.id DESC
    `).all();

    // Enrich each delivery with its HQ PO number, GRN number and the
    // supplier invoice number recorded on the HQ GRN (if HQ has already
    // confirmed the GRN). All of that lives in master.db — a fuel
    // delivery links by hq_purchase_item_sync_id (preferred) or by the
    // numeric hq_purchase_item_id (fallback for very old rows).
    if (masterDb && rows.length) {
      const bySync = {};
      const byId = {};
      const syncIds = Array.from(new Set(rows.map(r => r.hq_purchase_item_sync_id).filter(Boolean)));
      const ids     = Array.from(new Set(rows.map(r => r.hq_purchase_item_id).filter(Boolean)));

      const loadPoInfo = (where, params) => masterDb.prepare(`
        SELECT i.id AS pi_id, i.sync_id AS pi_sync, i.purchase_sync_id, i.product_sync_id,
               p.purchase_number
          FROM hq_purchase_items i
          JOIN hq_purchases p ON p.id = i.purchase_id
         ${where}
      `).all(...params);

      if (syncIds.length) {
        const list = syncIds.map(() => '?').join(',');
        for (const r of loadPoInfo(`WHERE i.sync_id IN (${list})`, syncIds)) {
          bySync[r.pi_sync] = r;
        }
      }
      if (ids.length) {
        const list = ids.map(() => '?').join(',');
        for (const r of loadPoInfo(`WHERE i.id IN (${list})`, ids)) {
          byId[r.pi_id] = r;
        }
      }

      // Find the GRN for this PO-item. First try matching product_sync_id,
      // then fall back to any GRN against the same PO (partial-GRN against
      // a single-line fuel PO is the same row).
      const findGrnStrict = masterDb.prepare(`
        SELECT g.grn_number, g.supplier_invoice_number
          FROM hq_grns g
         WHERE g.po_sync_id = ?
           AND EXISTS (SELECT 1 FROM hq_grn_items gi
                        WHERE gi.grn_sync_id = g.sync_id
                          AND gi.product_sync_id = ?)
         ORDER BY g.id DESC LIMIT 1
      `);
      const findGrnLoose = masterDb.prepare(`
        SELECT g.grn_number, g.supplier_invoice_number
          FROM hq_grns g
         WHERE g.po_sync_id = ?
         ORDER BY g.id DESC LIMIT 1
      `);

      for (const r of rows) {
        const info = (r.hq_purchase_item_sync_id && bySync[r.hq_purchase_item_sync_id])
                  || (r.hq_purchase_item_id && byId[r.hq_purchase_item_id]);
        if (!info) continue;
        r.po_number = info.purchase_number || null;
        let grn = null;
        if (info.purchase_sync_id) {
          grn = (info.product_sync_id ? findGrnStrict.get(info.purchase_sync_id, info.product_sync_id) : null)
             || findGrnLoose.get(info.purchase_sync_id);
        }
        r.grn_number = grn?.grn_number || null;
        r.supplier_invoice_number = grn?.supplier_invoice_number || null;
      }
    }

    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 2026-12-18 — Phase 2 of the Fuel Delivery refactor. The branch can
// no longer create a delivery from thin air; every delivery starts
// life as a fuel line on an HQ Purchase. The branch sees those lines
// here as a Receive Queue, picks a tank + dip_before + dip_after +
// invoice, and the actual litres (dip_after − dip_before) become the
// recorded delivery. A shortage against ordered → auto Credit Note on
// the supplier. An over → auto Debit Note.
router.get('/pending', auth, supervisorsOnly, (req, res) => {
  try {
    const debug = String(req.query.debug || '') === '1';
    const diag = { slug: null, masterDb: !!masterDb, raw: 0, syncIds: 0, fuelSyncIds: 0, fuelNames: 0, items: 0 };
    if (!masterDb) {
      console.warn('[fuel-deliveries] /pending: masterDb not available');
      if (debug) return res.json({ items: [], diag });
      return res.json({ items: [] });
    }
    const slug = hostSlug(req);
    diag.slug = slug;
    if (!slug) {
      console.warn('[fuel-deliveries] /pending: no slug on request');
      if (debug) return res.json({ items: [], diag });
      return res.json({ items: [] });
    }
    // Step 1 — every PO line awaiting this branch (masterDb is authoritative
    // for hq_purchase_items). is_fuel lives on the branch's own categories
    // table, so we can't filter here.
    // hq_purchases has supplier_id + supplier_name only — NO supplier_sync_id
    // column exists on master.db (see routes/hqSuppliers.js:420). Any SELECT
    // that reads p.supplier_sync_id throws "no such column" and the endpoint
    // silently returned 500 to the frontend, which is why the strip was empty.
    const raw = masterDb.prepare(`
      SELECT i.id AS hq_purchase_item_id,
             i.purchase_id, i.purchase_sync_id, i.sync_id AS item_sync_id,
             i.product_sync_id, i.product_name, i.unit,
             i.dispatched_qty AS ordered_litres,
             i.cost_price,
             p.purchase_number, p.supplier_id, p.supplier_name,
             p.date AS purchase_date, p.invoice_number
        FROM hq_purchase_items i
        JOIN hq_purchases p ON (p.sync_id = i.purchase_sync_id
                               OR (i.purchase_sync_id IS NULL AND p.id = i.purchase_id))
       WHERE i.destination_slug = ?
         AND i.status = 'AWAITING_GRN'
       ORDER BY p.date DESC, p.id DESC, i.id ASC
       LIMIT 500
    `).all(slug);

    diag.raw = raw.length;
    if (raw.length === 0) {
      console.log(`[fuel-deliveries] /pending slug=${slug} raw=0 (no AWAITING_GRN lines for this branch)`);
      if (debug) return res.json({ items: [], diag });
      return res.json({ items: [] });
    }

    // Step 2 — mark a line as fuel if either:
    //   (a) the product_sync_id resolves to a product whose category has
    //       is_fuel = 1 on this branch, OR
    //   (b) the product_name matches one of this branch's fuel_grades
    //       (name match, trimmed + case-insensitive). The fallback catches
    //       a PO that reached the branch before the product itself did.
    const syncIds = raw.map((r) => r.product_sync_id).filter(Boolean);
    let fuelSyncIds = new Set();
    if (syncIds.length) {
      const placeholders = syncIds.map(() => '?').join(',');
      try {
        const fuelRows = db.prepare(`
          SELECT p.sync_id FROM products p
            JOIN categories c ON c.id = p.category_id
           WHERE p.sync_id IN (${placeholders})
             AND c.is_fuel = 1
        `).all(...syncIds);
        fuelSyncIds = new Set(fuelRows.map((r) => r.sync_id));
      } catch (_) { /* ignore */ }
    }
    let fuelNames = new Set();
    try {
      const grades = db.prepare("SELECT name FROM fuel_grades WHERE COALESCE(status, 'Active') = 'Active'").all();
      fuelNames = new Set(grades.map((g) => String(g.name || '').trim().toLowerCase()));
    } catch (_) { /* ignore */ }
    const items = raw.filter((r) => {
      if (fuelSyncIds.has(r.product_sync_id)) return true;
      const nm = String(r.product_name || '').trim().toLowerCase();
      return nm && fuelNames.has(nm);
    });
    diag.syncIds = syncIds.length;
    diag.fuelSyncIds = fuelSyncIds.size;
    diag.fuelNames = fuelNames.size;
    diag.items = items.length;
    diag.sample = raw.slice(0, 3).map((r) => ({ product_sync_id: r.product_sync_id, product_name: r.product_name }));
    console.log(`[fuel-deliveries] /pending slug=${slug} raw=${raw.length} fuelSyncIds=${fuelSyncIds.size} fuelNames=${fuelNames.size} items=${items.length}`);
    if (debug) return res.json({ items, diag });
    res.json({ items });
  } catch (e) {
    console.error('[fuel-deliveries] /pending failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/receive', auth, supervisorsOnly, (req, res) => {
  try {
    if (!masterDb) return res.status(400).json({ error: 'HQ is not reachable from this branch' });
    const slug = hostSlug(req);
    if (!slug) return res.status(400).json({ error: 'Branch slug could not be resolved' });

    const {
      hq_purchase_item_id, tank_id, dip_before, dip_after,
      invoice_number = '', notes = '',
    } = req.body || {};
    if (!hq_purchase_item_id || !tank_id) return res.status(400).json({ error: 'hq_purchase_item_id and tank_id are required' });
    const dipB = Number(dip_before);
    const dipA = Number(dip_after);
    if (!Number.isFinite(dipB) || !Number.isFinite(dipA)) return res.status(400).json({ error: 'dip_before and dip_after are required and must be numbers' });
    if (dipA <= dipB) return res.status(400).json({ error: 'dip_after must be greater than dip_before (fuel went into the tank).' });
    const actualLitres = Number((dipA - dipB).toFixed(3));

    const item = masterDb.prepare(`
      SELECT i.*, p.purchase_number, p.supplier_id, p.supplier_name,
             p.date AS purchase_date
        FROM hq_purchase_items i
        JOIN hq_purchases p ON (p.sync_id = i.purchase_sync_id
                               OR (i.purchase_sync_id IS NULL AND p.id = i.purchase_id))
       WHERE i.id = ? AND i.destination_slug = ?
    `).get(hq_purchase_item_id, slug);
    if (!item) return res.status(404).json({ error: 'That PO line is not pending at this branch.' });
    if (item.status !== 'AWAITING_GRN') return res.status(400).json({ error: `PO line is ${item.status} — only AWAITING_GRN lines can be received.` });

    const tank = db.prepare('SELECT * FROM tanks WHERE id = ?').get(tank_id);
    if (!tank) return res.status(404).json({ error: 'Tank not found' });
    // 2026-12-24 — grade match gate. The PO line names a fuel grade
    // (item.product_name = "DIESEL" / "PETROL" / ...); the tank carries a
    // fuel_grade_id pointing at fuel_grades.name. Reject a mismatch here so
    // a diesel delivery can't accidentally land in a petrol tank. Falls back
    // to product_sync_id → products → category when the name route fails.
    try {
      const tankGrade = db.prepare('SELECT name FROM fuel_grades WHERE id = ?').get(tank.fuel_grade_id)?.name || '';
      const poGrade = String(item.product_name || '').trim();
      if (tankGrade && poGrade && tankGrade.trim().toLowerCase() !== poGrade.toLowerCase()) {
        return res.status(400).json({ error: `This PO is ${poGrade}. The tank ${tank.code} is ${tankGrade}. Pick a ${poGrade} tank.` });
      }
    } catch (_) { /* fuel_grades table missing — skip */ }
    // Plumbed tanks share fluid — a delivery into any one member fills the
    // whole group, so the dip reading represents the group's combined level.
    // Use the group's combined capacity for the won't-fit guard.
    let groupCap = Number(tank.capacity_litres) || 0;
    let groupLabel = tank.name || tank.code;
    if (tank.group_code) {
      try {
        const members = db.prepare(`SELECT code, capacity_litres FROM tanks WHERE group_code = ? AND COALESCE(status, 'Active') = 'Active'`).all(tank.group_code);
        if (members.length > 1) {
          groupCap = members.reduce((a, m) => a + (Number(m.capacity_litres) || 0), 0);
          groupLabel = `${tank.group_code} (${members.map((m) => m.code).join('+')})`;
        }
      } catch (_) { /* group_code column absent — fall back to single-tank cap */ }
    }
    if (groupCap > 0 && actualLitres > groupCap) {
      return res.status(400).json({ error: `${actualLitres.toLocaleString('en-US')} L is more than ${groupLabel} holds (${groupCap.toLocaleString('en-US')} L). Check the dip readings.` });
    }

    const cpl = Number(item.cost_price) || 0;
    const orderedLitres = Number(item.dispatched_qty) || 0;
    const total = Number((actualLitres * cpl).toFixed(2));
    const varianceL = Number((actualLitres - orderedLitres).toFixed(3));  // negative = short, positive = over
    const number = nextDeliveryNumber();
    // The branch's suppliers table is separate from hq_suppliers — HQ's
    // supplier_id is NOT the branch's. We want the fuel_delivery row to
    // link to a BRANCH supplier so the supplier statement, AP totals and
    // ap_payments all include this fuel purchase. Strategy:
    //   1. Try to match by case-insensitive name against branch suppliers.
    //   2. If no match, auto-create a minimal branch supplier using the HQ
    //      name — the alternative was "No supplier" + zero AP linkage,
    //      which is worse than a thin row the user can edit later.
    let supplierIdForFd = null;
    const supName = String(item.supplier_name || '').trim();
    if (supName) {
      try {
        const row = db.prepare('SELECT id FROM suppliers WHERE LOWER(name) = LOWER(?) AND deleted_at IS NULL LIMIT 1').get(supName);
        if (row) supplierIdForFd = row.id;
      } catch (_) { /* fall through to auto-create */ }
      if (!supplierIdForFd) {
        try {
          // Discover which optional cols this branch's suppliers table has, so
          // the insert works whether migrations have added sync_id / tenant_id
          // / supplies or not. Only 'name' is guaranteed.
          const cols = new Set(db.prepare("PRAGMA table_info(suppliers)").all().map(c => c.name));
          const fields = ['name'], values = ['?'], params = [supName];
          if (cols.has('type'))      { fields.push('type');      values.push('?'); params.push('Supplier'); }
          if (cols.has('supplies'))  { fields.push('supplies');  values.push('?'); params.push('fuel'); }
          if (cols.has('status'))    { fields.push('status');    values.push('?'); params.push('Active'); }
          if (cols.has('sync_id'))   { fields.push('sync_id');   values.push('?'); params.push(randomUUID()); }
          if (cols.has('tenant_id')) {
            let tid = null;
            try { tid = db.prepare("SELECT value FROM sync_config WHERE key = 'tenant_id' LIMIT 1").get()?.value || null; } catch (_) {}
            fields.push('tenant_id'); values.push('?'); params.push(tid);
          }
          if (cols.has('synced'))    { fields.push('synced');    values.push('?'); params.push(0); }
          const sql = `INSERT INTO suppliers (${fields.join(', ')}) VALUES (${values.join(', ')})`;
          const info = db.prepare(sql).run(...params);
          supplierIdForFd = info.lastInsertRowid;
          console.log(`[fuel-deliveries] auto-created branch supplier "${supName}" (id=${supplierIdForFd}) from PO ${item.purchase_number}`);
        } catch (err) {
          console.error('[fuel-deliveries] auto-create branch supplier failed:', err.message);
        }
      }
    }

    // 2026-12-24 Phase 3 — Option B parity with grocery. Branch Receive now
    // ONLY records the receipt details (fuel_deliveries row with status
    // 'Pending' and the HQ PO item link). The tank_movement and WAC blend
    // move to HQ Generate GRN so the GRN step is the single stock-release
    // gate (same as groceries). See routes/hqGrns.js /generate — fuel branch.
    const tx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO fuel_deliveries (
          delivery_number, supplier_id, tank_id, fuel_grade_id, delivery_date,
          litres_ordered, litres_delivered, dip_before, dip_after,
          cost_per_litre, total_cost, invoice_number, branch_id, received_by,
          notes, status, hq_purchase_item_id, hq_purchase_item_sync_id
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        number, supplierIdForFd, tank_id, tank.fuel_grade_id,
        require('../config/businessTime').businessDate(),
        orderedLitres || null, actualLitres, dipB, dipA,
        cpl, total, invoice_number || null, null,
        req.user?.id || null,
        notes || null,
        // 2026-12-24 — PO + variance now shown as their own pill/footer line
        // on each delivery card, so we no longer stuff them into notes when
        // the user leaves the field blank. Keeps notes = free-form user text.
        'Pending', item.id, item.item_sync_id || null,
      );
      return info.lastInsertRowid;
    });

    const fdId = tx();

    // Flip the HQ PO line to RECEIPT_REPORTED and stamp the PO header with
    // confirmed_at_branch so HQ's Generate GRN queue picks it up — same two
    // writes branchReceipts.js does for the regular Confirm Received flow.
    // Fuel items go through HQ Generate GRN like any other item so the user
    // gets a GRN number against the PO and supplier AP posts through the
    // GRN row. The stock-posting half of HQ generate-GRN is a no-op for
    // fuel — the litres already moved into the tank via tank_movements.
    const confirmerName = req.user?.firstName || req.user?.email || 'Branch';
    try {
      masterDb.prepare(`
        UPDATE hq_purchase_items
           SET status           = 'RECEIPT_REPORTED',
               received_qty     = ?,
               variance_notes   = ?,
               reason           = ?,
               received_by      = ?,
               received_by_name = ?,
               received_at      = datetime('now')
         WHERE id = ?
      `).run(
        actualLitres,
        `Dip ${dipB} → ${dipA} = ${actualLitres} L (ordered ${orderedLitres} L)`,
        Math.abs(varianceL) < 0.001 ? 'OK' : (varianceL < 0 ? 'Short' : 'OK'),
        req.user?.id || null, confirmerName,
        item.id,
      );
      masterDb.prepare(`
        UPDATE hq_purchases
           SET supplier_invoice_number   = COALESCE(supplier_invoice_number, ?),
               confirmed_by_branch       = COALESCE(confirmed_by_branch, ?),
               confirmed_by_branch_name  = COALESCE(confirmed_by_branch_name, ?),
               confirmed_at_branch       = COALESCE(confirmed_at_branch, datetime('now')),
               confirmed_branch_slug     = COALESCE(confirmed_branch_slug, ?)
         WHERE sync_id = ?
      `).run(invoice_number || null,
             req.user?.id || null, confirmerName, slug,
             item.purchase_sync_id);
    } catch (err) {
      console.error('[fuel-deliveries] failed to flip HQ PO line to RECEIPT_REPORTED:', err.message);
    }

    // Auto Credit Note on short. supplier_credit_notes lives in the tenant
    // DB (no master touch). Overs are recorded as a note on the delivery
    // itself — Kelete's debit_notes table is customer-side (one for the
    // supplier side can come later if the business wants an explicit
    // ledger entry for the surplus).
    let autoNote = null;
    if (varianceL <= -0.001 && supplierIdForFd) {
      try {
        const varianceValue = Number((Math.abs(varianceL) * cpl).toFixed(2));
        const cnNum = syncConfig.generateNumber('SCN', 'supplier_credit_notes');
        // supplier_credit_notes only has: credit_note_number, date, supplier_id,
        // reason, reference, amount, notes, created_by (base) + supplier_sync_id
        // + grn_sync_id (added by migration). No sync_id/synced columns.
        db.prepare(`
          INSERT INTO supplier_credit_notes (
            credit_note_number, date, supplier_id, reason,
            reference, amount, notes, grn_sync_id, created_by,
            created_at, updated_at
          ) VALUES (?, DATE('now'), ?, 'Short delivery', ?, ?, ?, NULL, ?, datetime('now'), datetime('now'))
        `).run(cnNum, supplierIdForFd,
               `PO ${item.purchase_number} · FD ${number}`,
               varianceValue,
               `Short on fuel delivery: ordered ${orderedLitres} L, dipped ${actualLitres} L (${Math.abs(varianceL)} L @ K${cpl}).`,
               req.user?.id || null);
        autoNote = { kind: 'credit_note', number: cnNum, amount: varianceValue };
      } catch (err) { console.error('[fuel-deliveries] auto CN failed:', err.message); }
    }

    const saved = db.prepare('SELECT * FROM fuel_deliveries WHERE id = ?').get(fdId);
    res.status(201).json({
      delivery: saved,
      ordered_litres: orderedLitres,
      actual_litres: actualLitres,
      variance_litres: varianceL,
      auto_note: autoNote,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/:id', auth, supervisorsOnly, (req, res) => {
  const row = db.prepare(`
    SELECT fd.*, t.code AS tank_code, fg.name AS grade_name, s.name AS supplier_name
      FROM fuel_deliveries fd
      LEFT JOIN tanks t ON t.id = fd.tank_id
      LEFT JOIN fuel_grades fg ON fg.id = fd.fuel_grade_id
      LEFT JOIN suppliers s ON s.id = fd.supplier_id
     WHERE fd.id = ?
  `).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(row);
});

router.post('/', auth, supervisorsOnly, (req, res) => {
  const tx = db.transaction(() => {
    const {
      supplier_id = null, tank_id, delivery_date,
      litres_ordered = null, litres_delivered,
      dip_before = null, dip_after = null,
      cost_per_litre, invoice_number = '', branch_id = null, notes = ''
    } = req.body;

    if (!tank_id || !litres_delivered || !cost_per_litre) {
      throw new Error('tank_id, litres_delivered, cost_per_litre are required');
    }
    // 2026-12-09 — every delivery is owed to a supplier (Account Payables):
    // without one it was stock that nobody was owed for.
    if (!supplier_id) throw new Error('Pick the supplier who delivered this fuel.');
    if (!db.prepare('SELECT id FROM suppliers WHERE id = ? AND deleted_at IS NULL').get(supplier_id)) {
      throw new Error('That supplier no longer exists. Pick another one.');
    }
    const tank = db.prepare('SELECT * FROM tanks WHERE id = ?').get(tank_id);
    if (!tank) throw new Error('Tank not found');

    const litres = Number(litres_delivered);
    const cpl = Number(cost_per_litre);
    if (!(litres > 0) || !(cpl > 0)) throw new Error('Litres delivered and cost per litre must be more than 0');
    // 2026-12-09 — more litres than the whole tank holds can only be a typing
    // mistake (100000 for 10000): it would inflate the stock and what we owe
    // the supplier. Refused with the tank's size. (A delivery that only takes
    // the BOOK volume past capacity is still saved: the book can be off, and
    // the next dip puts it right.)
    const cap = Number(tank.capacity_litres) || 0;
    if (cap > 0 && litres > cap) {
      throw new Error(`${litres.toLocaleString('en-US')} L is more than ${tank.name || tank.code} holds (${cap.toLocaleString('en-US')} L). Check the litres on the delivery note.`);
    }
    const total = litres * cpl;
    const number = nextDeliveryNumber();

    const info = db.prepare(`
      INSERT INTO fuel_deliveries (
        delivery_number, supplier_id, tank_id, fuel_grade_id, delivery_date,
        litres_ordered, litres_delivered, dip_before, dip_after,
        cost_per_litre, total_cost, invoice_number, branch_id, received_by, notes
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      number, supplier_id, tank_id, tank.fuel_grade_id,
      delivery_date || require('../config/businessTime').businessDate(),
      litres_ordered != null ? Number(litres_ordered) : null,
      litres,
      dip_before != null ? Number(dip_before) : null,
      dip_after != null ? Number(dip_after) : null,
      cpl, total, invoice_number, branch_id,
      req.user?.id || null, notes
    );

    // Bin-card: inbound delivery → +litres ledger row, cache updated inside.
    recordTankMovement(db, {
      tank_id, litres, type: 'delivery',
      ref_table: 'fuel_deliveries', ref_id: info.lastInsertRowid,
      notes: `Delivery ${number}`,
      created_by: req.user?.id || null,
      movement_date: delivery_date || null,
    });

    const grade = db.prepare('SELECT * FROM fuel_grades WHERE id = ?').get(tank.fuel_grade_id);
    if (grade) {
      const oldVol = Math.max(tank.current_volume || 0, 0);
      const wac = (oldVol * grade.cost_price + litres * cpl) / Math.max(oldVol + litres, 1);
      const after = Number(wac.toFixed(4));
      db.prepare('UPDATE fuel_grades SET cost_price = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run(after, grade.id);
      // Average-cost fix: remember the cost either side of this delivery so
      // deleting it can put the grade's cost back.
      db.prepare('UPDATE fuel_deliveries SET cost_before = ?, cost_after = ? WHERE id = ?')
        .run(Number(grade.cost_price), after, info.lastInsertRowid);
    }

    return db.prepare('SELECT * FROM fuel_deliveries WHERE id = ?').get(info.lastInsertRowid);
  });

  try { res.status(201).json(tx()); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Average-cost fix — deleting a delivery used to reverse its litres but leave
// its price blended into the grade's average cost for good.
//  • If it is still the latest cost change for the grade (the cost is exactly
//    what it set, and no later delivery of the grade exists), restore the cost
//    it replaced.
//  • Otherwise (a later delivery came after it, or it predates this fix and has
//    no recorded "before" cost), take its litres at its price back out of the
//    average held in the tank: (cost × volume − litres × price) ÷ (volume − litres).
//    If that cannot be worked out (the tank would be empty or the result is not
//    positive) the cost is left as it is and the response says so.
// Runs BEFORE the reversal movement, while the tank still holds the litres.
function reverseAverageCost(row) {
  const grade = db.prepare('SELECT id, cost_price FROM fuel_grades WHERE id = ?').get(row.fuel_grade_id);
  if (!grade) return 'grade not found — cost unchanged';
  const cur = Number(grade.cost_price);
  const later = db.prepare('SELECT 1 FROM fuel_deliveries WHERE fuel_grade_id = ? AND id > ? LIMIT 1').get(row.fuel_grade_id, row.id);
  let next = null, how;
  if (row.cost_before != null && !later && Math.abs(cur - Number(row.cost_after)) < 0.00005) {
    next = Number(row.cost_before); how = 'restored to the cost before this delivery';
  } else {
    const tank = db.prepare('SELECT current_volume FROM tanks WHERE id = ?').get(row.tank_id);
    const vol = Number(tank ? tank.current_volume : 0);
    const litres = Number(row.litres_delivered || 0);
    const remaining = vol - litres;
    const v = remaining > 0 ? (cur * vol - litres * Number(row.cost_per_litre || 0)) / remaining : NaN;
    if (Number.isFinite(v) && v > 0) { next = Number(v.toFixed(4)); how = 'this delivery taken out of the average'; }
    else return 'cost unchanged: the tank would be empty without this delivery — set the grade cost by hand if needed';
  }
  db.prepare("UPDATE fuel_grades SET cost_price = ?, updated_at = datetime('now') WHERE id = ?").run(next, grade.id);
  return `${how}: ${cur} → ${next}`;
}

router.delete('/:id', auth, supervisorsOnly, (req, res) => {
  const tx = db.transaction(() => {
    const row = db.prepare('SELECT * FROM fuel_deliveries WHERE id = ?').get(req.params.id);
    if (!row) throw new Error('Not found');
    const costNote = reverseAverageCost(row);
    // Reversal row (keeps the delivery row traceable as cancelled)
    recordTankMovement(db, {
      tank_id: row.tank_id, litres: -Number(row.litres_delivered || 0),
      type: 'reversal', ref_table: 'fuel_deliveries', ref_id: row.id,
      notes: `Reversed delivery ${row.delivery_number}`,
      created_by: req.user?.id || null,
    });
    db.prepare('DELETE FROM fuel_deliveries WHERE id = ?').run(req.params.id);
    return { message: 'Deleted; tank volume and average cost reversed', cost: costNote };
  });
  try { res.json(tx()); } catch (e) { res.status(400).json({ error: e.message }); }
});

module.exports = router;
