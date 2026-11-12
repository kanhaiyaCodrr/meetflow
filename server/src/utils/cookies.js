'use strict';

/**
 * The refresh-token cookie. Kept in one place because getting its attributes
 * wrong is the classic way to ship a session that is either unusable (Secure
 * flag on a local http dev server) or unsafe (missing SameSite in production).
 */

const { config } = require('../config/env');
const { REFRESH_TTL_MS } = require('./tokens');

function isHttps(req) {
  return Boolean(req.secure) || req.headers['x-forwarded-proto'] === 'https';
}

function resolveSecure(req) {
  if (config.cookie.secure === 'always') return true;
  if (config.cookie.secure === 'never') return false;
  return isHttps(req);
}

function resolveSameSite(req, secure) {
  if (config.cookie.sameSite && config.cookie.sameSite !== 'auto') {
    return config.cookie.sameSite;
  }
  // When HTTPS is active, 'none' allows cross-domain SPAs (e.g. Netlify/Vercel) to talk to the API.
  // When plain HTTP is active (local dev), 'lax' is required because browsers reject SameSite=None without Secure.
  return secure ? 'none' : 'lax';
}

/**
 * `sameSite: 'lax'` or `'none'` (with Secure) ensures cookies work seamlessly across sites
 * without leaking session tokens to unauthorized third parties.
 */
function buildCookieOptions(req, { maxAgeMs = REFRESH_TTL_MS } = {}) {
  const secure = resolveSecure(req);
  return {
    httpOnly: true,
    sameSite: resolveSameSite(req, secure),
    secure,
    path: config.cookie.path,
    maxAge: maxAgeMs,
  };
}

function setRefreshCookie(res, req, token) {
  res.cookie(config.cookie.name, token, buildCookieOptions(req));
}

function clearRefreshCookie(res, req) {
  // Must match the attributes used when setting it, or the browser keeps the
  // old cookie (path in particular).
  res.clearCookie(config.cookie.name, { ...buildCookieOptions(req), maxAge: undefined });
}

function readRefreshToken(req) {
  const value = req.cookies?.[config.cookie.name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

module.exports = { setRefreshCookie, clearRefreshCookie, readRefreshToken, buildCookieOptions };
