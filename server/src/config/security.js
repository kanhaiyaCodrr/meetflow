'use strict';

const { config } = require('../config/env');
const helmet = require('helmet');
const { ApiError } = require('../utils/apiError');

/**
 * CORS. The API is fetched from a browser origin with credentials, so in
 * production the allowed list is explicit configuration — never a wildcard.
 *
 * In development we additionally accept any localhost/127.0.0.1 origin and the
 * sandboxed preview host pattern, so `npm run dev` works no matter which port
 * Vite picks or where it is proxied from.
 */
// `Origin` is always `scheme://host[:port]`, so the scheme is part of every
// alternative — a pattern anchored on the bare hostname would never match.
const DEV_ORIGIN_LOOPBACK = '(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?::\\d+)?';
// Sandboxed previews look like https://5173-abc123.e2b.app. Sub-labels are
// allowed because the port prefix and the tenant id are not one label.
const DEV_ORIGIN_PREVIEW_HOST = '(?:[a-z0-9-]+\\.)+e2b\\.app(?::\\d+)?';

const DEV_ORIGIN_PATTERN = new RegExp(
  `^https?:\\/\\/(?:${DEV_ORIGIN_LOOPBACK}|${DEV_ORIGIN_PREVIEW_HOST})$`,
  'i'
);

const PREVIEW_HOST_PATTERN = /^https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?:\.netlify\.app|\.vercel\.app|\.onrender\.com)(?::\d+)?$/i;

function buildCorsOptions() {
  const allowed = new Set(config.allowedOrigins);

  return {
    origin(origin, callback) {
      // No Origin header: same-origin request, curl, or server-to-server call.
      if (!origin) return callback(null, true);
      if (allowed.has(origin) || allowed.has('*')) return callback(null, true);

      // Support wildcard patterns in allowedOrigins (e.g. "https://*.netlify.app")
      const matchedPattern = Array.from(allowed).some((pattern) => {
        if (pattern.includes('*')) {
          const regex = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
          return regex.test(origin);
        }
        return false;
      });
      if (matchedPattern) return callback(null, true);

      // In development or if loopback/preview domain
      if (DEV_ORIGIN_PATTERN.test(origin)) return callback(null, true);
      if (PREVIEW_HOST_PATTERN.test(origin)) return callback(null, true);

      return callback(ApiError.forbidden(`Origin ${origin} is not allowed by CORS`, { code: 'CORS_ORIGIN_DENIED' }));
    },
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['X-Request-Id'],
    credentials: true,
    maxAge: 600,
  };
}

/**
 * Helmet defaults are tuned for a JSON API that also serves media-capable
 * pages later; CSP stays off here because the SPA is served (and hosted)
 * separately from this API.
 */
function buildHelmet() {
  return helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    contentSecurityPolicy: config.isProduction,
    hsts: config.isProduction ? {
      maxAge: 31536000, // 1 year
      includeSubDomains: true,
      preload: true
    } : false,
    noSniff: true,
    frameguard: { action: 'deny' },
    xssFilter: true,
  });
}

module.exports = { buildCorsOptions, buildHelmet };
