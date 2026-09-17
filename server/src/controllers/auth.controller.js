'use strict';

const { asyncHandler } = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { ACCESS_TTL_MS } = require('../utils/tokens');
const { clearRefreshCookie, readRefreshToken, setRefreshCookie } = require('../utils/cookies');
const authService = require('../services/auth.service');

/**
 * Credential endpoints. The access token goes to the SPA in the JSON body (it
 * lives in memory, never in web storage); the refresh token travels only as an
 * httpOnly cookie, so the two halves of the session sit in two different places
 * and neither a stored-XSS payload nor a leaked JSON response yields a
 * usable long-lived session.
 */

function sessionPayload({ user, accessToken }) {
  return {
    user,
    accessToken,
    tokenType: 'Bearer',
    // Lets the SPA refresh shortly before expiry instead of discovering it on a
    // failed call.
    expiresIn: Math.floor(ACCESS_TTL_MS / 1000),
  };
}

const register = asyncHandler(async (req, res) => {
  const result = await authService.registerUser(req.body, req);
  setRefreshCookie(res, req, result.refreshToken);

  return sendSuccess(res, {
    status: 201,
    message: 'Account created',
    data: sessionPayload(result),
  });
});

const login = asyncHandler(async (req, res) => {
  const result = await authService.loginUser(req.body, req);
  setRefreshCookie(res, req, result.refreshToken);

  return sendSuccess(res, {
    message: 'Signed in',
    data: sessionPayload(result),
  });
});

/** Silent re-auth on page load. Cookie in, fresh access token out. */
const refresh = asyncHandler(async (req, res) => {
  const result = await authService.refreshSession(readRefreshToken(req), req);
  setRefreshCookie(res, req, result.refreshToken);

  return sendSuccess(res, {
    message: 'Session refreshed',
    data: sessionPayload(result),
  });
});

/**
 * Real logout: the presented refresh row is revoked in MySQL, so it cannot be
 * replayed even though the access token itself remains cryptographically valid
 * until `exp`. Revoking a row that is already gone is a 200, not an error —
 * logout must be idempotent for the client.
 */
const logout = asyncHandler(async (req, res) => {
  const { revoked } = await authService.logoutSession(readRefreshToken(req));
  clearRefreshCookie(res, req);

  return sendSuccess(res, {
    message: revoked ? 'Signed out' : 'Already signed out',
    data: { revoked },
  });
});

/** Protected resource: proves `req.user` comes from the verified token. */
const me = asyncHandler(async (req, res) => {
  return sendSuccess(res, { data: { user: req.user } });
});

module.exports = { register, login, refresh, logout, me };
