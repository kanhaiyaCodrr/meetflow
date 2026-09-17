import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFlow, requireApp } from './flow-harness.mjs';

/**
 * Phase 2 acceptance flow: register → protected dashboard → reload (silent
 * refresh) → sign out → protected route → sign back in, driven through the real
 * React bundle inside JSDOM against the Vite proxy and the live API.
 *
 * Every assertion inspects real DOM, real cookies and real HTTP responses. JSDOM
 * is chosen deliberately over a headless browser: this sandbox has no
 * Chrome/Playwright binary, and the parts under test — React state, the router,
 * the axios layer with its real XHR adapter, the cookie jar and httpOnly
 * handling — are exactly the parts JSDOM executes faithfully. It does not cover
 * media queries, focus-visible styling or getUserMedia (Phase 5).
 *
 * Ordering matters: the session-contract probes at the end rotate and revoke the
 * stored refresh token, so running them earlier would make the app's own silent
 * refresh fail for the wrong reason.
 *
 * The flow deliberately submits bad credentials once, so it consumes one slot of
 * the API's auth rate limiter (10 failures / 15 min, in-memory, per address). Run
 * it a dozen times in a row and registration itself starts failing with "Too many
 * authentication attempts" — that is the limiter working, not a broken test. Restart
 * the API to clear it, or raise AUTH_RATE_LIMIT_MAX in server/.env for a soak run.
 *
 * Each run leaves one @dev.meetflow.test account behind: deleting an account is
 * not a product feature, and inventing a DELETE endpoint to tidy a test row would
 * be worse than the row.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.join(here, '../node_modules/.cache/meetflow-auth-flow/app.js');
const ORIGIN = process.env.AUTH_FLOW_ORIGIN ?? 'http://127.0.0.1:5173';
const AUTH_URL = `${ORIGIN}/api/auth`;
const COOKIE = 'meetflow.refresh';

const flow = createFlow({ bundlePath, origin: ORIGIN, label: 'auth flow' });
const { check, info, wait, text, fill, submit, open } = flow;

await requireApp(ORIGIN, 'auth-flow');

const email = `flow-${Date.now()}@dev.meetflow.test`;
const password = 'correct horse 92';

console.log(`[auth-flow] ${ORIGIN} · ${email}\n`);

// ── 1. Registration ─────────────────────────────────────────────────────────
console.log('=== register ===');
let dom = open('/register');
await wait(1800);

const form = dom.window.document.querySelector('form');
check('register page rendered a real form', Boolean(form), `${form?.querySelectorAll('input').length ?? 0} inputs`);
check(
  'every required field is marked in its label',
  [...dom.window.document.querySelectorAll('form label')].filter((label) => label.textContent.includes('*')).length === 4,
  [...dom.window.document.querySelectorAll('form label')].map((l) => l.textContent.trim().split('*')[0]).join(', ')
);

fill(dom, 0, '');
fill(dom, 1, 'not-an-email');
fill(dom, 2, 'weak');
fill(dom, 3, 'other');
submit(dom);
await wait(400);
let body = text(dom);
check('an empty name is caught before any request goes out', /Enter your full name/i.test(body), body.match(/Enter your full name/i)?.[0] ?? body.slice(0, 60));
check('the email rule is stated inline', /valid email/i.test(body));
check('the password strength rule is stated inline', /10\+ characters/i.test(body), body.match(/Use 10\+ characters[^1]*/i)?.[0]);
check('mismatched passwords are reported', /Passwords do not match/i.test(body));
check('the typed values survive their own rejection', dom.window.document.querySelector('input[type="email"]').value === 'not-an-email');

fill(dom, 0, 'Flow Tester');
fill(dom, 1, email);
fill(dom, 2, password);
fill(dom, 3, password);
submit(dom);
await wait(2600);
body = text(dom);
check('registration landed on the dashboard', /Welcome back, Flow/.test(body), body.slice(0, 70));
check('…using a profile fetched from /auth/me, not local state', body.includes(email), email);

check(
  'the refresh cookie is stored under the auth path only',
  flow.jar.getCookieStringSync(AUTH_URL).includes(`${COOKIE}=`) && !flow.jar.getCookieStringSync(ORIGIN).includes(`${COOKIE}=`),
  `at /api/auth: ${flow.jar.getCookieStringSync(AUTH_URL).split('=')[0] || 'none'} · at /: ${flow.jar.getCookieStringSync(ORIGIN) || 'none'}`
);
check('…and the page cannot read it', !dom.window.document.cookie.includes(COOKIE), dom.window.document.cookie || 'document.cookie is empty');
check(
  '…the access token is not parked in web storage either',
  dom.window.localStorage.length === 0 && dom.window.sessionStorage.length === 0,
  `localStorage=${dom.window.localStorage.length}, sessionStorage=${dom.window.sessionStorage.length}`
);

// ── 2. Reload: nothing is in memory, so the cookie has to carry the session ──
console.log('\n=== reload (silent refresh) ===');
dom.window.close();
dom = open('/dashboard');
await wait(3000);
body = text(dom);
check('after a reload the session was restored', /Welcome back, Flow/.test(body), `${dom.window.location.pathname} · ${body.slice(0, 50)}`);
check('…and no sign-in form was rendered', !/Sign in to MeetFlow/.test(body));

// ── 3. Sign out ─────────────────────────────────────────────────────────────
console.log('\n=== sign out ===');
const signOut = [...dom.window.document.querySelectorAll('button')].find((b) => /sign out/i.test(b.textContent));
check('the header offers sign-out', Boolean(signOut));
signOut?.click();
await wait(1800);
check('sign-out leaves the dashboard', !/Welcome back/.test(text(dom)), `${dom.window.location.pathname}${dom.window.location.search}`);
check('…and the cookie is gone from the jar', !flow.jar.getCookieStringSync(AUTH_URL).includes(`${COOKIE}=`), flow.jar.getCookieStringSync(AUTH_URL) || 'jar is empty');

// ── 4. Protected route, then sign back in ───────────────────────────────────
console.log('\n=== protected route ===');
dom.window.close();
dom = open('/dashboard');
await wait(2200);
check('the dashboard now requires a session', /Sign in to MeetFlow/.test(text(dom)), `path=${dom.window.location.pathname}`);

console.log('\n=== error paths ===');
fill(dom, 0, 'nobody@nowhere.invalid');
fill(dom, 1, 'wrong password');
submit(dom);
await wait(1800);
body = text(dom);
check('unknown credentials surface as a form-level error', /Email or password is incorrect/i.test(body), body.match(/Email or password is incorrect/i)?.[0] ?? body.slice(0, 80));
check('…and the typed email survives the failure', dom.window.document.querySelector('input[type="email"]').value === 'nobody@nowhere.invalid');
check('…with a link to the other page', [...dom.window.document.querySelectorAll('a')].some((a) => /create an account/i.test(a.textContent)));

fill(dom, 0, email);
fill(dom, 1, password);
submit(dom);
await wait(2600);
check('the real credentials then succeed', /Welcome back, Flow/.test(text(dom)), text(dom).slice(0, 60));
// The dashboard has its own <form>s, so counting forms proves nothing here; an
// email input is what only the sign-in screen renders.
check('…and the login form unmounts rather than hiding', dom.window.document.querySelector('input[type="email"]') === null, `email inputs on screen: ${dom.window.document.querySelectorAll('input[type="email"]').length}`);
check('…landing on the dashboard that was asked for, not the default route', dom.window.location.pathname === '/dashboard', dom.window.location.pathname);
dom.window.close();

// ── 5. Session contract, straight against the API ───────────────────────────
console.log('\n=== session contract (real cookie jar, real tokens) ===');
const cookie = flow.jar.getCookieStringSync(AUTH_URL);
check('a session cookie is in the jar to test with', cookie.includes(`${COOKIE}=`), cookie.split('=')[0] ?? 'empty');

const refreshed = await fetch(`${AUTH_URL}/refresh`, { method: 'POST', headers: { cookie } });
const refreshBody = await refreshed.json().catch(() => null);
check('the stored cookie mints a fresh access token', refreshed.status === 200 && typeof refreshBody?.data?.accessToken === 'string', `HTTP ${refreshed.status}`);
check('…and the access token is short-lived', (refreshBody?.data?.expiresIn ?? 99999) <= 900, `expiresIn=${refreshBody?.data?.expiresIn}s`);

const loggedOut = await fetch(`${AUTH_URL}/logout`, { method: 'POST', headers: { cookie } });
const directive = (loggedOut.headers.getSetCookie?.() ?? [])[0] ?? '';
check('logout expires the cookie', /Expires=Thu, 01 Jan 1970/.test(directive), directive.split(';').slice(1).join('; ').trim() || 'no Set-Cookie');
check('…as httpOnly', /HttpOnly/i.test(directive));
check('…with a SameSite attribute', /SameSite=(Lax|Strict)/i.test(directive), directive.match(/SameSite=\w+/i)?.[0] ?? 'missing');
check('…scoped to the auth path', /Path=\/api\/auth/i.test(directive), directive.match(/Path=[^;]+/i)?.[0] ?? 'missing');

const reused = await fetch(`${AUTH_URL}/refresh`, { method: 'POST', headers: { cookie } });
check('the same cookie cannot be used again', reused.status === 401, `HTTP ${reused.status} · rotation plus family revocation`);

const bare = await fetch(`${AUTH_URL}/me`);
check('a request with no cookie and no bearer is unauthenticated', bare.status === 401, `HTTP ${bare.status} · ${((await bare.json().catch(() => ({})))?.error)?.code ?? 'no code'}`);

info('account left behind', email);
await flow.finish();
