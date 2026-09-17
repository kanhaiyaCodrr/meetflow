'use strict';

/**
 * Session (refresh-token) lifecycle.
 *
 * A "session" is one row in `refresh_tokens`: an opaque token the browser holds
 * in an httpOnly cookie, stored only as a SHA-256 digest. Access tokens are
 * derived from it on demand and never persisted, which is what makes
 * "sign out everywhere" and "this token was replayed after rotation" solvable
 * at all — a pure stateless JWT can be neither revoked nor rotated.
 */

const crypto = require('node:crypto');

const { prisma } = require('../config/prisma');
const { ApiError } = require('../utils/apiError');
const {
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  REFRESH_TTL_MS,
} = require('../utils/tokens');
const logger = require('../utils/logger');

/** Max length of the client-declared UA we store, to keep rows bounded. */
const USER_AGENT_MAX = 200;

function sessionMeta(req) {
  return {
    userAgent: req?.get?.('user-agent')?.slice(0, USER_AGENT_MAX) ?? null,
    // Best-effort origin of the login: the fingerprint a reuse alert quotes.
    ip: req?.ip ?? null,
  };
}

/**
 * Creates a refresh row and its matching access token.
 * `familyId` groups a rotation chain so a replayed (already rotated) token can
 * invalidate the whole family instead of just one row.
 */
async function issueSession(user, req, { familyId } = {}) {
  const { token, hash } = generateRefreshToken();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);

  const row = await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hash,
      familyId: familyId ?? crypto.randomUUID(),
      expiresAt,
      ...sessionMeta(req),
    },
    select: { id: true, familyId: true },
  });

  return {
    accessToken: signAccessToken(user),
    refreshToken: token,
    refreshTokenExpiresAt: expiresAt,
    sessionId: row.id,
  };
}

/**
 * Rotates a refresh token. Returns a fresh pair and marks the presented row
 * revoked, so every use of a session token is exactly once.
 */
async function rotateSession(rawToken, req) {
  if (!rawToken) {
    throw ApiError.unauthorized('No active session', { code: 'REFRESH_MISSING' });
  }

  const existing = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(rawToken) },
    include: { user: true },
  });

  if (!existing) {
    throw ApiError.unauthorized('Session is not valid', { code: 'REFRESH_UNKNOWN' });
  }

  // A token that was already rotated arriving again means it was copied: kill
  // the whole family (both the stolen and the legitimate chain) and re-auth.
  if (existing.revokedAt) {
    await revokeFamily(existing.familyId, 'token-reuse');
    logger.warn('Refresh token reuse detected — family revoked', {
      userId: existing.userId,
      familyId: existing.familyId,
    });
    throw ApiError.unauthorized('Session expired for security reasons. Please sign in again.', {
      code: 'REFRESH_REUSED',
    });
  }

  if (existing.expiresAt.getTime() <= Date.now()) {
    await prisma.refreshToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date(), revokeReason: 'expired' },
    });
    throw ApiError.unauthorized('Session has expired. Please sign in again.', {
      code: 'REFRESH_EXPIRED',
    });
  }

  const issued = await prisma.$transaction(async (tx) => {
    await tx.refreshToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date(), revokeReason: 'rotated' },
    });

    const { token, hash } = generateRefreshToken();
    const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);

    const row = await tx.refreshToken.create({
      data: {
        userId: existing.userId,
        tokenHash: hash,
        familyId: existing.familyId,
        replacesId: existing.id,
        expiresAt,
        ...sessionMeta(req),
      },
      select: { id: true },
    });

    return { token, expiresAt, sessionId: row.id };
  });

  return {
    user: existing.user,
    accessToken: signAccessToken(existing.user),
    refreshToken: issued.token,
    refreshTokenExpiresAt: issued.expiresAt,
    sessionId: issued.sessionId,
  };
}

/** Idempotent: logging out without a cookie is not an error. */
async function revokeSession(rawToken) {
  if (!rawToken) return false;

  const result = await prisma.refreshToken.updateMany({
    where: { tokenHash: hashRefreshToken(rawToken), revokedAt: null },
    data: { revokedAt: new Date(), revokeReason: 'logout' },
  });
  return result.count > 0;
}

async function revokeFamily(familyId, reason) {
  await prisma.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date(), revokeReason: reason },
  });
}

/** Sign-out-everywhere primitive (password reset will use this later). */
async function revokeAllUserSessions(userId, reason = 'logout-everywhere') {
  const result = await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date(), revokeReason: reason },
  });
  return result.count;
}

/**
 * Housekeeping for rows nobody can use any more. Called from the low-traffic
 * register/logout paths rather than a cron job, so a long-running process does
 * not accumulate dead rows forever.
 */
async function pruneExpired() {
  const result = await prisma.refreshToken.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  });
  return result.count;
}

module.exports = {
  issueSession,
  rotateSession,
  revokeSession,
  revokeFamily,
  revokeAllUserSessions,
  pruneExpired,
};
