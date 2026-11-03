'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');

const { buildCorsOptions, buildHelmet } = require('./config/security');
const { requestContext } = require('./middleware/requestContext');
const { requestLogger } = require('./middleware/requestLogger');
const { apiLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler } = require('./middleware/notFoundHandler');
const { errorHandler } = require('./middleware/errorHandler');
const apiRoutes = require('./routes');

/**
 * Express app factory. Kept free of `listen()` so tests and the Socket.IO
 * bootstrap in server.js can consume the same app.
 */
function createApp() {
  const app = express();

  // Required for correct client IPs (rate limiting, logs) behind nginx/Cloudflare.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(buildHelmet());
  app.use(cors(buildCorsOptions()));
  app.use(requestContext);
  app.use(requestLogger);

  // Body limits are deliberately small: this API carries metadata, never media.
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  // Only /api/auth reads cookies (the refresh token); parsing after the body
  // limiters keeps that surface as small as the rest of the API.
  app.use(cookieParser());

  // Browsers request this automatically; answer it instead of logging a 404.
  app.get('/favicon.ico', (_req, res) => res.status(204).end());

  // Unversioned liveness target for container/PaaS health checks.
  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));

  // Detailed health check with database connectivity (for monitoring)
  app.get('/health/detailed', async (_req, res, next) => {
    try {
      const { prisma } = require('./config/prisma');
      await prisma.$queryRaw`SELECT 1`;
      res.status(200).json({
        status: 'ok',
        database: 'connected',
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(503).json({
        status: 'degraded',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      });
    }
  });

  app.use('/api', apiLimiter, apiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
