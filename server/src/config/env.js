'use strict';

/**
 * Loads, validates and normalises every process-level configuration once,
 * at boot. Nothing else in the codebase reads `process.env` directly, so a
 * missing/typo'd variable fails fast at startup instead of at request time.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const dotenv = require('dotenv');
const { z } = require('zod');

const rootDir = path.resolve(__dirname, '..', '..');

dotenv.config({
  path: path.join(rootDir, '.env'),
  quiet: true,
  override: false,
});

const isProduction = process.env.NODE_ENV === 'production';

/**
 * JWT_SECRET is optional in development (a throwaway secret is generated and
 * logged) but mandatory in production, where a predictable secret = anyone can
 * mint valid tokens.
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    DATABASE_URL: z
      .string()
      .url('DATABASE_URL must be a valid MySQL URL (mysql://user:pass@host:3306/db)')
      .refine((value) => value.startsWith('mysql://'), {
        message: 'DATABASE_URL must use the mysql:// protocol — this project is MySQL-only',
      }),

    CLIENT_URL: z.string().min(1).default('http://localhost:5173'),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters').optional(),
    JWT_EXPIRES_IN: z.string().default('15m'),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
    BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

    WEBRTC_ICE_SERVERS: z.string().optional(),

    /**
     * How many live seats one meeting holds. Phase 7 turns the call into a mesh, so this stops being
     * a constant inside the membership service: a full mesh costs every participant one connection
     * per roommate, which is a capacity the operator decides and the browser pays for. The ceiling
     * is deliberately low and honest — eight is where a laptop-driven mesh stops being a call — and
     * the value is published to clients through `/api/system/webrtc-config`, so the room's own idea
     * of "full" is never a client guess.
     */
    MEETING_MAX_PARTICIPANTS: z.coerce.number().int().min(2).max(8).default(4),

    // Refresh-token cookie. `auto` means Secure whenever the API itself is not
    // being run over plain http, which keeps local http://localhost working
    // while refusing to send the cookie in cleartext on a real deployment.
    COOKIE_NAME: z.string().min(4).default('meetflow.refresh'),
    COOKIE_PATH: z.string().default('/api/auth'),
    COOKIE_SECURE: z.enum(['auto', 'always', 'never']).default('auto'),
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none', 'auto']).default('auto'),

    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),

    /**
     * Origin meeting links (and therefore QR payloads) are built from. Optional:
     * it falls back to the first CLIENT_URL, so a local setup needs no extra
     * variable. A path is allowed (`https://host/meetflow`) for subfolder
     * deployments; only the trailing slash is irrelevant and gets removed.
     */
    PUBLIC_APP_URL: z
      .string()
      .trim()
      .url('PUBLIC_APP_URL must be an absolute URL, e.g. https://meet.example.com')
      .refine((value) => /^https?:\/\//i.test(value), {
        message: 'PUBLIC_APP_URL must be http(s) — a QR code must not encode another scheme',
      })
      .optional(),

    // Scannable QR output. 512px at ECC level M survives a phone camera at arm's
    // length and a printed A4 poster; both are cheap to change per deployment.
    QR_SIZE: z.coerce.number().int().min(256).max(1024).default(512),
    QR_MARGIN_MODULES: z.coerce.number().int().min(2).max(8).default(4),
    QR_ERROR_CORRECTION: z.enum(['L', 'M', 'Q', 'H']).default('M'),
  })
  .superRefine((value, ctx) => {
    if (isProduction && !value.JWT_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET is required when NODE_ENV=production',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  // Deliberately no stack: only the actionable part is printed.
  console.error(`\n[config] Invalid environment configuration:\n${details}\n`);
  console.error(`[config] Copy server/.env.example to server/.env and fill the values.\n`);
  process.exit(1);
}

const raw = parsed.data;

let generatedDevSecret = null;
if (!raw.JWT_SECRET) {
  generatedDevSecret = crypto.randomBytes(32).toString('hex');
}

const ICE_FALLBACK = [{ urls: ['stun:stun.l.google.com:19302'] }];
const ICE_URL_SCHEME = /^(?:stuns?|turns?):\S+$/i;

/**
 * Why one entry cannot be used, or `null` when it can.
 *
 * `RTCIceServer` has exactly one required key — `urls` — and a browser rejects the
 * whole configuration inside its constructor, which is why an unusable entry has to be
 * named here rather than delivered: `iceServers` is operator data, and every participant
 * in the meeting would otherwise be told their own browser failed. The reason strings are
 * written to be actionable, and only the entry's *index* is ever printed — these objects
 * carry TURN credentials, and printing one would copy the credential into the log file.
 */
function describeIceEntry(entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return 'each entry must be an object like { "urls": "stun:…" }';
  }
  if (entry.url !== undefined && entry.urls === undefined) {
    return 'the key is `urls`, not `url`';
  }
  if (entry.urls === undefined) return 'no `urls` key';

  const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
  if (urls.length === 0) return '`urls` is empty';
  if (urls.some((url) => typeof url !== 'string' || url.trim() === '')) return 'every URL must be a non-empty string';
  if (urls.some((url) => !ICE_URL_SCHEME.test(url.trim()))) {
    return 'URLs must start with stun:, stuns:, turn: or turns:';
  }
  if (entry.username !== undefined && typeof entry.username !== 'string') return '`username` must be a string';
  if (entry.credential !== undefined && typeof entry.credential !== 'string') return '`credential` must be a string';

  return null;
}

/**
 * The list handed to every `RTCPeerConnection`, checked at boot. Unusable entries are
 * dropped and named; if nothing survives, the documented STUN default is used rather
 * than `null`, because a silently empty configuration is a call that fails on the far
 * side of the world and looks fine locally.
 */
function parseIceServers(value) {
  if (!value) return [...ICE_FALLBACK];

  let servers;
  try {
    servers = JSON.parse(value);
  } catch {
    console.error('[config] WEBRTC_ICE_SERVERS is not valid JSON — falling back to STUN only');
    return [...ICE_FALLBACK];
  }

  if (!Array.isArray(servers) || servers.length === 0) {
    console.error('[config] WEBRTC_ICE_SERVERS must be a non-empty JSON array of { "urls": … } objects — falling back to STUN only');
    return [...ICE_FALLBACK];
  }

  const usable = servers.filter((entry, index) => {
    const reason = describeIceEntry(entry);
    if (reason) console.error(`[config] WEBRTC_ICE_SERVERS[${index}] ignored: ${reason}`);
    return !reason;
  });

  if (usable.length === 0) {
    console.error('[config] WEBRTC_ICE_SERVERS named no usable server — falling back to STUN only');
    return [...ICE_FALLBACK];
  }

  return usable;
}

const config = Object.freeze({
  env: raw.NODE_ENV,
  isProduction,
  isDevelopment: raw.NODE_ENV !== 'production',
  port: raw.PORT,
  logLevel: raw.LOG_LEVEL,
  rootDir,

  databaseUrl: raw.DATABASE_URL,
  /** Origins allowed by CORS, plus the Vite dev server used during development. */
  allowedOrigins: raw.CLIENT_URL.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),

  jwt: Object.freeze({
    secret: raw.JWT_SECRET ?? generatedDevSecret,
    usesGeneratedSecret: Boolean(generatedDevSecret),
    expiresIn: raw.JWT_EXPIRES_IN,
    refreshExpiresIn: raw.JWT_REFRESH_EXPIRES_IN,
    issuer: 'meetflow-api',
    audience: 'meetflow-web',
  }),

  bcrypt: Object.freeze({ saltRounds: raw.BCRYPT_SALT_ROUNDS }),

  cookie: Object.freeze({
    name: raw.COOKIE_NAME,
    path: raw.COOKIE_PATH,
    // Only the refresh endpoint reads it, so scoping the cookie to that path
    // keeps it off every other API call (and out of logs for unrelated routes).
    secure: raw.COOKIE_SECURE,
    sameSite: raw.COOKIE_SAMESITE,
  }),

  webrtc: Object.freeze({
    iceServers: parseIceServers(raw.WEBRTC_ICE_SERVERS),
  }),

  room: Object.freeze({
    capacity: raw.MEETING_MAX_PARTICIPANTS,
  }),

  rateLimit: Object.freeze({
    windowMs: raw.RATE_LIMIT_WINDOW_MS,
    max: raw.RATE_LIMIT_MAX,
    authMax: raw.AUTH_RATE_LIMIT_MAX,
  }),

  /** Origin the browser is served from; used for meeting links and QR payloads. */
  publicAppUrl: normalizePublicOrigin(raw.PUBLIC_APP_URL || raw.CLIENT_URL.split(',')[0]),

  qr: Object.freeze({
    size: raw.QR_SIZE,
    marginModules: raw.QR_MARGIN_MODULES,
    errorCorrectionLevel: raw.QR_ERROR_CORRECTION,
  }),
});

/**
 * Meeting URLs are built by appending `/meet/CODE`, so any trailing slash has to
 * go — `https://host//meet/ABC` is a different string from `https://host/meet/ABC`
 * to a cache, a proxy and a QR decoder. Every trailing slash is stripped, not
 * just one, because `https://host//` is a real typo in hand-edited env files.
 */
function normalizePublicOrigin(value) {
  const trimmed = String(value ?? '').trim();
  const stripped = trimmed.replace(/\/+$/, '');
  // `https://host/` normalises to `https://host` either way; an empty remainder
  // means the config was just a scheme+host with a slash, which is fine.
  return stripped.length > 0 ? stripped : trimmed;
}

if (config.jwt.usesGeneratedSecret) {
  console.warn(
    '[config] JWT_SECRET is not set — using a random secret for this process only. ' +
      'Tokens will be invalidated on restart. Set JWT_SECRET in server/.env.'
  );
}

/** Exposes the DB host/name for logs without ever printing credentials. */
function describeDatabase(url) {
  try {
    const parsedUrl = new URL(url);
    return `${parsedUrl.host}${parsedUrl.pathname}`;
  } catch {
    return '(unparseable DATABASE_URL)';
  }
}

module.exports = { config, describeDatabase, describeIceEntry, parseIceServers, rootDir, fs };
