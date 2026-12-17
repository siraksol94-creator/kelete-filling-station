// Per-SHIFT sign-off keyed on (approval_date, shift_type). A "shift" is
// the DAY or NIGHT time window, not an attendant. Approving the DAY
// locks every attendant_shifts row in that DAY and auto-posts every
// un-posted tank_dip for (date, 'DAY').

// UTC dates fix — a shift belongs to its trading day (config/businessTime.js).
const SHIFT_DATE = require('../config/businessTime').shiftDateSql();
const router = require('express').Router();
const db = require('../config/database');
const { auth } = require('../middleware/auth');
const { recordTankMovement } = require('../config/fuelSchema');

// GET /:date/:shiftType  →  current approval row or null
router.get('/:date/:shiftType', auth, (req, res) => {
  try {
    const t = String(req.params.shiftType || '').toUpperCase();
    const row = db.prepare(`
      SELECT a.*, u.first_name || ' ' || u.last_name AS approved_by_name
        FROM fuel_shift_approvals a
        LEFT JOIN users u ON u.id = a.approved_by
       WHERE a.approval_date = DATE(?) AND a.shift_type = ?
    `).get(req.params.date, t);
    res.json(row || null);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/:date/:shiftType/approve', auth, (req, res) => {
  if (req.user?.role !== 'Administrator') {
    return res.status(403).json({ error: 'Only administrators can approve a shift.' });
  }
  const date = req.params.date;
  const t = String(req.params.shiftType || '').toUpperCase();
  if (!['DAY', 'NIGHT'].includes(t)) return res.status(400).json({ error: 'shift_type must be DAY or NIGHT' });
  const { notes = '' } = req.body || {};

  const tx = db.transaction(() => {
    const already = db.prepare('SELECT id FROM fuel_shift_approvals WHERE approval_date = DATE(?) AND shift_type = ?').get(date, t);
    if (already) throw new Error('Shift already approved.');

    // Refuse if any attendant_shift in this (date, shift_type) is still Open
    const openCount = db.prepare(`
      SELECT COUNT(*) AS c FROM attendant_shifts
       WHERE ${SHIFT_DATE} = DATE(?) AND COALESCE(shift_type, 'DAY') = ?
         AND status = 'Open'
    `).get(date, t).c;
    if (openCount > 0) throw new Error(`${openCount} ${t} shift(s) still Open — close + finalize before approving.`);
    // 2026-12-16 — a shift opened in another period (17:00, DAY) that is
    // still open and has run on into this one holds it up too.
    const runningInto = require('../services/shiftSpan').openShiftsRunningInto(db, date, t);
    if (runningInto.length) {
      throw new Error(`${runningInto.map((s) => `Shift #${s.id}${s.attendant_name ? ` (${s.attendant_name})` : ''}`).join(', ')} opened earlier and is still open into this ${t} shift. Close it before approving.`);
    }

    // F4 — approval used to fail on every database built from this schema:
    // fuel_shift_approvals.shift_id is declared NOT NULL UNIQUE (from the old
    // per-attendant model) but this route never set it, so every approval hit
    // "NOT NULL constraint failed" and the shift lock never took effect.
    // Fill it with the window's first shift: always present (an approval needs
    // at least one shift), and unique per window, so the UNIQUE rule holds.
    // Works whether the live column is NOT NULL or not; no table rebuild.
    const anchor = db.prepare(`
      SELECT MIN(id) AS id FROM attendant_shifts
       WHERE ${SHIFT_DATE} = DATE(?) AND COALESCE(shift_type, 'DAY') = ?
    `).get(date, t).id;
    if (!anchor) throw new Error(`There are no ${t} shifts on ${date} to approve.`);

    // Auto-post every un-posted dip taken for this (date, shift_type)
    const pending = db.prepare(`
      SELECT * FROM tank_dips WHERE dip_date = DATE(?) AND shift_type = ? AND posted_adjustment_id IS NULL
    `).all(date, t);
    let postedCount = 0;
    for (const dip of pending) {
      if (!Number(dip.variance)) continue;
      const movId = recordTankMovement(db, {
        tank_id: dip.tank_id, litres: Number(dip.variance), type: 'dip_adjustment',
        ref_table: 'tank_dips', ref_id: dip.id,
        notes: `${t} shift approval ${date}: measured ${dip.measured_litres} vs book ${dip.book_litres}`,
        created_by: req.user?.id || null,
        movement_date: dip.dip_date,
      });
      db.prepare("UPDATE tank_dips SET posted_adjustment_id = ?, updated_at = datetime('now') WHERE id = ?").run(movId, dip.id);
      postedCount++;
    }

    const info = db.prepare(`
      INSERT INTO fuel_shift_approvals (shift_id, approval_date, shift_type, approved_by, notes)
      VALUES (?, DATE(?), ?, ?, ?)
    `).run(anchor, date, t, req.user?.id || null, notes || null);

    return {
      approval: db.prepare(`
        SELECT a.*, u.first_name || ' ' || u.last_name AS approved_by_name
          FROM fuel_shift_approvals a LEFT JOIN users u ON u.id = a.approved_by
         WHERE a.id = ?
      `).get(info.lastInsertRowid),
      dips_posted: postedCount,
    };
  });

  try { res.json(tx()); } catch (e) { res.status(400).json({ error: e.message }); }
});

router.post('/:date/:shiftType/un-approve', auth, (req, res) => {
  if (req.user?.role !== 'Administrator') {
    return res.status(403).json({ error: 'Only administrators can un-approve.' });
  }
  const t = String(req.params.shiftType || '').toUpperCase();
  try {
    db.prepare('DELETE FROM fuel_shift_approvals WHERE approval_date = DATE(?) AND shift_type = ?').run(req.params.date, t);
    res.json({ message: 'Shift un-approved. Posted dip adjustments were NOT reversed.' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

module.exports = router;
