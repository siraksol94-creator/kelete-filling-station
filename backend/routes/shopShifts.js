// routes/shopShifts.js — shop till shifts.
//
// A shift is a time window with a cashier on it. Nothing more.
// Reports (Cash, Sales) group by shift_id instead of by day so a
// cashier who works across midnight still sees ONE report per shift.
//
// A cashier may open and close any number of shifts per day.
//
// Contract:
//   POST /open                                       → { shift }
//   GET  /current                                    → { shift | null }
//   POST /:id/close                                  → { shift }
//   GET  /                                           → { shifts:[...] }  (user's own, latest first)
//   GET  /all                 ?from=YYYY-MM-DD&to=.. → { shifts:[...] }  (all cashiers, for Report by Shift)

const router = require('express').Router();
const db = require('../config/database');
const { auth, requirePagePerm } = require('../middleware/auth');

function currentOpenFor(userId) {
  return db.prepare(
    "SELECT * FROM attendant_shifts WHERE attendant_user_id = ? AND status = 'Open' AND business_type = 'shop' ORDER BY id DESC LIMIT 1"
  ).get(userId);
}

// ── GET /current ──────────────────────────────────────────────────────────
router.get('/current', auth, (req, res) => {
  const shift = currentOpenFor(req.user.id);
  res.json({ shift: shift || null });
});

// ── POST /open ────────────────────────────────────────────────────────────
// A cashier opens their own shift. No DAY/NIGHT choice, no float. The only
// inputs are who and when.
router.post('/open', auth, (req, res) => {
  const already = currentOpenFor(req.user.id);
  if (already) return res.status(409).json({ error: 'You already have an open shop shift', shift: already });
  const info = db.prepare(`
    INSERT INTO attendant_shifts (
      attendant_user_id, branch_id, opened_by, shift_date, business_type, status
    ) VALUES (?, ?, ?, DATE('now'), 'shop', 'Open')
  `).run(req.user.id, req.user.branchId || null, req.user.id);
  const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ shift });
});

// ── POST /:id/close ───────────────────────────────────────────────────────
// Close = stamp closed_at. Cash, variance, expected are OWNED by the Cash
// Report for that shift — not duplicated here.
router.post('/:id/close', auth, (req, res) => {
  const id = Number(req.params.id);
  const shift = db.prepare("SELECT * FROM attendant_shifts WHERE id = ? AND business_type = 'shop'").get(id);
  if (!shift) return res.status(404).json({ error: 'shift not found' });
  if (shift.attendant_user_id !== req.user.id) {
    return res.status(403).json({ error: 'only the cashier who opened this shift can close it' });
  }
  if (shift.status !== 'Open') return res.status(409).json({ error: `shift already ${shift.status}` });

  db.prepare(`
    UPDATE attendant_shifts
       SET status     = 'Closed',
           closed_at  = datetime('now'),
           closed_by  = ?,
           updated_at = datetime('now')
     WHERE id = ?
  `).run(req.user.id, id);

  const updated = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(id);
  res.json({ shift: updated });
});

// ── POST /:id/reopen ──────────────────────────────────────────────────────
// 2027-01-02 — reopen a Closed shop shift. Usually because the cashier saved
// the Cash Report by mistake and wants to keep selling under the same shift.
// Gated on the ReopenShopShift permission (typically admin / manager).
// Guard: the shift's cashier must NOT already have another Open shop shift;
// one open shift per cashier, ever.
router.post('/:id/reopen', auth, requirePagePerm('ReopenShopShift'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const shift = db.prepare("SELECT * FROM attendant_shifts WHERE id = ? AND business_type = 'shop'").get(id);
    if (!shift) return res.status(404).json({ error: 'shift not found' });
    if (shift.status === 'Open') return res.status(409).json({ error: 'shift is already open' });

    const conflict = db.prepare(
      "SELECT id FROM attendant_shifts WHERE attendant_user_id = ? AND status = 'Open' AND business_type = 'shop' LIMIT 1"
    ).get(shift.attendant_user_id);
    if (conflict) {
      return res.status(409).json({
        error: `That cashier already has an open shop shift (#${conflict.id}). Close it before reopening a different one.`,
        code: 'CASHIER_HAS_OPEN_SHIFT',
      });
    }

    db.prepare(`
      UPDATE attendant_shifts
         SET status     = 'Open',
             closed_at  = NULL,
             closed_by  = NULL,
             updated_at = datetime('now')
       WHERE id = ?
    `).run(id);
    const updated = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(id);
    res.json({ shift: updated });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET / — this cashier's shifts, latest first ───────────────────────────
router.get('/', auth, (req, res) => {
  const rows = db.prepare(
    "SELECT * FROM attendant_shifts WHERE business_type = 'shop' AND attendant_user_id = ? ORDER BY opened_at DESC LIMIT 200"
  ).all(req.user.id);
  res.json({ shifts: rows });
});

// ── GET /all — every cashier's shifts with counts, for Report by Shift ────
router.get('/all', auth, (req, res) => {
  const from = String(req.query?.from || '').trim();
  const to   = String(req.query?.to   || '').trim();
  const where = ["s.business_type = 'shop'"];
  const args  = [];
  if (from) { where.push('DATE(s.opened_at) >= ?'); args.push(from); }
  if (to)   { where.push('DATE(s.opened_at) <= ?'); args.push(to); }
  const rows = db.prepare(`
    SELECT
      s.*,
      u.first_name || ' ' || u.last_name AS cashier_name,
      COALESCE(x.sales_count, 0) AS sales_count,
      COALESCE(x.sales_total, 0) AS sales_total
    FROM attendant_shifts s
    LEFT JOIN users u ON u.id = s.attendant_user_id
    LEFT JOIN (
      SELECT shift_id, COUNT(*) AS sales_count, SUM(total_amount) AS sales_total
      FROM orders
      WHERE shift_id IS NOT NULL AND (deleted_at IS NULL OR deleted_at = '')
      GROUP BY shift_id
    ) x ON x.shift_id = s.id
    WHERE ${where.join(' AND ')}
    ORDER BY s.opened_at DESC
    LIMIT 500
  `).all(...args);
  res.json({ shifts: rows });
});

module.exports = router;
