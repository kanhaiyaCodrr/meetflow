'use strict';

/**
 * Operational error that carries an HTTP status and a machine-readable code.
 * Anything thrown inside a route is converted to a safe JSON response by the
 * error middleware — `expose` distinguishes "meant for the client" from
 * "log it, send a generic 500".
 */

class ApiError extends Error {
  constructor(
    statusCode,
    message,
    { code = 'ERROR', details = null, cause = undefined, expose } = {}
  ) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    // 4xx messages are always for the client. 5xx are hidden unless the thrower
    // opted in explicitly (e.g. a readiness probe reporting "database down").
    this.expose = expose ?? statusCode < 500;
    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message = 'Bad request', options) {
    return new ApiError(400, message, { code: 'BAD_REQUEST', ...options });
  }

  static unauthorized(message = 'Authentication required', options) {
    return new ApiError(401, message, { code: 'UNAUTHORIZED', ...options });
  }

  static forbidden(message = 'Not allowed', options) {
    return new ApiError(403, message, { code: 'FORBIDDEN', ...options });
  }

  static notFound(message = 'Resource not found', options) {
    return new ApiError(404, message, { code: 'NOT_FOUND', ...options });
  }

  static conflict(message = 'Resource already exists', options) {
    return new ApiError(409, message, { code: 'CONFLICT', ...options });
  }

  static tooManyRequests(message = 'Too many requests', options) {
    return new ApiError(429, message, { code: 'RATE_LIMITED', ...options });
  }

  static internal(message = 'Internal server error', options) {
    return new ApiError(500, message, { code: 'INTERNAL_ERROR', ...options, expose: false });
  }

  static serviceUnavailable(message = 'Service unavailable', options) {
    return new ApiError(503, message, { code: 'SERVICE_UNAVAILABLE', expose: true, ...options });
  }
}

module.exports = { ApiError };
