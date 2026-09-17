import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFlow, requireApp } from './flow-harness.mjs';

/**
 * Phase 4 acceptance flow: the share surface in a real browser-ish environment.
 *
 * What this proves that the API suite cannot:
 *   • the QR the user *sees* is the QR the server produced — byte for byte, so the
 *     picture is guaranteed to encode the exact URL shown next to it (the server
 *     suite decodes those pixels back into text);
 *   • copy actually calls the clipboard with that URL;
 *   • download actually clicks an <a download> carrying the image with a safe
 *     filename — a label that says "Saved" without a browser action would fail here;
 *   • the share block in Recent meetings reuses the same component and collapses.
 *
 * JSDOM has no clipboard and no image decoder: the clipboard is polyfilled by the
 * harness (a recorder), and decoding is deliberately done in the server suite,
 * which reads the same bytes from the same endpoint.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.join(here, '../node_modules/.cache/meetflow-auth-flow/app.js');
const ORIGIN = process.env.AUTH_FLOW_ORIGIN ?? 'http://127.0.0.1:5173';
const CODE_PATTERN = /[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}/;

const flow = createFlow({ bundlePath, origin: ORIGIN, label: 'share flow' });
const { check, info, wait, text, fill, submit, submitIn, open, button, clickText } = flow;

await requireApp(ORIGIN, 'share-flow');

const email = `share-${Date.now()}@dev.meetflow.test`;
const password = 'correct horse 92';
const TOPIC = 'Quarterly planning';

console.log(`[share-flow] ${ORIGIN} · ${email}\n`);

// ── 1. sign up and start a meeting ──────────────────────────────────────────
console.log('=== 1. create a meeting to share ===');
let dom = open('/register');
await wait(1800);
fill(dom, 0, 'Share Tester');
fill(dom, 1, email);
fill(dom, 2, password);
fill(dom, 3, password);
submit(dom);
await wait(2600);
check('signed in on the dashboard', /Welcome back, Share/.test(text(dom)), text(dom).slice(0, 60));

fill(dom, 0, TOPIC);
submit(dom);
await wait(2800);
let body = text(dom);
const code = body.match(CODE_PATTERN)?.[0] ?? '';
check('the meeting was created', code.length === 11, code || `no code in ${body.slice(0, 60)}`);

// ── 2. the QR is rendered, from the API, for this meeting ───────────────────
console.log('\n=== 2. QR rendering ===');
let img = dom.window.document.querySelector('img[alt^="QR code"]');
check('a QR image is shown', Boolean(img), img ? `alt="${img.getAttribute('alt')}"` : text(dom).slice(0, 80));
check('the alt text names the meeting code', (img?.getAttribute('alt') ?? '').includes(code), img?.getAttribute('alt'));
check('the source is an inline PNG, not a remote URL', (img?.getAttribute('src') ?? '').startsWith('data:image/png;base64,'), img?.getAttribute('src')?.slice(0, 30));
check('it is sized for a phone camera', img?.getAttribute('width') === '512' && img?.getAttribute('height') === '512', `${img?.getAttribute('width')}×${img?.getAttribute('height')}`);

// ── 3. what the user sees is what the server produced ───────────────────────
console.log('\n=== 3. the picture matches the link, byte for byte ===');
const login = await fetch(`${ORIGIN}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
}).then((r) => r.json());
const bearer = login?.data?.accessToken;
check('a token can be obtained for a direct API comparison', typeof bearer === 'string', bearer ? 'ok' : 'login failed');

const api = await fetch(`${ORIGIN}/api/meetings/${code}/share`, { headers: { authorization: `Bearer ${bearer}` } });
const envelope = await api.json();
const share = envelope?.data;
check('GET /api/meetings/:code/share -> 200', api.status === 200, `HTTP ${api.status} · ${envelope?.message}`);
check('the QR the UI renders is the server payload unchanged', img?.getAttribute('src') === share?.qr?.dataUrl, `ui ${img?.getAttribute('src')?.length ?? 0}B vs api ${share?.qr?.dataUrl?.length ?? 0}B`);
check('the URL on screen is the URL the API built', body.includes(share?.url ?? '—'), share?.url);
check('the QR encodes that URL and nothing else', share?.qr?.value === share?.url, `qr.value=${share?.qr?.value}`);
check('…so it is the join path for this code', share?.url === `${ORIGIN.replace('127.0.0.1', 'localhost')}/meet/${code}` || share?.path === `/meet/${code}`, share?.path);
check('…and the link shown next to it is identical', dom.window.document.querySelector('code')?.textContent?.trim() === share?.url, dom.window.document.querySelector('code')?.textContent?.trim());

// ── 4. no secrets ride along in the share payload ───────────────────────────
console.log('\n=== 4. share payload hygiene ===');
const rawShare = JSON.stringify(share);
check('no JWT appears anywhere in the share payload', !/eyJ[A-Za-z0-9_-]{8,}/.test(rawShare), 'a token in a QR would be a bearer credential');
check('no refresh-token string, cookie name or Bearer text', !/meetflow\.refresh|Bearer|refreshToken/i.test(rawShare));
check('no database ids', !/"id"|"hostId"|"userId"/.test(rawShare), Object.keys(share ?? {}).join(','));
check('no participant email addresses', !/@dev\.meetflow\.test/.test(rawShare));
check('…and the QR value alone is just the URL', share?.qr?.value === share?.url && !share.qr.value.includes('?'), share?.qr?.value);

// ── 5. copy the link ────────────────────────────────────────────────────────
console.log('\n=== 5. copy link ===');
const copiedBefore = flow.copied.length;
const copyBtn = button(dom, /copy link/i);
check('a copy-link button is present', Boolean(copyBtn));
copyBtn?.click();
await wait(500);
check('the clipboard receives exactly the meeting URL', flow.copied[copiedBefore] === share?.url, flow.copied[copiedBefore] ?? 'nothing copied');
check('the button confirms it', /Copied/i.test(text(dom)));

// ── 6. download the QR ──────────────────────────────────────────────────────
console.log('\n=== 6. download QR ===');
const downloadBtn = button(dom, /download qr/i);
check('a download button is present', Boolean(downloadBtn));
check('…and it is enabled now that the image exists', downloadBtn?.disabled === false);
const clicksBefore = flow.clicks.length;
downloadBtn?.click();
await wait(500);
const anchor = flow.clicks.at(-1);
check('clicking performed a real browser download action', flow.clicks.length === clicksBefore + 1, `anchor clicks: ${flow.clicks.length - clicksBefore}`);
check('…with the QR image as its href', anchor?.href === share?.qr?.dataUrl, `${(anchor?.href ?? '').slice(0, 24)}… (${(anchor?.href ?? '').length}B)`);
check('…and a filename built from the meeting code', anchor?.download === `meetflow-${code}-qr.png`, anchor?.download);
check('…which is a bare filename, no path, no traversal', !/[\\/.]{2}|^\.\.|\//.test(anchor?.download ?? ''), anchor?.download);
check('…and it ends in .png', (anchor?.download ?? '').endsWith('.png'), anchor?.download?.slice(-4));
check('the anchor is marked noopener', anchor?.rel === 'noopener', String(anchor?.rel));
check('the button reports the outcome', /Saved|Opened/i.test(text(dom)), text(dom).match(/Saved|Opened/)?.[0] ?? 'no feedback');

info('payload size', `${(anchor?.href ?? '').length} characters of base64 — identical to the rendered image`);

// ── 7. open the meeting from the share block ────────────────────────────────
console.log('\n=== 7. open the meeting ===');
button(dom, /open meeting/i)?.click();
await wait(2200);
check('Open meeting navigates to the link the QR encodes', dom.window.location.pathname === `/meet/${code}`, dom.window.location.pathname);
check('and the meeting resolves', text(dom).includes(TOPIC), TOPIC);
clickText('a', /Back to your dashboard/i, dom);
await wait(1500);

// ── 8. sharing from the recent list ────────────────────────────────────────
console.log('\n=== 8. recent meetings share row ===');
const shareToggle = button(dom, /^share$/i);
check('each recent row offers Share', Boolean(shareToggle));
check('…collapsed to start with', shareToggle?.getAttribute('aria-expanded') === 'false', shareToggle?.getAttribute('aria-expanded'));
shareToggle?.click();
await wait(2400);
body = text(dom);
const rowImg = dom.window.document.querySelector('img[alt^="QR code"]');
check('the row QR rendered', Boolean(rowImg));
check('…for the same meeting', (rowImg?.getAttribute('alt') ?? '').includes(code), rowImg?.getAttribute('alt'));
check('…and it is the same image the card used', rowImg?.getAttribute('src') === share?.qr?.dataUrl, 'identical bytes, one shared component');
const rowBlock = dom.window.document.getElementById(`share-${code}`);
const rowText = (rowBlock?.textContent ?? '').replace(/\s+/g, ' ').trim();
check('the row block shows the link too', rowText.includes(share?.url), share?.url);
check('the toggle announces its state', button(dom, /^(hide|share)$/i)?.getAttribute('aria-expanded') === 'true');
button(dom, /^hide$/i)?.click();
await wait(400);
check('…and collapses again', button(dom, /^share$/i)?.getAttribute('aria-expanded') === 'false' && !dom.window.document.querySelector('img[alt^="QR code"]'));
check('the list itself still works', body.includes(code) && /Scheduled/i.test(text(dom)), text(dom).match(/Today, \d+:\d+/)?.[0] ?? 'list rendered');

// The one failure mode a data-URL image has — a page CSP that forbids data:
// images — must degrade instead of showing a broken frame. Re-open the row and
// trigger it the way the browser would.
button(dom, /^share$/i)?.click();
await wait(2200);
const reopenedImg = dom.window.document.querySelector(`#share-${code} img`);
check('the reopened row renders its QR', Boolean(reopenedImg));
reopenedImg?.dispatchEvent(new dom.window.Event('error'));
await wait(400);
body = text(dom);
check('a blocked image degrades to a save link, not a broken frame', /blocked the image/i.test(body), body.match(/This browser blocked the image[^.]*|blocked the image/i)?.[0] ?? body.slice(0, 60));
const fallback = [...dom.window.document.querySelectorAll('a')].find((a) => /Save the QR file/i.test(a.textContent));
check('…pointing at the same PNG bytes', fallback?.getAttribute('href') === share?.qr?.dataUrl, `${(fallback?.getAttribute('href') ?? '').length}B`);
check('…with the safe filename kept', fallback?.getAttribute('download') === `meetflow-${code}-qr.png`, fallback?.getAttribute('download'));

// ── 9. joining still validates, and the routes stay protected ───────────────
console.log('\n=== 9. invalid code + sign out ===');
const codeField = dom.window.document.querySelector('input[name="code"]');
const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
setValue.call(codeField, 'QQQ-QQQ-QQQ');
codeField.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
submitIn(dom, 'input[name="code"]');
await wait(2600);
body = text(dom);
check('a scanned-or-typed code that does not exist is refused', /No meeting found with that code/i.test(body), body.match(/No meeting found with that code/i)?.[0] ?? body.slice(0, 70));
check('…while the user stays put', dom.window.location.pathname === '/dashboard', dom.window.location.pathname);

const anonShare = await fetch(`${ORIGIN}/api/meetings/${code}/share`);
check('the share endpoint is not anonymously reachable', anonShare.status === 401, `HTTP ${anonShare.status} · ${(await anonShare.json().catch(() => ({})))?.error?.code ?? ''}`);

button(dom, /sign out/i)?.click();
await wait(1800);
check('signing out leaves the dashboard', !/Welcome back/.test(text(dom)), text(dom).slice(0, 50));
dom.window.close();

dom = open(`/meet/${code}`);
await wait(2400);
check('and the meeting link requires a session', /Sign in to MeetFlow/.test(text(dom)), `path=${dom.window.location.pathname}`);
check('with no meeting data on the sign-in screen', !text(dom).includes(TOPIC));
dom.window.close();

info('account left behind', email);
await flow.finish();
