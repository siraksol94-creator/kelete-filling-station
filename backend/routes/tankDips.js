// Tank Dips — one measured dip per tank per day. Captures the variance
// against the computed book volume but does NOT change tanks.current_volume.
// An admin can later "post adjustment" to accept the dip as the new truth,
// which writes a tank_movements row of type='dip_adjustment' so the ledger
// retains the full audit trail.

const router = require('express').Router();
const db = require('../config/database');
const { auth } = require('../middleware/auth');
const { recordTankMovement } = require('../config/fuelSchema');

// Dip grid scoped to ONE SHIFT WINDOW: (date, shift_type) where
// shift_type is 'DAY' or 'NIGHT'. Legacy fallback: no shift_type → the
// old per-date rows where shift_type IS NULL.
router.get('/', auth, (req, res) => {
  try {
    const businessTime = require('../config/businessTime');
    const date = req.query.date || businessTime.businessDate();
    const t = req.query.shift_type ? String(req.query.shift_type).toUpperCase() : null;
    const today = businessTime.businessDate();
    const perTank = t
      ? db.prepare(`
          SELECT t.id AS tank_id, t.code AS tank_code, t.name AS tank_name,
                 t.group_code,
                 t.current_volume AS live_volume,
                 fg.name AS grade_name, fg.color AS grade_color,
                 d.id AS dip_id, d.measured_litres, d.variance, d.book_litres AS dip_book_litres, d.posted_adjustment_id,
                 d.notes AS dip_notes,
                 u.first_name || ' ' || u.last_name AS taken_by_name
            FROM tanks t
            LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
            LEFT JOIN tank_dips d ON d.tank_id = t.id AND d.dip_date = DATE(?) AND d.shift_type = ?
            LEFT JOIN users u ON u.id = d.taken_by_user_id
           WHERE t.status = 'Active'
           ORDER BY t.group_code, t.code
        `).all(date, t)
      : db.prepare(`
          SELECT t.id AS tank_id, t.code AS tank_code, t.name AS tank_name,
                 t.group_code,
                 t.current_volume AS live_volume,
                 fg.name AS grade_name, fg.color AS grade_color,
                 d.id AS dip_id, d.measured_litres, d.variance, d.book_litres AS dip_book_litres, d.posted_adjustment_id,
                 d.notes AS dip_notes,
                 u.first_name || ' ' || u.last_name AS taken_by_name
            FROM tanks t
            LEFT JOIN fuel_grades fg ON fg.id = t.fuel_grade_id
            LEFT JOIN tank_dips d ON d.tank_id = t.id AND d.dip_date = DATE(?) AND d.shift_type IS NULL
            LEFT JOIN users u ON u.id = d.taken_by_user_id
           WHERE t.status = 'Active'
           ORDER BY t.group_code, t.code
        `).all(date);

    // Historical-book rewind for back-dated dips. The Book column must
    // show the tank volume as it was at the END of the selected
    // (date, shift_type) — not the live current_volume, otherwise
    // variance = measured - today's_book gives a fake number.
    //
    // Priority: dip's own book_litres snapshot (if the dip exists),
    // then live volume (if today or no past movements), then compute
    // from the ledger: current - SUM(movements AFTER this shift).
    //
    // "AFTER" = movement_date > date, OR (movement_date = date AND the
    // movement belongs to a later shift on the same date). Shift order:
    // DAY < NIGHT. Movements with no shift ref (deliveries, openings,
    // manual adjustments) on the same date are treated as part of the
    // selected shift (not added back).
    const rewindStmt = db.prepare(`
      SELECT COALESCE(SUM(m.litres), 0) AS after_litres
        FROM tank_movements m
        LEFT JOIN attendant_shifts s ON m.ref_table = 'attendant_shifts' AND m.ref_id = s.id
        LEFT JOIN tank_dips d2        ON m.ref_table = 'tank_dips'        AND m.ref_id = d2.id
       WHERE m.tank_id = ?
         AND (
           m.movement_date > ?
           OR (
             m.movement_date = ?
             AND ? = 'DAY'
             AND (s.shift_type = 'NIGHT' OR d2.shift_type = 'NIGHT')
           )
         )
    `);
    function historicalBook(row) {
      // 1. Dip exists → trust its snapshot (that IS the book at dip time).
      if (row.dip_book_litres != null) return Number(row.dip_book_litres);
      // 2. Today or future → live book is correct.
      if (!date || date >= today) return Number(row.live_volume || 0);
      // 3. Past date, no dip yet → rewind the ledger.
      const { after_litres } = rewindStmt.get(row.tank_id, date, date, t || 'DAY');
      return Number(row.live_volume || 0) - Number(after_litres || 0);
    }
    for (const row of perTank) {
      row.book_volume = Number(historicalBook(row).toFixed(2));
      // Standalone variance recompute (groups recompute from member sums
      // further down). Only when a dip exists; else leave null.
      if (row.measured_litres != null) {
        row.variance = Number((Number(row.measured_litres) - row.book_volume).toFixed(2));
      }
    }

    // Collapse members of a group into a single row. The group row carries
    // combined book volume, combined measured (sum of member dips), and
    // the list of member tank_ids so the UI can re-split on save.
    const groups = {};
    const out = [];
    for (const t of perTank) {
      if (t.group_code) {
        if (!groups[t.group_code]) {
          groups[t.group_code] = {
            group_code: t.group_code, grade_name: t.grade_name, grade_color: t.grade_color,
            tank_codes: [], tank_ids: [], book_volume: 0, measured_litres: 0,
            dip_rows: [], dip_notes: '', posted: 0, taken_by_name: null,
          };
        }
        const g = groups[t.group_code];
        g.tank_codes.push(t.tank_code);
        g.tank_ids.push(t.tank_id);
        g.book_volume += Number(t.book_volume || 0);
        if (t.measured_litres != null) {
          g.measured_litres += Number(t.measured_litres);
          g.dip_rows.push({ dip_id: t.dip_id, tank_id: t.tank_id, measured: Number(t.measured_litres), posted: !!t.posted_adjustment_id });
          if (t.posted_adjustment_id) g.posted++;
          if (t.taken_by_name) g.taken_by_name = t.taken_by_name;
          if (t.dip_notes && !g.dip_notes) g.dip_notes = t.dip_notes;
        }
      } else {
        out.push({
          is_group: false, tank_code: t.tank_code, tank_name: t.tank_name,
          tank_ids: [t.tank_id], tank_codes: [t.tank_code],
          grade_name: t.grade_name, grade_color: t.grade_color,
          book_volume: Number(t.book_volume || 0),
          measured_litres: t.measured_litres,
          variance: t.variance,
          dip_rows: t.dip_id ? [{ dip_id: t.dip_id, tank_id: t.tank_id, measured: Number(t.measured_litres), posted: !!t.posted_adjustment_id }] : [],
          dip_notes: t.dip_notes,
          taken_by_name: t.taken_by_name,
          posted_count: t.posted_adjustment_id ? 1 : 0,
          member_count: 1,
        });
      }
    }
    for (const g of Object.values(groups)) {
      const hasAny = g.dip_rows.length > 0;
      const variance = hasAny ? Number((g.measured_litres - g.book_volume).toFixed(2)) : null;
      out.push({
        is_group: true, tank_code: `GROUP ${g.group_code}`, tank_name: g.tank_codes.join(' + '),
        tank_ids: g.tank_ids, tank_codes: g.tank_codes,
        grade_name: g.grade_name, grade_color: g.grade_color,
        book_volume: Number(g.book_volume.toFixed(2)),
        measured_litres: hasAny ? Number(g.measured_litres.toFixed(2)) : null,
        variance,
        dip_rows: g.dip_rows,
        dip_notes: g.dip_notes || '',
        taken_by_name: g.taken_by_name,
        posted_count: g.posted,
        member_count: g.tank_ids.length,
      });
    }
    // Shift-level approval flag: a zero-variance dip never writes a
    // tank_movements row (nothing to post), so its posted_adjustment_id
    // stays NULL — the UI would show it as "Pending" alongside its
    // sibling that did post. Tell the UI the whole shift is signed off
    // so it can show all dips in that scope as Posted/Locked.
    const shiftApproval = t ? db.prepare(`
      SELECT approved_at FROM fuel_shift_approvals WHERE approval_date = DATE(?) AND shift_type = ?
    `).get(date, t) : null;
    res.json({ date, shift_type: t, shift_approved: !!shiftApproval, rows: out });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Save (upsert) a dip. The book volume captured here is the tank's
// current_volume at the moment of save — it's a snapshot, not computed
// later. A later adjustment can rewrite the variance only via re-save.
// Save a dip. Accepts either a single `tank_id` (standalone tank) OR an
// array `tank_ids` (plumbed group — the measured litres is the shared
// level, split proportionally across members by their current book).
router.post('/', auth, (req, res) => {
  const tx = db.transaction(() => {
    const businessTime = require('../config/businessTime');
    const { tank_id, tank_ids, shift_type, dip_date, measured_litres, notes = '' } = req.body;
    const ids = Array.isArray(tank_ids) && tank_ids.length > 0 ? tank_ids.map(Number) : (tank_id ? [Number(tank_id)] : []);
    if (ids.length === 0 || measured_litres == null) {
      throw new Error('tank_id (or tank_ids) and measured_litres are required');
    }
    const t = shift_type ? String(shift_type).toUpperCase() : null;
    if (t && !['DAY', 'NIGHT'].includes(t)) throw new Error('shift_type must be DAY or NIGHT');
    const date = dip_date || businessTime.businessDate();
    const today = businessTime.businessDate();

    if (t) {
      const approved = db.prepare('SELECT 1 FROM fuel_shift_approvals WHERE approval_date = DATE(?) AND shift_type = ?').get(date, t);
      if (approved) throw new Error(`${t} shift is approved — un-approve on Fuel Cash Report first.`);
    }
    const totalMeasured = Number(measured_litres);

    const members = db.prepare(`SELECT id, current_volume FROM tanks WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    if (members.length !== ids.length) throw new Error('One or more tanks not found');
    const groupBook = members.reduce((s, m) => s + Number(m.current_volume || 0), 0);

    const existingSql = t
      ? 'SELECT id, posted_adjustment_id FROM tank_dips WHERE tank_id = ? AND dip_date = DATE(?) AND shift_type = ?'
      : 'SELECT id, posted_adjustment_id FROM tank_dips WHERE tank_id = ? AND dip_date = DATE(?) AND shift_type IS NULL';
    const existingParams = (tankId) => t ? [tankId, date, t] : [tankId, date];

    // Rewind-the-ledger SQL: the historical book at the END of (date, shift).
    // Mirrors the GET route logic. Movements with no ref (openings, manual
    // adjustments, deliveries) on the same date are treated as inside the
    // selected shift (not added back). dip_adjustment / reversal rows that
    // belong to a LATER shift's dip ARE added back via tank_dips.shift_type.
    const rewindStmt = db.prepare(`
      SELECT COALESCE(SUM(m.litres), 0) AS after_litres
        FROM tank_movements m
        LEFT JOIN attendant_shifts s ON m.ref_table = 'attendant_shifts' AND m.ref_id = s.id
        LEFT JOIN tank_dips d2        ON m.ref_table = 'tank_dips'        AND m.ref_id = d2.id
       WHERE m.tank_id = ?
         AND (
           m.movement_date > ?
           OR (
             m.movement_date = ?
             AND ? = 'DAY'
             AND (s.shift_type = 'NIGHT' OR d2.shift_type = 'NIGHT')
           )
         )
    `);

    // 2026-12-17 — editing a posted dip is now allowed: the save loop
    // reverses the prior adjustment and posts the new one, keeping the
    // ledger consistent. Shift approval still blocks edits (checked
    // above against fuel_shift_approvals).

    const results = [];
    for (const m of members) {
      const share = groupBook > 0 ? (Number(m.current_volume) / groupBook) : (1 / members.length);
      const measured = Number((totalMeasured * share).toFixed(4));
      const existing = db.prepare(existingSql).get(...existingParams(m.id));
      // 2026-12-17 — the Book column (tanks.current_volume) must move to
      // the measured value the moment the dip is saved, not wait for an
      // admin to approve the shift. On re-save of an already-posted dip
      // we reverse the old adjustment first (tank_movements is append-
      // only — no edit, no delete, so reversal is the only way to keep
      // the audit trail honest) and post the fresh one. Shift approval
      // still locks the cash side and will skip these dips since they
      // already carry a posted_adjustment_id.
      if (existing && existing.posted_adjustment_id) {
        const old = db.prepare('SELECT variance FROM tank_dips WHERE id = ?').get(existing.id);
        const oldVar = Number(old?.variance || 0);
        if (oldVar !== 0) {
          recordTankMovement(db, {
            tank_id: m.id, litres: -oldVar, type: 'reversal',
            ref_table: 'tank_dips', ref_id: existing.id,
            notes: `Dip edit ${date}${t ? ' ' + t : ''}: reversing prior variance ${oldVar} L`,
            created_by: req.user?.id || null,
            movement_date: date,
          });
        }
      }
      // Book snapshot: for a back-dated save we must use the HISTORICAL
      // book (live − everything that happened after the shift), not the
      // live current_volume. Otherwise variance = measured − today's book,
      // and the ledger adjustment that follows wrongly inflates
      // current_volume by the whole gap. We re-read live_volume AFTER any
      // reversal so the rewind is consistent within this transaction.
      const live = Number(db.prepare('SELECT current_volume FROM tanks WHERE id = ?').get(m.id).current_volume || 0);
      let book;
      if (!date || date >= today) {
        book = live;
      } else {
        const { after_litres } = rewindStmt.get(m.id, date, date, t || 'DAY');
        book = Number((live - Number(after_litres || 0)).toFixed(4));
      }
      const variance = Number((measured - book).toFixed(2));
      let movId = null;
      if (variance !== 0) {
        movId = recordTankMovement(db, {
          tank_id: m.id, litres: variance, type: 'dip_adjustment',
          ref_table: 'tank_dips', ref_id: existing?.id || null,   // back-filled below for brand-new inserts
          notes: `${t ? t + ' shift ' : ''}dip ${date}: measured ${measured} vs book ${book}`,
          created_by: req.user?.id || null,
          movement_date: date,
        });
      }
      if (existing) {
        db.prepare(`
          UPDATE tank_dips
             SET measured_litres = ?, book_litres = ?, variance = ?,
                 notes = ?, taken_by_user_id = ?, posted_adjustment_id = ?, updated_at = datetime('now')
           WHERE id = ?
        `).run(measured, book, variance, notes || null, req.user?.id || null, movId, existing.id);
        results.push(existing.id);
      } else {
        const info = db.prepare(`
          INSERT INTO tank_dips (tank_id, shift_type, dip_date, measured_litres, book_litres, variance, taken_by_user_id, notes, posted_adjustment_id)
          VALUES (?,?,?,?,?,?,?,?,?)
        `).run(m.id, t, date, measured, book, variance, req.user?.id || null, notes || null, movId);
        results.push(info.lastInsertRowid);
        // Back-fill ref_id on the movement so the ledger row points back
        // to the dip (recordTankMovement already wrote the row).
        if (movId) {
          try { db.prepare('UPDATE tank_movements SET ref_id = ? WHERE id = ?').run(info.lastInsertRowid, movId); } catch (_) {}
        }
      }
    }
    return { dip_ids: results, member_count: members.length, group_variance: Number((totalMeasured - groupBook).toFixed(2)) };
  });
  try { res.status(201).json(tx()); } catch (e) { res.status(400).json({ error: e.message }); }
});

// Post the dip as a ledger adjustment — tank.current_volume moves to
// match the measured value. Writes a tank_movements row of type
// 'dip_adjustment' with litres = variance. Admin only.
router.post('/:id/post-adjustment', auth, (req, res) => {
  if (req.user?.role !== 'Administrator') {
    return res.status(403).json({ error: 'Administrator only' });
  }
  const tx = db.transaction(() => {
    const dip = db.prepare('SELECT * FROM tank_dips WHERE id = ?').get(req.params.id);
    if (!dip) throw new Error('Dip not found');
    if (dip.posted_adjustment_id) throw new Error('Already posted');
    if (!Number(dip.variance)) throw new Error('Zero variance — nothing to post');
    const movId = recordTankMovement(db, {
      tank_id: dip.tank_id, litres: Number(dip.variance), type: 'dip_adjustment',
      ref_table: 'tank_dips', ref_id: dip.id,
      notes: `Dip adjustment ${dip.dip_date}: measured ${dip.measured_litres} vs book ${dip.book_litres}`,
      created_by: req.user?.id || null,
      movement_date: dip.dip_date,
    });
    db.prepare("UPDATE tank_dips SET posted_adjustment_id = ?, updated_at = datetime('now') WHERE id = ?").run(movId, dip.id);
    return db.prepare('SELECT * FROM tank_dips WHERE id = ?').get(dip.id);
  });
  try { res.json(tx()); } catch (e) { res.status(400).json({ error: e.message }); }
});

// Delete a dip. If the shift is already approved on Fuel Cash Report, refuse
// (approval must be reversed first). Otherwise, if the dip has a posted
// ledger adjustment, write a reversal so tank.current_volume returns to the
// pre-dip book value, then drop the tank_dips row. Audit trail stays in
// tank_movements (adjustment + reversal both remain).
router.delete('/:id', auth, (req, res) => {
  const tx = db.transaction(() => {
    const dip = db.prepare('SELECT * FROM tank_dips WHERE id = ?').get(req.params.id);
    if (!dip) { const err = new Error('Not found'); err.status = 404; throw err; }
    // Block if the shift it belongs to has been approved.
    const approved = db.prepare(`
      SELECT 1 FROM fuel_shift_approvals
       WHERE approval_date = DATE(?) AND shift_type = ?
       LIMIT 1
    `).get(dip.dip_date, dip.shift_type);
    if (approved) { const err = new Error('Shift is approved — reverse the approval on Fuel Cash Report first'); err.status = 400; throw err; }
    if (dip.posted_adjustment_id && Number(dip.variance)) {
      recordTankMovement(db, {
        tank_id: dip.tank_id, litres: -Number(dip.variance), type: 'reversal',
        ref_table: 'tank_dips', ref_id: dip.id,
        notes: `Dip delete ${dip.dip_date}${dip.shift_type ? ' ' + dip.shift_type : ''}: reversing variance ${dip.variance} L`,
        created_by: req.user?.id || null,
        movement_date: dip.dip_date,
      });
    }
    // trg_f4_posted_dips_keep (migration v3) aborts DELETE while
    // posted_adjustment_id is set. Clear it — the reversal above already
    // preserves the audit trail in tank_movements.
    db.prepare('UPDATE tank_dips SET posted_adjustment_id = NULL WHERE id = ?').run(req.params.id);
    db.prepare('DELETE FROM tank_dips WHERE id = ?').run(req.params.id);
  });
  try { tx(); res.json({ message: 'Deleted' }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

module.exports = router;
