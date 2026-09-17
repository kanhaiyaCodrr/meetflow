'use strict';

const os = require('node:os');
const { config, describeDatabase } = require('../config/env');
const { pingDatabase } = require('../config/prisma');

const startedAt = Date.now();

/** Non-throwing database probe used by both /health and /ready. */
async function checkDatabase() {
  try {
    const t0 = process.hrtime.bigint();
    await pingDatabase();
    const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
    return { status: 'up', latencyMs: Number(latencyMs.toFixed(2)) };
  } catch (error) {
    // Driver messages embed hostnames/ports/credentials; report only the
    // category and the masked target instead.
    return {
      status: 'down',
      reason:
        error.code === 'P1001' || error.constructor?.name === 'PrismaClientInitializationError'
          ? 'unreachable'
          : 'query failed',
      target: describeDatabase(config.databaseUrl),
    };
  }
}

function buildRuntimeSnapshot() {
  const memory = process.memoryUsage();
  return {
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    pid: process.pid,
    nodeVersion: process.version,
    platform: `${os.type()}/${os.arch()}`,
    memory: {
      rssMb: Number((memory.rss / 1024 / 1024).toFixed(1)),
      heapUsedMb: Number((memory.heapUsed / 1024 / 1024).toFixed(1)),
    },
  };
}

/**
 * Deployment facts that are safe to expose. Never include the connection
 * string, credentials or the JWT secret — only the masked host/database.
 */
function buildConfigSnapshot() {
  return {
    environment: config.env,
    apiPort: config.port,
    database: describeDatabase(config.databaseUrl),
    allowedOrigins: config.allowedOrigins,
    iceServerCount: config.webrtc.iceServers.length,
    rateLimit: {
      windowMs: config.rateLimit.windowMs,
      max: config.rateLimit.max,
      authMax: config.rateLimit.authMax,
    },
    jwtSecretSource: config.jwt.usesGeneratedSecret ? 'generated-per-process' : 'environment',
  };
}

module.exports = { checkDatabase, buildRuntimeSnapshot, buildConfigSnapshot };
