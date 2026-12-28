// SEC-1 / SEC-3 — what may be uploaded, how it is named, and who may read it.
//
// SEC-1: an upload used to keep the extension the uploader typed, and only the
// browser-reported content type was checked. A file named x.html sent as
// image/png was stored as .html and served from /uploads as a web page on the
// app's own address, where it could read the login token. Now:
//   * the stored extension comes from the checked type, never from the name;
//   * the first bytes must really be a PDF / JPEG / PNG / WebP / HEIC / GIF;
//   * /uploads serves only those extensions, with nosniff (an .html left over
//     from before this fix is no longer served at all).
//
// SEC-3: /uploads needed no login. Pages show uploads in <img> tags and open
// them in new tabs (HQ opens a branch's invoice on the branch's subdomain), so
// a bearer header cannot be sent. Instead every authenticated API call keeps an
// HttpOnly "files" cookie fresh (scoped to the parent domain so HQ can open a
// branch's files), and /uploads requires it. Tills skip the cookie: they
// already refuse /uploads requests from other machines (server.js, S3).
const fs = require('fs');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../config/secrets');

const TYPES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/gif': '.gif',
};
const SERVABLE_EXT = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.gif']);

function extFor(mime) { return TYPES[String(mime || '').toLowerCase()] || null; }

// Does the file start the way its claimed type does?
function looksLike(buf, mime) {
  const b = buf || Buffer.alloc(0);
  const at = (off, str) => b.length >= off + str.length && b.toString('latin1', off, off + str.length) === str;
  switch (String(mime || '').toLowerCase()) {
    case 'application/pdf': return at(0, '%PDF-');
    case 'image/jpeg': return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png': return at(0, '\x89PNG\r\n\x1a\n');
    case 'image/webp': return at(0, 'RIFF') && at(8, 'WEBP');
    case 'image/gif': return at(0, 'GIF87a') || at(0, 'GIF89a');
    case 'image/heic':
    case 'image/heif': return at(4, 'ftyp');
    default: return false;
  }
}

// After multer has written the file: true if it is what it claims, otherwise
// the file is deleted and false is returned.
function checkStoredFile(file) {
  if (!file || !file.path) return false;
  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(file.path, 'r');
    try { head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  } catch (_) { /* unreadable → refused below */ }
  if (looksLike(head, file.mimetype)) return true;
  try { fs.unlinkSync(file.path); } catch (_) { /* already gone */ }
  return false;
}

// /uploads: only known file types, never sniffed into something else.
function servableOnly(req, res, next) {
  const p = decodeURIComponentSafe(req.path || '').toLowerCase();
  const dot = p.lastIndexOf('.');
  const ext = dot >= 0 ? p.slice(dot) : '';
  if (!SERVABLE_EXT.has(ext)) return res.status(404).end();
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch (_) { return s; } }

// ── SEC-3: the files cookie ──────────────────────────────────────────────────
const COOKIE = 'kelete_files';
const LIFETIME_S = 24 * 60 * 60;
const REFRESH_AFTER_S = 60 * 60; // re-issue once an hour of use

const { siteOf } = require('../middleware/site');

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponentSafe(part.slice(i + 1).trim());
  }
  return null;
}

// hq.example.co.zm → .example.co.zm (so a branch subdomain receives it too);
// localhost / an IP address / a single label → no Domain attribute.
function cookieDomain(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  if (!h || h === 'localhost' || /^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) return null;
  const parts = h.split('.');
  return parts.length > 2 ? parts.slice(1).join('.') : h;
}

function verifyFilesToken(tok) {
  if (!tok) return null;
  try {
    const d = jwt.verify(tok, getJwtSecret());
    return d && d.purpose === 'files' ? d : null;
  } catch (_) { return null; }
}

function siteFilesToken(req, site) {
  const d = verifyFilesToken(readCookie(req, `${COOKIE}_${site}`));
  return d && d.site === site ? d : null;
}

function isHttps(req) {
  return req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

// Mounted on /api: a request with a valid login keeps the files cookie fresh.
function refreshFilesCookie(req, res, next) {
  try {
    const header = req.header('Authorization') || '';
    if (!header.startsWith('Bearer ')) return next();
    const user = jwt.verify(header.slice(7), getJwtSecret());
    if (!user || user.id == null) return next();
    // One cookie per site: the browser sends them to every subdomain, and a
    // login at one branch must not open another branch's files.
    const site = siteOf(req);
    const current = siteFilesToken(req, site);
    const now = Math.floor(Date.now() / 1000);
    if (current && current.id === user.id && current.iat && now - current.iat < REFRESH_AFTER_S) return next();
    const tok = jwt.sign({ id: user.id, email: user.email, purpose: 'files', site }, getJwtSecret(), { expiresIn: LIFETIME_S });
    const parts = [`${COOKIE}_${site}=${encodeURIComponent(tok)}`, 'Path=/uploads', `Max-Age=${LIFETIME_S}`, 'HttpOnly', 'SameSite=Lax'];
    const domain = cookieDomain(req.hostname);
    if (domain) parts.push(`Domain=${domain}`);
    if (isHttps(req)) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  } catch (_) { /* no or bad login: nothing to refresh, the route answers */ }
  next();
}

// Mounted on /uploads (VPS and any non-till server).
// Head Office may open any branch's files; a branch only its own.
function requireFilesCookie(req, res, next) {
  const site = siteOf(req);
  const wanted = req.params?.slug ? String(req.params.slug).toLowerCase() : site;
  if (siteFilesToken(req, 'hq') || (wanted === site && siteFilesToken(req, site))) return next();
  res.status(401).type('text/plain').send('Log in to open this file.');
}

module.exports = {
  extFor, looksLike, checkStoredFile, servableOnly,
  refreshFilesCookie, requireFilesCookie, cookieDomain, COOKIE,
};
