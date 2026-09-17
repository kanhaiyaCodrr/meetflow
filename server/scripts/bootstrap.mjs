#!/usr/bin/env node
/**
 * Dev bootstrap — makes `cp .env.example .env` unnecessary and creates the
 * MySQL schema if it does not exist yet.
 *
 *   npm run setup                  uses DB admin creds from DBA_* env vars
 *   DBA_USER=root DBA_PASSWORD=... npm run setup
 *
 * It refuses to run against a production NODE_ENV and never prints passwords.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const envPath = path.join(serverRoot, '.env');
const examplePath = path.join(serverRoot, '.env.example');

function log(step, message) {
  console.log(`[setup] ${step ? `${step}: ` : ''}${message}`);
}

function fail(message, hint) {
  console.error(`[setup] ERROR ${message}`);
  if (hint) console.error(`[setup]        ${hint}`);
  process.exit(1);
}

// ---------------------------------------------------------------- .env file
function createEnvFile() {
  if (fs.existsSync(envPath)) {
    log('env', `.env already exists — leaving it untouched`);
    return fs.readFileSync(envPath, 'utf8');
  }
  if (!fs.existsSync(examplePath)) {
    fail('.env.example is missing', 'the repository copy may be incomplete');
  }

  let contents = fs.readFileSync(examplePath, 'utf8');

  // Fill the secret slots so a fresh clone runs without extra steps.
  contents = contents.replace(
    /^JWT_SECRET=$/m,
    `JWT_SECRET=${crypto.randomBytes(32).toString('hex')}`
  );

  fs.writeFileSync(envPath, contents, { mode: 0o600 });
  log('env', 'created .env from .env.example with a freshly generated JWT_SECRET');
  return contents;
}

// ----------------------------------------------------------- database create
function parseMysqlUrl(url) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
  };
}

/**
 * A brand new MySQL instance has no schema, and `prisma migrate dev` will not
 * create the database itself unless the server grants it. We try to CREATE
 * DATABASE with the app user; if that is refused we fall back to a DBA user
 * supplied through DBA_USER/DBA_PASSWORD (or the local root socket).
 */
async function ensureDatabase(target) {
  let mysql2;
  try {
    ({ default: mysql2 } = await import('mysql2/promise'));
  } catch {
    log('database', 'mysql2 unavailable — create the schema manually:');
    log('database', `  CREATE DATABASE \`${target.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
    return;
  }

  const attempts = [
    { label: 'app user', user: target.user, password: target.password },
  ];
  if (process.env.DBA_USER) {
    attempts.unshift({
      label: 'DBA user',
      user: process.env.DBA_USER,
      password: process.env.DBA_PASSWORD ?? '',
    });
  }

  for (const attempt of attempts) {
    let connection;
    try {
      connection = await mysql2.createConnection({
        host: target.host,
        port: target.port,
        user: attempt.user,
        password: attempt.password,
        multipleStatements: false,
      });
      // Identifier comes from our own .env, still backtick-escaped.
      const quoted = target.database.replace(/`/g, '``');
      await connection.query(
        `CREATE DATABASE IF NOT EXISTS \`${quoted}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
      log('database', `schema \`${target.database}\` is present (checked as ${attempt.label})`);
      return;
    } catch (error) {
      log('database', `${attempt.label} could not create the schema (${error.code || error.message})`);
    } finally {
      await connection?.end().catch(() => {});
    }
  }

  fail(
    'could not create the database automatically',
    `run manually: mysql -u root -e 'CREATE DATABASE \`${target.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;' then re-run npm run setup`
  );
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    fail('refusing to bootstrap a production environment', 'this script writes a .env with dev defaults');
  }

  const contents = createEnvFile();
  const line = contents.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
  if (!line) fail('DATABASE_URL missing from .env', 'add it and re-run');

  const url = line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, '');
  const target = parseMysqlUrl(url);
  log('database', `target ${target.host}:${target.port}/${target.database} as ${target.user}`);

  await ensureDatabase(target);

  log('', 'next steps:');
  log('', '  npm run prisma:migrate   # create tables from prisma/schema.prisma');
  log('', '  npm run dev              # start the API + Socket.IO server');
}

main().catch((error) => fail(error.message));
