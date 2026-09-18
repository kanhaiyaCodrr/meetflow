'use strict';

/**
 * Socket.IO bootstrap.
 *
 * This file owns *transport* concerns only: attaching to the HTTP server, CORS,
 * heartbeat tuning, per-socket hygiene (which since Phase 7 includes the session
 * check on the handshake) and dispatching to feature handlers. Meeting signalling
 * logic lives in ./registry.js and the handlers it registers, so that the realtime
 * layer never mixes with the REST layer.
 *
 * One HTTP server, one port: `server.js` passes the same instance Express listens on, which is
 * why nothing here needs its own CORS rule or its own origin story — the allowlist the API uses
 * is this transport's allowlist, and the preview/deploy proxy that forwards `/api` also forwards
 * `/socket.io`.
 */

const { Server } = require('socket.io');

const { config } = require('../config/env');
const { buildCorsOptions } = require('../config/security');
const logger = require('../utils/logger');
const { requireAuthenticatedSocket } = require('./socketAuth');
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

  // Transport hygiene, and it has to be a namespace middleware rather than a check inside a
  // handler: a handler only ever runs *after* a connection exists, and by then an unauthenticated
  // stranger has already been given an id, a place in the room list and a fan-out channel.
  // Phase 6 could live without it (no feature used the transport); since Phase 7 that fan-out is
  // other people's calls, so every connection is authenticated before any event is delivered.
  io.use(requireAuthenticatedSocket);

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
