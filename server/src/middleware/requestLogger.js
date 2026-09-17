'use strict';

const morgan = require('morgan');
const { config } = require('../config/env');
const logger = require('../utils/logger');

morgan.token('request-id', (req) => req.id ?? '-');
morgan.token('duration', (req) => {
  if (!req.startedAt) return '-';
  return `${Number(process.hrtime.bigint() - req.startedAt) / 1e6}`;
});

/**
 * HTTP access log routed through our structured logger instead of stdout, so
 * log format stays consistent between app and transport logs.
 */
const requestLogger = morgan(':method :url :status :response-time ms :request-id', {
  stream: {
    write: (line) => logger.info(line.trim()),
  },
  skip: (req, res) => {
    // Health probes would drown out real traffic on a busy deployment.
    if (req.path === '/api/system/health' && res.statusCode === 200) return true;
    return config.env === 'test';
  },
});

module.exports = { requestLogger };
