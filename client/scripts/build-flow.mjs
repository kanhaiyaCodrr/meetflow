import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Bundles the app for the jsdom smoke test (scripts/auth-flow.mjs).
 *
 * Done with esbuild's JS API rather than an npx one-liner because the bundle
 * needs `import.meta.env` substituted — Vite normally does that, and quoting a
 * JSON literal through cmd.exe is where this script would break for you.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(here, '..');
const outfile = path.join(clientRoot, 'node_modules/.cache/meetflow-auth-flow/app.js');

mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [path.join(clientRoot, 'src/main.jsx')],
  outfile,
  bundle: true,
  format: 'iife',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  define: {
    'import.meta.env': JSON.stringify({
      MODE: 'test',
      DEV: false,
      PROD: false,
      VITE_API_URL: '/api',
    }),
  },
  logLevel: 'warning',
});

console.log(`[auth-flow] bundled app → ${path.relative(clientRoot, outfile)}`);
