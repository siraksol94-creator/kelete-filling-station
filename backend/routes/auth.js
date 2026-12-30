const router = require('express').Router();
const db = require('../config/database');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const syncConfig = require('../config/syncConfig');
const { randomUUID } = require('crypto');
const { masterDb } = require('../config/masterDb');
const { auth, adminOnly } = require('../middleware/auth');
const { getJwtSecret } = require('../config/secrets');
const throttle = require('../middleware/loginThrottle');

// Login
const { siteOf } = require('../middleware/site');

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    let tenantId;

    // For web: get tenantId from sync_config using the subdomain slug
    const slug = (req.headers['x-tenant'] || req.hostname || '').toLowerCase().split('.')[0];
    const tenantRow = slug ? db.prepare("SELECT value FROM sync_config WHERE key = ?").get(`tenant:${slug}`) : null;
    if (tenantRow) {
      tenantId = tenantRow.value;
    } else {
      tenantId = syncConfig.getConfig().tenantId || 'local-only';
    }

    // S2 — per-account lockout after repeated failures (see loginThrottle.js).
    const throttleKey = `login:${tenantId}:${String(email || '').trim().toLowerCase()}`;
    const waitMs = throttle.lockedFor(throttleKey);
    if (waitMs > 0) return res.status(429).json({ error: throttle.lockedMessage(waitMs) });

    let user = tenantId && tenantId !== 'local-only'
      ? db.prepare('SELECT * FROM users WHERE email = ? AND tenant_id = ? AND deleted_at IS NULL').get(email, tenantId)
      : db.prepare('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL').get(email);

    // 2026-12-26 — HQ-fallback login on a branch subdomain. An HQ Administrator
    // or a user with branch_permissions for this slug (or __all__) can sign in
    // directly at <slug>.keletezm.com/login — no handoff required. We verify
    // against HQ's users table, resolve the rule, and upsert into the branch
    // so every subsequent write carries a real local user id.
    if (!user && slug) {
      const hqDb = db.defaultDb || db;
      // `db` is a proxy, so `hqDb !== db` is always true. Compare the files: on a
      // desktop till and on the HQ host both are the same book, not a branch.
      const isBranch = hqDb.name !== db.name;
      if (isBranch) {
        const hqUser = hqDb.prepare('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL').get(email);
        if (hqUser) {
          const okPw = await bcrypt.compare(String(password || ''), hqUser.password);
          if (okPw) {
            let rule = null;
            try {
              const bp = hqUser.branch_permissions ? JSON.parse(hqUser.branch_permissions) : null;
              if (bp && typeof bp === 'object') rule = bp[slug] || bp.__all__ || null;
            } catch (_) { rule = null; }
            const isAdmin = hqUser.role === 'Administrator';
            if (rule || isAdmin) {
              const effectiveMode  = rule ? rule.mode : 'all';
              const effectivePerms = effectiveMode === 'all'
                ? ['All']
                : (rule && Array.isArray(rule.pages) ? rule.pages : []);
              const effectiveRole  = effectiveMode === 'all' ? 'Administrator' : (hqUser.role || 'Cashier');
              const existing = db.prepare(
                'SELECT * FROM users WHERE (sync_id = ? OR email = ?) AND tenant_id = ? AND deleted_at IS NULL'
              ).get(hqUser.sync_id, email, tenantId);
              if (existing) {
                db.prepare(`
                  UPDATE users SET
                    first_name = ?, last_name = ?, phone = ?, email = ?,
                    role = ?, permissions = ?, password = ?, status = 'Active',
                    sync_id = ?, updated_at = datetime('now'), synced = 0
                  WHERE id = ?
                `).run(
                  hqUser.first_name, hqUser.last_name, hqUser.phone || '', email,
                  effectiveRole, JSON.stringify(effectivePerms), hqUser.password,
                  hqUser.sync_id, existing.id
                );
                user = db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id);
              } else {
                const info = db.prepare(`
                  INSERT INTO users
                    (first_name, last_name, email, password, phone, role, permissions, status,
                     sync_id, tenant_id, device_id, synced, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?, 'Active', ?,?,?, 0, datetime('now'), datetime('now'))
                `).run(
                  hqUser.first_name, hqUser.last_name, email, hqUser.password,
                  hqUser.phone || '', effectiveRole, JSON.stringify(effectivePerms),
                  hqUser.sync_id, tenantId, hqUser.device_id || 'hq-mirror'
                );
                user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
              }
            }
          }
        }
      }
    }

    if (!user) { throttle.recordFailure(throttleKey); return res.status(401).json({ error: 'Invalid credentials' }); }
    const validPassword = await bcrypt.compare(String(password || ''), user.password);
    if (!validPassword) { throttle.recordFailure(throttleKey); return res.status(401).json({ error: 'Invalid credentials' }); }

    // S2 — an Inactive account must not get a session. Checked only AFTER the
    // password matched, so the message does not reveal which usernames exist.
    // A NULL/empty status is treated as Active: the column is NOT NULL DEFAULT
    // 'Active' in the schema, so this only guards against odd legacy rows.
    if (user.status && user.status !== 'Active') {
      return res.status(403).json({ error: 'This account is inactive. Ask an administrator to reactivate it.' });
    }

    // 2026-12-26 — HQ-revocation re-check. If this branch user originated from
    // HQ (upserted via handoff or HQ-fallback login — identified by sync_id
    // matching a live HQ user), re-validate against HQ's current branch_permissions
    // on every login. HQ admin → always in. Otherwise rule for this slug or
    // __all__ must still exist. If it doesn't, mark the local row Inactive and
    // reject — so a permission pulled at HQ takes effect on the very next login
    // without needing any sync job.
    if (user && user.sync_id && slug) {
      const hqDb = db.defaultDb || db;
      const isBranch = hqDb.name !== db.name;
      if (isBranch) {
        try {
          const hqUser = hqDb.prepare('SELECT role, branch_permissions FROM users WHERE sync_id = ? AND deleted_at IS NULL').get(user.sync_id);
          if (hqUser) {
            let rule = null;
            try {
              const bp = hqUser.branch_permissions ? JSON.parse(hqUser.branch_permissions) : null;
              if (bp && typeof bp === 'object') rule = bp[slug] || bp.__all__ || null;
            } catch (_) { rule = null; }
            const isAdmin = hqUser.role === 'Administrator';
            if (!rule && !isAdmin) {
              db.prepare("UPDATE users SET status = 'Inactive', updated_at = datetime('now'), synced = 0 WHERE id = ?").run(user.id);
              return res.status(403).json({ error: `Your access to ${slug} was revoked at HQ. Ask an Administrator to restore it.` });
            }
            // Access still allowed — refresh the local row's role + permissions
            // from HQ so changes (admin ↔ custom, page list) take effect too.
            const effectiveMode  = rule ? rule.mode : 'all';
            const effectivePerms = effectiveMode === 'all' ? ['All']
              : (rule && Array.isArray(rule.pages) ? rule.pages : []);
            const effectiveRole  = effectiveMode === 'all' ? 'Administrator' : (hqUser.role || 'Cashier');
            db.prepare("UPDATE users SET role = ?, permissions = ?, updated_at = datetime('now'), synced = 0 WHERE id = ?")
              .run(effectiveRole, JSON.stringify(effectivePerms), user.id);
            user.role = effectiveRole;
            user.permissions = JSON.stringify(effectivePerms);
          }
        } catch (_) { /* HQ unreachable — fall back to local row as-is */ }
      }
    }

    throttle.clear(throttleKey);

    db.prepare("UPDATE users SET last_login = datetime('now'), synced=0 WHERE id = ?").run(user.id);

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, name: `${user.first_name} ${user.last_name}`, tenantId, site: siteOf(req) },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        address: user.address,
        permissions: JSON.parse(user.permissions || '[]')
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Verify an Administrator's password. Used for inline approval flows
// (delete confirmation, POS discount, etc) where any admin in the tenant
// can authorize the action without logging out and back in.
// Accepts { password } only — tries every admin in the tenant, returns the
// first match. Email is optional for legacy callers.
//
// S2 — now requires a logged-in caller (`auth`) and is throttled per caller.
// Its only frontend user is components/AdminPasswordPrompt.js, which runs
// inside the logged-in app and already sends the Bearer token through the
// axios interceptor in services/api.js, so legitimate use is unchanged.
// The caller's role and rights as they are now, so a change made on Users →
// Permissions shows without signing in again. While HQ views a branch
// (X-Branch) the person is still the HQ user they signed in as.
router.get('/me', auth, (req, res) => {
  try {
    const home = req.hqBranchSlug && db.defaultDb ? db.defaultDb : db;
    const me = home.prepare('SELECT role, status, permissions FROM users WHERE id = ? AND email = ? AND deleted_at IS NULL').get(req.user.id, req.user.email);
    if (!me || (me.status && me.status !== 'Active')) return res.status(403).json({ error: 'This account is not active.' });
    let permissions = [];
    try { permissions = JSON.parse(me.permissions || '[]'); } catch (_) { /* unreadable = none */ }
    res.json({ role: me.role, permissions: Array.isArray(permissions) ? permissions : [] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/verify-admin', auth, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!password) return res.status(400).json({ error: 'Password required.' });

    const slug = (req.headers['x-tenant'] || req.hostname || '').toLowerCase().split('.')[0];
    const tenantRow = slug ? db.prepare("SELECT value FROM sync_config WHERE key = ?").get(`tenant:${slug}`) : null;
    const tenantId = tenantRow ? tenantRow.value : (syncConfig.getConfig().tenantId || 'local-only');

    const throttleKey = `verify-admin:${tenantId}:${req.user?.id}`;
    const waitMs = throttle.lockedFor(throttleKey);
    if (waitMs > 0) return res.status(429).json({ error: throttle.lockedMessage(waitMs) });

    let admins;
    if (email) {
      // Legacy email+password flow — preserved for any caller still using it.
      admins = tenantId && tenantId !== 'local-only'
        ? db.prepare("SELECT id, first_name, last_name, password FROM users WHERE email = ? AND tenant_id = ? AND role = 'Administrator' AND deleted_at IS NULL AND COALESCE(status, 'Active') = 'Active'").all(email, tenantId)
        : db.prepare("SELECT id, first_name, last_name, password FROM users WHERE email = ? AND role = 'Administrator' AND deleted_at IS NULL AND COALESCE(status, 'Active') = 'Active'").all(email);
    } else {
      admins = tenantId && tenantId !== 'local-only'
        ? db.prepare("SELECT id, first_name, last_name, password FROM users WHERE tenant_id = ? AND role = 'Administrator' AND deleted_at IS NULL AND COALESCE(status, 'Active') = 'Active'").all(tenantId)
        : db.prepare("SELECT id, first_name, last_name, password FROM users WHERE role = 'Administrator' AND deleted_at IS NULL AND COALESCE(status, 'Active') = 'Active'").all();
    }

    for (const a of admins) {
      // eslint-disable-next-line no-await-in-loop
      if (await bcrypt.compare(String(password), a.password)) {
        throttle.clear(throttleKey);
        return res.json({ ok: true, adminName: `${a.first_name} ${a.last_name}`, adminId: a.id });
      }
    }
    throttle.recordFailure(throttleKey);
    res.status(401).json({ error: 'Invalid admin password.' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2026-12-26 — HQ → Branch handoff. Port of the Red Sea pattern so HQ's
// "View a branch" leaves the HQ bundle entirely and loads the branch's own
// frontend+backend. The HQ JWT travels in the URL hash (never seen by the
// server); the branch's bootstrap POSTs it here, we verify, upsert the HQ
// user into the depot's users table so writes carry a real local user id,
// and return a depot-scoped JWT. Only an HQ Administrator may hand off.
// The target depot is read from the hostname, never from the body.
router.post('/handoff', async (req, res) => {
  try {
    const { token: hqToken } = req.body || {};
    if (!hqToken) return res.status(400).json({ error: 'token required' });

    let decoded;
    try {
      decoded = jwt.verify(hqToken, getJwtSecret());
    } catch (_) {
      return res.status(401).json({ error: 'Invalid or expired HQ token' });
    }
    // Only a login made at HQ. A branch user's id can equal an HQ administrator's.
    if (decoded.site !== 'hq') return res.status(401).json({ error: 'Invalid or expired HQ token' });

    const slug = (req.headers['x-tenant'] || req.hostname || '').toLowerCase().split('.')[0];
    const SKIP = new Set(['', 'www', 'kelete', 'keletezm', 'localhost', 'api', 'sidanitsolutions']);
    if (!slug || SKIP.has(slug)) {
      return res.status(400).json({ error: 'Handoff must be called on a branch subdomain' });
    }

    const hqDb = db.defaultDb;
    if (!hqDb) return res.status(500).json({ error: 'HQ DB handle unavailable' });

    const hqUser = hqDb.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(decoded.id);
    if (!hqUser) return res.status(401).json({ error: 'HQ user not found' });

    // 2026-12-26 — permission gate. Admin → unrestricted. Otherwise read the
    // HQ user's branch_permissions JSON: { "<slug>": {mode, pages}, "__all__": {...} }.
    // A match against this slug (first) or __all__ (fallback) is required.
    let rule = null;
    try {
      const bp = hqUser.branch_permissions ? JSON.parse(hqUser.branch_permissions) : null;
      if (bp && typeof bp === 'object') rule = bp[slug] || bp.__all__ || null;
    } catch (_) { rule = null; }

    const isAdmin = hqUser.role === 'Administrator';
    if (!rule && !isAdmin) {
      return res.status(403).json({ error: `You do not have access to ${slug}. Ask an Administrator to grant branch access.` });
    }

    // Effective role + permissions at the branch. Admin everywhere; else the
    // branch-rule decides (mode:'all' = Administrator at that branch, mode:'custom'
    // = Cashier limited to rule.pages).
    const effectiveMode  = rule ? rule.mode : (isAdmin ? 'all' : 'custom');
    const effectivePerms = effectiveMode === 'all'
      ? ['All']
      : (rule && Array.isArray(rule.pages) ? rule.pages : []);
    const effectiveRole  = effectiveMode === 'all' ? 'Administrator' : (hqUser.role || 'Cashier');

    const tenantRow = db.prepare("SELECT value FROM sync_config WHERE key = ?").get(`tenant:${slug}`);
    const tenantId = tenantRow?.value || syncConfig.getConfig().tenantId || 'local-only';

    // Upsert the HQ user into this branch's users table — matched on sync_id
    // or email so an older local row with the same login isn't duplicated.
    const existing = db.prepare(
      'SELECT * FROM users WHERE (sync_id = ? OR email = ?) AND tenant_id = ? AND deleted_at IS NULL'
    ).get(hqUser.sync_id, hqUser.email, tenantId);
    let depotUser;
    if (existing) {
      db.prepare(`
        UPDATE users SET
          first_name = ?, last_name = ?, phone = ?, email = ?,
          role = ?, permissions = ?, password = ?, status = 'Active',
          sync_id = ?, updated_at = datetime('now'), synced = 0
        WHERE id = ?
      `).run(
        hqUser.first_name, hqUser.last_name, hqUser.phone || '', hqUser.email,
        effectiveRole, JSON.stringify(effectivePerms), hqUser.password,
        hqUser.sync_id, existing.id
      );
      depotUser = db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id);
    } else {
      const info = db.prepare(`
        INSERT INTO users
          (first_name, last_name, email, password, phone, role, permissions, status,
           sync_id, tenant_id, device_id, synced, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?, 'Active', ?,?,?, 0, datetime('now'), datetime('now'))
      `).run(
        hqUser.first_name, hqUser.last_name, hqUser.email, hqUser.password,
        hqUser.phone || '', effectiveRole, JSON.stringify(effectivePerms),
        hqUser.sync_id, tenantId, hqUser.device_id || 'hq-handoff'
      );
      depotUser = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    }

    const depotToken = jwt.sign(
      { id: depotUser.id, email: depotUser.email, role: depotUser.role,
        name: `${depotUser.first_name} ${depotUser.last_name}`,
        tenantId, viaHqHandoff: true, site: siteOf(req) },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    res.json({
      token: depotToken,
      user: {
        id: depotUser.id,
        firstName: depotUser.first_name,
        lastName: depotUser.last_name,
        email: depotUser.email,
        role: depotUser.role,
        phone: depotUser.phone,
        permissions: JSON.parse(depotUser.permissions || '[]'),
        viaHqHandoff: true,
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Account status — no auth required (used by App.js to check if any users exist)
router.get('/account-status', (req, res) => {
  try {
    const userCount = db.prepare('SELECT COUNT(*) as cnt FROM users WHERE deleted_at IS NULL').get();
    res.json({ hasUsers: userCount.cnt > 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// First-time registration — no auth required, only works if no users exist
router.post('/register-first', async (req, res) => {
  // SEC-8: on the VPS web server a brand-new branch database has no users, and
  // whoever reached this first became its Administrator. First-account setup
  // is a till screen (Setup / Register, desktop only); the web app never
  // calls it. The tenant server sets KELETE_TENANT_SERVER, and this stays
  // closed there unless KELETE_ALLOW_WEB_SETUP=1 is set for a one-off setup.
  if (process.env.KELETE_TENANT_SERVER === '1' && process.env.KELETE_ALLOW_WEB_SETUP !== '1') {
    return res.status(403).json({ error: 'First-account setup is done on the till, not on the web address.' });
  }
  try {
    // S2 — check BEFORE deleting anything. This route needs no login, and it
    // used to delete the default admin rows first and only then refuse, so any
    // anonymous caller could remove those accounts from a live system. The
    // outcome for a genuine fresh install is unchanged: if the only users are
    // the auto-created default admins, they are removed and registration
    // continues exactly as before.
    const isDefaultAdmin = "(email = 'admin' OR email = 'admin@kelete.com') AND role = 'Administrator'";
    const realUsers = db.prepare(`SELECT id FROM users WHERE deleted_at IS NULL AND NOT (${isDefaultAdmin})`).all();
    if (realUsers.length > 0) {
      return res.status(403).json({ error: 'Account already exists. Please log in.' });
    }
    // Delete any auto-created default admin so fresh installs can register
    db.prepare(`DELETE FROM users WHERE ${isDefaultAdmin}`).run();
    const { firstName, lastName, email, password, phone, permissions } = req.body;
    if (!firstName || !lastName || !email || !password)
      return res.status(400).json({ error: 'First name, last name, email and password are required.' });
    const hashedPassword = await bcrypt.hash(password, 10);
    const { deviceId, tenantId } = syncConfig.getConfig();
    const permissionsJson = JSON.stringify(Array.isArray(permissions) ? permissions : []);
    // v1.13.3 — stamp tenant_id at INSERT so subsequent tenant-filtered
    // SELECTs (login, permission checks) can find this user. Without it,
    // the row lands with tenant_id=NULL and login returns "Invalid
    // credentials" on the branch subdomain (matches gotcha #2 in memory).
    const info = db.prepare(
      'INSERT INTO users (first_name, last_name, email, password, phone, role, permissions, sync_id, tenant_id, device_id, synced) VALUES (?,?,?,?,?,?,?,?,?,?,0)'
    ).run(firstName, lastName, email, hashedPassword, phone || '', 'Administrator', permissionsJson, randomUUID(), tenantId || null, deviceId);
    const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    const token = jwt.sign(
      { id: newUser.id, email: newUser.email, role: newUser.role, name: `${newUser.first_name} ${newUser.last_name}`, tenantId: tenantId || 'local-only', webAccess: false, site: siteOf(req) },
      getJwtSecret(),
      { expiresIn: '24h' }
    );
    res.status(201).json({
      token,
      user: { id: newUser.id, firstName: newUser.first_name, lastName: newUser.last_name, email: newUser.email, role: newUser.role, phone: newUser.phone, permissions: [] }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Register — Administrators only (security fix, 2026-11-19).
// This route used to need no login at all: anyone who could reach the server
// could create an account with any role, including Administrator, and log in
// with it. No screen calls it (staff are added through /api/users, which is
// Administrator-only), so requiring an Administrator's login changes nothing
// for legitimate use. The fresh-install path is /register-first (unchanged).
router.post('/register', auth, adminOnly, async (req, res) => {
  try {
    const { firstName, lastName, email, password, phone, role } = req.body;
    const hashedPassword = await bcrypt.hash(password, 10);
    const { deviceId, tenantId } = syncConfig.getConfig();
    // v1.13.3 — stamp tenant_id at INSERT (see comment on register-first).
    const info = db.prepare(
      'INSERT INTO users (first_name, last_name, email, password, phone, role, sync_id, tenant_id, device_id, synced) VALUES (?,?,?,?,?,?,?,?,?,0)'
    ).run(firstName, lastName, email, hashedPassword, phone, role || 'Cashier', randomUUID(), tenantId || null, deviceId);
    const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ message: 'User created successfully', user: newUser });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2026-09-13 — a signed-in user changes their OWN password (sidebar → Change
// password). The current password is checked first with the same bcrypt check
// as login. Mistakes answer 400, never 401: the frontend logs the user out on
// any 401, which would throw them out for a typo.
router.post('/change-password', auth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Enter your current password and a new password.' });
    }
    if (String(newPassword).length < 4) {
      return res.status(400).json({ error: 'The new password must be at least 4 characters.' });
    }
    const tenantId = req.user?.tenantId;
    const user = tenantId && tenantId !== 'local-only'
      ? db.prepare('SELECT id, password FROM users WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL').get(req.user.id, tenantId)
      : db.prepare('SELECT id, password FROM users WHERE id = ? AND deleted_at IS NULL').get(req.user?.id);
    if (!user) return res.status(404).json({ error: 'Your account was not found. Log out and log in again.' });

    if (!(await bcrypt.compare(String(currentPassword), user.password))) {
      return res.status(400).json({ error: 'Your current password is not correct.' });
    }
    if (await bcrypt.compare(String(newPassword), user.password)) {
      return res.status(400).json({ error: 'The new password must be different from the current one.' });
    }

    const hashed = await bcrypt.hash(String(newPassword), 10);
    db.prepare("UPDATE users SET password = ?, updated_at = datetime('now'), synced = 0 WHERE id = ?").run(hashed, user.id);
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
