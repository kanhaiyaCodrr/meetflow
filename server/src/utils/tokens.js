'use strict';

/**
 * Token primitives: JWT access tokens and opaque refresh tokens.
 *
 * Split into two tokens on purpose. The access token is short-lived, kept in
 * memory only, and carries nothing but an id — so stealing it from a log or a
 * stray request buys minutes, not weeks. The refresh token is a random opaque
 * string sent as an httpOnly cookie; only its SHA-256 digest is stored, so a
 * database dump does not hand an attacker working sessions.
 */

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const { config } = require('../config/env');
const { ApiError } = require('./apiError');

/** Units are the ones people actually configure for JWT lifetimes. */
const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86400 };

function parseDuration(value) {
  if (typeof value === 'number') return value * 1000;
  const match = /^(\d+)\s*([smhd])?$/.exec(String(value).trim());
  if (!match) {
    throw new Error(`Unparseable duration "${value}" — use e.g. 15m, 7d, 3600`);
  }
  const amount = Number(match[1]);
  const unit = DURATION_UNITS[match[2] ?? 's'];
  return amount * unit * 1000;
}

const ACCESS_TTL_MS = parseDuration(config.jwt.expiresIn);
const REFRESH_TTL_MS = parseDuration(config.jwt.refreshExpiresIn);

function signAccessToken(user) {
  return jwt.sign(
    // `sub` is the only claim a bearer needs to identify a user; profile data
    // in a JWT is a privacy leak (tokens outlive profile edits) and bloat.
    { sub: user.id },
    config.jwt.secret,
    {
      expiresIn: config.jwt.expiresIn,
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
      algorithm: 'HS256',
    }
  );
}

/**
 * Verifies signature, expiry, issuer and audience. `clockTolerance` absorbs a
 * few seconds of skew between API and browser clocks — a real source of
 * "signed in, then instantly logged out" bug reports on self-hosted setups.
 */
function verifyAccessToken(token) {
  try {
    return jwt.verify(token, config.jwt.secret, {
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
      algorithms: ['HS256'],
      clockTolerance: 5,
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Access token has expired', { code: 'TOKEN_EXPIRED' });
    }
    throw ApiError.unauthorized('Access token is not valid', { code: 'TOKEN_INVALID' });
  }
}

function generateRefreshToken() {
  const token = crypto.randomBytes(48).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}

function hashRefreshToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  ACCESS_TTL_MS,
  REFRESH_TTL_MS,
  parseDuration,
};
