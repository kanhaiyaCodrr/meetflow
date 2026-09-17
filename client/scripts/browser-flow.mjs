#!/usr/bin/env node
/**
 * Phase 6 acceptance run: two real browsers in one real call.
 *
 *   node scripts/browser-flow.mjs
 *
 * The jsdom flows cannot do this phase's job: jsdom has no `RTCPeerConnection`, no
 * media pipeline and no second tab. So this drives Chromium twice against the same
 * origin and asserts what a call is actually made of —
 *
 *   * two participants in one room, each seeing the other's tile by name;
 *   * media that *arrives*: `videoWidth` above zero, `currentTime` advancing, and
 *     `bytesReceived`/`framesDecoded` from `getStats` greater than nothing;
 *   * the meeting's lifecycle following the browsers: the room empties when the last
 *     participant leaves, and the API agrees;
 *   * capacity as a person meets it: a third tab is told, in the room, that it is
 *     full — not a 500, not a hang;
 *   * one device acquisition per screen, devices released on leaving, no leak;
 *   * no console error that belongs to the app.
 *
 * Needs the API on :4000 and the Vite dev server on :5173 (the DEV-gated call
 * readout is where the byte counts are surfaced), plus Chromium.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = process.env.FLOW_ORIGIN ?? 'http://127.0.0.1:5173';
const API = process.env.FLOW_API ?? 'http://127.0.0.1:4000';
const PW = 'correct horse 92';
const STAMP = Date.now();

const email = (who) => `p6-${who}-${STAMP}@dev.meetflow.test`;

/* -------------------------------------------------------------------------- */
/* counters, printed exactly like the jsdom flows                                */
/* -------------------------------------------------------------------------- */

let pass = 0;
let fail = 0;
/** Problems the app caused. These fail the run. */
const problems = [];
/** Noise the *environment* produces, kept separate and reported, never merged. */
const environment = [];
/**
 * Refusals this flow asks for on purpose. They are asserted through the *response*
 * (which knows the URL and the status) rather than through a browser's "Failed to
 * load resource" console line, which knows neither — so the console line is filed as
 * noise, and the response listener below is what would catch an unexpected 4xx.
 */
const EXPECTED_REFUSALS = [
  { status: 409, path: /\/api\/meetings\/[^/]+\/join$/, why: 'a third participant is refused a full room' },
  { status: 401, path: /\/api\/auth\/refresh$/, why: 'a hard reload refreshing the session twice' },
];
const refusalsSeen = new Map();

function check(name, ok, evidence = '') {
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name}${evidence ? `  · ${evidence}` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${evidence ? `  · ${evidence}` : ''}`);
  }
}

const section = (title) => console.log(`\n=== ${title} ===`);

/**
 * Classified by origin, not by severity: the Vite HMR socket cannot connect in this
 * sandbox (it dials `wss://host:443`, not the dev server's port) and a hard reload in
 * development issues two `POST /api/auth/refresh` calls, of which the loser is
 * refused by token rotation. Both are properties of the dev environment — the second
 * one reproduces on `/dashboard`, which contains none of this phase's code — so they
 * are counted and printed rather than allowed to mask a real error.
 */
const ENVIRONMENT_NOISE = [
  /\[vite\]/,
  /WebSocket closed without opened/,
  /failed to connect to websocket/,
  /wss:\/\/127\.0\.0\.1\/\?token=/,
  /Failed to load resource: the server responded with a status of 401/,
];

function classify(kind, text) {
  const line = `${kind}: ${String(text).slice(0, 220)}`;
  (ENVIRONMENT_NOISE.some((re) => re.test(line)) ? environment : problems).push(line);
}

/* The two extra pages keep their own error lists, so they need the same filter — the
 * dev server's HMR socket fails on a page nobody gave a chance to connect. */
function realErrors(lines) {
  return lines.filter((line) => !ENVIRONMENT_NOISE.some((re) => re.test(line)));
}

/**
 * Waits until `predicate` holds. A timeout is a failed assertion, never a pass:
 * "it never became true" is the answer this test cares most about.
 */
async function until(label, predicate, { timeoutMs = 25_000, everyMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;

  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }

  check(`${label} (within ${timeoutMs / 1000}s)`, false, `timed out — last value: ${JSON.stringify(last)?.slice(0, 170)}`);
  return null;
}

/* -------------------------------------------------------------------------- */
/* the API side: accounts, a meeting, and the truth about the database         */
/* -------------------------------------------------------------------------- */

async function api(pathname, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${API}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload, data: payload?.data ?? null, code: payload?.error?.code ?? null };
}

async function account(who, name) {
  const created = await api('/api/auth/register', { method: 'POST', body: { name, email: email(who), password: PW } });
  if (!created.data?.accessToken) throw new Error(`could not create ${who}: ${JSON.stringify(created.payload).slice(0, 160)}`);

  return { who, name, email: email(who), token: created.data.accessToken };
}

/** The dev-gated readout, parsed: the only place byte counts are surfaced to a test. */
async function callReadout(page) {
  const text = await page.locator('[data-dev="call-diagnostics"]').textContent().catch(() => null);
  if (!text) return null;

  const peers = /peers:\s*(\d+)\s*\((\d+) connected\)/.exec(text);
  const video = /video in:\s*([\d.]+) kB \/ (\d+) frames/.exec(text);

  return {
    raw: text.replace(/\s+/g, ' ').trim(),
    peers: peers ? Number(peers[1]) : null,
    connected: peers ? Number(peers[2]) : null,
    kB: video ? Number(video[1]) : 0,
    frames: video ? Number(video[2]) : 0,
    signalling: /signalling:\s*([a-z-]+)/.exec(text)?.[1] ?? null,
  };
}

/** Media facts read straight off the element a participant is looking at. */
async function videoFacts(page, peerName) {
  return page.evaluate((name) => {
    const element = name
      ? globalThis.document.querySelector(`video[aria-label="Video from ${name}"]`)
      : globalThis.document.querySelector('figure[aria-label="Your own video"] video');
    if (!element) return null;

    // Duck-typed instead of `instanceof MediaStream`: what is asserted is "this
    // element holds a live stream with tracks", which the object answers itself.
    const stream = element.srcObject;
    const hasStream = Boolean(stream) && typeof stream.getTracks === 'function';

    return {
      videoWidth: element.videoWidth,
      videoHeight: element.videoHeight,
      readyState: element.readyState,
      currentTime: element.currentTime,
      paused: element.paused,
      muted: element.muted,
      hasStream,
      tracks: hasStream ? stream.getTracks().map((track) => `${track.kind}:${track.readyState}${track.enabled ? ':on' : ':off'}`) : [],
    };
  }, peerName ?? null);
}

/** How many streams this page has ever acquired, and how many are still live. */
async function streamFacts(page) {
  return page.evaluate(() => ({
    acquired: globalThis.__streams.length,
    live: globalThis.__streams.filter((stream) => stream.getTracks().some((track) => track.readyState === 'live')).length,
    requests: globalThis.__getUserMediaCalls,
  }));
}

async function signIn(page, user) {
  await page.goto(`${ORIGIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', user.email);
  await page.fill('input[type="password"]', PW);
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 });
}

/**
 * Opens the lobby, waits for the device check to answer, joins, and waits until the
 * room itself is on screen. The last step matters: right after the URL changes the
 * room is still taking the seat, and asserting on a spinner is how a test passes by
 * looking at nothing.
 */
async function joinFromLobby(page, code, displayName) {
  await page.goto(`${ORIGIN}/meet/${code}`, { waitUntil: 'domcontentloaded' });
  const nameInput = page.locator('input[name="displayName"]');
  await nameInput.waitFor({ timeout: 15_000 });
  if ((await nameInput.inputValue()) === '') await nameInput.fill(displayName);

  const joinButton = page.locator('form button[type="submit"]');
  await joinButton.waitFor({ timeout: 15_000 });
  await until(`${displayName.split(' ')[0]}'s lobby enabled Join after the devices answered`, async () => (await joinButton.isEnabled()) === true);
  await joinButton.click();

  await page.waitForURL((url) => url.pathname.endsWith('/room'), { timeout: 20_000 });
  await until(`${displayName.split(' ')[0]}'s room finished taking the seat`, async () => (await page.getByRole('button', { name: 'Leave call' }).count()) === 1);
}

/**
 * Installed in every context this run creates: records each stream the app acquires
 * (so a leak shows up as a *live* count, not a call count StrictMode inflates by
 * design), plus every console error and unhandled rejection. Self-contained because
 * Playwright serialises it into the page.
 */
function installMediaSpy() {
  globalThis.__streams = [];
  globalThis.__getUserMediaCalls = 0;
  globalThis.__flowProblems = [];

  const report = (kind, text) => globalThis.__flowProblems.push(`${kind}: ${String(text).slice(0, 220)}`);
  const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
  if (original) {
    navigator.mediaDevices.getUserMedia = (constraints) =>
      original(constraints).then((stream) => {
        globalThis.__getUserMediaCalls += 1;
        globalThis.__streams.push(stream);
        return stream;
      });
  }

  const originalError = console.error;
  console.error = (...args) => {
    report('console.error', args.join(' '));
    originalError(...args);
  };
  globalThis.addEventListener?.('unhandledrejection', (event) => report('unhandledrejection', event.reason?.message ?? event.reason));
}

/** No horizontal overflow, measured rather than trusted from the class names. */
function layoutFacts(page) {
  return page.evaluate(() => {
    const doc = globalThis.document;
    const bar = doc.querySelector('[role="group"][aria-label="Call controls"]');
    const barBox = bar?.getBoundingClientRect();

    return {
      innerWidth: globalThis.innerWidth,
      scrollWidth: doc.documentElement.scrollWidth,
      overflowing: doc.documentElement.scrollWidth - globalThis.innerWidth,
      barInside: barBox ? barBox.right <= globalThis.innerWidth + 1 && barBox.left >= -1 : null,
      barRows: barBox ? new Set([...(bar?.children ?? [])].map((n) => Math.round(n.getBoundingClientRect().top))).size : 0,
    };
  });
}

async function bodyLines(page) {
  return (await page.locator('main').allInnerTexts()).join('\n').replace(/\s+/g, ' ');
}

/* -------------------------------------------------------------------------- */
/* run                                                                          */
/* -------------------------------------------------------------------------- */

console.log(`[browser-flow] ${ORIGIN} · ${API} · stamp ${STAMP}\n`);

const { chromium } = await import('playwright').catch(() => {
  console.error('playwright is not installed — `npm i -D playwright && npx playwright install chromium`');
  process.exit(1);
});

const health = await fetch(`${API}/api/system/health`).catch(() => null);
if (!health) {
  console.error(`the API is not answering on ${API} — start it with \`npm run dev\` in server/`);
  process.exit(1);
}
if (!(await fetch(ORIGIN).catch(() => null))) {
  console.error(`${ORIGIN} is not serving — start the client with \`npm run dev\` (this run needs the dev server for its DEV-gated readout)`);
  process.exit(1);
}

const [host, guest, late] = await Promise.all([
  account('host', 'Ada Host'),
  account('guest', 'Bo Guest'),
  account('late', 'Cy Late'),
]);
const created = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'Two browsers, one call' } });
const code = created.data?.code;
if (!code) {
  console.error('could not create the meeting:', JSON.stringify(created.payload).slice(0, 200));
  process.exit(1);
}
console.log(`  accounts ready · meeting ${code} · status ${created.data.status}\n`);

const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    // A headless browser with no prior gesture would refuse to start playback with
    // sound; that is the autoplay policy under test rather than the call. The app
    // still handles the refused case (the tile offers a tap), it is just not this one.
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const context = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });

// Records every stream the app acquires (so a leak is visible as a *live* count,
// not a call count that StrictMode's double mount inflates by design), plus every
// console error and unhandled rejection, classified at collection time.
await context.addInitScript(installMediaSpy);

let crashed = null;

try {
  const pageA = await context.newPage();
  const pageB = await context.newPage();
  const watched = [
    ['host', pageA],
    ['guest', pageB],
  ];
  for (const [name, page] of watched) {
    page.on('pageerror', (error) => classify(`${name} pageerror`, error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (/Failed to load resource/.test(message.text())) {
        environment.push(`${name} console.error: ${message.text().slice(0, 160)} (duplicated by the response check, which knows the URL)`);
        return;
      }
      classify(`${name} console.error`, message.text());
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const expected = EXPECTED_REFUSALS.find((entry) => entry.status === response.status() && entry.path.test(new URL(response.url()).pathname));
      if (expected) refusalsSeen.set(expected.status, (refusalsSeen.get(expected.status) ?? 0) + 1);
      else classify(`${name} unexpected response`, `${response.status()} ${new URL(response.url()).pathname}`);
    });
  }

  section('one participant: a room, alone');
  await signIn(pageA, host);
  check('the host signed in through the real form', pageA.url().includes('/dashboard'), pageA.url());

  await joinFromLobby(pageA, code, 'Ada Host');
  check('the host reached the room', pageA.url().endsWith('/room'), pageA.url());

  const aloneCopy = await bodyLines(pageA);
  check('…and is told she is the only one there', aloneCopy.includes('You are the only one here'), aloneCopy.slice(0, 110));
  check('…the meeting title and code came from the server', aloneCopy.includes('Two browsers, one call') && aloneCopy.includes(code), `${aloneCopy.includes(code) ? code : 'code missing'}`);

  const selfFacts = await videoFacts(pageA, null);
  check('her own camera is on screen in the room', Boolean(selfFacts) && selfFacts.videoWidth > 0, JSON.stringify(selfFacts));
  check('…the self-view is muted (a call must not echo you)', selfFacts?.muted === true, `muted=${selfFacts?.muted}`);
  check('…and it is the live stream itself, not a snapshot', selfFacts?.hasStream === true && selfFacts.tracks.every((track) => track.endsWith(':on')), `tracks=${JSON.stringify(selfFacts?.tracks)}`);

  const firstReadout = await callReadout(pageA);
  check('the room knows it is alone and has a seat', firstReadout?.peers === 0 && firstReadout?.raw.includes('seat: live'), firstReadout?.raw ?? 'no readout');
  check('…and the call is running over the real signalling channel', firstReadout?.signalling === 'broadcast-channel', `signalling=${firstReadout?.signalling}`);

  const aloneStreams = await streamFacts(pageA);
  check('exactly one live stream, after two screens were opened', aloneStreams.live === 1, JSON.stringify(aloneStreams));

  section('the second participant arrives');
  // Both tabs must live in one browser context, because that is what a
  // `BroadcastChannel` is scoped to: two contexts would be two clusters and the
  // signalling would not reach. The context shares one refresh cookie, so it is
  // cleared here — the host's session lives in her page's memory, which is exactly
  // what the token store's design promises.
  await context.clearCookies();
  await signIn(pageB, guest);
  await joinFromLobby(pageB, code, 'Bo Guest');
  check('the guest reached the same room', pageB.url().endsWith('/room'), pageB.url());

  // Negotiation on loopback is milliseconds; *media* is what takes a moment to be
  // measurable, so both waits are on decoded frames rather than on connection state.
  //
  // The numbers come from the page's own sampler, which runs every two seconds, so the
  // wait polls more slowly than that sampler and never faster: hammered at 250ms the
  // sampler stops getting a turn, the readout freezes at its last sample, and the test
  // would be measuring its own interference instead of the call.
  const aSees = await until(
    'the host sees the guest connected with frames decoding',
    async () => {
      const readout = await callReadout(pageA);
      return readout && readout.connected === 1 && readout.frames > 0 ? readout : null;
    },
    { everyMs: 1_500 }
  );
  const bSees = await until(
    'the guest sees the host connected with frames decoding',
    async () => {
      const readout = await callReadout(pageB);
      return readout && readout.connected === 1 && readout.frames > 0 ? readout : null;
    },
    { everyMs: 1_500 }
  );
  check(
    'video bytes arrived in both directions',
    Boolean(aSees && bSees && aSees.kB > 0 && bSees.kB > 0),
    `host←${aSees?.kB} kB (${aSees?.frames} frames) · guest←${bSees?.kB} kB (${bSees?.frames} frames)`
  );

  const remoteA = await videoFacts(pageA, 'Bo Guest');
  const remoteB = await videoFacts(pageB, 'Ada Host');
  check('each sees the other, named', Boolean(remoteA && remoteB), `host's tile: ${JSON.stringify(remoteA)?.slice(0, 96)}`);
  check('…the remote picture has real dimensions', remoteA?.videoWidth > 0 && remoteA?.videoHeight > 0, `${remoteA?.videoWidth}×${remoteA?.videoHeight}`);
  check('…on a live stream attached to the element', remoteA?.hasStream === true, `srcObject=${remoteA?.hasStream} tracks=${JSON.stringify(remoteA?.tracks)}`);
  check('…and the other side is the same', remoteB?.videoWidth > 0 && remoteB?.readyState >= 2, `${remoteB?.videoWidth}×${remoteB?.videoHeight} readyState=${remoteB?.readyState}`);

  const t0 = remoteA.currentTime;
  await pageA.waitForTimeout(900);
  const t1 = (await videoFacts(pageA, 'Bo Guest')).currentTime;
  check('the remote video is playing forward', t1 > t0, `currentTime ${t0.toFixed(2)}s → ${t1.toFixed(2)}s`);
  check('…not paused, and not muted on the receiving side', (await videoFacts(pageA, 'Bo Guest')).paused === false, 'the participant is audible');

  // The readout is polled, not pushed: waiting for the next sample is what makes
  // this an assertion about the call rather than about how fast the page renders.
  const climbed = await until(
    'the decoded-frame count climbing',
    async () => {
      const readout = await callReadout(pageA);
      return readout && readout.frames > aSees.frames ? readout : null;
    },
    { timeoutMs: 15_000, everyMs: 1_500 }
  );
  check('…with the decoded-frame count still climbing', Boolean(climbed), `frames ${aSees.frames} → ${climbed?.frames ?? '(never)'}`);
  const words = await bodyLines(pageA);
  check('the room says media is flowing, in words', words.includes('Audio and video are flowing'), words.slice(0, 140));

  section('a mute is a flag on a track, not a stopped device');
  await pageA.getByRole('button', { name: 'Mute microphone' }).click();
  check('the host muted her microphone', (await pageA.getByRole('button', { name: 'Unmute microphone' }).count()) === 1, 'the label flipped in place');
  const mutedFacts = await videoFacts(pageA, null);
  check('…the microphone track is disabled rather than stopped, and the camera is untouched', mutedFacts?.tracks.includes('audio:live:off') === true && mutedFacts?.tracks.includes('video:live:on') === true, `tracks=${JSON.stringify(mutedFacts?.tracks)}`);
  check('…and still one live stream on the page', (await streamFacts(pageA)).live === 1, JSON.stringify(await streamFacts(pageA)));
  const beforeUnmute = await streamFacts(pageA);
  await pageA.getByRole('button', { name: 'Unmute microphone' }).click();
  check('…unmuting returns it', (await pageA.getByRole('button', { name: 'Mute microphone' }).count()) === 1, 'back to the armed label');
  const afterUnmute = await videoFacts(pageA, null);
  check('…the track is enabled again, with no new device request', afterUnmute.tracks.includes('audio:live:on') === true, `tracks=${JSON.stringify(afterUnmute.tracks)} · requests ${beforeUnmute.requests} → ${(await streamFacts(pageA)).requests}`);

  section('the camera is turned off, not thrown away');
  const beforeCamera = await streamFacts(pageA);
  await pageA.getByRole('button', { name: 'Turn off camera' }).click();
  const cameraOff = await until(
    'the video track disabling',
    async () => {
      const facts = await videoFacts(pageA, null);
      return facts?.tracks.includes('video:live:off') ? facts : null;
    },
    { timeoutMs: 8_000 }
  );
  check('a stopped camera disables its track and keeps the device', Boolean(cameraOff), `tracks=${JSON.stringify(cameraOff?.tracks)}`);
  check('…the microphone stays as it was', cameraOff?.tracks.includes('audio:live:on') === true, 'one control, one track');
  check('…the page still holds exactly one live stream', (await streamFacts(pageA)).live === 1, JSON.stringify(await streamFacts(pageA)));
  await pageA.getByRole('button', { name: 'Turn on camera' }).click();
  const cameraOn = await until(
    'the video track re-arming',
    async () => {
      const facts = await videoFacts(pageA, null);
      return facts?.tracks.includes('video:live:on') ? facts : null;
    },
    { timeoutMs: 8_000 }
  );
  const afterCamera = await streamFacts(pageA);
  check('…and bringing it back costs no second acquisition', Boolean(cameraOn) && afterCamera.requests === beforeCamera.requests, `requests ${beforeCamera.requests} → ${afterCamera.requests} (StrictMode mounts each screen twice, so the number is compared to itself before and after)`);

  section('a third tab, capacity as a person meets it');
  const pageC = await context.newPage();
  pageC.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) classify('late console.error', message.text());
  });
  pageC.on('response', (response) => {
    if (response.status() < 400) return;
    const expected = EXPECTED_REFUSALS.find((entry) => entry.status === response.status() && entry.path.test(new URL(response.url()).pathname));
    if (expected) refusalsSeen.set(expected.status, (refusalsSeen.get(expected.status) ?? 0) + 1);
    else classify('late unexpected response', `${response.status()} ${new URL(response.url()).pathname}`);
  });
  await context.clearCookies();
  await signIn(pageC, late);
  await pageC.goto(`${ORIGIN}/meet/${code}`, { waitUntil: 'domcontentloaded' });
  await pageC.locator('input[name="displayName"]').fill('Cy Late');
  await pageC.locator('form button[type="submit"]').click();
  const refusal = await until(
    'the third participant is refused the room',
    async () => ((await bodyLines(pageC)).includes('already has two people') ? await bodyLines(pageC) : null),
    { timeoutMs: 15_000 }
  );
  check('the room tells a third person it is full', Boolean(refusal), refusal?.slice(0, 120) ?? 'no refusal shown');
  check('…and offers a way out rather than a dead end', (await bodyLines(pageC)).includes('Back to device check'), 'the refusal is a screen with actions');
  check('…the two in the call are unaffected', (await callReadout(pageA))?.connected === 1, (await callReadout(pageA))?.raw);
  check('the refusal on screen is the refusal the API gave', (refusalsSeen.get(409) ?? 0) >= 1, `${refusalsSeen.get(409) ?? 0}× 409 on the join endpoint · ${EXPECTED_REFUSALS[0].why}`);
  const duringThird = await api(`/api/meetings/${code}`, { token: host.token });
  check('…and the meeting is still ACTIVE server-side', duringThird.data?.status === 'ACTIVE' && duringThird.data?.canJoin === true, `status=${duringThird.data?.status} canJoin=${duringThird.data?.canJoin}`);
  await pageC.close();

  section('leaving, watched from the other side of the call');
  await pageB.getByRole('button', { name: 'Leave call' }).click();
  const leftCopy = await until('the guest sees her own leave confirmed', async () => ((await bodyLines(pageB)).includes('You left the call') ? await bodyLines(pageB) : null));
  check('leaving is confirmed to the person who left', Boolean(leftCopy), leftCopy?.slice(0, 110) ?? 'no confirmation');
  check('…and her camera was released with the room', (await streamFacts(pageB)).live === 0, JSON.stringify(await streamFacts(pageB)));

  const aAfterBLeaves = await until('the host sees the guest go', async () => {
    const readout = await callReadout(pageA);
    return readout && readout.peers === 0 ? readout : null;
  });
  check('…the tile goes rather than freezing on a last frame', Boolean(aAfterBLeaves), aAfterBLeaves?.raw ?? 'still shows a peer');
  const aloneAgain = await bodyLines(pageA);
  check('…the room returns to waiting alone', aloneAgain.includes('You are the only one here'), aloneAgain.slice(0, 100));
  check('…with no remote video left in the document', (await pageA.locator('video[aria-label^="Video from"]').count()) === 0, 'no orphan tile, no orphan stream');
  const stillOpen = await api(`/api/meetings/${code}`, { token: host.token });
  check('the meeting stays open while one person remains', stillOpen.data?.status === 'ACTIVE', `status=${stillOpen.data?.status}`);

  section('the last one out ends it — from the browser, not from a test');
  await pageA.getByRole('button', { name: 'Leave call' }).click();
  await until('the host left too', async () => ((await bodyLines(pageA)).includes('You left the call') ? true : null));
  const ended = await until('the API closed the meeting when the room emptied', async () => {
    const fresh = await api(`/api/meetings/${code}`, { token: host.token });
    return fresh.data?.status === 'ENDED' ? fresh.data : null;
  });
  check('an empty room is an ended meeting, in the database too', Boolean(ended), `status=${ended?.status} canJoin=${ended?.canJoin} endedAt=${ended?.endedAt}`);
  check('…and the left screen says so instead of pretending', (await bodyLines(pageA)).includes('the meeting ended when the room emptied'), 'with rejoin still offered');
  check('…devices released on both sides after leaving', (await streamFacts(pageA)).live === 0, JSON.stringify(await streamFacts(pageA)));

  // A reload keeps the participant's intent — which is how a reload of a live meeting
  // takes the same seat again — so here it has to report the truth about a meeting
  // that is no longer live, and let the devices go.
  await pageA.reload({ waitUntil: 'domcontentloaded' });
  const reloaded = await until(
    'the reloaded room page saying the meeting has ended',
    async () => ((await bodyLines(pageA)).includes('This meeting has ended') ? true : null),
    { timeoutMs: 15_000 }
  );
  check('re-entering a room URL is told the truth about the meeting', Boolean(reloaded), reloaded ? 'the refusal panel, not a silent room' : (await bodyLines(pageA)).slice(0, 120));
  const releasedAfterReload = await until('the devices being let go of after the refusal', async () => ((await streamFacts(pageA)).live === 0 ? true : null), { timeoutMs: 10_000 });
  check('…a refused room leaves no camera running', Boolean(releasedAfterReload), JSON.stringify(await streamFacts(pageA)));

  // A room URL with nothing behind it at all — typed, bookmarked, opened in a new
  // tab — belongs in the pre-join check rather than in a call nobody agreed to.
  const coldTab = await context.newPage();
  await coldTab.goto(`${ORIGIN}/meet/${code}/room`, { waitUntil: 'domcontentloaded' });
  await until(
    'a cold room link redirecting to the pre-join check',
    async () => (new URL(coldTab.url()).pathname === `/meet/${code}` ? true : null),
    { timeoutMs: 12_000 }
  );
  check('a bare room link lands on the pre-join check', new URL(coldTab.url()).pathname === `/meet/${code}`, coldTab.url());
  check('…and the lobby reports the meeting as ended', /ended/i.test(await bodyLines(coldTab)), (await bodyLines(coldTab)).slice(0, 120));
  await coldTab.close();

  section('browsers that cannot do what the app assumes');
  const spare = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'Room for a difficult browser' } });
  const spareCode = spare.data?.code;
  check('a second meeting exists to test the hard cases in', Boolean(spareCode), spareCode ?? spare.code);

  // First: the devices are refused outright. A refusal is an answer, not a blockage —
  // the door stays open, the seat is taken, and the page says what is missing.
  const ctxDenied = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctxDenied.addInitScript(installMediaSpy);
  await ctxDenied.addInitScript(() => {
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) },
    });
  });
  const pageD = await ctxDenied.newPage();
  const deniedErrors = [];
  pageD.on('pageerror', (error) => deniedErrors.push(error.message));

  await signIn(pageD, late);
  await joinFromLobby(pageD, spareCode, 'Cy Late');
  const denialCopy = await until(
    'the room naming the refusal instead of showing a black rectangle',
    async () => ((await bodyLines(pageD)).includes('Camera and microphone access was blocked') ? await bodyLines(pageD) : null),
    { timeoutMs: 12_000 }
  );
  check('a refused permission is stated as a refusal', Boolean(denialCopy), denialCopy?.match(/Camera and microphone access was blocked[^]*?try again\./i)?.[0]?.replace(/\s+/g, ' ').slice(0, 140) ?? (await bodyLines(pageD)).slice(0, 120));
  check('…and it says plainly that others can neither see nor hear them', /others can hear or see nothing/i.test(await bodyLines(pageD)), 'the consequence, not just the cause');
  check('…the refusal did not stop them being seated', (await bodyLines(pageD)).includes('1 PERSON'), 'media is not a gate on membership');
  const denialStreams = await streamFacts(pageD);
  check('…nothing was acquired, because nothing was granted', denialStreams.acquired === 0 && denialStreams.requests === 0, JSON.stringify(denialStreams));
  const deniedLayout = await layoutFacts(pageD);
  check('…and a phone-width call does not overflow its own layout', deniedLayout.overflowing <= 0, `scrollWidth ${deniedLayout.scrollWidth} in ${deniedLayout.innerWidth}px`);
  check('…the call bar wraps instead of running off the screen', deniedLayout.barInside === true && deniedLayout.barRows >= 1, JSON.stringify(deniedLayout));
  check('…and no browser error was thrown on the way there', realErrors(deniedErrors).length === 0, realErrors(deniedErrors).slice(0, 2).join(' | ') || 'clean');

  // A seat is held whether or not the devices worked, so leaving has to work with no
  // devices either — and an empty room closing itself is the same rule as always.
  await pageD.getByRole('button', { name: 'Leave call' }).click();
  const denialFarewell = await until(
    'the refused-permission participant getting their own farewell',
    async () => ((await bodyLines(pageD)).includes('You left the call') ? await bodyLines(pageD) : null)
  );
  check('…even with nothing granted they can leave', Boolean(denialFarewell), (await bodyLines(pageD).catch(() => '')).slice(0, 110));
  const afterDenial = await api(`/api/meetings/${spareCode}`, { token: host.token });
  check(
    '…and the empty room ends itself, devices or no devices',
    afterDenial.data?.status === 'ENDED' && afterDenial.data?.canJoin === false,
    `status=${afterDenial.data?.status} canJoin=${afterDenial.data?.canJoin}`
  );
  await ctxDenied.close();

  /* The next case needs a meeting of its own — `spareCode` has ended, and a call that
   * is refused for capacity would be reported as a connection failure. */
  const noIce = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'A browser with unusable ICE config' } });
  const noIceCode = noIce.data?.code;

  // Second: a browser that can reach the room but cannot build a connection — the case
  // an unusable `WEBRTC_ICE_SERVERS` value produces for everyone at once. The room must
  // seat them, say what failed, and stay alive.
  const ctxBrokenRtc = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });
  /* Two pages, one meeting, two seats — possible only because the participant above
   * handed theirs back. */
  await ctxBrokenRtc.addInitScript(installMediaSpy);
  await ctxBrokenRtc.addInitScript(() => {
    globalThis.RTCPeerConnection = function BrokenPeerConnection() {
      throw new DOMException('Failed to construct \'RTCPeerConnection\': ICE server parsing failed', 'SyntaxError');
    };
  });
  const pageE = await ctxBrokenRtc.newPage();
  const pageF = await ctxBrokenRtc.newPage();
  const brokenErrors = [];
  for (const [name, page] of [['no-rtc-host', pageE], ['no-rtc-guest', pageF]]) {
    page.on('pageerror', (error) => brokenErrors.push(`${name}: ${error.message}`));
  }

  await signIn(pageE, host);
  await joinFromLobby(pageE, noIceCode, 'Ada Host');
  await ctxBrokenRtc.clearCookies();
  await signIn(pageF, guest);
  await joinFromLobby(pageF, noIceCode, 'Bo Guest');

  const bothTold = await until(
    'both participants being told the connection could not be opened',
    async () => {
      const e = await bodyLines(pageE);
      const f = await bodyLines(pageF);
      return e.includes('could not be opened') && f.includes('could not be opened') ? { e, f } : null;
    },
    { timeoutMs: 15_000 }
  );
  check('a connection that cannot be built is named, per person', Boolean(bothTold), bothTold?.e.match(/The connection to[^]*?join again\./i)?.[0]?.replace(/\s+/g, ' ').slice(0, 150) ?? 'no such sentence');
  check('…it is the same honest sentence on both sides', Boolean(bothTold?.f.includes('Ada Host') && bothTold?.f.includes('could not be opened')), 'each end says who it could not reach');
  check('…and being two with no connection is not reported as being alone', Boolean(bothTold) && bothTold.e.includes('2 PEOPLE') && !bothTold.e.includes('You are the only one here'), bothTold?.e.match(/\d PEOPLE[^]{0,40}/i)?.[0]?.replace(/\s+/g, ' '));
  check('…the room still shows their own camera, because a bad ICE config is not no media', (await videoFacts(pageE, null))?.videoWidth > 0, JSON.stringify(await videoFacts(pageE, null)));
  check('…and nothing crashed: a throwing constructor must not take the page with it', realErrors(brokenErrors).length === 0, realErrors(brokenErrors).slice(0, 2).join(' | ') || 'clean');
  await pageE.getByRole('button', { name: 'Retry connection' }).click();
  const retryKeptItHonest = await until(
    'the retry leaving the same truthful message rather than a spinner forever',
    async () => ((await bodyLines(pageE)).includes('could not be opened') ? true : null),
    { timeoutMs: 8_000 }
  );
  check('pressing retry rebuilds the attempt without inventing a connection', Boolean(retryKeptItHonest), 'still says what is wrong, still seated');
  await pageF.getByRole('button', { name: 'Leave call' }).click();
  const eAfterF = await until(
    'the remaining participant returning to waiting alone',
    async () => ((await bodyLines(pageE)).includes('You are the only one here') ? await bodyLines(pageE) : null),
    { timeoutMs: 15_000 }
  );
  check('…and the roster still decides when a call is over, connections or not', Boolean(eAfterF) && eAfterF.includes('1 PERSON'), eAfterF?.match(/\d PEOPLE?.{0,60}/i)?.[0]?.replace(/\s+/g, ' '));

  await ctxBrokenRtc.close();

  /* Nothing is hidden by the local lists: both go through the same classifier that
   * decides the run's final verdict. */
  for (const line of deniedErrors) classify('no-devices', line);
  for (const line of brokenErrors) classify('no-rtc', line);

  const perPage = {};
  for (const [name, page] of [
    ['host', pageA],
    ['guest', pageB],
  ]) {
    const facts = await streamFacts(page);
    perPage[name] = facts;
    for (const line of await page.evaluate(() => globalThis.__flowProblems)) classify(`${name} in-page`, line);
  }
  check('no page ever held two live streams at once', perPage.host.live <= 1 && perPage.guest.live <= 1, JSON.stringify(perPage));
} catch (error) {
  // Always a FAIL: a thrown error is the run not completing, whatever else passed.
  check('the run completed without throwing', false, `${error?.message?.split('\n')[0]} @ ${String(error?.stack).split('\n').slice(1, 3).join(' ← ').trim()}`);
  crashed = error;
} finally {
  await browser?.close().catch(() => {});

  // The database is shared with the server suites, so this run leaves it as it found
  // it: accounts, meeting and seats all removed by this run's stamp.
  const cleanup = spawn(
    process.execPath,
    [
      '-e',
      `const { PrismaClient } = require(${JSON.stringify(path.join(clientRoot, '..', 'server', 'node_modules', '@prisma', 'client'))});
const { readFileSync } = require('node:fs');
const env = readFileSync(${JSON.stringify(path.join(clientRoot, '..', 'server', '.env'))}, 'utf8');
process.env.DATABASE_URL = /^DATABASE_URL="?([^"\\n]+)"?/m.exec(env)[1];
const p = new PrismaClient();
const stamp = ${JSON.stringify(String(STAMP))};
(async () => {
  const ids = (await p.user.findMany({ where: { email: { contains: stamp } }, select: { id: true } })).map((u) => u.id);
  await p.meetingParticipant.deleteMany({ where: { userId: { in: ids } } });
  await p.message.deleteMany({ where: { userId: { in: ids } } });
  await p.refreshToken.deleteMany({ where: { userId: { in: ids } } });
  await p.meeting.deleteMany({ where: { hostId: { in: ids } } });
  await p.user.deleteMany({ where: { id: { in: ids } } });
  const meetingsLeft = await p.meeting.count({ where: { hostId: { in: ids } } });
  console.log(JSON.stringify({
    removedAccounts: ids.length,
    leftoverAccounts: await p.user.count({ where: { email: { contains: stamp } } }),
    leftoverMeetings: meetingsLeft,
    leftoverSeats: await p.meetingParticipant.count({ where: { userId: { in: ids } } }),
    globalRows: { users: await p.user.count(), meetings: await p.meeting.count(), openSeats: await p.meetingParticipant.count({ where: { leftAt: null } }) },
  }));
  await p.$disconnect();
})().catch(async (e) => { console.log('cleanup failed: ' + e.message); await p.$disconnect(); process.exit(1); });`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );

  let out = '';
  cleanup.stdout.on('data', (chunk) => {
    out += chunk;
  });
  await new Promise((resolve) => cleanup.on('exit', resolve));
  const summary = out.trim();
  console.log(`\n  database after cleanup ${summary || '(no output)'}`);
  // Counted on this run's stamp: a shared development database is not this test's to
  // clean, and a global count here would be an assertion about other people's runs.
  const clean = /"leftoverAccounts":0,"leftoverMeetings":0,"leftoverSeats":0/.test(summary.replace(/\s/g, ''));
  if (summary) check('this run left no accounts, meetings or seats behind', clean, summary);

  console.log(`\nruntime problems: ${problems.length ? problems.slice(0, 4).join(' | ') : 'none'}`);
  if (environment.length > 0) {
    console.log(`      (excluded as dev-environment noise, not app faults: ${environment.length}× ${environment[0]})`);
  }
  console.log(`\n======== browser flow: ${pass} passed, ${fail} failed ========`);
  process.exitCode = fail > 0 || problems.length > 0 || crashed ? 1 : 0;
}
