'use strict';

const crypto = require('node:crypto');

/**
 * Attaches a correlation id and a start timestamp to every request. The id is
 * echoed back on the response so a user can quote it when reporting a failure
 * and it can be matched against the server logs.
 */
function requestContext(req, res, next) {
  const incoming = req.headers['x-request-id'];
  // Only reuse externally supplied ids that look like ids (log injection guard).
  req.id =
    typeof incoming === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();

  res.setHeader('X-Request-Id', req.id);
  req.startedAt = process.hrtime.bigint();
  next();
}

module.exports = { requestContext };
