// routes/shopShifts.js — shop till shifts.
//
// Shop tills (business_type='grocery') don't have nozzle readings or dips,
// just an open/close lifecycle + a cash count at close. Sales rung on POS
// stamp the current open shift on this user; Cash Report groups the day by
// shift id and shows declared cash vs expected per shift.
//
// Contract:
//   POST /open               { shift_type: 'DAY'|'NIGHT' }  → { shift }
//   GET  /current                                            → { shift | null }
//   POST /:id/close          { cash_declared, notes? }       → { shift }
//   GET  /                  ?date=YYYY-MM-DD                 → { shifts:[...] }

const router = require('express').Router();
const db = require('../config/database');
const { auth } = require('../middleware/auth');

function currentOpenFor(userId) {
  return db.prepare(
    "SELECT * FROM attendant_shifts WHERE attendant_user_id = ? AND status = 'Open' AND business_type = 'shop' ORDER BY id DESC LIMIT 1"
  ).get(userId);
}

function shopShiftExpected(shiftId) {
  // Cash + Mobile Money + Bank-transfer sales rung against this shift.
  // Credit and Partial-Credit are excluded from "expected cash".
  const row = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN payment_method = 'Cash'          THEN cash_received   ELSE 0 END), 0) AS cash,
      COALESCE(SUM(CASE WHEN payment_method IN ('Cash','Partial-Credit') THEN momo_received ELSE 0 END), 0) AS momo,
      COALESCE(SUM(CASE WHEN payment_method IN ('Cash','Partial-Credit') THEN bank_received ELSE 0 END), 0) AS bank
    FROM orders
    WHERE shift_id = ? AND (deleted_at IS NULL OR deleted_at = '')
  `).get(shiftId) || { cash: 0, momo: 0, bank: 0 };
  return row;
}

// ── GET /current ──────────────────────────────────────────────────────────
router.get('/current', auth, (req, res) => {
  const shift = currentOpenFor(req.user.id);
  res.json({ shift: shift || null });
});

// ── POST /open ────────────────────────────────────────────────────────────
router.post('/open', auth, (req, res) => {
  const type = String(req.body?.shift_type || '').toUpperCase();
  if (type !== 'DAY' && type !== 'NIGHT') {
    return res.status(400).json({ error: "shift_type must be 'DAY' or 'NIGHT'" });
  }
  const already = currentOpenFor(req.user.id);
  if (already) return res.status(409).json({ error: 'You already have an open shop shift', shift: already });
  const info = db.prepare(`
    INSERT INTO attendant_shifts (
      attendant_user_id, branch_id, opened_by, shift_type, shift_date, business_type, status
    ) VALUES (?, ?, ?, ?, DATE('now'), 'shop', 'Open')
  `).run(req.user.id, req.user.branchId || null, req.user.id, type);
  const shift = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ shift });
});

// ── POST /:id/close ───────────────────────────────────────────────────────
router.post('/:id/close', auth, (req, res) => {
  const id = Number(req.params.id);
  const shift = db.prepare("SELECT * FROM attendant_shifts WHERE id = ? AND business_type = 'shop'").get(id);
  if (!shift) return res.status(404).json({ error: 'shift not found' });
  if (shift.attendant_user_id !== req.user.id) {
    return res.status(403).json({ error: 'only the cashier who opened this shift can close it' });
  }
  if (shift.status !== 'Open') return res.status(409).json({ error: `shift already ${shift.status}` });

  const cashDeclared = Number(req.body?.cash_declared || 0);
  const notes = String(req.body?.notes || '').trim() || null;
  const exp = shopShiftExpected(id);
  const expectedCash = exp.cash; // bank + momo aren't in the drawer
  const variance = cashDeclared - expectedCash;

  db.prepare(`
    UPDATE attendant_shifts
       SET status        = 'Closed',
           closed_at     = datetime('now'),
           closed_by     = ?,
           actual_cash   = ?,
           expected_cash = ?,
           variance      = ?,
           payment_cash  = ?,
           payment_mobile= ?,
           payment_swipes= ?,
           notes         = COALESCE(?, notes),
           updated_at    = datetime('now')
     WHERE id = ?
  `).run(req.user.id, cashDeclared, expectedCash, variance, exp.cash, exp.momo, exp.bank, notes, id);

  const updated = db.prepare('SELECT * FROM attendant_shifts WHERE id = ?').get(id);
  res.json({ shift: updated });
});

// ── GET / (list) ──────────────────────────────────────────────────────────
router.get('/', auth, (req, res) => {
  const date = String(req.query?.date || '').trim();
  let rows;
  if (date) {
    rows = db.prepare(
      "SELECT * FROM attendant_shifts WHERE business_type = 'shop' AND shift_date = ? ORDER BY opened_at ASC"
    ).all(date);
  } else {
    rows = db.prepare(
      "SELECT * FROM attendant_shifts WHERE business_type = 'shop' ORDER BY opened_at DESC LIMIT 200"
    ).all();
  }
  res.json({ shifts: rows });
});

module.exports = router;
