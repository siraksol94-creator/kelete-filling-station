// HR & Payroll API (decision 2026-12-07). Every route needs the HR permission
// (Administrators have it; anyone else only if granted in Users → "HR &
// Payroll"). Salaries and deductions are never sent to anyone else.
// Rows refer to each other by sync_id (see migration 21). Payroll arithmetic
// is in services/hrPayroll.js.
//
// 2026-12-28 — at a branch this API prepares: attendance, the month's figures,
// sending them to HQ, asking for advances. Approving and paying is HQ's
// (routes/hqPayroll.js); those routes here answer HQ_ONLY on a branch's book.
// On HQ's own book everything works as before, for HQ's own staff.
const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { randomUUID, randomBytes } = require('crypto');
const db = require('../config/database');
const { auth, requirePagePerm, isActiveAdmin } = require('../middleware/auth');
const syncConfig = require('../config/syncConfig');
const { businessDate } = require('../config/businessTime');
const { payroll, approvedLines, latestSubmission, ABSENCE_KIND, monthBounds, ADDITION_KINDS, DEDUCTION_KINDS, r2 } = require('../services/hrPayroll');
const { shortageDebts, paymentsByKey, debtsFor, paymentsFor, fixedSince } = require('../services/hrDebts');
const { postReceipt, cancelReceipt, postVoucher, cancelVoucher, salaryDescription, remittanceDescription, method } = require('../services/hrCashBook');
const flow = require('../services/hrPayrollFlow');
const attendance = require('../services/hrAttendance');
const { LAW_PERCENT, isFixed, gratuityFor, paidUsing, paidMessage, lostByChange, pendingOutside } = require('../services/hrGratuity');
const { liveBalanceByMethod } = require('./cashBook');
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
// Head Office's own month goes straight to Accounts: sent and decided in one step.
const sentByHq = (s) => !!s && ['ToPay', 'Approved'].includes(s.status) && s.submitted_at === s.decided_at;
// Once a month is with HQ, or approved by HQ, nothing on it may move.
const withHq = (period) => {
  const s = latestSubmission(db, period);
  if (s && s.status === 'Submitted') return `${period} has been sent to HQ. Take it back first to change it.`;
  if (sentByHq(s)) return s.status === 'ToPay' ? `${period} has been sent to Accounts. Take it back first to change it.` : `${period} has been paid by Accounts and can no longer change.`;
  if (s && ['ToPay', 'Approved'].includes(s.status)) return `${period} has been approved by HQ and can no longer change.`;
  return null;
};
const lockedFor = (staffSync, period) => {
  const hq = withHq(period);
  if (hq) return hq;
  if (isFinal(period)) return `${period} is finalised. Reopen it first.`;
  const l = paidLine(staffSync, period);
  return l ? `${l.name}'s pay for ${period} is already approved and paid (${l.pv_number || 'no voucher'}). Undo the approval first.` : null;
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (p) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;
const staffBySync = (s) => db.prepare('SELECT * FROM hr_staff WHERE sync_id = ? AND deleted_at IS NULL').get(s);
const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (e) { fail(res, e.status || 500, e.message); } };

// Approving and paying is done at HQ, for every branch.
const hqOnly = (req, res, next) => (flow.isBranchBook(req)
  ? res.status(403).json({ error: 'HQ approves and pays. Send the payroll to HQ for approval.', code: 'HQ_ONLY' })
  : next());

// The money itself is for Accounts (HRPay), also for Head Office's own staff.
const accountsOnly = (req, res, next) => (flow.holds(req, ['HRPay']) ? next() : fail(res, 403, 'Only Accounts pays. Ask an Administrator for the right.'));
// Paying without sending it to Accounts first: Administrators only.
const direct = (req, res, next) => (isActiveAdmin(req) ? next() : fail(res, 403, 'Send the payroll to Accounts, who pay it.'));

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
  // A day marked Leave by hand in the register uses annual leave too, unless
  // leave recorded on the Leave page already covers it (never counted twice).
  const rows = db.prepare(`
    SELECT s.*, u.email AS login_email, u.role AS login_role,
           (SELECT COALESCE(SUM(l.days), 0) FROM hr_leave l WHERE l.staff_sync_id = s.sync_id AND l.deleted_at IS NULL
              AND l.kind = 'Annual' AND substr(l.from_date, 1, 4) = ?) AS annual_recorded,
           (SELECT COUNT(DISTINCT m.date) FROM hr_attendance m WHERE m.staff_sync_id = s.sync_id AND m.deleted_at IS NULL
              AND m.status = 'L' AND substr(m.date, 1, 4) = ?
              AND NOT EXISTS (SELECT 1 FROM hr_attendance n WHERE n.staff_sync_id = m.staff_sync_id AND n.date = m.date AND n.deleted_at IS NULL
                AND (n.updated_at > m.updated_at OR (n.updated_at = m.updated_at AND n.id > m.id)))
              AND NOT EXISTS (SELECT 1 FROM hr_leave l WHERE l.staff_sync_id = m.staff_sync_id AND l.deleted_at IS NULL
                AND m.date BETWEEN l.from_date AND l.to_date)) AS annual_register
      FROM hr_staff s LEFT JOIN users u ON u.sync_id = s.user_sync_id
     WHERE s.deleted_at IS NULL ORDER BY (s.status = 'Active') DESC, s.name`).all(year, year);
  res.json(rows.map((r) => {
    const annual_taken = r2(r.annual_recorded + r.annual_register);
    return { ...r, annual_taken, annual_left: r2((Number(r.annual_leave_days) || 0) - annual_taken) };
  }));
}));

const STAFF_FIELDS = ['employee_code', 'name', 'job_title', 'phone', 'nrc', 'napsa_no', 'nhima_no', 'tpin', 'bank_name', 'bank_account',
  'next_of_kin', 'next_of_kin_phone', 'start_date', 'end_date', 'status', 'basic_salary', 'annual_leave_days', 'notes',
  'napsa_exempt', 'nhima_exempt', 'paye_exempt', 'user_sync_id',
  'contract_type', 'contract_start', 'contract_end', 'gratuity_percent', 'gratuity_when', 'gratuity_basic_before', 'gratuity_before_to'];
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
    } else if (k === 'gratuity_percent') {
      v = v === '' || v == null ? LAW_PERCENT : Number(v);
      if (!Number.isFinite(v) || v <= 0 || v > 100) throw Object.assign(new Error('Gratuity must be more than 0% and not over 100%.'), { status: 400 });
    } else if (k === 'gratuity_basic_before') {
      v = Number(v || 0);
      if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error('Basic pay earned before must be 0 or more.'), { status: 400 });
    } else if (k === 'gratuity_before_to') {
      v = v ? String(v) : null;
      if (v && !ym(v)) throw Object.assign(new Error('Month must look like 2026-12.'), { status: 400 });
    } else if (k === 'contract_type') {
      v = v === 'Fixed' ? 'Fixed' : null;
    } else if (k === 'gratuity_when') {
      v = v === 'Yearly' ? 'Yearly' : 'End';
    } else if (['start_date', 'end_date', 'contract_start', 'contract_end'].includes(k)) {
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

// A fixed contract needs its dates, and the earlier pay must fall inside it.
function contractProblem(s) {
  if (s.contract_type !== 'Fixed') return null;
  if (!s.contract_start || !s.contract_end) return 'A fixed contract needs a start and an end date.';
  const real = (d) => { const t = Date.parse(`${d}T00:00:00Z`); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d && d >= '1990' && d < '2100'; };
  if (!real(s.contract_start) || !real(s.contract_end)) return 'Check the contract dates. One of them is not a real date.';
  if (s.contract_end <= s.contract_start) return 'The contract must end after it starts.';
  if (Number(s.contract_end.slice(0, 4)) - Number(s.contract_start.slice(0, 4)) > 15) return 'A fixed contract can be 15 years at most. Check the dates.';
  const before = Number(s.gratuity_basic_before) || 0;
  if ((before > 0) !== !!s.gratuity_before_to) return 'For pay earned before Kelete, enter both the amount and the last month it covers.';
  if (s.gratuity_before_to && (s.gratuity_before_to < s.contract_start.slice(0, 7) || s.gratuity_before_to > s.contract_end.slice(0, 7))) return 'The last month of the earlier pay must be inside this contract.';
  return null;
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
  const contract = contractProblem(clean);
  if (contract) return fail(res, 400, contract);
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
  if (Object.keys(patch).some((k) => /^(contract|gratuity)_/.test(k))) {
    const contract = contractProblem({ ...s, ...patch });
    if (contract) return fail(res, 400, contract);
    if (pendingOutside(db, { ...s, ...patch })) return fail(res, 409, `${s.name}'s gratuity on this contract is still being approved or paid. Change the contract after that.`);
    const lost = req.body.drop_gratuity ? 0 : lostByChange(db, s, { ...s, ...patch }, businessDate());
    if (lost > 0) return res.status(409).json({ code: 'GRATUITY_LOST', amount: lost, error: `${s.name} has built up K${lost.toFixed(2)} gratuity on the contract as it is now, and this change would drop it. Send that gratuity first, then change the contract.` });
  }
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
// book: 'branch' (HQ approves, Accounts pays) or 'hq' (straight to Accounts).
// business_name comes along because branch HR may not open Settings.
const businessName = () => { try { return db.prepare('SELECT business_name FROM business_settings ORDER BY id ASC LIMIT 1').get()?.business_name || null; } catch (_) { return null; } };
const answer = (req, period) => ({ book: flow.isBranchBook(req) ? 'branch' : 'hq', business_name: businessName(), ...payroll(db, period) });
router.get('/payroll/:period', wrap((req, res) => res.json(answer(req, req.params.period))));

// ── Sending a month to HQ (branch), or to Accounts (Head Office's own staff) ─
router.post('/payroll/:period/submit', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  if (period > businessDate().slice(0, 7)) return fail(res, 400, 'That month has not started yet.');
  if (isFinal(period)) return fail(res, 409, `${period} is already finalised.`);
  const locked = withHq(period);
  if (locked) return fail(res, 409, locked);
  const p = payroll(db, period);
  const lines = p.lines.filter((l) => !l.paid);
  if (!lines.length) return fail(res, 400, 'There is nobody to pay this month.');
  const noSalary = lines.filter((l) => !(l.gross > 0) && !(l.absence > 0));
  if (noSalary.length && !req.body?.allow_zero) {
    return fail(res, 409, `No salary is set for ${noSalary.map((l) => l.name).join(', ')}. Set it on the Staff tab, or send anyway.`);
  }
  // Time away without pay must be settled before HQ sees the figures. HR says
  // how much to take off each person, 0 for nothing: absences [{ staff_sync_id, amount }].
  const daysOff = (l) => (l.details?.attendance?.absent || 0) + (l.details?.attendance?.unpaid || 0);
  const open = lines.filter((l) => daysOff(l) > 0 && !(l.absence > 0));
  const decided = Array.isArray(req.body?.absences) ? new Map(req.body.absences.map((x) => [x.staff_sync_id, r2(x.amount)])) : new Map();
  const left = open.filter((l) => !decided.has(l.staff_sync_id));
  if (left.length) return res.status(409).json({ code: 'ABSENCE', error: `Decide what to take off for days away: ${left.map((l) => l.name).join(', ')}.` });
  const bad = open.find((l) => !(decided.get(l.staff_sync_id) >= 0) || decided.get(l.staff_sync_id) > l.basic);
  if (bad) return fail(res, 400, `${bad.name}: between K0 and the basic salary (K${bad.basic.toFixed(2)}).`);
  db.transaction(() => {
    for (const l of open) {
      const amount = decided.get(l.staff_sync_id), n = daysOff(l);
      if (amount > 0) insert('hr_adjustments', { ...stamp(req), staff_sync_id: l.staff_sync_id, period, kind: ABSENCE_KIND, amount, note: `${n} ${n === 1 ? 'day' : 'days'} away without pay`, created_by: who(req) });
    }
    const p = payroll(db, period);
    const at = new Date().toISOString();
    const sent = flow.isBranchBook(req) ? { status: 'Submitted' } : { status: 'ToPay', decided_by: who(req), decided_at: at };
    flow.insertInto(db, 'hr_payroll_submissions', { ...stamp(req), period, ...sent, submitted_by: who(req), submitted_at: at,
    note: req.body?.note ? String(req.body.note).trim() : null, snapshot_json: JSON.stringify({ lines: p.lines, unassigned: p.unassigned }),
    people: p.totals.people, total_gross: p.totals.gross, total_net: p.totals.net });
  })();
  res.status(201).json(answer(req, period));
}));
router.post('/payroll/:period/withdraw', wrap((req, res) => {
  const period = req.params.period;
  const s = latestSubmission(db, period);
  if (!flow.isBranchBook(req) && s && s.status === 'ToPay') {
    if ([...approvedLines(db, period).values()].some((l) => l.approved_at === s.decided_at)) return fail(res, 409, 'Accounts has started paying it. Ask an Administrator to undo that first.');
  } else if (!s || s.status !== 'Submitted') return fail(res, 409, s && ['ToPay', 'Approved'].includes(s.status) ? 'HQ has already approved it.' : 'This month is not with HQ.');
  flow.patch(db, 'hr_payroll_submissions', s.sync_id, { status: 'Withdrawn', decided_by: who(req), decided_at: new Date().toISOString() });
  res.json(answer(req, period));
}));

// ── Attendance ──────────────────────────────────────────────────────────────
router.get('/attendance/:period', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  ensureStaffForUsers(req);
  res.json({ ...attendance.monthAttendance(db, period, attendance.staffForMonth(db, period)), locked: withHq(period) || (isFinal(period) ? `${period} is finalised.` : null) });
}));
// Body: { date, marks: [{ staff_sync_id, status, note }] }. An empty status
// clears the hand mark, so the day shows what the system found again.
router.post('/attendance', wrap((req, res) => {
  const { date, marks } = req.body || {};
  if (!ymd(date)) return fail(res, 400, 'Dates look like 2026-12-31.');
  if (date > businessDate()) return fail(res, 400, 'That day has not come yet.');
  if (!Array.isArray(marks) || !marks.length) return fail(res, 400, 'Nobody to mark.');
  const period = date.slice(0, 7);
  const locked = withHq(period) || (isFinal(period) ? `${period} is finalised. Reopen it first.` : null);
  if (locked) return fail(res, 409, locked);
  for (const m of marks) {
    const s = staffBySync(m.staff_sync_id);
    if (!s) return fail(res, 400, 'Pick a person.');
    if (m.status && !attendance.STATUSES.includes(m.status)) return fail(res, 400, 'Pick Present, Half day, Absent, Leave, Sick or Off day.');
    if ((s.start_date && date < s.start_date) || (s.end_date && date > s.end_date)) return fail(res, 400, `${s.name} was not employed on ${date}.`);
    const paid = paidLine(m.staff_sync_id, period);
    if (paid) return fail(res, 409, lockedFor(m.staff_sync_id, period));
  }
  db.transaction(() => {
    for (const m of marks) {
      const old = db.prepare(`SELECT sync_id FROM hr_attendance WHERE staff_sync_id = ? AND date = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC`).all(m.staff_sync_id, date);
      const values = { status: m.status, note: m.note ? String(m.note).trim() : null, marked_by: who(req) };
      if (m.status && old.length) flow.patch(db, 'hr_attendance', old[0].sync_id, values);
      else if (m.status) insert('hr_attendance', { ...stamp(req), staff_sync_id: m.staff_sync_id, date, ...values });
      for (const o of (m.status ? old.slice(1) : old)) softDelete('hr_attendance', o.sync_id);
    }
  })();
  res.json({ ...attendance.monthAttendance(db, period, attendance.staffForMonth(db, period)), locked: null });
}));

router.post('/payroll/:period/finalise', hqOnly, direct, wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  if (withHq(period)) return fail(res, 409, withHq(period));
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
        basic: l.basic, additions: l.additions, absence: l.absence || 0, gross: l.gross,
        napsa: l.napsa || 0, nhima: l.nhima || 0, paye: l.paye || 0,
        shortages: l.shortages, advance: l.advance, other_deductions: l.other_deductions, net: l.net,
        details_json: JSON.stringify(l.details) });
      for (const a of l.details.advances) {
        if (a.instalment > 0) insert('hr_advance_repayments', { ...stamp(req), advance_sync_id: a.advance_sync_id, staff_sync_id: l.staff_sync_id, period, amount: a.instalment });
      }
    }
    return run;
  })();
  res.status(201).json({ run: out, ...answer(req, period) });
}));

// The message if paying `amount` from HQ's drawer would leave it below zero.
function overdraw(req, paidFrom, amount) {
  if (!(amount > 0.004)) return null;
  const m = method(paidFrom);
  const bal = liveBalanceByMethod(syncConfig.getTenantId(req), { isHq: true, slug: 'hq' });
  const have = r2(bal[m === 'Bank' ? 'bank' : m === 'Mobile money' ? 'momo' : 'cash'] || 0);
  if (have >= amount - 0.004) return null;
  const fmt = (n) => `K${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `${m} has ${fmt(have)} but this payment needs ${fmt(amount)}. Top it up first, or re-send with force_overdraw: true to pay anyway.`;
}

// ── Approve and pay (migration 23) ──────────────────────────────────────────
// The old single step, kept for Administrators. The screens send the month to
// Accounts instead (submit above, then routes/hqPayroll.js pay).
// Body: { staff_sync_ids: [...] } or { all: true }, plus paid_from (Cash /
// Bank / Mobile money) and date (default today). Each approved person's
// figures are frozen, their advance repayments are recorded, and their net
// pay leaves the Cash Book as a payment voucher (category Salaries) whose
// description shows how the net was reached. Net pay of K0 or less is
// approved with no voucher.
router.post('/payroll/:period/approve', hqOnly, direct, wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  if (withHq(period)) return fail(res, 409, withHq(period));
  if (isFinal(period)) return fail(res, 409, `${period} was finalised the old way; nothing to approve.`);
  const { staff_sync_ids, all, paid_from, date, force_overdraw } = req.body || {};
  const d = date || businessDate();
  if (!ymd(d)) return fail(res, 400, 'Dates look like 2026-12-31.');
  const ids = Array.isArray(staff_sync_ids) ? staff_sync_ids : [];
  const p = payroll(db, period);
  const targets = p.lines.filter((l) => !l.paid && (all || ids.includes(l.staff_sync_id)));
  if (!targets.length) return fail(res, 400, all ? 'Everyone is already approved.' : 'That person is already approved.');
  // Drawer guard: refuse to overdraw Cash / Bank / Mobile money. Caller may
  // pass force_overdraw: true after confirming the warning. The balance is
  // HQ's own Cash Book balance (deposits from the branches counted in).
  if (!force_overdraw) {
    const short = overdraw(req, paid_from, targets.reduce((t, l) => t + Math.max(0, Number(l.net) || 0), 0));
    if (short) return fail(res, 409, short);
  }
  const by = who(req);
  const at = new Date().toISOString();
  const done = db.transaction(() => targets.map((l) => {
    const pv = l.net > 0.004
      ? postVoucher(db, req, { paidTo: l.name, description: salaryDescription(l, monthLabel(period)), category: 'Salaries', amount: l.net, date: d, paidFrom: paid_from })
      : null;
    flow.freezeLine(db, () => stamp(req), period, l, pv, { paidFrom: pv ? pv.paid_from : method(paid_from), book: 'hq', date: d, by, at });
    return { name: l.name, net: l.net, pv_number: pv ? pv.pv_number : null };
  }))();
  res.status(201).json({ approved: done, ...answer(req, period) });
}));

// Undo one person's approval (Administrators only): the voucher is cancelled
// in the Cash Book, the frozen figures and the advance repayments go, and the
// person is a draft again.
router.post('/payroll/:period/undo/:staff', hqOnly, wrap((req, res) => {
  if (req.user.role !== 'Administrator') return fail(res, 403, 'Only an Administrator can undo an approved payment.');
  const period = req.params.period;
  const l = paidLine(req.params.staff, period);
  if (!l) return fail(res, 404, 'That pay is not approved.');
  if (withHq(period)) return fail(res, 409, 'Accounts paid this month together. Undo it where it was paid.');
  const used = paidUsing(db, period, l.staff_sync_id);
  if (used) return fail(res, 409, paidMessage(used));
  db.transaction(() => {
    cancelVoucher(db, req, l.pv_sync_id, `HR: approval of ${l.name}'s pay for ${period} undone`);
    softDelete('hr_payroll_lines', l.sync_id);
    db.prepare(`UPDATE hr_advance_repayments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE staff_sync_id = ? AND period = ? AND deleted_at IS NULL`).run(l.staff_sync_id, period);
  })();
  res.json(answer(req, period));
}));

// Undo a finalised month (Administrators only): the frozen lines and the
// advance repayments it recorded are removed; the month becomes a draft again.
router.post('/payroll/:period/reopen', hqOnly, wrap((req, res) => {
  if (req.user.role !== 'Administrator') return fail(res, 403, 'Only an Administrator can reopen a finalised month.');
  const period = req.params.period;
  const run = db.prepare('SELECT * FROM hr_payroll_runs WHERE period = ? AND deleted_at IS NULL').get(period);
  if (!run) return fail(res, 404, `${period} is not finalised.`);
  const used = paidUsing(db, period);
  if (used) return fail(res, 409, paidMessage(used));
  db.transaction(() => {
    db.prepare(`UPDATE hr_payroll_lines SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE run_sync_id = ? AND deleted_at IS NULL`).run(run.sync_id);
    db.prepare(`UPDATE hr_advance_repayments SET deleted_at = datetime('now'), updated_at = datetime('now'), synced = 0 WHERE period = ? AND deleted_at IS NULL`).run(period);
    softDelete('hr_payroll_runs', run.sync_id);
  })();
  res.json(answer(req, period));
}));

// ── A month's additions and other deductions ───────────────────────────────
router.post('/adjustments', wrap((req, res) => {
  const { staff_sync_id, period, kind, amount, note } = req.body || {};
  if (!staffBySync(staff_sync_id)) return fail(res, 400, 'Pick a person.');
  if (!ym(period)) return fail(res, 400, 'Month must look like 2026-12.');
  if (![...ADDITION_KINDS, ...DEDUCTION_KINDS, ABSENCE_KIND].includes(kind)) return fail(res, 400, 'Pick Allowance, Overtime, Bonus, Deduction or Absence.');
  const amt = r2(amount);
  if (!(amt > 0)) return fail(res, 400, 'The amount must be more than 0.');
  const lockA = lockedFor(staff_sync_id, period);
  if (lockA) return fail(res, 409, lockA);
  if (kind === ABSENCE_KIND) {
    if (db.prepare(`SELECT 1 FROM hr_adjustments WHERE staff_sync_id = ? AND period = ? AND kind = ? AND deleted_at IS NULL`).get(staff_sync_id, period, kind)) {
      return fail(res, 409, 'An absence deduction is already approved for this month. Remove it first to change it.');
    }
    const basic = r2(staffBySync(staff_sync_id).basic_salary);
    if (amt > basic) return fail(res, 400, `The absence deduction cannot be more than the basic salary (K${basic.toFixed(2)}).`);
  }
  res.status(201).json(insert('hr_adjustments', { ...stamp(req), staff_sync_id, period, kind, amount: amt, note: note ? String(note).trim() : null, created_by: who(req) }));
}));
router.delete('/adjustments/:sync', wrap((req, res) => {
  const a = db.prepare('SELECT * FROM hr_adjustments WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!a) return fail(res, 404, 'Not found.');
  const lockD = lockedFor(a.staff_sync_id, a.period);
  if (lockD) return fail(res, 409, lockD);
  if (paidInCash(`adjustment:${a.sync_id}`)) return fail(res, 409, PAID_IN_CASH);
  softDelete('hr_adjustments', a.sync_id);
  res.json({ ok: true });
}));

// ── Paying a debt back in cash ──────────────────────────────────────────────
// Someone brings money for a shortage (also one spread over months), an
// advance or another deduction. It goes into the Cash Book as a Cash Receipt
// and pay stops taking what was paid. Part payments are fine: the oldest debt
// is cleared first, and a plan or an advance gets shorter.
const paidInCash = (key) => !!db.prepare('SELECT 1 FROM hr_debt_payments WHERE source_key = ? AND deleted_at IS NULL').get(key);
const PAID_IN_CASH = 'Part of it has been paid back in cash. Cancel that payment first.';
const owed = (staffSync, period) => {
  const debts = debtsFor(db, staffSync, period);
  return { debts, total: r2(debts.reduce((t, d) => t + d.left, 0)), payments: paymentsFor(db, staffSync) };
};
router.get('/debts/:staff', wrap((req, res) => {
  const period = req.query.period || businessDate().slice(0, 7);
  monthBounds(period);
  if (!staffBySync(req.params.staff)) return fail(res, 404, 'Not found.');
  res.json(owed(req.params.staff, period));
}));
// Shortages as debts, for the Advances & loans tab.
router.get('/shortages', wrap((req, res) => {
  const period = req.query.period || businessDate().slice(0, 7);
  monthBounds(period);
  res.json(shortageDebts(db, period));
}));
// Body: { staff_sync_id, period, key (one debt; empty = all), amount, paid_into, note }
router.post('/debt-payments', wrap((req, res) => {
  const { staff_sync_id, key, amount, paid_into, note } = req.body || {};
  const person = staffBySync(staff_sync_id);
  if (!person) return fail(res, 400, 'Pick a person.');
  const period = req.body.period || businessDate().slice(0, 7);
  monthBounds(period);
  const debts = debtsFor(db, staff_sync_id, period).filter((d) => !key || d.key === key);
  const total = r2(debts.reduce((t, d) => t + d.left, 0));
  if (!debts.length) return fail(res, 409, `${person.name} has nothing left to pay here.`);
  const amt = r2(amount);
  if (!(amt > 0) || amt > total + 0.004) return fail(res, 400, `Pay between K0.01 and K${total.toFixed(2)}.`);
  const parts = [];
  let rest = amt;
  for (const d of debts) {
    const take = r2(Math.min(rest, d.left));
    if (take > 0) parts.push({ ...d, take });
    rest = r2(rest - take);
  }
  const date = businessDate();
  const text = note ? String(note).trim() : '';
  db.transaction(() => {
    const cr = postReceipt(db, req, { from: `Staff repayment / ${person.name}`, amount: amt, date, paidInto: paid_into,
      description: `${person.name} paid back: ${parts.map((p) => `${p.label} K${p.take.toFixed(2)}`).join(', ')}${text ? ` · ${text}` : ''} · HR & Payroll` });
    for (const p of parts) insert('hr_debt_payments', { ...stamp(req), staff_sync_id, source_key: p.key, plan_sync_id: p.plan_sync_id || null, label: p.label, amount: p.take, date, note: text || null, received_by: who(req), ...cr });
  })();
  res.status(201).json(owed(staff_sync_id, period));
}));
// A mistake: the receipt leaves the Cash Book and the debt is back.
router.delete('/debt-payments/:receipt', wrap((req, res) => {
  if (!isActiveAdmin(req)) return fail(res, 403, 'Only an Administrator can cancel money received.');
  const rows = db.prepare('SELECT * FROM hr_debt_payments WHERE cr_sync_id = ? AND deleted_at IS NULL').all(req.params.receipt);
  if (!rows.length) return fail(res, 404, 'Not found.');
  const since = fixedSince(db, rows[0].staff_sync_id, rows[0].created_at);
  if (since) return fail(res, 409, `Pay for ${since} was sent or approved after this payment and counts on it. Take that back first.`);
  db.transaction(() => {
    cancelReceipt(db, req.params.receipt);
    for (const r of rows) softDelete('hr_debt_payments', r.sync_id);
  })();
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
  const amt = r2(amount === undefined || amount === '' ? r2(sh.amount - (sh.paid || 0)) : amount);
  const most = r2(sh.amount - sh.waived - (sh.paid || 0));
  if (!(amt > 0) || amt > most + 0.004) return fail(res, 400, `Waive between K0.01 and K${most.toFixed(2)}.`);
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
  const cash = paymentsByKey(db);
  res.json(rows.map((a) => {
    const payments = cash.get(`advance:${a.sync_id}`) || [];
    const paid_cash = r2(payments.reduce((t, p) => t + p.amount, 0));
    return { ...a, payments, paid_cash, repaid: r2(a.repaid + paid_cash), remaining: r2(a.amount - a.repaid - paid_cash) };
  }));
}));
router.post('/advances', wrap((req, res) => {
  const { staff_sync_id, date, kind, amount, instalments, start_period, reason } = req.body || {};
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
  // A branch asks and HQ approves; at Head Office it goes straight to Accounts.
  // Accounts pays (routes/hqPayroll.js). No money moves yet.
  const branch = flow.isBranchBook(req);
  if (!String(reason || '').trim()) return fail(res, 400, `Say what the advance is for, so ${branch ? 'HQ can decide' : 'Accounts knows'}.`);
  const lockV = withHq(start);
  if (lockV) return fail(res, 409, `${lockV} Start the repayments from a later month.`);
  res.status(201).json(insert('hr_advances', { ...stamp(req), staff_sync_id, date: d, kind: what, amount: amt, instalments: n, start_period: start,
    reason: String(reason).trim(), created_by: who(req),
    ...(branch ? { status: 'Requested' } : { status: 'ToPay', decided_by: who(req), decided_at: new Date().toISOString() }) }));
}));
router.delete('/advances/:sync', wrap((req, res) => {
  const a = db.prepare('SELECT * FROM hr_advances WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!a) return fail(res, 404, 'Not found.');
  const repaid = db.prepare('SELECT COUNT(*) AS n FROM hr_advance_repayments WHERE advance_sync_id = ? AND deleted_at IS NULL').get(a.sync_id).n;
  if (repaid) return fail(res, 409, 'Repayments have already been taken from pay; it cannot be deleted.');
  if (paidInCash(`advance:${a.sync_id}`)) return fail(res, 409, PAID_IN_CASH);
  if (flow.isBranchBook(req) && ['ToPay', 'Approved'].includes(a.status)) return fail(res, 403, 'HQ approved this. Only HQ can undo it.');
  if (a.pv_sync_id && !isActiveAdmin(req)) return fail(res, 403, 'This has been paid. Only an Administrator can undo it.');
  db.transaction(() => {
    cancelVoucher(db, req, a.pv_sync_id, `HR: ${String(a.kind || 'advance').toLowerCase()} removed`);
    softDelete('hr_advances', a.sync_id);
  })();
  res.json({ ok: true });
}));

// ── Gratuity (services/hrGratuity.js) ──────────────────────────────────────
// Staff on fixed contracts only. HR asks for a part of the contract that has
// ended; HQ approves a branch's; Accounts enters the tax and pays.
router.get('/gratuity', wrap((req, res) => {
  const today = businessDate();
  const people = db.prepare('SELECT * FROM hr_staff WHERE deleted_at IS NULL ORDER BY name').all().filter(isFixed)
    .map((s) => ({ staff_sync_id: s.sync_id, name: s.name, job_title: s.job_title, status: s.status, contract_start: s.contract_start, contract_end: s.contract_end,
      percent: s.gratuity_percent, when: s.gratuity_when === 'Yearly' ? 'Yearly' : 'End', parts: gratuityFor(db, s, today) }));
  const requests = db.prepare(`SELECT g.*, s.name, s.job_title FROM hr_gratuities g LEFT JOIN hr_staff s ON s.sync_id = g.staff_sync_id
    WHERE g.deleted_at IS NULL ORDER BY g.date DESC, g.id DESC`).all();
  res.json({ today, people, requests });
}));
// Body: { staff_sync_id, from (start of the part), amount (as shown), accept_missing, note }
router.post('/gratuity', wrap((req, res) => {
  const { staff_sync_id, from, amount, accept_missing, note } = req.body || {};
  const person = staffBySync(staff_sync_id);
  if (!person) return fail(res, 400, 'Pick a person.');
  if (!isFixed(person)) return fail(res, 400, `${person.name} is not on a fixed contract.`);
  const part = gratuityFor(db, person, businessDate()).find((p) => p.from === from);
  if (!part) return fail(res, 409, 'This gratuity has already been asked for, or the contract has changed. Look at the list again.');
  if (part.state !== 'due') return fail(res, 409, `It is due on ${part.to}, not before.`);
  if (part.missing.length && !accept_missing) return fail(res, 409, `No paid payroll for ${part.missing.map(monthLabel).join(', ')}. Pay those months first, or enter the earlier pay on ${person.name}'s staff record.`);
  if (!(part.amount > 0)) return fail(res, 400, 'There is no basic pay to work it out from.');
  if (r2(amount) !== part.amount) return fail(res, 409, 'The amount has changed since you opened this. Look at it first.');
  const branch = flow.isBranchBook(req);
  res.status(201).json(insert('hr_gratuities', { ...stamp(req), staff_sync_id, date: businessDate(), from_date: part.from, to_date: part.to,
    from_period: part.from_period, to_period: part.to_period, basic: part.basic, percent: part.percent, amount: part.amount,
    details_json: JSON.stringify({ lines: part.lines, before: part.before, missing: part.missing }), note: note ? String(note).trim() : null, created_by: who(req),
    ...(branch ? { status: 'Requested' } : { status: 'ToPay', decided_by: who(req), decided_at: new Date().toISOString() }) }));
}));
router.delete('/gratuity/:sync', wrap((req, res) => {
  const g = db.prepare('SELECT * FROM hr_gratuities WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!g) return fail(res, 404, 'Not found.');
  if (g.status === 'Paid') return fail(res, 409, 'This has been paid. An Administrator at HQ can undo it.');
  if (flow.isBranchBook(req) && g.status === 'ToPay') return fail(res, 403, 'HQ approved this. Only HQ can undo it.');
  softDelete('hr_gratuities', g.sync_id);
  res.json({ ok: true });
}));

// ── Leave ───────────────────────────────────────────────────────────────────
// Leave shows on the month's attendance, so it is fixed once that month is with HQ.
function leaveLocked(from, to) {
  for (let p = from.slice(0, 7); p <= to.slice(0, 7);) {
    const l = withHq(p);
    if (l) return l;
    const [y, m] = p.split('-').map(Number);
    p = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  }
  return null;
}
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
  // Nobody can be on leave twice on the same day, whatever the kind.
  const clash = db.prepare(`SELECT * FROM hr_leave WHERE staff_sync_id = ? AND deleted_at IS NULL
    AND from_date <= ? AND to_date >= ? ORDER BY from_date, id`).get(staff_sync_id, to_date, from_date);
  if (clash) {
    const when = clash.from_date === clash.to_date ? `on ${clash.from_date}` : `from ${clash.from_date} to ${clash.to_date}`;
    return fail(res, 409, `${staffBySync(staff_sync_id).name} already has ${clash.kind} leave ${when}. Pick other dates, or remove that leave first.`);
  }
  const lockL = leaveLocked(from_date, to_date);
  if (lockL) return fail(res, 409, lockL);
  res.status(201).json(insert('hr_leave', { ...stamp(req), staff_sync_id, kind: LEAVE_KINDS.includes(kind) ? kind : 'Annual', from_date, to_date, days: d, note: note ? String(note).trim() : null, created_by: who(req) }));
}));
router.delete('/leave/:sync', wrap((req, res) => {
  const l = db.prepare('SELECT * FROM hr_leave WHERE sync_id = ? AND deleted_at IS NULL').get(req.params.sync);
  if (!l) return fail(res, 404, 'Not found.');
  const lockL = leaveLocked(l.from_date, l.to_date);
  if (lockL) return fail(res, 409, lockL);
  softDelete('hr_leave', l.sync_id);
  res.json({ ok: true });
}));

// ── Statutory remittances (NAPSA / NHIMA / PAYE paid across) ─────────────────
// The amounts are worked out in services/hrPayrollFlow.js.
const { KINDS } = flow;
const remittanceSummary = (period) => flow.remittanceSummary(db, period);

router.get('/remittances/:period', wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  res.json(remittanceSummary(period));
}));

router.post('/remittances/:period/pay', hqOnly, accountsOnly, wrap((req, res) => {
  const period = req.params.period;
  monthBounds(period);
  if (latestSubmission(db, period)?.status === 'ToPay') return fail(res, 409, 'Pay everybody on this payroll first.');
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

router.post('/remittances/:sync/undo', hqOnly, wrap((req, res) => {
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

module.exports.overdraw = overdraw;
