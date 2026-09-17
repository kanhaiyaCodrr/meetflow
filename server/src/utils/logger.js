'use strict';

/**
 * Structured logger. Deliberately dependency-free: level filtering, single-line
 * JSON in production, human-readable output in development, and automatic
 * masking of credential-looking fields.
 */

const { config } = require('../config/env');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const activeLevel = LEVELS[config.logLevel] ?? LEVELS.info;

const SENSITIVE_KEYS =
  /^(password|passwordhash|passwd|token|refreshtoken|accesstoken|authorization|cookie|secret|jwtsecret|databaseurl|apikey|api_key)$/i;

function redactValue(key, value) {
  if (SENSITIVE_KEYS.test(key)) return '[redacted]';
  return value;
}

function sanitize(payload, depth = 0) {
  if (depth > 4 || payload === null || payload === undefined) return payload;
  if (Array.isArray(payload)) return payload.map((item) => sanitize(item, depth + 1));
  if (typeof payload !== 'object') return payload;
  if (payload instanceof Error) {
    return { name: payload.name, message: payload.message };
  }

  const clean = {};
  for (const [key, value] of Object.entries(payload)) {
    clean[key] = redactValue(key, sanitize(value, depth + 1));
  }
  return clean;
}

function emit(level, message, meta) {
  if (LEVELS[level] < activeLevel) return;

  const time = new Date().toISOString();
  if (config.isProduction) {
    const line = { time, level, message, ...(meta ? sanitize(meta) : {}) };
    process.stdout.write(`${JSON.stringify(line)}\n`);
    return;
  }

  const suffix = meta ? ` ${JSON.stringify(sanitize(meta))}` : '';
  process.stdout.write(`${time} ${level.toUpperCase().padEnd(5)} ${message}${suffix}\n`);
}

module.exports = {
  debug: (message, meta) => emit('debug', message, meta),
  info: (message, meta) => emit('info', message, meta),
  warn: (message, meta) => emit('warn', message, meta),
  error: (message, meta) => emit('error', message, meta),
  sanitize,
};
