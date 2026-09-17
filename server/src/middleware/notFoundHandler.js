'use strict';

const { ApiError } = require('../utils/apiError');

/** 404 for unmatched /api paths — runs after every router. */
function notFoundHandler(req, res, next) {
  next(
    ApiError.notFound(`No route matches ${req.method} ${req.originalUrl}`, {
      code: 'ROUTE_NOT_FOUND',
    })
  );
}

module.exports = { notFoundHandler };
