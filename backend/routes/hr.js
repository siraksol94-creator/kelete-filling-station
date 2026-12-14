// HR & Payroll API (decision 2026-12-07). Every route needs the HR permission
// (Administrators have it; anyone else only if granted in Users → "HR &
// Payroll"). Salaries and deductions are never sent to anyone else.
// Rows refer to each other by sync_id (see migration 21). Payroll arithmetic
// is in services/hrPayroll.js.
const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { randomUUID, randomBytes } = require('crypto');
const db = require('../config/database');
const { auth, requirePagePerm } = require('../middleware/auth');
const syncConfig = require('../config/syncConfig');
const { businessDate } = require('../config/businessTime');
const { payroll, approvedLines, monthBounds, ADDITION_KINDS, DEDUCTION_KINDS, r2 } = require('../services/hrPayroll');
const { postVoucher, cancelVoucher, salaryDescription, remittanceDescription, method } = require('../services/hrCashBook');
const { extFor, checkStoredFile } = require('../utils/uploadSafety');
const { ZAMBIAN_BANKS } = require('../services/zambiaBanks');

// Staff photo upload (mirrors products: dedicated folder, image-only, 5 MB cap).
// On the tenant server (server-tenant.js) /uploads is served from
// TENANTS_DIR/<slug>/uploads, so the file must land there, not in
// backend/uploads. We compute the dir per request from the hostname slug;
// on the single-tenant server (no tenant subdomain) we fall back to
// backend/uploads/staff. Delete uses the same logic.
const { hostSlug } = require('../middleware/hqHost');
const SINGLE_TENANT_DIR = path.join(__dirname, '..', 'uploads', 'staff');
const TENANTS_BASE = process.env.TENANTS_DIR || path.join(__dirname, '..', '..', 'tenants');
const SKIP_SLUGS = new Set(['www', 'kelete', 'keletezm', 'keletedistributionzm', 'localhost', 'api', '127', 'sidanitsolutions']);
function staffPhotoDir(req) {
  const slug = (hostSlug && hostSlug(req)) || '';
  if (!slug || SKIP_SLUGS.has(slug)) return SINGLE_TENANT_DIR;
  return path.join(TENANTS_BASE, slug, 'uploads', 'staff');
}
const photoStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = staffPhotoDir(req);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = extFor(file.mimetype) || '.bin';
    cb(null, `staff_${String(req.params.sync).replace(/[^0-9a-z_-]/gi, '')}_${Date.now()}_${randomBytes(4).toString('hex')}${ext}`);
  },
});
const photoUpload = multer({
  storage: photoStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (extFor(file.mimetype) && file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  },
});
function removeStaffPhotoFile(req, url) {
  if (!url) return;
  const dir = staffPhotoDir(req);
  // url like "/uploads/staff/foo.jpg" — keep only the trailing filename and
  // resolve inside dir, refuse anything that escapes it.
  const name = path.basename(String(url));
  if (!name || name === '.' || name === '..') return;
  const abs = path.join(dir, name);
  if (!abs.startsWith(dir + path.sep)) return;
  try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch (_) { /* already gone */ }
}

// Next free EMP#### code. Called when a new row has no employee_code.
function nextEmployeeCode() {
  const row = db.prepare(`SELECT MAX(CAST(SUBSTR(employee_code, 4) AS INTEGER)) AS n
    FROM hr_staff WHERE employee_code GLOB 'EMP[0-9][0-9][0-9][0-9]*' AND deleted_at IS NULL`).get();
  return `EMP${String((row?.n || 0) + 1).padStart(4, '0')}`;
}

router.use(auth, requirePagePerm('HR'));

const fail = (res, status, error) => res.status(status).json({ error });
const ymd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const ym = (v) => /^\d{4}-\d{2}$/.test(String(v || ''));
const who = (req) => [req.user.firstName || req.user.name, req.user.lastName].filter(Boolean).join(' ') || req.user.email || 'HR';
function stamp(req) {
  const { branchId, deviceId } = syncConfig.getConfig();
  return { sync_id: randomUUID(), tenant_id: syncConfig.getTenantId(req), branch_id: branchId || null, device_id: deviceId || null };
}
function insert(table, row) {
  const keys = Object.keys(row);
  const info = db.prepare(`INSERT INTO ${table} (${keys.join(', ')}, synced, created_at, updated_at) VALUES (${keys.map(() => '?').join(', ')}, 0, datetime('now'), datetime('now'))`).run(...keys.map((k) => row[k]));
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(info.lastInsertRowid);
}
const softDelete = (table, syncId) => db.prepare(`UPDATE ${table} SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE sync_id = ? AND deleted_at IS NULL`).run(syncId).changes;
const isFinal = (period) => !!db.prepare('SELECT 1 FROM hr_payroll_runs WHERE period = ? AND deleted_at IS NULL').get(period);
// This person's pay for the month is approved (and paid through the Cash Book).
const paidLine = (staffSync, period) => approvedLines(db, period).get(staffSync) || null;
const lockedFor = (staffSync, period) => {
  if (isFinal(period)) return `${period} is finalised. Reopen it first.`;
  const l = paidLine(staffSync, period);
  return l ? `${l.name}'s pay for ${period} is already approved and paid (${l.pv_number || 'no voucher'}). Undo the approval first.` : null;
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (p) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;
const staffBySync = (s) => db.prepare('SELECT * FROM hr_staff WHERE sync_id = ? AND deleted_at IS NULL').get(s);
const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (e) { fail(res, e.status || 500, e.message); } };

// ── Staff ───────────────────────────────────────────────────────────────────
// Everyone with a login appears automatically (a staff record is made for a
// user the first time HR is opened); others are added by hand.
function ensureStaffForUsers(req) {
  const users = db.prepare(`SELECT u.* FROM users u WHERE u.deleted_at IS NULL AND u.sync_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM hr_staff s WHERE s.user_sync_id = u.sync_id AND s.deleted_at IS NULL)`).all();
  for (const u of users) {
    // Older user rows may have free-text phone/NRC — don't block the HR seed on validation.
    let phone = null;
    try { phone = normalizePhone(u.phone); } catch (_) { phone = null; }
    insert('hr_staff', {
      ...stamp(req), user_sync_id: u.sync_id, employee_code: nextEmployeeCode(),
      name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email, job_title: u.role || null, phone,
      status: String(u.status || 'Active') === 'Inactive' ? 'Left' : 'Active', basic_salary: 0,
    });
  }
}

router.get('/staff', wrap((req, res) => {
  ensureStaffForUsers(req);
  const year = String(req.query.year || businessDate().slice(0, 4));
  const rows = db.prepare(`
    SELECT s.*, u.email AS login_email, u.role AS login_role,
           (SELECT COALESCE(SUM(l.days), 0) FROM hr_leave l WHERE l.staff_sync_id = s.sync_id AND l.deleted_at IS NULL
              AND l.kind = 'Annual' AND substr(l.from_date, 1, 4) = ?) AS annual_taken
      FROM hr_staff s LEFT JOIN users u ON u.sync_id = s.user_sync_id
     WHERE s.deleted_at IS NULL ORDER BY (s.status = 'Active') DESC, s.name`).all(year);
  res.json(rows.map((r) => ({ ...r, annual_left: r2((Number(r.annual_leave_days) || 0) - r.annual_taken) })));
}));

const STAFF_FIELDS = ['employee_code', 'name', 'job_title', 'phone', 'nrc', 'napsa_no', 'nhima_no', 'tpin', 'bank_name', 'bank_account',
  'next_of_kin', 'next_of_kin_phone', 'start_date', 'end_date', 'status', 'basic_salary', 'annual_leave_days', 'notes',
  'napsa_exempt', 'nhima_exempt', 'paye_exempt', 'user_sync_id'];
// Zambia phone: strip spaces/dashes/dots. 10 digits starting with 0 → +260 +
// the last 9. 12 digits starting with 260 → +260 + last 9. Already-prefixed
// (+260…) kept. Anything else is refused.
function normalizePhone(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const clean = s.replace(/[\s\-.()]/g, '');
  if (/^\+260\d{9}$/.test(clean)) return clean;
  if (/^260\d{9}$/.test(clean)) return `+${clean}`;
  if (/^0\d{9}$/.test(clean)) return `+260${clean.slice(1)}`;
  if (/^\d{9}$/.test(clean)) return `+260${clean}`;
  throw Object.assign(new Error('Phone must be a Zambia number: 0971234567, 260971234567 or +260971234567.'), { status: 400 });
}

// Zambia NRC: 6 digits / 2 digits / 1 digit, e.g. 123456/78/1. User may type
// it without slashes or with any spaces/dashes — we add them back.
function normalizeNrc(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const digits = s.replace(/[\s\-/]/g, '');
  if (!/^\d{9}$/.test(digits)) {
    throw Object.assign(new Error('NRC must be 9 digits — e.g. 123456/78/1 (or 123456781 without the slashes).'), { status: 400 });
  }
  return `${digits.slice(0, 6)}/${digits.slice(6, 8)}/${digits.slice(8, 9)}`;
}

function cleanStaff(body, partial) {
  const out = {};
  for (const k of STAFF_FIELDS) {
    if (body[k] === undefined) continue;
    let v = body[k];
    if (k === 'basic_salary' || k === 'annual_leave_days') {
      v = Number(v);
      if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error(`${k === 'basic_salary' ? 'Basic salary' : 'Leave days'} must be 0 or more.`), { status: 400 });
    } else if (k === 'start_date' || k === 'end_date') {
      v = v ? String(v) : null;
      if (v && !ymd(v)) throw Object.assign(new Error('Dates look like 2026-12-31.'), { status: 400 });
    } else if (k === 'status') {
      v = v === 'Left' ? 'Left' : 'Active';
    } else if (k === 'napsa_exempt' || k === 'nhima_exempt' || k === 'paye_exempt') {
      v = v ? 1 : 0;
    } else if (k === 'phone' || k === 'next_of_kin_phone') {
      v = normalizePhone(v);
    } else if (k === 'nrc') {
      v = normalizeNrc(v);
    } else if (k === 'employee_code') {
      v = v == null ? null : String(v).trim().toUpperCase().replace(/\s+/g, '') || null;
    } else {
      v = v == null ? null : String(v).trim() || null;
    }
    out[k] = v;
  }
  if (!partial && !out.name) throw Object.assign(new Error('Give the person a name.'), { status: 400 });
  if (out.name === null) throw Object.assign(new Error('Give the person a name.'), { status: 400 });
  return out;
}

// Bank picker options: the seed list (services/zambiaBanks.js) plus any other
// bank_name already stored on an hr_staff row (so a bank a user typed by hand
// appears next time, no refresh needed). Case-insensitive dedupe, alphabetical.
router.get('/banks', wrap((req, res) => {
  const custom = db.prepare(`SELECT DISTINCT TRIM(bank_name) AS name FROM hr_staff
    WHERE bank_name IS NOT NULL AND TRIM(bank_name) <> '' AND deleted_at IS NULL`).all();
  const seen = new Map();
  for (const b of ZAMBIAN_BANKS) seen.set(b.toLowerCase(), b);
  for (const c of custom) if (c.name && !seen.has(c.name.toLowerCase())) seen.set(c.name.toLowerCase(), c.name);
  const banks = [...seen.values()].sort((a, b) => a.localeCompare(b));
  res.json(banks);
}));

// Users that can be linked to a staff record (no hr_staff row yet, active login).
router.get('/users/available', wrap((req, res) => {
  const excludeSync = req.query.exclude_staff_sync || null;
  const rows = db.prepare(`
    SELECT u.sync_id, u.email, u.first_name, u.last_name, u.role, u.phone
      FROM users u
     WHERE u.deleted_at IS NULL AND u.sync_id IS NOT NULL
       AND (u.status IS NULL OR u.status <> 'Inactive')
       AND NOT EXISTS (
         SELECT 1 FROM hr_staff s
          WHERE s.user_sync_id = u.sync_id AND s.deleted_at IS NULL AND (s.sync_id <> ? OR ? IS NULL)
       )
     ORDER BY u.first_name, u.last_name, u.email`).all(excludeSync, excludeSync);
  res.json(rows.map((u) => ({ ...u, label: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email })));
}));

router.post('/staff', wrap((req, res) => {
  const clean = cleanStaff(req.body || {}, false);
  // Autogenerate an employee ID when the user left it blank.
  if (!clean.employee_code) clean.employee_code = nextEmployeeCode();
  // Reject a user-typed code that clashes with an existing one.
  const clash = db.prepare(`SELECT sync_id FROM hr_staff WHERE employee_code = ? AND deleted_at IS NULL`).get(clean.employee_code);
  if (clash) return fail(res, 409, `Employee ID ${clean.employee_code} is already in use.`);
  const row = insert('hr_staff', { ...stamp(req), ...clean });
  res.status(201).json(row);
}));

router.put('/staff/:sync', wrap((req, res) => {
  const s = staffBySync(req.params.sync);
  if (!s) return fail(res, 404, 'Not found.');
  const patch = cleanStaff(req.body || {}, true);
  if (patch.status === 'Left' && !patch.end_date && !s.end_date) patch.end_date = businessDate();
  // Don't let two staff rows claim the same user — guard before writing.
  if (patch.user_sync_id) {
    const clash = db.prepare(`SELECT sync_id FROM hr_staff WHERE user_sync_id = ? AND sync_id <> ? AND deleted_at IS NULL`).get(patch.user_sync_id, s.sync_id);
    if (clash) return fail(res, 409, 'That login is already linked to another person.');
  }
  if (patch.employee_code) {
    const clash = db.prepare(`SELECT sync_id FROM hr_staff WHERE employee_code = ? AND sync_id <> ? AND deleted_at IS NULL`).get(patch.employee_code, s.sync_id);
    if (clash) return fail(res, 409, `Employee ID ${patch.employee_code} is already in use.`);
  }
  const keys = Object.keys(patch);
  if (keys.length) db.prepare(`UPDATE hr_staff SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now'), synced = 0 WHERE id = ?`).run(...keys.map((k) => patch[k]), s.id);
  res.json(staffBySync(req.params.sync));
}));

// Staff photo — upload replaces whatever's there; delete clears it.
router.post('/staff/:sync/photo', (req, res, next) => photoUpload.single('photo')(req, res, (err) => {
  if (err) return fail(res, 400, err.message || 'Upload failed.');
  next();
}), wrap((req, res) => {
  const s = staffBySync(req.params.sync);
  if (!s) { if (req.file) try { fs.unlinkSync(req.file.path); } catch (_) {} return fail(res, 404, 'Not found.'); }
  if (!req.file) return fail(res, 400, 'Pick a photo to upload.');
  if (!checkStoredFile(req.file)) { try { fs.unlinkSync(req.file.path); } catch (_) {} return fail(res, 400, 'Only image files are allowed.'); }
  removeStaffPhotoFile(req, s.photo_url);
  const url = `/uploads/staff/${req.file.filename}`;
  db.prepare(`UPDATE hr_staff SET photo_url = ?, updated_at = datetime('now'), synced = 0 WHERE id = ?`).run(url, s.id);
  res.json(staffBySync(req.params.sync));
}));
router.delete('/staff/:sync/photo', wrap((req, res) => {
  const s = staffBySync(req.params.sync);
  if (!s) return fail(res, 404, 'Not found.');
  removeStaffPhotoFile(req, s.photo_url);
  db.prepare(`UPDATE hr_staff SET photo_url = NULL, updated_at = datetime('now'), synced = 0 WHERE id = ?`).run(s.id);
  res.json(staffBySync(req.params.sync));
}));

// ── Payroll ─────────────────────────────────────────────────────────────────
router.get('/payroll/:period', wrap((req, res) => res.json(payroll(db, req.params.period))));

router.post('/payroll/:period/finalise', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  if (isFinal(period)) return fail(res, 409, `${period} is already finalised.`);
  const p = payroll(db, period);
  if (!p.lines.length) return fail(res, 400, 'Nobody to pay this month.');
  const out = db.transaction(() => {
    const run = insert('hr_payroll_runs', { ...stamp(req), period, status: 'Final', finalised_by: who(req), finalised_at: new Date().toISOString(),
      total_gross: p.totals.gross,
      total_deductions: r2((p.totals.napsa || 0) + (p.totals.nhima || 0) + (p.totals.paye || 0) + p.totals.shortages + p.totals.advance + p.totals.other_deductions),
      total_net: p.totals.net });
    for (const l of p.lines) {
      insert('hr_payroll_lines', { ...stamp(req), run_sync_id: run.sync_id, staff_sync_id: l.staff_sync_id, period, name: l.name, job_title: l.job_title,
        basic: l.basic, additions: l.additions, gross: l.gross,
        napsa: l.napsa || 0, nhima: l.nhima || 0, paye: l.paye || 0,
        shortages: l.shortages, advance: l.advance, other_deductions: l.other_deductions, net: l.net,
        details_json: JSON.stringify(l.details) });
      for (const a of l.details.advances) {
        if (a.instalment > 0) insert('hr_advance_repayments', { ...stamp(req), advance_sync_id: a.advance_sync_id, staff_sync_id: l.staff_sync_id, period, amount: a.instalment });
      }
    }
    return run;
  })();
  res.status(201).json({ run: out, ...payroll(db, period) });
}));

// ── Approve and pay (migration 23) ──────────────────────────────────────────
// Body: { staff_sync_ids: [...] } or { all: true }, plus paid_from (Cash /
// Bank / Mobile money) and date (default today). Each approved person's
// figures are frozen, their advance repayments are recorded, and their net
// pay leaves the Cash Book as a payment voucher (category Salaries) whose
// description shows how the net was reached. Net pay of K0 or less is
// approved with no voucher.
router.post('/payroll/:period/approve', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  if (isFinal(period)) return fail(res, 409, `${period} was finalised the old way; nothing to approve.`);
  const { staff_sync_ids, all, paid_from, date, force_overdraw } = req.body || {};
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const ids = Array.isArray(staff_sync_ids) ? staff_sync_ids : [];
  const p = payroll(db, period);
  const targets = p.lines.filter((l) => !l.paid && (all || ids.includes(l.staff_sync_id)));
  if (!targets.length) return fail(res, 400, all ? 'Everyone is already approved.' : 'That person is already approved.');
  // Drawer guard: refuse to overdraw Cash / Bank / Mobile money. Caller may
  // pass force_overdraw: true after confirming the warning. Reads are
  // scoped to this tenant (cash_book / cash_receipts / payment_vouchers
  // all carry tenant_id; the Cash Book routes filter the same way).
  if (!force_overdraw) {
    const batchTotal = targets.reduce((t, l) => t + Math.max(0, Number(l.net) || 0), 0);
    if (batchTotal > 0.004) {
      const m = method(paid_from);
      const col = m === 'Bank' ? 'bank_amount' : m === 'Mobile money' ? 'momo_amount' : 'cash_amount';
      const ref = m === 'Bank' ? 'OB-BANK' : m === 'Mobile money' ? 'OB-MOMO' : 'OB-CASH';
      const tenantId = syncConfig.getTenantId(req);
      const openingRows = db.prepare(
        "SELECT reference, COALESCE(receipt_amount, 0) AS amount FROM cash_book WHERE type = 'opening' AND deleted_at IS NULL AND tenant_id = ?"
      ).all(tenantId);
      const opening = openingRows.reduce((t, r) => {
        const rr = String(r.reference || '').toUpperCase();
        if (rr === ref) return t + parseFloat(r.amount);
        if (ref === 'OB-CASH' && rr === 'OB') return t + parseFloat(r.amount);
        return t;
      }, 0);
      const inflow  = db.prepare(`SELECT COALESCE(SUM(${col}), 0) AS t FROM cash_receipts    WHERE date <= ? AND deleted_at IS NULL AND tenant_id = ?`).get(d, tenantId).t;
      const outflow = db.prepare(`SELECT COALESCE(SUM(${col}), 0) AS t FROM payment_vouchers WHERE date <= ? AND deleted_at IS NULL AND tenant_id = ?`).get(d, tenantId).t;
      const balance = r2(opening + parseFloat(inflow) - parseFloat(outflow));
      if (balance < batchTotal - 0.004) {
        const fmt = (n) => `K${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        return fail(res, 409, `${m} has ${fmt(balance)} but this batch needs ${fmt(batchTotal)}. Top it up first, or re-send with force_overdraw: true to pay anyway.`);
      }
    }
  }
  const by = who(req);
  const at = new Date().toISOString();
  const done = db.transaction(() => targets.map((l) => {
    const pv = l.net > 0.004
      ? postVoucher(db, req, { paidTo: l.name, description: salaryDescription(l, monthLabel(period)), category: 'Salaries', amount: l.net, date: d, paidFrom: paid_from })
      : null;
    insert('hr_payroll_lines', { ...stamp(req), run_sync_id: '', staff_sync_id: l.staff_sync_id, period, name: l.name, job_title: l.job_title,
      basic: l.basic, additions: l.additions, gross: l.gross,
      napsa: l.napsa || 0, nhima: l.nhima || 0, paye: l.paye || 0,
      shortages: l.shortages, advance: l.advance, other_deductions: l.other_deductions, net: l.net,
      details_json: JSON.stringify(l.details), pv_sync_id: pv ? pv.pv_sync_id : null, pv_number: pv ? pv.pv_number : null,
      paid_from: pv ? pv.paid_from : method(paid_from), pay_date: d, approved_by: by, approved_at: at });
    for (const a of (l.details.advances || [])) {
      if (a.instalment > 0) insert('hr_advance_repayments', { ...stamp(req), advance_sync_id: a.advance_sync_id, staff_sync_id: l.staff_sync_id, period, amount: a.instalment });
    }
    return { name: l.name, net: l.net, pv_number: pv ? pv.pv_number : null };
  }))();
  res.status(201).json({ approved: done, ...payroll(db, period) });
}));

// Undo one person's approval (Administrators only): the voucher is cancelled
// in the Cash Book, the frozen figures and the advance repayments go, and the
// person is a draft again.
router.post('/payroll/:period/undo/:staff', wrap((req, res) => {
  if (req.user.role !== 'Administrator') return fail(res, 403, 'Only an Administrator can undo an approved payment.');
  const period = req.params.period;
  const l = paidLine(req.params.staff, period);
  if (!l) return fail(res, 404, 'That pay is not approved.');
  db.transaction(() => {
    cancelVoucher(db, req, l.pv_sync_id, `HR: approval of ${l.name}'s pay for ${period} undone`);
    softDelete('hr_payroll_lines', l.sync_id);
    db.prepare(`UPDATE hr_advance_repayments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE staff_sync_id = ? AND period = ? AND deleted_at IS NULL`).run(l.staff_sync_id, period);
  })();
  res.json(payroll(db, period));
}));

// Undo a finalised month (Administrators only): the frozen lines and the
// advance repayments it recorded are removed; the month becomes a draft again.
router.post('/payroll/:period/reopen', wrap((req, res) => {
  if (req.user.role !== 'Administrator') return fail(res, 403, 'Only an Administrator can reopen a finalised month.');
  const period = req.params.period;
  const run = db.prepare('SELECT * FROM hr_payroll_runs WHERE period = ? AND deleted_at IS NULL').get(period);
  if (!run) return fail(res, 404, `${period} is not finalised.`);
  db.transaction(() => {
    db.prepare(`UPDATE hr_payroll_lines SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE run_sync_id = ? AND deleted_at IS NULL`).run(run.sync_id);
    db.prepare(`UPDATE hr_advance_repayments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE period = ? AND deleted_at IS NULL`).run(period);
    softDelete('hr_payroll_runs', run.sync_id);
  })();
  res.json(payroll(db, period));
}));

// ── A month's additions and other deductions ───────────────────────────────
router.post('/adjustments', wrap((req, res) => {
  const { staff_sync_id, period, kind, amount, note } = req.body || {};
  if (!staffBySync(staff_sync_id)) return fail(res, 400, 'Pick a person.');
  if (!ym(period)) return fail(res, 400, 'Month must look like 2026-12.');
  if (![...ADDITION_KINDS, ...DEDUCTION_KINDS].includes(kind)) return fail(res, 400, 'Pick Allowance, Overtime, Bonus or Deduction.');
  const amt = r2(amount);
  if (!(amt > 0)) return fail(res, 400, 'The amount must be more than 0.');
  const lockA = lockedFor(staff_sync_id, period);
  if (lockA) return fail(res, 409, lockA);
  res.status(201).json(insert('hr_adjustments', { ...stamp(req), staff_sync_id, period, kind, amount: amt, note: note ? String(note).trim() : null, created_by: who(req) }));
}));
router.delete('/adjustments/:sync', wrap((req, res) => {
  const a = db.prepare('SELECT * FROM hr_adjustments WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!a) return fail(res, 404, 'Not found.');
  const lockD = lockedFor(a.staff_sync_id, a.period);
  if (lockD) return fail(res, 409, lockD);
  softDelete('hr_adjustments', a.sync_id);
  res.json({ ok: true });
}));

// ── Waiving a shortage ──────────────────────────────────────────────────────
router.post('/waivers', wrap((req, res) => {
  const { staff_sync_id, source_key, period, amount, reason } = req.body || {};
  if (!staffBySync(staff_sync_id)) return fail(res, 400, 'Pick a person.');
  if (!ym(period)) return fail(res, 400, 'Month must look like 2026-12.');
  if (!/^(cash_report|shift):[\w-]+$/.test(String(source_key || ''))) return fail(res, 400, 'Which shortage?');
  if (!String(reason || '').trim()) return fail(res, 400, 'Say why it is waived.');
  const lockW = lockedFor(staff_sync_id, period);
  if (lockW) return fail(res, 409, lockW);
  const p = payroll(db, period);
  const line = p.lines.find((l) => l.staff_sync_id === staff_sync_id);
  const sh = line && line.details.shortages.find((x) => x.source_key === source_key);
  if (!sh) return fail(res, 400, 'That shortage is not on this person this month.');
  const amt = r2(amount === undefined || amount === '' ? sh.amount : amount);
  if (!(amt > 0) || amt > r2(sh.amount - sh.waived) + 0.004) return fail(res, 400, `Waive between K0.01 and K${r2(sh.amount - sh.waived).toFixed(2)}.`);
  res.status(201).json(insert('hr_shortage_waivers', { ...stamp(req), staff_sync_id, source_key, period, amount: amt, reason: String(reason).trim(), waived_by: who(req) }));
}));
router.delete('/waivers/:sync', wrap((req, res) => {
  const w = db.prepare('SELECT * FROM hr_shortage_waivers WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!w) return fail(res, 404, 'Not found.');
  const lockX = lockedFor(w.staff_sync_id, w.period);
  if (lockX) return fail(res, 409, lockX);
  softDelete('hr_shortage_waivers', w.sync_id);
  res.json({ ok: true });
}));

// ── Spreading a shortage over several months ────────────────────────────────
// A plan replaces the one-off deduction of a shortage with a monthly instalment
// (plan.total / plan.instalments) for N months from start_period. Remove the
// plan (while no instalment has been paid through approved pay) to bring the
// full shortage back.
router.post('/shortage-plans', wrap((req, res) => {
  const { staff_sync_id, source_key, total, instalments, start_period, note } = req.body || {};
  if (!staffBySync(staff_sync_id)) return fail(res, 400, 'Pick a person.');
  if (!/^(cash_report|shift):[\w-]+$/.test(String(source_key || ''))) return fail(res, 400, 'Which shortage?');
  if (!ym(start_period)) return fail(res, 400, 'First month must look like 2026-12.');
  // A plan starts from the current month or later — payroll for past months
  // is history, you can't retroactively replace what's already been shown.
  if (start_period < businessDate().slice(0, 7)) {
    return fail(res, 400, 'A plan starts from the current month or a future month.');
  }
  if (isFinal(start_period) || paidLine(staff_sync_id, start_period)) {
    return fail(res, 409, `${start_period} is already approved for this person. Start the plan from a later month.`);
  }
  const amt = r2(total);
  if (!(amt > 0)) return fail(res, 400, 'The shortage amount must be more than 0.');
  const n = parseInt(instalments, 10) || 1;
  if (n < 1 || n > 60) return fail(res, 400, 'Pay it back over 1 to 60 months.');
  // One live plan per shortage.
  const clash = db.prepare(`SELECT sync_id FROM hr_shortage_plans WHERE source_key = ? AND deleted_at IS NULL`).get(source_key);
  if (clash) return fail(res, 409, 'This shortage already has a plan. Remove it first.');
  const row = insert('hr_shortage_plans', { ...stamp(req), staff_sync_id, source_key, total: amt,
    instalments: n, start_period, note: note ? String(note).trim() : null, created_by: who(req) });
  res.status(201).json(row);
}));

router.delete('/shortage-plans/:sync', wrap((req, res) => {
  const p = db.prepare('SELECT * FROM hr_shortage_plans WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!p) return fail(res, 404, 'Not found.');
  // If any month covered by the plan has already been approved, refuse — undo
  // those approvals first (they froze the plan instalment into pay).
  const [sy, sm] = String(p.start_period).split('-').map(Number);
  for (let i = 0; i < p.instalments; i += 1) {
    const d = new Date(Date.UTC(sy, sm - 1 + i, 1));
    const pd = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (paidLine(p.staff_sync_id, pd) || isFinal(pd)) {
      return fail(res, 409, `${pd} is already approved for this person. Undo that approval first.`);
    }
  }
  softDelete('hr_shortage_plans', p.sync_id);
  res.json({ ok: true });
}));

// ── Advances and staff loans ───────────────────────────────────────────────
router.get('/advances', wrap((req, res) => {
  const rows = db.prepare(`
    SELECT a.*, s.name,
           (SELECT COALESCE(SUM(r.amount), 0) FROM hr_advance_repayments r WHERE r.advance_sync_id = a.sync_id AND r.deleted_at IS NULL) AS repaid
      FROM hr_advances a LEFT JOIN hr_staff s ON s.sync_id = a.staff_sync_id
     WHERE a.deleted_at IS NULL ORDER BY a.date DESC, a.id DESC`).all();
  res.json(rows.map((a) => ({ ...a, repaid: r2(a.repaid), remaining: r2(a.amount - a.repaid) })));
}));
router.post('/advances', wrap((req, res) => {
  const { staff_sync_id, date, kind, amount, instalments, start_period, reason, paid_from } = req.body || {};
  const person = staffBySync(staff_sync_id);
  if (!person) return fail(res, 400, 'Pick a person.');
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const amt = r2(amount);
  if (!(amt > 0)) return fail(res, 400, 'The amount must be more than 0.');
  const n = parseInt(instalments, 10) || 1;
  if (n < 1 || n > 60) return fail(res, 400, 'Pay it back over 1 to 60 months.');
  const start = start_period || d.slice(0, 7);
  if (!ym(start)) return fail(res, 400, 'Month must look like 2026-12.');
  if (isFinal(start) || paidLine(staff_sync_id, start)) return fail(res, 409, `${person.name}'s pay for ${start} is already approved. Start the repayments from a later month.`);
  const what = kind === 'Loan' ? 'Loan' : 'Advance';
  const row = db.transaction(() => {
    const pv = postVoucher(db, req, {
      paidTo: person.name, category: 'Staff advances', amount: amt, date: d, paidFrom: paid_from,
      description: `Staff ${what.toLowerCase()} — ${person.name}${reason ? ` (${String(reason).trim()})` : ''}: paid back from pay over ${n} month${n === 1 ? '' : 's'} from ${monthLabel(start)} · HR & Payroll`,
    });
    return insert('hr_advances', { ...stamp(req), staff_sync_id, date: d, kind: what, amount: amt, instalments: n, start_period: start, reason: reason ? String(reason).trim() : null, created_by: who(req),
      pv_sync_id: pv.pv_sync_id, pv_number: pv.pv_number, paid_from: pv.paid_from });
  })();
  res.status(201).json(row);
}));
router.delete('/advances/:sync', wrap((req, res) => {
  const a = db.prepare('SELECT * FROM hr_advances WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!a) return fail(res, 404, 'Not found.');
  const repaid = db.prepare('SELECT COUNT(*) AS n FROM hr_advance_repayments WHERE advance_sync_id = ? AND deleted_at IS NULL').get(a.sync_id).n;
  if (repaid) return fail(res, 409, 'Repayments have already been taken from pay; it cannot be deleted.');
  db.transaction(() => {
    cancelVoucher(db, req, a.pv_sync_id, `HR: ${String(a.kind || 'advance').toLowerCase()} removed`);
    softDelete('hr_advances', a.sync_id);
  })();
  res.json({ ok: true });
}));

// ── Leave ───────────────────────────────────────────────────────────────────
const LEAVE_KINDS = ['Annual', 'Sick', 'Unpaid', 'Other'];
router.get('/leave', wrap((req, res) => {
  const year = String(req.query.year || businessDate().slice(0, 4));
  res.json(db.prepare(`SELECT l.*, s.name FROM hr_leave l LEFT JOIN hr_staff s ON s.sync_id = l.staff_sync_id
    WHERE l.deleted_at IS NULL AND (substr(l.from_date, 1, 4) = ? OR substr(l.to_date, 1, 4) = ?) ORDER BY l.from_date DESC, l.id DESC`).all(year, year));
}));
router.post('/leave', wrap((req, res) => {
  const { staff_sync_id, kind, from_date, to_date, days, note } = req.body || {};
  if (!staffBySync(staff_sync_id)) return fail(res, 400, 'Pick a person.');
  if (!ymd(from_date) || !ymd(to_date)) return fail(res, 400, 'Dates look like 2026-12-31.');
  if (to_date < from_date) return fail(res, 400, 'The last day is before the first day.');
  const calendar = Math.round((Date.parse(to_date) - Date.parse(from_date)) / 86400000) + 1;
  const d = days === undefined || days === '' ? calendar : Number(days);
  if (!(d > 0) || d > calendar) return fail(res, 400, `Days off must be between 0.5 and ${calendar}.`);
  res.status(201).json(insert('hr_leave', { ...stamp(req), staff_sync_id, kind: LEAVE_KINDS.includes(kind) ? kind : 'Annual', from_date, to_date, days: d, note: note ? String(note).trim() : null, created_by: who(req) }));
}));
router.delete('/leave/:sync', wrap((req, res) => {
  if (!softDelete('hr_leave', req.params.sync)) return fail(res, 404, 'Not found.');
  res.json({ ok: true });
}));

// ── Statutory remittances (NAPSA / NHIMA / PAYE paid across) ─────────────────
// NAPSA  : employee 5% + employer-match 5% → total = employee × 2
// NHIMA  : employee 1% + employer-match 1% → total = employee × 2
// PAYE   : employee only → total = employee
const KINDS = ['NAPSA', 'NHIMA', 'PAYE'];
const EMPLOYER_MATCH = { NAPSA: 1, NHIMA: 1, PAYE: 0 };

function remittanceSummary(period) {
  // Only lines that have been approved (frozen) count — a draft can still change.
  const row = db.prepare(`SELECT COALESCE(SUM(napsa), 0) AS napsa, COALESCE(SUM(nhima), 0) AS nhima, COALESCE(SUM(paye), 0) AS paye,
    COUNT(*) AS lines FROM hr_payroll_lines WHERE period = ? AND deleted_at IS NULL AND approved_at IS NOT NULL`).get(period);
  const paid = db.prepare(`SELECT kind, employee_portion, employer_portion, total, paid_at, paid_from, pv_number, reference, sync_id
    FROM hr_remittances WHERE period = ? AND deleted_at IS NULL ORDER BY id`).all(period);
  const paidBy = new Map(paid.map((p) => [p.kind, p]));
  const employeeFor = { NAPSA: r2(row.napsa), NHIMA: r2(row.nhima), PAYE: r2(row.paye) };
  const kinds = KINDS.map((k) => {
    const employee = employeeFor[k];
    const employer = r2(employee * EMPLOYER_MATCH[k]);
    const total = r2(employee + employer);
    const already = paidBy.get(k) || null;
    return { kind: k, employee, employer, total, paid: already };
  });
  return { period, approved_lines: row.lines, kinds };
}

router.get('/remittances/:period', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  res.json(remittanceSummary(period));
}));

router.post('/remittances/:period/pay', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  const { kind, paid_from, date, reference } = req.body || {};
  if (!KINDS.includes(kind)) return fail(res, 400, 'Pick NAPSA, NHIMA or PAYE.');
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const already = db.prepare(`SELECT sync_id FROM hr_remittances WHERE period = ? AND kind = ? AND deleted_at IS NULL`).get(period, kind);
  if (already) return fail(res, 409, `${kind} for ${period} is already remitted. Undo it first.`);
  const sum = remittanceSummary(period);
  const row = sum.kinds.find((k) => k.kind === kind);
  if (!row || row.total <= 0.004) return fail(res, 400, `Nothing to remit for ${kind} in ${period}. Approve some pay first.`);
  const monthL = monthLabel(period);
  const out = db.transaction(() => {
    const pv = postVoucher(db, req, {
      paidTo: kind === 'PAYE' ? 'Zambia Revenue Authority' : kind,
      description: remittanceDescription(kind, monthL, row.employee, row.employer, reference),
      category: kind, amount: row.total, date: d, paidFrom: paid_from,
    });
    const saved = insert('hr_remittances', { ...stamp(req), period, kind,
      employee_portion: row.employee, employer_portion: row.employer, total: row.total,
      paid_at: d, paid_from: pv.paid_from, reference: reference ? String(reference).trim() : null,
      pv_sync_id: pv.pv_sync_id, pv_number: pv.pv_number, remitted_by: who(req) });
    return { ...saved, pv };
  })();
  res.status(201).json({ remitted: out, ...remittanceSummary(period) });
}));

router.post('/remittances/:sync/undo', wrap((req, res) => {
  if (req.user.role !== 'Administrator') return fail(res, 403, 'Only an Administrator can undo a remittance.');
  const r = db.prepare(`SELECT * FROM hr_remittances WHERE sync_id = ? AND deleted_at IS NULL`).get(req.params.sync);
  if (!r) return fail(res, 404, 'Not found.');
  db.transaction(() => {
    cancelVoucher(db, req, r.pv_sync_id, `HR: ${r.kind} remittance for ${r.period} undone`);
    softDelete('hr_remittances', r.sync_id);
  })();
  res.json(remittanceSummary(r.period));
}));

module.exports = router;
