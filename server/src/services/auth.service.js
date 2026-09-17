'use strict';

/**
 * Auth domain logic: registration, credential verification and the safe
 * projection of a user. HTTP concerns (status codes, cookies) stay in the
 * controller; SQL-shaped concerns stay in Prisma.
 */

const bcrypt = require('bcrypt');
const { Prisma } = require('@prisma/client');

const { config } = require('../config/env');
const { prisma } = require('../config/prisma');
const { ApiError } = require('../utils/apiError');
const logger = require('../utils/logger');
const sessionService = require('./session.service');

/**
 * The only field set that may leave the API. Declared as an allow-list rather
 * than deleting `passwordHash` from a full row, because a future column
 * (phone number, verification state…) then defaults to *not* exposed.
 */
const PUBLIC_FIELDS = Object.freeze({
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  lastLoginAt: true,
  createdAt: true,
});

/**
 * bcrypt digest of a throwaway random string, committed on purpose: it is not a
 * secret, and comparing against it costs the same as a real check. Without it a
 * missing account would return instantly while a wrong password takes ~100 ms,
 * and that timing gap is a free user-enumeration oracle.
 */
const TIMING_SAFE_DUMMY_HASH =
  '$2b$12$TJ.8C5qMCiQzVyz9LAfhU.1LJYa4WXPEghkGkIQTjEdDJYbga7MbK';

async function registerUser({ name, email, password }, req) {
  const passwordHash = await bcrypt.hash(password, config.bcrypt.saltRounds);

  let user;
  try {
    user = await prisma.user.create({
      data: { name, email, passwordHash, lastLoginAt: new Date() },
      select: PUBLIC_FIELDS,
    });
  } catch (error) {
    // Relying on the UNIQUE index instead of a pre-check keeps two simultaneous
    // registrations of the same email from both passing a `findUnique` first.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw ApiError.conflict('An account already uses this email. Sign in instead.', {
        code: 'EMAIL_ALREADY_REGISTERED',
        details: { fields: { email: 'Already registered' } },
      });
    }
    throw error;
  }

  // Cheap janitor: expired sessions are dead weight, and cleaning up during an
  // already-rare write beats a scheduled job for an app this size.
  sessionService.pruneExpired().catch((error) => logger.debug('Session prune failed', { message: error.message }));

  logger.info('User registered', { userId: user.id });
  return withSession(user, req);
}

async function loginUser({ email, password }, req) {
  const account = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

  const matches = await bcrypt.compare(password, account?.passwordHash ?? TIMING_SAFE_DUMMY_HASH);

  if (!account || !matches) {
    // One message for both cases: "user not found" hands a form to email
    // harvesters, and "wrong password" confirms an address is registered.
    throw ApiError.unauthorized('Email or password is incorrect', { code: 'INVALID_CREDENTIALS' });
  }

  const user = await prisma.user.update({
    where: { id: account.id },
    data: { lastLoginAt: new Date() },
    select: PUBLIC_FIELDS,
  });

  logger.info('User signed in', { userId: user.id });
  return withSession(user, req);
}

/**
 * Exchanges a refresh cookie for a new access token. Returns the user too, so
 * the SPA restores its session after a reload with one request, not two.
 */
async function refreshSession(rawToken, req) {
  const rotated = await sessionService.rotateSession(rawToken, req);
  const user = await prisma.user.findUnique({
    where: { id: rotated.user.id },
    select: PUBLIC_FIELDS,
  });
  if (!user) {
    // Account deleted while a session was still valid.
    throw ApiError.unauthorized('This account no longer exists', { code: 'USER_NOT_FOUND' });
  }
  return { user, ...rotated };
}

async function logoutSession(rawToken) {
  const revoked = await sessionService.revokeSession(rawToken);
  return { revoked };
}

/** Used by the auth middleware; null means the token names a gone user. */
async function findUserById(id) {
  return prisma.user.findUnique({ where: { id }, select: PUBLIC_FIELDS });
}

async function withSession(user, req) {
  const session = await sessionService.issueSession(user, req);
  return { user, ...session };
}

module.exports = {
  registerUser,
  loginUser,
  refreshSession,
  logoutSession,
  findUserById,
  PUBLIC_FIELDS,
};
