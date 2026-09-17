'use strict';

/**
 * Socket.IO bootstrap.
 *
 * This file owns *transport* concerns only: attaching to the HTTP server, CORS,
 * heartbeat tuning, per-socket hygiene and dispatching to feature handlers.
 * Meeting signalling logic lives in ./registry.js (and, from Phase 6/7, in the
 * room/meeting handlers it registers) so that the realtime layer never mixes
 * with the REST layer.
 */

const { Server } = require('socket.io');

const { config } = require('../config/env');
const { buildCorsOptions } = require('../config/security');
const logger = require('../utils/logger');
const { registerSocketHandlers } = require('./registry');

function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    // Same allowlist as the REST API.
    cors: buildCorsOptions(),
    path: '/socket.io',
    // Values tuned for video calls: a peer that stops responding (tab crash,
    // network drop) should leave the room quickly so others stop waiting.
    pingInterval: 10_000,
    pingTimeout: 20_000,
    connectionStateRecovery: {},
    maxHttpBufferSize: 1e6,
    transports: ['websocket', 'polling'],
  });

  io.on('connection', (socket) => {
    logger.debug('Socket connected', { socketId: socket.id, origin: socket.handshake.headers.origin });

    // Transport-level round trip. Used by the client's connection status
    // indicator and by the Phase 1 diagnostics page.
    socket.emit('server:connected', {
      socketId: socket.id,
      serverTime: new Date().toISOString(),
      environment: config.env,
    });

    socket.on('disconnect', (reason) => {
      logger.debug('Socket disconnected', { socketId: socket.id, reason });
    });
  });

  // A rejected handshake (e.g. origin not in the CORS allowlist) otherwise
  // fails silently in the browser; surface it in the server log instead.
  io.on('connect_error', (error) => {
    logger.warn('Socket handshake rejected', { message: error.message });
  });

  registerSocketHandlers(io);

  logger.info('Socket.IO ready', { path: '/socket.io', allowedOrigins: config.allowedOrigins.length });
  return io;
}

module.exports = { initSocketServer };
