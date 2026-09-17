'use strict';

const { ApiError } = require('../utils/apiError');

/**
 * Zod-powered request validation.
 *
 * `validate('body', schema)` replaces the parsed payload on `req.body` so
 * controllers receive trimmed, lower-cased, type-coerced values and nothing
 * else — the shape a service is handed is exactly the shape the schema allows.
 *
 * Failures become a 400 whose `error.details.fields` maps each field to its
 * message, which is what the forms on the client render inline.
 */
function validate(target, schema) {
  return function validateMiddleware(req, _res, next) {
    const result = schema.safeParse(req[target] ?? {});

    if (result.success) {
      req[target] = result.data;
      return next();
    }

    const fields = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join('.') || target;
      // First message per field wins: it is the one the user can act on.
      if (!fields[key]) fields[key] = issue.message;
    }

    return next(
      ApiError.badRequest('Some fields need attention', {
        code: 'VALIDATION_FAILED',
        details: { fields },
      })
    );
  };
}

module.exports = { validate };
