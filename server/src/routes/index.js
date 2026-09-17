'use strict';

const express = require('express');

const authRoutes = require('./auth.routes');
const meetingRoutes = require('./meeting.routes');
const systemRoutes = require('./system.routes');

/**
 * API surface. Each feature area gets its own router file; this index only
 * mounts them.
 *
 * Every router is mounted at /api/... so the SPA keeps one relative base URL for REST,
 * cookies and (from Phase 7) the Socket.IO proxy.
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
    },
    timestamp: new Date().toISOString(),
  });
});

router.use('/auth', authRoutes);
router.use('/meetings', meetingRoutes);
router.use('/system', systemRoutes);

module.exports = router;
