'use strict';

const { ApiError } = require('../utils/apiError');
const { verifyAccessToken } = require('../utils/tokens');
const { asyncHandler } = require('../utils/asyncHandler');
const authService = require('../services/auth.service');

/**
 * Guards any endpoint that needs an authenticated caller.
 *
 * The token carries only `sub`, so the user is loaded from MySQL on every
 * request. That costs one indexed primary-key read and buys three things worth
 * more than the microseconds: a deleted account stops working immediately, the
 * profile the handler sees is never a stale copy from inside a JWT, and the
 * pattern will match the Socket.IO handshake guard from Phase 7 exactly.
 */
const requireAuth = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');

  if (!token || scheme.toLowerCase() !== 'bearer') {
    throw ApiError.unauthorized('A bearer token is required to use this endpoint', {
      code: 'TOKEN_MISSING',
    });
  }

  const claims = verifyAccessToken(token);

  const user = await authService.findUserById(claims.sub);
  if (!user) {
    // Signature valid, account gone: treat as unauthenticated so the SPA
    // clears its state instead of retrying with the same token forever.
    throw ApiError.unauthorized('This account no longer exists', { code: 'USER_NOT_FOUND' });
  }

  req.user = user;
  next();
});

module.exports = { requireAuth };
