import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFlow, requireApp } from './flow-harness.mjs';

/**
 * Phase 3 end-to-end flow, driven through JSDOM against the running Vite proxy
 * and Express API — real MySQL rows, no mocks.
 *
 * Covers exactly the journey a reviewer would click:
 * register → dashboard → create → code + link → copy → open → join with a code →
 * bad code → recent list → sign out → protected route.
 *
 * Navigation uses the app's own controls (never history.pushState): a fake push
 * would not tell React Router anything, and the test would be asserting against
 * a screen that is not the one under test.
 *
 * Each run leaves one `@dev.meetflow.test` account (plus its meetings) behind;
 * see the cleanup note in auth-flow.mjs.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.join(here, '../node_modules/.cache/meetflow-auth-flow/app.js');
const ORIGIN = process.env.AUTH_FLOW_ORIGIN ?? 'http://127.0.0.1:5173';
// Two patterns on purpose: the screen is matched by finding the code inside a run
// of text, and the result is then validated against the anchored form.
const CODE_IN_TEXT = /[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}/;
const CODE_EXACT = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;

const flow = createFlow({ bundlePath, origin: ORIGIN, label: 'meeting flow' });
const { check, info, wait, text, fill, fillByName, submit, submitIn, open, button, clickText } = flow;
const AUTH_URL = `${ORIGIN}/api/auth`;

await requireApp(ORIGIN, 'meeting-flow');

const email = `meet-${Date.now()}@dev.meetflow.test`;
const password = 'correct horse 92';
const TOPIC = 'Design review';
console.log(`[meeting-flow] ${ORIGIN} · ${email}\n`);

/** Types into a React-controlled input the way a user does. */
function typeInto(dom, selector, value) {
  const el = dom.window.document.querySelector(selector);
  if (!el) throw new Error(`no element for ${selector}`);
  const setter2 = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
  setter2.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  return el;
}

// ── 1. register and land on the dashboard ───────────────────────────────────
console.log('=== 1. sign in to the dashboard ===');
let dom = open('/register');
await wait(1400);
fill(dom, 0, 'Meeting Host');
fill(dom, 1, email);
fill(dom, 2, password);
fill(dom, 3, password);
submit(dom);
await wait(2600);
let body = text(dom);
check('registering reaches the dashboard', /Welcome back, Meeting/.test(body), body.slice(0, 60));
check('dashboard offers a real create control', /New meeting/.test(body));
check('and a join-by-code control', /Join with a code/i.test(body));
check('recent list is empty for a new account', /No meetings yet/i.test(body), body.match(/No meetings yet[^.]*\./i)?.[0]);

// ── 2. create a meeting ────────────────────────────────────────────────────
console.log('\n=== 2. create a meeting ===');
fillByName(dom, 'topic', TOPIC);
submit(dom);
await wait(2600);
body = text(dom);

const code = body.match(CODE_IN_TEXT)?.[0] ?? '';
check('a meeting code was generated', CODE_EXACT.test(code), code || `no code in: ${body.slice(0, 70)}`);
check('the topic survived the round trip', body.includes(TOPIC), TOPIC);
check('a shareable link is shown', new RegExp(`https?://[^ ]*/meet/${code}`).test(body), body.match(/https?:\/\/\S+/)?.[0] ?? 'no url');
check('the meeting also appears in Recent meetings', (body.match(new RegExp(code, 'g')) ?? []).length >= 2, `${code} in the result card and the list`);
check('no developer/API copy leaked into the UI', !/GET \/api|allow-listed|Phase \d|proves/i.test(body), body.match(/Phase \d|allow-listed/)?.[0] ?? 'clean');

// ── 3. copy controls ───────────────────────────────────────────────────────
console.log('\n=== 3. copy link and code ===');
const copyLink = button(dom, /copy link/i);
check('a copy-link control is present', Boolean(copyLink));
const link = copyLink?.title ?? '';
check('it carries the absolute meeting URL', link.endsWith(`/meet/${code}`), link);
copyLink?.click();
await wait(400);
check('clicking writes that URL to the clipboard', flow.copied[0] === link, flow.copied[0] ?? 'nothing copied');
check('and confirms it inline', /Copied/i.test(text(dom)));
button(dom, /copy code/i)?.click();
await wait(300);
check('copy-code writes the bare code', flow.copied.at(-1) === code, flow.copied.at(-1));

// ── 4. open the meeting ────────────────────────────────────────────────────
console.log('\n=== 4. open the meeting ===');
button(dom, /open meeting/i)?.click();
await wait(2200);
check('navigated to /meet/<code>', dom.window.location.pathname === `/meet/${code}`, dom.window.location.pathname);
body = text(dom);
check('the meeting screen resolved the meeting', body.includes(TOPIC) && body.includes(code), `${TOPIC} · ${code}`);
check('the host is identified as the host', /you are the host/i.test(body));
check('the not-started state is stated honestly', /hasn.t started yet/i.test(body), body.match(/This meeting hasn[^.]*\./)?.[0]);
// Phase 5 made this route the pre-join lobby, so "no camera UI" is no longer the
// honest assertion — "device check yes, call no" is. This window is opened without a
// media double, which is also the real-world state of a browser that has no camera.
check(
  'the lobby checks devices instead of faking a call',
  /camera/i.test(body) && !/share screen|leave meeting|raise hand|you are in the call/i.test(body),
  body.match(/[^.]*(?:camera|microphone)[^.]*\./i)?.[0]?.trim()
);
check(
  'and offers the name field and Join button a pre-join screen needs',
  Boolean(dom.window.document.querySelector('form input[name="displayName"]')) && /Join meeting/i.test(body)
);
check('and it links back to the dashboard', clickText('a', /Back to your dashboard/i, dom));
await wait(1400);
check('back navigation works', dom.window.location.pathname === '/dashboard', dom.window.location.pathname);

// ── 5. join with a code, typed messily ─────────────────────────────────────
console.log('\n=== 5. join with a code ===');
typeInto(dom, 'input[name="code"]', 'AB');
await wait(200);
check('Join stays disabled until the code is complete', button(dom, /^join$/i)?.disabled === true, 'a doomed request never fires');

typeInto(dom, 'input[name="code"]', code.toLowerCase().replace(/-/g, ''));
await wait(200);
const typed = dom.window.document.querySelector('input[name="code"]').value;
check('the field normalises what was typed', typed === code, `→ ${typed}`);
check('Join enables once it is complete', button(dom, /^join$/i)?.disabled === false);

submitIn(dom, 'input[name="code"]');
await wait(2600);
check('joining opens the same meeting', dom.window.location.pathname === `/meet/${code}`, dom.window.location.pathname);
check('with the real data behind it', text(dom).includes(TOPIC), TOPIC);

clickText('a', /Back to your dashboard/i, dom);
await wait(1400);

// ── 6. invalid codes ──────────────────────────────────────────────────────
console.log('\n=== 6. invalid codes ===');
typeInto(dom, 'input[name="code"]', 'QQQ-QQQ-QQQ');
submitIn(dom, 'input[name="code"]');
await wait(2600);
body = text(dom);
check('a well-formed but unknown code says so plainly', /No meeting found with that code/i.test(body), body.match(/No meeting found with that code/i)?.[0] ?? body.slice(0, 70));
check('…points at the field that is wrong', /Check the code and try again/i.test(body));
check('…and tells the user what to do next', /Double-check the code with whoever sent it/i.test(body));
check('and the user stays on the dashboard', dom.window.location.pathname === '/dashboard', dom.window.location.pathname);
check('the code field keeps the typed value so it can be corrected', dom.window.document.querySelector('input[name="code"]').value === 'QQQ-QQQ-QQQ');

typeInto(dom, 'input[name="code"]', 'ABC-X7K-P0O');
await wait(250);
body = text(dom);
check('characters the alphabet excludes are named, not silently dropped', /never use 0, O/i.test(body), body.match(/Codes never use[^.]*\./)?.[0]);
check('and Join is disabled for that input', button(dom, /^join$/i)?.disabled === true, 'invalid never reaches the network');

// ── 7. recent meetings ────────────────────────────────────────────────────
console.log('\n=== 7. recent meetings ===');
body = text(dom);
check('the created meeting is listed with its code', body.includes(code), code);
check('with a human date rather than a raw timestamp', /Today, \d+:\d+|Yesterday, \d+:\d+/.test(body), body.match(/Today, \d+:\d+|Yesterday, \d+:\d+/)?.[0]);
check('and the status the backend supplied', /Scheduled/i.test(body));
// The row's Open control navigates imperatively (it is a button, not an anchor),
// so the test clicks it and checks where the router ends up.
const rowOpen = button(dom, /^Open$/i);
check('the row offers an Open control', Boolean(rowOpen));
rowOpen?.click();
await wait(1800);
check('…and it opens that meeting', dom.window.location.pathname === `/meet/${code}`, dom.window.location.pathname);
clickText('a', /Back to your dashboard/i, dom);
await wait(1200);

// ── 8. sign out, then protected routes ────────────────────────────────────
console.log('\n=== 8. sign out and protected routes ===');
const liveCookie = flow.jar.getCookieStringSync(AUTH_URL);
check('the session cookie was in the jar before signing out', liveCookie.includes('meetflow.refresh='), liveCookie.split('=')[0] ?? 'empty');
button(dom, /sign out/i)?.click();
await wait(1800);
check('sign-out leaves the dashboard', !/Welcome back/.test(text(dom)), text(dom).slice(0, 56));

check('sign-out also removed the cookie from the jar', !flow.jar.getCookieStringSync(AUTH_URL).includes('meetflow.refresh='), flow.jar.getCookieStringSync(AUTH_URL) || 'jar is empty');
// The captured pre-logout value must be dead *server-side*, not merely absent here.
const refreshProbe = await fetch(`${AUTH_URL}/refresh`, { method: 'POST', headers: { cookie: liveCookie } });
check('the session cookie is dead server-side', refreshProbe.status === 401, `refresh with the pre-logout cookie → ${refreshProbe.status}`);

dom.window.close();
dom = open(`/meet/${code}`);
await wait(2400);
check('/meet/:code requires a session', /Sign in to MeetFlow/.test(text(dom)), `path=${dom.window.location.pathname}`);
// ProtectedRoute passes the intended destination through router state, not the
// URL, so the proof is that signing in lands on the meeting rather than on a
// query string.
fill(dom, 0, email);
fill(dom, 1, password);
submit(dom);
await wait(2600);
check('…and signing in returns the user to that exact meeting', dom.window.location.pathname === `/meet/${code}`, `${dom.window.location.pathname} · ${text(dom).slice(0, 40)}`);
dom.window.close();

info('account left behind', email);
await flow.finish();
