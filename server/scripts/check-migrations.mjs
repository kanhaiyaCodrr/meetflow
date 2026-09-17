#!/usr/bin/env node
/**
 * Verifies that the committed migration history rebuilds the schema from zero —
 * the check that `migrate status` cannot make, because status only compares
 * revision rows against the current database.
 *
 *   npm run check:migrations
 *   SHADOW_DATABASE_URL=mysql://user:pw@host/db npm run check:migrations
 *
 * With no URL configured it derives `<database>_shadow` from DATABASE_URL and
 * asks Prisma to build it; that needs CREATE privileges. When they are missing,
 * the script prints the grant to run instead of failing opaquely.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

for (const line of readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
  const match = /^(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (match && !(match[1] in process.env)) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
}

const DATABASE_URL = process.env.SHADOW_DATABASE_URL ?? deriveShadow(process.env.DATABASE_URL);

function deriveShadow(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.replace(/^\//, '');
    parsed.pathname = `/${name}_shadow`;
    return parsed.toString();
  } catch {
    return null;
  }
}

if (!DATABASE_URL) {
  console.error('check-migrations: set SHADOW_DATABASE_URL or a valid DATABASE_URL in server/.env');
  process.exit(2);
}

// node_modules/.bin is not guaranteed to exist (it is a generated directory, so
// a fresh install elsewhere may only have the CLI on PATH). Walk up from the
// project, then fall back to PATH — same resolution npm uses for `npm run`.
function resolvePrisma(fromDir) {
  const candidates = [];
  let dir = fromDir;
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(path.join(dir, 'node_modules', '.bin', 'prisma'));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const found = candidates.find((candidate) => existsSync(candidate));
  return found ?? 'prisma';
}
const args = [
  'migrate',
  'diff',
  '--from-migrations',
  'prisma/migrations',
  '--to-schema-datamodel',
  'prisma/schema.prisma',
  '--shadow-database-url',
  DATABASE_URL,
  '--exit-code',
];

const prisma = resolvePrisma(root);
console.log(`building a scratch database from prisma/migrations at ${DATABASE_URL.replace(/:[^:/]*@/, ':***@')}`);

try {
  const output = execFileSync(prisma, args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  console.log(output.trim() || 'No difference detected.');
  console.log('\nPASS  migration history replays to exactly the declared schema');
} catch (error) {
  const message = `${error.stdout ?? ''}${error.stderr ?? ''}${error.message ?? ''}`.trim();
  if (/access denied|does not exist|command denied|create database/i.test(message)) {
    const name = new URL(DATABASE_URL).pathname.replace(/^\//, '');
    const user = new URL(DATABASE_URL).username || 'the app user';
    console.error(
      `\nSKIP  the schema user cannot create the scratch database.\n` +
        `      Run this once as an administrator, then repeat:\n\n` +
        `        CREATE DATABASE IF NOT EXISTS \`${name}\`;\n` +
        `        GRANT ALL PRIVILEGES ON \`${name}\`.* TO '${user}'@'localhost';\n` +
        `        FLUSH PRIVILEGES;\n`
    );
    process.exit(3);
  }
  if (/difference/i.test(message) || error.status === 2) {
    console.error(`\nFAIL  the migrations do not reproduce schema.prisma:\n\n${message}`);
    process.exit(1);
  }
  console.error(`\nFAIL  prisma migrate diff failed:\n\n${message}`);
  process.exit(1);
}
