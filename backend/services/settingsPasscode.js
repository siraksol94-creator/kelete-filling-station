// 2026-12-09 — the passcode in front of System Settings and Cloud Sync.
//
// It used to be "108120", written into the screen code: the same on every
// till and readable by anyone with the browser's developer tools. Now an
// Administrator sets it in System Settings; it is kept in this book's
// sync_config as a salted scrypt hash (never the code itself, never sent
// back). Until one is set the screens open without asking, as they would for
// any Administrator, so nobody is locked out by the change.
const crypto = require('crypto');
const KEY = 'settings_passcode';

function stored(db) {
  try { return db.prepare('SELECT value FROM sync_config WHERE key = ?').get(KEY)?.value || null; }
  catch (_) { return null; }
}
function isSet(db) { return !!stored(db); }

function setCode(db, code) {
  const v = String(code || '').trim();
  if (!v) { db.prepare('DELETE FROM sync_config WHERE key = ?').run(KEY); return false; }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(v, salt, 32).toString('hex');
  db.prepare('INSERT OR REPLACE INTO sync_config (key, value) VALUES (?, ?)').run(KEY, `scrypt$${salt}$${hash}`);
  return true;
}

function verify(db, code) {
  const s = stored(db);
  if (!s) return { ok: true, notSet: true };
  const [, salt, hash] = s.split('$');
  if (!salt || !hash) return { ok: false };
  const got = crypto.scryptSync(String(code || '').trim(), salt, 32);
  const want = Buffer.from(hash, 'hex');
  return { ok: got.length === want.length && crypto.timingSafeEqual(got, want) };
}

module.exports = { isSet, setCode, verify };
