'use strict';

const { asyncHandler } = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const { ApiError } = require('../utils/apiError');
const { prisma } = require('../config/prisma');
const { config } = require('../config/env');
const systemService = require('../services/system.service');
const participantService = require('../services/participant.service');

const { readFileSync } = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));

// Bump only when the response envelope changes shape, since clients branch on it.
const RESPONSE_FORMAT = 1;
// Advisory only: the client never changes behaviour based on it. Bumped for Phase 7, which adds
// the signalling transport (on /socket.io, not in this list of REST routes — see the note in
// routes/index.js); the number exists so a deployment can be read from /api/system/meta without
// reading the changelog.
const PHASE = 7;

/**
 * Liveness/readiness in one cheap call. Returns 503 when MySQL is unreachable
 * so a load balancer can pull the instance out of rotation.
 */
const health = asyncHandler(async (_req, res) => {
  const database = await systemService.checkDatabase();
  const healthy = database.status === 'up';

  if (!healthy) {
    throw ApiError.serviceUnavailable('API is up but the database is unreachable', {
      details: { database },
    });
  }

  return sendSuccess(res, {
    message: 'API and database are healthy',
    data: {
      status: 'ok',
      version: pkg.version,
      responseFormat: RESPONSE_FORMAT,
      phase: PHASE,
      database,
      runtime: systemService.buildRuntimeSnapshot(),
    },
  });
});

/**
 * Deployment facts the SPA can branch on. `phase` is advisory (it drives the
 * roadmap copy), `endpoints` is what actually exists — kept in sync by hand,
 * because a list a test does not check would drift within a phase.
 */
const meta = asyncHandler(async (_req, res) => {
  return sendSuccess(res, {
    data: {
      name: 'MeetFlow API',
      version: pkg.version,
      responseFormat: RESPONSE_FORMAT,
      phase: PHASE,
      serverTime: new Date().toISOString(),
      endpoints: [
        '/api/auth/register',
        '/api/auth/login',
        '/api/auth/refresh',
        '/api/auth/logout',
        '/api/auth/me',
        '/api/meetings',
        '/api/meetings/:code',
        '/api/meetings/:code/share',
        '/api/meetings/:code/join',
        '/api/meetings/:code/leave',
        '/api/meetings/:code/beat',
        '/api/system/webrtc-config',
        '/api/system/health',
        '/api/system/meta',
        '/api/system/config',
        '/api/system/db/tables',
      ],
    },
  });
});

const configInfo = asyncHandler(async (_req, res) => {
  return sendSuccess(res, { data: systemService.buildConfigSnapshot() });
});

/**
 * Proves the Prisma <-> MySQL wiring: lists the tables in the schema and the
 * row count per table. Development only — never exposed in production.
 */
const databaseTables = asyncHandler(async (_req, res) => {
  if (!config.isDevelopment) {
    throw new ApiError(403, 'This endpoint is disabled outside development', { code: 'DEV_ONLY' });
  }

  const rows = await prisma.$queryRaw`
    SELECT table_name AS tableName, table_rows AS approxRowCount
    FROM information_schema.tables
    WHERE table_schema = DATABASE()
    ORDER BY table_name
  `;

  return sendSuccess(res, {
    data: {
      tables: rows.map((row) => ({
        // Prisma returns raw column names as declared; normalise casing.
        name: row.tableName ?? row.TABLE_NAME,
        approxRows: Number(row.approxRowCount ?? row.TABLE_ROWS ?? 0),
      })),
    },
  });
});

/**
 * Everything the SPA needs in order to build a peer connection, resolved here:
 *
 * - `iceServers` come from `WEBRTC_ICE_SERVERS`, so adding TURN credentials in
 *   Phase 13 is a deploy-time change and never a frontend edit. The list can carry
 *   a shared secret in a `turn:` username, so unlike the public `config` snapshot it
 *   is served behind `requireAuth` and never cached.
 * - `room` publishes the capacity and liveness numbers the membership rules use, so
 *   the client's heartbeat cadence cannot silently drift from the server's window.
 */
const webrtcConfig = asyncHandler(async (_req, res) => {
  // Same rule as /share: the payload is per-session and a proxy must never keep a
  // relay credential around after the call that needed it.
  res.setHeader('Cache-Control', 'private, no-store');

  return sendSuccess(res, {
    message: 'WebRTC configuration ready',
    data: participantService.webrtcConfig(config.webrtc.iceServers),
  });
});

module.exports = { health, meta, configInfo, databaseTables, webrtcConfig };
