'use strict';

/**
 * Every API response uses one of these two shapes so the client can branch on
 * `success` without parsing status codes:
 *
 *   { success: true,  message, data, timestamp }
 *   { success: false, message, error: { code, details }, timestamp, path }
 */

function sendSuccess(res, { status = 200, message = 'OK', data = null, meta } = {}) {
  const body = {
    success: true,
    message,
    data,
    timestamp: new Date().toISOString(),
  };
  if (meta) body.meta = meta;
  return res.status(status).json(body);
}

function sendError(res, { status = 500, message = 'Internal server error', code = 'INTERNAL_ERROR', details = null, path } = {}) {
  const body = {
    success: false,
    message,
    error: { code, ...(details ? { details } : {}) },
    timestamp: new Date().toISOString(),
  };
  if (path) body.path = path;
  return res.status(status).json(body);
}

module.exports = { sendSuccess, sendError };
