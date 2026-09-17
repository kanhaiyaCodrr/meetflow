'use strict';

/**
 * Entry point. Order matters: load + validate env, create the Express app,
 * attach Socket.IO to the same HTTP server, then bind.
 *
 * One port for REST and realtime means one origin to configure, one TLS
 * terminator in front of it, and no CORS surprises in production.
 */

const http = require('node:http');

const { config, describeDatabase } = require('./config/env');
const { createApp } = require('./app');
const { initSocketServer } = require('./sockets');
const { disconnectDatabase } = require('./config/prisma');
const logger = require('./utils/logger');

const app = createApp();
const server = http.createServer(app);
const io = initSocketServer(server);

// Expose the io instance to REST controllers (Phase 7+ needs it to fan out
// meeting events that originate from HTTP calls).
app.set('io', io);

server.listen(config.port, () => {
  logger.info('MeetFlow API listening', {
    url: `http://localhost:${config.port}`,
    env: config.env,
    database: describeDatabase(config.databaseUrl),
    saltRounds: config.bcrypt.saltRounds,
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    logger.error(`Port ${config.port} is already in use — stop the other process or change PORT in .env`);
    process.exit(1);
  }
  logger.error('HTTP server error', { message: error.message });
  process.exit(1);
});

let shuttingDown = false;

/** Stops accepting connections, then drains sockets and the DB pool. */
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal} — shutting down`);

  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out after 10s — forcing exit');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  io.close(async () => {
    server.close(async () => {
      try {
        await disconnectDatabase();
        logger.info('Shutdown complete');
        clearTimeout(forceExit);
        process.exit(0);
      } catch (error) {
        logger.error('Error during shutdown', { message: error.message });
        process.exit(1);
      }
    });
  });
}

['SIGINT', 'SIGTERM'].forEach((signal) => process.on(signal, () => shutdown(signal)));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', {
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception — exiting', { message: error.message, stack: error.stack });
  shutdown('uncaughtException');
});

module.exports = { app, server, io };
