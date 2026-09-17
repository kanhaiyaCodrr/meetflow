'use strict';

const rateLimit = require('express-rate-limit');
const { config } = require('../config/env');
const { sendError } = require('../utils/apiResponse');
const { readRefreshToken } = require('../utils/cookies');

/**
 * Shared limiter behaviour: JSON error body matching the rest of the API and a
 * standard `RateLimit-*` header set. Trust proxy is configured once in app.js,
 * so `req.ip` is the real client behind a reverse proxy.
 */
/**
 * The one credential route a signed-out visitor is expected to hit.
 *
 * On every cold load the client calls `POST /auth/refresh` to find out whether a
 * session cookie exists, and for a visitor with no session the correct answer is
 * a 401. Counting those answers lets a few page reloads exhaust the budget, so
 * the login form starts replying "too many attempts" before anyone has typed a
 * password. Requests that *do* carry a cookie — including forged or replayed
 * ones — are still counted, which is the part that matters against an attacker.
 *
 * Login and register are deliberately outside this exception: there, the request
 * body is the credential being guessed, so every attempt counts.
 */
function isCredentiallessRefreshProbe(req) {
  // `endsWith` rather than an exact match so the rule survives the limiter being
  // mounted at app scope (`/api/auth/refresh`) instead of inside the router.
  return req.method === 'POST' && req.path.endsWith('/refresh') && !readRefreshToken(req);
}

function buildLimiter({ windowMs, max, message, keyPrefix, skipSuccessful = false, skip }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // For credential routes only failures should count: a busy office behind
    // one NAT address must not be locked out because everyone signed in
    // successfully this morning.
    skipSuccessfulRequests: skipSuccessful,
    // Only set when the caller needs it: express-rate-limit merges options over
    // its defaults, so passing `skip: undefined` would replace the default
    // predicate with a non-function.
    ...(skip ? { skip } : {}),
    keyGenerator: keyPrefix
      ? (req) => `${keyPrefix}:${req.ip}`
      : undefined,
    handler: (req, res) =>
      sendError(res, {
        status: 429,
        message,
        code: 'RATE_LIMITED',
        path: req.originalUrl,
      }),
  });
}

/** Broad protection for the whole API surface. */
const apiLimiter = buildLimiter({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  message: 'Too many requests from this address. Please slow down and retry shortly.',
});

/**
 * Credential endpoints (login, register, refresh). Counting only rejected
 * attempts turns this into a brute-force brake rather than a usage cap.
 *
 * One limiter instance covers all three routes on purpose: express-rate-limit
 * forbids sharing a store between instances, so a single instance is what keeps
 * the budget shared — an attacker cannot get a fresh allowance by alternating
 * between /login and /refresh.
 */
const authLimiter = buildLimiter({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.authMax,
  message: 'Too many authentication attempts. Please wait before trying again.',
  keyPrefix: 'auth',
  skipSuccessful: true,
  skip: isCredentiallessRefreshProbe,
});

module.exports = { buildLimiter, apiLimiter, authLimiter };
