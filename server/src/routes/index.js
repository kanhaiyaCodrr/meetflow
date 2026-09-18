'use strict';

const express = require('express');

const authRoutes = require('./auth.routes');
const meetingRoutes = require('./meeting.routes');
const systemRoutes = require('./system.routes');

/**
 * API surface. Each feature area gets its own router file; this index only
 * mounts them.
 *
 * Every router is mounted at /api/... so the SPA keeps one relative base URL for REST, cookies
 * and the Socket.IO proxy. The socket is not mounted here at all: it shares the HTTP server rather
 * than the Express middleware chain, which is why rate limiting and `requireAuth` have REST
 * counterparts in `src/sockets/` instead of being reused from this file.
 */
const router = express.Router();

router.get('/', (_req, res) => {
  res.status(200).json({
    success: true,
    message: 'MeetFlow API',
    data: {
      docs: '/api/system/meta',
      health: '/api/system/health',
      auth: ['/api/auth/register', '/api/auth/login', '/api/auth/refresh', '/api/auth/logout', '/api/auth/me'],
      meetings: [
        '/api/meetings (POST, GET)',
        '/api/meetings/:code (GET)',
        '/api/meetings/:code/share (GET)',
        '/api/meetings/:code/join (POST)',
        '/api/meetings/:code/leave (POST)',
        '/api/meetings/:code/beat (POST)',
      ],
      system: ['/api/system/health (GET)', '/api/system/meta (GET)', '/api/system/config (GET)', '/api/system/webrtc-config (GET, auth)'],
      // Named here because it is genuinely part of the surface and there is no REST way to
      // discover it: signalling is a websocket upgrade on the same origin, and the deliberate
      // absence of a `/signal` route below is the design, not an omission — REST decides who is in
      // a meeting, the socket decides who can be reached and relays what their browsers exchange.
      realtime: {
        path: '/socket.io',
        auth: 'bearer access token in the handshake payload',
        events: ['meeting:join', 'meeting:leave', 'webrtc:signal', 'participant:state'],
      },
    },
    timestamp: new Date().toISOString(),
  });
});

router.use('/auth', authRoutes);
router.use('/meetings', meetingRoutes);
router.use('/system', systemRoutes);

module.exports = router;
