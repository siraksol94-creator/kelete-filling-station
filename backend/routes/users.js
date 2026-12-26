const router = require('express').Router();
const { isLogin, isPhone, normalisePhone } = require('../services/contactRules');
const db = require('../config/database');
const { auth, adminOnly, readOnlyGuard } = require('../middleware/auth');
const bcrypt = require('bcrypt');
const syncConfig = require('../config/syncConfig');
const { randomUUID } = require('crypto');
const vsdc = require('../services/vsdcClient');

const parsePerms = (u) => {
  let bp = null;
  try { bp = u.branch_permissions ? JSON.parse(u.branch_permissions) : null; } catch (_) { bp = null; }
  return { ...u, permissions: JSON.parse(u.permissions || '[]'), branch_permissions: bp };
};

// v1.13.128 — Fire-and-forget ZRA branch-user registration. Called after
// POST/PUT /users so a new cashier is registered with VSDC before their
// first sale. Never blocks the response — ZRA outages must not stop the
// operator from creating a user. Errors are captured on
// users.zra_last_error by the wrapper.
function fireZraUserSync(tenantId, userId, actor, isUpdate) {
  setImmediate(() => {
    try {
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      if (!row) return;
      vsdc.saveBranchUser(tenantId, row, { isUpdate, actor })
        .catch(e => console.warn('[zra saveBranchUser] threw:', e.message));
    } catch (e) {
      console.warn('[zra saveBranchUser] pre-fetch failed:', e.message);
    }
  });
}

router.get('/', auth, readOnlyGuard, (req, res) => {
  try {
    const rows = db.prepare(
      'SELECT id, first_name, last_name, email, role, permissions, branch_permissions, status, phone, is_route_seller, last_login, created_at FROM users WHERE deleted_at IS NULL AND tenant_id = ? ORDER BY created_at DESC'
    ).all(req.user.tenantId);
    res.json(rows.map(parsePerms));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/stats', auth, readOnlyGuard, (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const total = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE deleted_at IS NULL AND tenant_id = ?').get(tenantId);
    const active = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE deleted_at IS NULL AND tenant_id = ? AND status = 'Active'").get(tenantId);
    const inactive = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE deleted_at IS NULL AND tenant_id = ? AND status = 'Inactive'").get(tenantId);
    const admins = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE deleted_at IS NULL AND tenant_id = ? AND role = 'Administrator'").get(tenantId);
    res.json({
      totalUsers: total.cnt,
      active: active.cnt,
      inactive: inactive.cnt,
      administrators: admins.cnt
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


// 2026-12-09 — the sign-in name is a username or an email address; a phone,
// when given, is 10 digits; one sign-in name per person. Returns an error
// message, or null. `id` is the user being edited (left out when adding).
function checkContact({ email, phone, password }, id = null, existing = null) {
  if (email !== undefined) {
    const login = String(email || '').trim();
    if (!login) return 'Enter a username or email address.';
    const changedLogin = !existing || String(existing.email || '') !== login;
    if (changedLogin && !isLogin(login)) {
      return login.includes('@') ? 'That email address does not look right.'
        : 'A username is 3 to 40 letters or digits (dot, dash and underscore allowed), with no spaces.';
    }
    const clash = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND deleted_at IS NULL AND id != ?').get(login, id || -1);
    if (clash) return `"${login}" is already used by another user.`;
  }
  if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
    const changedPhone = !existing || String(existing.phone || '') !== String(phone);
    if (changedPhone && !isPhone(phone)) return 'The phone number must be 10 digits, e.g. 0977123456.';
  }
  if (password !== undefined && password !== null && password !== '' && String(password).length < 6) return 'A password needs at least 6 characters.';
  return null;
}

router.post('/', auth, adminOnly, async (req, res) => {
  try {
    const { firstName, lastName, email, password, role, permissions, isRouteSeller, branchPermissions } = req.body;
    if (!password) return res.status(400).json({ error: 'A new user needs a password.' });
    const bad = checkContact({ email, phone: req.body.phone, password });
    if (bad) return res.status(400).json({ error: bad });
    const phone = req.body.phone ? normalisePhone(req.body.phone) : null;
    const hashedPassword = await bcrypt.hash(password, 10);
    const tenantId = syncConfig.getTenantId(req);
    const { branchId, deviceId } = syncConfig.getConfig();
    // branch_permissions is a free-form JSON object keyed by branch slug (plus
    // optional __all__ baseline); store as stringified JSON or NULL.
    const bpJson = (branchPermissions && typeof branchPermissions === 'object')
      ? JSON.stringify(branchPermissions) : null;
    const info = db.prepare(
      `INSERT INTO users (first_name, last_name, email, password, phone, role, permissions, branch_permissions, is_route_seller, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))`
    ).run(firstName, lastName, email, hashedPassword, phone, role, JSON.stringify(permissions || []),
          bpJson, isRouteSeller ? 1 : 0, randomUUID(), tenantId, branchId, deviceId);
    const row = db.prepare(
      'SELECT id, first_name, last_name, email, role, permissions, branch_permissions, status FROM users WHERE id = ?'
    ).get(info.lastInsertRowid);
    fireZraUserSync(tenantId, info.lastInsertRowid, req.user?.email || 'system', false);
    res.status(201).json(parsePerms(row));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// S2 — would the system be left with no active Administrator if `targetId`
// stopped being one? Counts OTHER active, non-deleted Administrators.
function isLastActiveAdmin(targetId) {
  const target = db.prepare("SELECT role, status FROM users WHERE id = ? AND deleted_at IS NULL").get(targetId);
  if (!target || target.role !== 'Administrator' || (target.status && target.status !== 'Active')) return false;
  const others = db.prepare(
    "SELECT COUNT(*) AS c FROM users WHERE id != ? AND deleted_at IS NULL AND role = 'Administrator' AND COALESCE(status, 'Active') = 'Active'"
  ).get(targetId).c;
  return others === 0;
}

// S2 — was `auth` only: ANY logged-in user (a cashier, an attendant) could
// change any user's role, permissions, status or password, including their
// own. Now Administrator-only, matching the frontend, where the Users page is
// already `adminOnly` (App.js). Users change their OWN password through
// POST /auth/change-password, which is untouched.
router.put('/:id', auth, adminOnly, async (req, res) => {
  try {
    const { firstName, lastName, email, role, permissions, status, password, isRouteSeller, branchPermissions } = req.body;
    const before = db.prepare('SELECT email, phone FROM users WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!before) return res.status(404).json({ error: 'User not found' });
    const bad = checkContact({ email, phone: req.body.phone, password }, Number(req.params.id), before);
    if (bad) return res.status(400).json({ error: bad });
    const phone = req.body.phone && String(req.body.phone) !== String(before.phone || '') ? normalisePhone(req.body.phone) : req.body.phone;
    // S2 — refuse to demote or deactivate the last active Administrator,
    // which would lock everyone out of user management.
    const losingAdmin = (role !== undefined && role !== 'Administrator')
                     || (status !== undefined && status !== 'Active');
    if (losingAdmin && isLastActiveAdmin(req.params.id)) {
      return res.status(409).json({ error: 'This is the last active Administrator. Make another user an active Administrator first.' });
    }
    // 2026-09-12 — permissions are written ONLY when the request carries them.
    // The Edit User form sends details alone (name, username, phone, role,
    // status, password) while the Permissions button sends the list; this
    // route used to store `permissions || []` on every save, so editing a
    // user's details silently wiped their permissions to nothing.
    const sets = ['first_name=?', 'last_name=?', 'email=?', 'phone=?', 'role=?', 'status=?'];
    const vals = [firstName, lastName, email, phone, role, status];
    if (permissions !== undefined) {
      sets.push('permissions=?');
      vals.push(JSON.stringify(Array.isArray(permissions) ? permissions : []));
    }
    if (password) {
      sets.push('password=?');
      vals.push(await bcrypt.hash(password, 10));
    }
    // 2026-09-15 — like permissions, only when sent (the Permissions save
    // does not carry it and must not clear it).
    if (isRouteSeller !== undefined) {
      sets.push('is_route_seller=?');
      vals.push(isRouteSeller ? 1 : 0);
    }
    // 2026-12-26 — branch_permissions: write only when the Permissions modal
    // sends it (so editing basic details doesn't wipe per-branch rules).
    // null explicitly clears it; a non-object is ignored.
    if (branchPermissions !== undefined) {
      sets.push('branch_permissions=?');
      vals.push(branchPermissions && typeof branchPermissions === 'object'
        ? JSON.stringify(branchPermissions) : null);
    }
    db.prepare(
      `UPDATE users SET ${sets.join(', ')}, updated_at=datetime('now'), synced=0 WHERE id=?`
    ).run(...vals, req.params.id);
    const row = db.prepare(
      'SELECT id, first_name, last_name, email, role, permissions, branch_permissions, status, phone, is_route_seller FROM users WHERE id = ?'
    ).get(req.params.id);
    fireZraUserSync(req.user.tenantId, req.params.id, req.user?.email || 'system', true);
    res.json(parsePerms(row));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', auth, adminOnly, (req, res) => {
  try {
    if (isLastActiveAdmin(req.params.id)) {
      return res.status(409).json({ error: 'This is the last active Administrator and cannot be deleted.' });
    }
    db.prepare("UPDATE users SET deleted_at=datetime('now'), updated_at=datetime('now'), synced=0 WHERE id=?").run(req.params.id);
    res.json({ message: 'User deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
