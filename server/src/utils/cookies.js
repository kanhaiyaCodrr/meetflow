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

/**
 * `sameSite: 'lax'` blocks the cookie on cross-site POSTs (so a third-party page
 * cannot mint an access token using my session) while still letting the SPA
 * restore a session after a full navigation. `httpOnly` keeps it out of JS
 * reach, which is the whole point of not storing tokens in localStorage.
 */
function buildCookieOptions(req, { maxAgeMs = REFRESH_TTL_MS } = {}) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: resolveSecure(req),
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
