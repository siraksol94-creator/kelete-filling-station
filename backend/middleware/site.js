// 2026-12-28 — a login belongs to the site it was made at.
//
// Every branch and Head Office share one signing key on the VPS, and user ids
// repeat between their databases, so a login made at one branch was accepted
// at another (and at HQ, where X-Branch opens any branch). Each token now
// carries `site`, and the web server refuses it anywhere else. Tokens from
// before this change have no site: those people log in once more.
//
// Mounted on the web server only (server-tenant.js). A till has one database.
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../config/secrets');
const { HQ_SLUGS, hostSlug } = require('./hqHost');

// Same names middleware/tenant.js serves from the HQ database.
const NOT_BRANCHES = new Set(['', 'www', 'kelete', 'localhost', 'api', '127', 'sidanitsolutions']);
function siteOf(req) {
  const slug = hostSlug(req);
  return HQ_SLUGS.has(slug) || NOT_BRANCHES.has(slug) ? 'hq' : slug;
}

// These make a login, so an old one still in the browser must not block them.
const SIGN_IN = /^\/api\/auth\/(login|handoff)\/?$/i;

function sameSiteOnly(req, res, next) {
  const header = req.header('Authorization') || '';
  if (!header.startsWith('Bearer ') || SIGN_IN.test(req.path)) return next();
  let decoded;
  try { decoded = jwt.verify(header.slice(7), getJwtSecret()); } catch (_) { return next(); } // the route's own check answers
  if (decoded.site === siteOf(req)) return next();
  return res.status(401).json({ error: 'Please log in again at this branch.', code: 'WRONG_SITE' });
}

module.exports = { siteOf, sameSiteOnly };
