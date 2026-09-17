'use strict';

const { Prisma } = require('@prisma/client');
const { ApiError } = require('../utils/apiError');
const { sendError } = require('../utils/apiResponse');
const logger = require('../utils/logger');

/** Translates framework/driver errors into a predictable ApiError. */
function normalizeError(error) {
  if (error instanceof ApiError) return error;

  // Prisma: record not found / unique constraint / FK violation / bad input
  if (error instanceof Prisma.PrismaClientInitializationError) {
    // MySQL is down, unreachable or misconfigured: an operator-facing 503, not
    // an "internal error". The driver's message names host/port, which is safe
    // for a self-hosted deployment and far more useful than a generic 500.
    return new ApiError(503, 'The database is unreachable', {
      code: 'DATABASE_UNREACHABLE',
      expose: true,
      details: { reason: error.message.split('\n').filter(Boolean).pop() },
    });
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    switch (error.code) {
      case 'P2002':
        return new ApiError(409, 'A record with these values already exists', {
          code: 'DUPLICATE_VALUE',
          details: { fields: error.meta?.target },
        });
      case 'P2003':
        return new ApiError(400, 'Related record does not exist', { code: 'FK_CONSTRAINT' });
      case 'P2025':
        return new ApiError(404, 'Resource not found', { code: 'NOT_FOUND' });
      default:
        return ApiError.internal('Database request failed', { code: `DB_${error.code}` });
    }
  }

  if (error instanceof Prisma.PrismaClientValidationError) {
    return new ApiError(400, 'Invalid data sent to the database layer', { code: 'INVALID_DATA' });
  }

  if (error?.type === 'entity.too.large') {
    return new ApiError(413, 'Request body is too large', { code: 'PAYLOAD_TOO_LARGE' });
  }

  if (error?.type === 'entity.parse.failed') {
    return new ApiError(400, 'Request body is not valid JSON', { code: 'INVALID_JSON' });
  }

  if (error?.name === 'JsonWebTokenError' || error?.name === 'NotBeforeError') {
    return new ApiError(401, 'Invalid authentication token', { code: 'TOKEN_INVALID' });
  }

  if (error?.name === 'TokenExpiredError') {
    return new ApiError(401, 'Authentication token has expired', { code: 'TOKEN_EXPIRED' });
  }

  if (error?.code === 'ECONNREFUSED' || error?.code === 'ETIMEDOUT') {
    return new ApiError(503, 'A required service is unreachable', { code: 'UPSTREAM_UNAVAILABLE' });
  }

  return ApiError.internal(error?.message || 'Internal server error');
}

/**
 * Terminal error middleware. 5xx details are logged with a stack but never
 * leaked to the client.
 */
function errorHandler(error, req, res, _next) {
  const normalized = normalizeError(error);

  const logMeta = {
    method: req.method,
    path: req.originalUrl,
    statusCode: normalized.statusCode,
    code: normalized.code,
    ip: req.ip,
  };

  if (normalized.statusCode >= 500) {
    logger.error(normalized.message, { ...logMeta, stack: error?.stack });
  } else {
    logger.warn('Request rejected', logMeta);
  }

  if (res.headersSent) {
    // Response already streaming: hand over to Express' default handler.
    return _next(error);
  }

  return sendError(res, {
    status: normalized.statusCode,
    message: normalized.expose ? normalized.message : 'Something went wrong on our side. Please try again.',
    code: normalized.code,
    details: normalized.expose ? normalized.details : null,
    path: req.originalUrl,
  });
}

module.exports = { errorHandler, normalizeError };
