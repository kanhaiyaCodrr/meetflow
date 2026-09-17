'use strict';

/**
 * Single shared PrismaClient. One client per process so the underlying MySQL
 * pool is reused by every request instead of being recreated.
 */

const { PrismaClient } = require('@prisma/client');
const { config } = require('./env');

const prisma = new PrismaClient({
  log: config.isDevelopment ? ['warn', 'error'] : ['error'],
  // Explicit override keeps the CLI-generated env lookup and the runtime in sync.
  datasourceUrl: config.databaseUrl,
});

/** Used by /api/health and by readiness probes. */
async function pingDatabase() {
  await prisma.$queryRaw`SELECT 1`;
  return true;
}

async function disconnectDatabase() {
  await prisma.$disconnect();
}

module.exports = { prisma, pingDatabase, disconnectDatabase };
