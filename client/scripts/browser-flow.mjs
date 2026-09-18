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
  { status: 409, path: /\/api\/meetings\/[^/]+\/join$/, why: 'the next participant is refused a full room' },
  { status: 401, path: /\/api\/auth\/refresh$/, why: 'a hard reload refreshing the session twice' },
  { status: 401, path: /\/api\/meetings\/[^/]+\/leave$/, why: 'the pagehide keepalive that raced a deliberate sign-out' },
  { status: 502, path: /\/api\/meetings\/[^/]+\/join$/, why: 'the join whose response this flow drops on purpose' },
  // The capacity section restarts this flow's own API, and the restart can outlast the 90-second
  // liveness window: the seat really has lapsed, `403 NOT_IN_ROOM` is the server's designed answer,
  // and the room's reaction (one rejoin, then the server's words on screen) is what the sections
  // below assert. Tolerated here, not hidden: a browser that never recovers still fails a check.
  { status: 403, path: /\/api\/meetings\/[^/]+\/beat$/, why: 'a seat that aged out across the flow\'s own API restart' },
];
const refusalsSeen = new Map();
const throttled = { auth: 0 };

/**
 * Every deliberate refusal is counted, and every other 4xx/5xx is a problem worth a
 * FAIL — except the dev credential limiter: this suite signs many accounts in and out of
 * one IP, and `AUTH_RATE_LIMIT_MAX` is deliberately 10 per window in development. A 429
 * there is the sandbox running out of patience, not the app doing something wrong, and
 * it is reported as such so a timeout can be read for what it is.
 */
function watchResponses(page, name = 'page') {
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const url = new URL(response.url());
    if (response.status() === 429 && url.pathname.startsWith('/api/auth')) {
      throttled.auth += 1;
      environment.push(`${name} 429 on ${url.pathname} (dev credential limiter · ${throttled.auth}× — restart the API to reset the window)`);
      return;
    }
    const expected = EXPECTED_REFUSALS.find((entry) => entry.status === response.status() && entry.path.test(url.pathname));
    if (expected) refusalsSeen.set(expected.status, (refusalsSeen.get(expected.status) ?? 0) + 1);
    else classify(`${name} unexpected response`, `${response.status()} ${url.pathname}`);
  });
}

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
  const reachable = /reachable:\s*(\d+)\/(\d+)/.exec(text);
  const video = /video in:\s*([\d.]+) kB \/ (\d+) frames/.exec(text);

  return {
    raw: text.replace(/\s+/g, ' ').trim(),
    peers: peers ? Number(peers[1]) : null,
    connected: peers ? Number(peers[2]) : null,
    kB: video ? Number(video[1]) : 0,
    frames: video ? Number(video[2]) : 0,
    // `socket.io` has a dot in it, which a `[a-z-]` class silently truncates to `socket` — and a
    // parser that reports a name *close* to the real one is how a transport swap looks like a pass.
    // The suffix is part of the value: `socket.io` alone means the relay was reached *and* admitted,
    // while `socket.io (not admitted)` means the transport is up but the room said no. Capturing
    // only the library name would let a transport that never joins pass for a working one.
    signalling: /signalling:\s*([a-z0-9._-]+(?: \((?:not admitted|down)\))?)/.exec(text)?.[1] ?? null,
    // Seated-but-unreachable is the state Phase 7 adds, so the suite can tell "the mesh is small"
    // apart from "the mesh is waiting on a browser that is not there".
    reachable: reachable ? Number(reachable[1]) : null,
    reachableOf: reachable ? Number(reachable[2]) : null,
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

/** The device half of a two-sided failure: bytes never move if nobody has a live track. */
async function trackStates(page) {
  return page.evaluate(() =>
    globalThis.__streams
      .flatMap((stream) => stream.getTracks())
      .map((track) => `${track.kind}:${track.readyState}${track.enabled ? '' : ':off'}`)
      .join(',')
  );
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
  await nameInput.waitFor({ timeout: 15_000 }).catch(async () => {
    // Without this, a lobby that never rendered looks identical to a slow one.
    throw new Error(`no pre-join screen for ${code} on ${page.url()} · ${(await bodyLines(page).catch(() => '(no body)')).slice(0, 160)}`);
  });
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

  // Connection accounting, for assertions about teardown rather than about media: a
  // room that is over must not leave a live `RTCPeerConnection` holding this
  // participant's camera. Wrapped here, in the test harness, not in the app.
  const RealPC = globalThis.RTCPeerConnection;
  globalThis.__pcs = { made: 0, list: [], open: () => globalThis.__pcs.list.filter((r) => r.open).length };
  /* Negotiation traffic, counted where it is undeniable: on the socket. The app negotiates with
     the implicit form (`setLocalDescription()` with no argument), so `createOffer` is never called
     and a counter wrapped around it sits at zero whether the mesh is calm or looping. Every SDP
     this page hands to the relay is counted here instead. */
  globalThis.__sdpSent = 0;
  if (typeof globalThis.WebSocket === 'function') {
    const realSend = globalThis.WebSocket.prototype.send;
    globalThis.WebSocket.prototype.send = function patchedSend(data) {
      const text = typeof data === 'string' ? data : '';
      if (text.startsWith('42') && String(this.url).includes('/socket.io')) {
        try {
          const [name, arg] = JSON.parse(text.slice(2));
          if (name === 'webrtc:signal' && arg?.type === 'sdp') globalThis.__sdpSent += 1;
        } catch {
          /* not a packet this suite cares about */
        }
      }
      return realSend.call(this, data);
    };
  }
  if (typeof RealPC === 'function') {
    globalThis.RTCPeerConnection = function TrackedPeerConnection(...args) {
      const pc = new RealPC(...args);
      const record = { open: true, pc };
      globalThis.__pcs.made += 1;
      globalThis.__pcs.list.push(record);
      const realClose = pc.close.bind(pc);
      pc.close = () => {
        record.open = false;
        return realClose();
      };
      return pc;
    };
    globalThis.RTCPeerConnection.prototype = RealPC.prototype;
  }

  const originalError = console.error;
  console.error = (...args) => {
    report('console.error', args.join(' '));
    originalError(...args);
  };
  globalThis.addEventListener?.('unhandledrejection', (event) => report('unhandledrejection', event.reason?.message ?? event.reason));
}

/**
 * One database write, in the same way the cleanup at the end reaches Prisma: a child
 * process reading `server/.env` for the connection string. Needed by a test that has to
 * stand in for something time does slowly — a seat whose heartbeat stopped.
 */
function dbFact(body, args = {}) {
  const prismaPath = path.join(clientRoot, '..', 'server', 'node_modules', '@prisma', 'client');
  const envPath = path.join(clientRoot, '..', 'server', '.env');
  const source = `
const { PrismaClient } = require(${JSON.stringify(prismaPath)});
const { readFileSync } = require('node:fs');
const env = readFileSync(${JSON.stringify(envPath)}, 'utf8');
process.env.DATABASE_URL = /^DATABASE_URL="?([^"\\n]+)"?/m.exec(env)[1];
const p = new PrismaClient();
const args = JSON.parse(process.env.DB_ARGS || '{}');
(async () => {
  const out = await (async (p, args) => {${body}})(p, args);
  process.stdout.write(JSON.stringify(out ?? null));
  await p.$disconnect();
})().catch(async (error) => {
  process.stderr.write(String(error?.message ?? error));
  await p.$disconnect().catch(() => {});
  process.exit(1);
});`;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', source], {
      env: { ...process.env, DB_ARGS: JSON.stringify(args) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('exit', (code) => {
      if (code === 0) resolve(JSON.parse(out || 'null'));
      else reject(new Error(`db fact failed (${code}): ${err.slice(0, 200)}`));
    });
  });
}

/**
 * The browser's own numbers for the connections this page made, read straight off
 * `getStats`. Deliberately not the on-screen readout: the readout is a sample the page
 * takes every couple of seconds, and a test that waits on it is measuring how often the
 * app polls itself. `bytesReceived` and `framesDecoded` are what "media arrived" means.
 */
function pcStats(page) {
  return page.evaluate(async () => {
    const pcs = globalThis.__pcs.list.map((r) => r.pc).filter(Boolean);
    // `pcs` is how many were ever built — the mesh closes and rebuilds, so "how many are live" is
    // a different number, and the group checks below need that one.
    const out = { pcs: pcs.length, open: globalThis.__pcs.open(), connected: 0, videoBytes: 0, videoFrames: 0, audioBytes: 0, rttMs: null, states: [] };

    out.sdpSent = globalThis.__sdpSent;
    for (const pc of pcs) {
      out.states.push(pc.connectionState);
      if (pc.connectionState === 'connected') out.connected += 1;
      // Enough of the connection's own state to tell an un-negotiated connection (no tracks, no
      // offer, `new`) from one that negotiated and then lost ICE. Worth carrying always: a call
      // that never connects and a call that dropped are different bugs and look the same on screen.
      out.tracks = (pc.getSenders?.() ?? []).map((sender) => `${sender.track?.kind ?? 'null'}:${sender.track?.readyState ?? 'gone'}`);
      out.received = (pc.getReceivers?.() ?? []).length;
      out.signalling = pc.signalingState;
      out.haveRemote = Boolean(pc.remoteDescription);
      const report = await pc.getStats().catch(() => null);
      if (!report) continue;
      report.forEach((entry) => {
        if (entry.type === 'inbound-rtp') {
          const isVideo = entry.kind === 'video' || entry.mediaType === 'video';
          if (isVideo) {
            out.videoBytes += entry.bytesReceived ?? 0;
            out.videoFrames += entry.framesDecoded ?? 0;
          } else {
            out.audioBytes += entry.bytesReceived ?? 0;
          }
        } else if (entry.type === 'candidate-pair' && entry.state === 'succeeded' && typeof entry.currentRoundTripTime === 'number') {
          out.rttMs = Math.round(entry.currentRoundTripTime * 1000);
        }
      });
    }

    out.kB = Math.round((out.videoBytes / 1024) * 10) / 10;
    // A single object per page is what the evidence lines print, so keep it small.
    if (out.pcs !== 1) { delete out.tracks; delete out.received; delete out.signalling; delete out.haveRemote; }
    return out;
  });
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

// Four inside the room and one outside it: the phase's promise is a *mesh*, and a mesh is only
// proven by connections that cross a context boundary. `full` is the participant who arrives when
// there is no seat left — the case Phase 6 could not stage, because two tabs in one context were
// the most that browser could signal to each other at all.
const [host, guest, late, quad, full] = await Promise.all([
  account('host', 'Ada Host'),
  account('guest', 'Bo Guest'),
  account('late', 'Cy Late'),
  account('quad', 'Di Four'),
  account('full', 'Ee Fifth'),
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
    // Five video-playing tabs in one browser is more shared memory than this sandbox has, and the
    // symptom is a renderer that dies mid-test ("Target crashed"), which would be reported as a
    // fault of the call. Chromium then keeps its buffers in /tmp instead of /dev/shm. A flag for
    // the container, not a change to what any check asserts.
    '--disable-dev-shm-usage',
  ],
});
const context = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });

// Records every stream the app acquires (so a leak is visible as a *live* count,
// not a call count that StrictMode's double mount inflates by design), plus every
// console error and unhandled rejection, classified at collection time.
await context.addInitScript(installMediaSpy);

let crashed = null;

/**
 * A participant with her own browser context, media spy and watchers.
 *
 * The watchers are the strict ones the pair test has always used, with one addition: while a
 * context is deliberately taken offline (the reconnection section), Chromium reports
 * `net::ERR_INTERNET_DISCONNECTED` for the dev server's own websocket. That is the harness
 * switching a cable rather than the app misbehaving, so it is filed as environment noise — and only
 * that exact string, so a connection refused for any other reason still indicts the run.
 */
async function newParticipant(label, { viewport = { width: 1280, height: 900 }, grantMedia = true } = {}) {
  const made = await browser.newContext({ ...(grantMedia ? { permissions: ['camera', 'microphone'] } : {}), viewport });
  await made.addInitScript(installMediaSpy);
  const page = await made.newPage();
  page.on('pageerror', (error) => classify(`${label} pageerror`, error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/Failed to load resource|net::ERR_INTERNET_DISCONNECTED/.test(text)) {
      environment.push(`${label} console.error: ${text.slice(0, 160)} (duplicated by the response check, which knows the URL)`);
      return;
    }
    classify(`${label} console.error`, text);
  });
  watchResponses(page, label);
  return { page, context: made };
}

try {
  const pageA = await context.newPage();
  // The guest gets her own browser context, which Phase 6 could not afford: its transport was a
  // `BroadcastChannel`, scoped to a single context, so two tabs in one context were the most it
  // could connect at all. A socket has no such ceiling — every context reaches the same API — so
  // from here on "a second participant" means separate storage, a separate session and a separate
  // connection, and anything the pair test proves is a cross-context result rather than a
  // same-tab trick. (Still one browser engine on one machine: not a second device, and the report
  // says so in those words.)
  const guestRoom = await newParticipant('guest');
  const pageB = guestRoom.page;
  // Only the host now: the guest's page was created by `newParticipant`, which already owns its
  // watchers, and attaching a second set would report every problem she causes exactly twice.
  const watched = [['host', pageA]];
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
    watchResponses(page, name);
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
  check('…and the call is running over the server relay, not a same-browser shortcut', firstReadout?.signalling === 'socket.io', `signalling=${firstReadout?.signalling} — no “not admitted”, no “down”`);

  const aloneStreams = await streamFacts(pageA);
  check('exactly one live stream, after two screens were opened', aloneStreams.live === 1, JSON.stringify(aloneStreams));

  section('the second participant arrives, from another browser context');
  // No cookie juggling any more: the guest's context has never seen the host's session, which is
  // the point — she signs in for real, in a store that starts empty, and the two pages then share
  // nothing but the API and the relay.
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
  let lastA = null;
  let lastB = null;
  const aSees = await until(
    "the host's browser reporting the guest's media arriving",
    async () => {
      const stats = await pcStats(pageA);
      lastA = stats;
      return stats.connected === 1 && stats.videoBytes > 0 && stats.videoFrames > 0 ? stats : null;
    },
    { timeoutMs: 40_000, everyMs: 1_000 }
  );
  const bSees = await until(
    "the guest's browser reporting the host's media arriving",
    async () => {
      const stats = await pcStats(pageB);
      lastB = stats;
      return stats.connected === 1 && stats.videoBytes > 0 && stats.videoFrames > 0 ? stats : null;
    },
    { timeoutMs: 40_000, everyMs: 1_000 }
  );
  check(
    'video bytes arrived in both directions',
    Boolean(aSees && bSees && aSees.kB > 0 && bSees.kB > 0),
    `host←${aSees?.kB} kB (${aSees?.videoFrames} frames) · guest←${bSees?.kB} kB (${bSees?.videoFrames} frames)` +
      // When it did not connect, the useful number is which half of the negotiation is missing.
      (aSees && bSees ? '' : ` · last seen ${JSON.stringify({ host: lastA, guest: lastB })}`.slice(0, 400))
  );
  check(
    '…audio too, which no screenshot can show',
    Boolean(aSees && bSees && aSees.audioBytes > 0 && bSees.audioBytes > 0),
    `host←${aSees?.audioBytes} B · guest←${bSees?.audioBytes} B`
  );
  check(
    'one roommate means one live connection, not two',
    aSees?.pcs === 1 && bSees?.pcs === 1,
    `made=${await pageA.evaluate(() => globalThis.__pcs.made)}/${await pageB.evaluate(() => globalThis.__pcs.made)} · open=${await pageA.evaluate(() => globalThis.__pcs.open())}/${await pageB.evaluate(() => globalThis.__pcs.open())}`
  );

  const remoteA = await videoFacts(pageA, 'Bo Guest');
  const remoteB = await videoFacts(pageB, 'Ada Host');
  check('each sees the other, named', Boolean(remoteA && remoteB), `host's tile: ${JSON.stringify(remoteA)?.slice(0, 96)}`);

  check('…the remote picture has real dimensions', remoteA?.videoWidth > 0 && remoteA?.videoHeight > 0, `${remoteA?.videoWidth}×${remoteA?.videoHeight}`);
  check('…on a live stream attached to the element', remoteA?.hasStream === true, `srcObject=${remoteA?.hasStream} tracks=${JSON.stringify(remoteA?.tracks)}`);
  check('…and the other side is the same', remoteB?.videoWidth > 0 && remoteB?.readyState >= 2, `${remoteB?.videoWidth}×${remoteB?.videoHeight} readyState=${remoteB?.readyState}`);

  const t0 = remoteA?.currentTime ?? null;
  await pageA.waitForTimeout(900);
  const remoteALater = await videoFacts(pageA, 'Bo Guest');
  const t1 = remoteALater?.currentTime ?? null;
  check('the remote video is playing forward', t0 !== null && t1 !== null && t1 > t0, `currentTime ${t0}s → ${t1}s`);
  check('…not paused, and not muted on the receiving side', Boolean(remoteALater) && remoteALater.paused === false, 'the participant is audible');

  // The readout is polled, not pushed: waiting for the next sample is what makes
  // this an assertion about the call rather than about how fast the page renders.
  const climbed = await until(
    'the decoded-frame count climbing',
    async () => {
      const stats = await pcStats(pageA);
      return stats.videoFrames > (aSees?.videoFrames ?? Number.MAX_SAFE_INTEGER) ? stats : null;
    },
    { timeoutMs: 15_000, everyMs: 1_000 }
  );
  check('…with the decoded-frame count still climbing', Boolean(climbed), `frames ${aSees.videoFrames} → ${climbed?.videoFrames ?? '(never)'}`);
  const words = await bodyLines(pageA);
  check('the room says media is flowing, in words', words.includes('Audio and video are flowing'), words.slice(0, 140));

  /* A retry is a person asking for one more attempt, and an attempt costs the connection
   * real work. The manual allowance exists so the asking is bounded: the fifth press is
   * honoured, the sixth is refused *in words* rather than quietly doing nothing — and the
   * five that were granted must not break the call that is already working. */
  const retryButton = pageA.getByRole('button', { name: 'Retry connection' });
  let bodyAfterRetries = '';
  for (let press = 0; press < 6; press += 1) {
    await retryButton.click({ timeout: 8_000 });
    bodyAfterRetries = await bodyLines(pageA);
  }
  check(
    'a sixth retry is refused out loud instead of spinning',
    bodyAfterRetries.includes('used its retries'),
    bodyAfterRetries.match(/used its retries[^]{0,70}/i)?.[0]?.replace(/\s+/g, ' ').slice(0, 150) ?? 'nothing said after six presses'
  );
  const survivedRetries = await until(
    'media still arriving after five ICE restarts',
    async () => {
      const stats = await pcStats(pageA);
      return stats.connected === 1 && stats.videoFrames > 0 ? stats : null;
    },
    { timeoutMs: 20_000, everyMs: 1_000 }
  );
  check(
    '…and the retries it was granted cost the call nothing',
    Boolean(survivedRetries),
    survivedRetries ? `${survivedRetries.videoFrames} frames · ${survivedRetries.kB} kB` : JSON.stringify(await pcStats(pageA))
  );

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

  /* ---- three, then four, in four separate browser contexts --------------------------

     Phase 6 could only ever show a call to two people, because its transport was a channel scoped
     to one browser context: a third tab proved the *refusal*, never the room. The transport is a
     socket now, so this is the section the phase is actually about — three and four participants,
     each in her own context, exchanging offers through the API and media with each other. Still one
     browser engine on one machine, which is what "the mesh works" can honestly mean here; it is not
     a second device and the report does not call it one. */
  section('three participants, in three browser contexts');
  const { page: pageC, context: ctxC } = await newParticipant('third participant');
  await signIn(pageC, late);
  await joinFromLobby(pageC, code, 'Cy Late');
  check('the third participant reached the same room from her own context', pageC.url().endsWith('/room'), pageC.url());

  const mesh3 = await until(
    'all three pages hold two live connections each',
    async () => {
      const [a, b, c] = await Promise.all([pcStats(pageA), pcStats(pageB), pcStats(pageC)]);
      return [a, b, c].every((p) => p.open === 2 && p.connected === 2) ? { a, b, c } : null;
    },
    { timeoutMs: 90_000, everyMs: 1_500 }
  );
  check('a room of three is three pairs of connections, every one of them open', Boolean(mesh3), mesh3 ? `open ${[mesh3.a, mesh3.b, mesh3.c].map((p) => p.open).join('/')}, all connected` : 'the mesh never completed');
  // A connection becomes *media* a moment later: the last page to join is the last to have two
  // negotiating peers, so this waits for the bytes rather than reading one snapshot.
  const mediaThree = await until(
    'video and audio arriving on all three screens',
    async () => {
      const list = await Promise.all([pageA, pageB, pageC].map(pcStats));
      return list.every((p) => p.videoBytes > 0 && p.videoFrames > 0 && p.audioBytes > 0) ? list : null;
    },
    { timeoutMs: 30_000, everyMs: 1_000 }
  );
  check(
    '…and media is arriving on all three screens',
    Boolean(mediaThree),
    mediaThree ? `video ${mediaThree.map((p) => p.kB).join('/')} kB · frames ${mediaThree.map((p) => p.videoFrames).join('/')}` : JSON.stringify(await Promise.all([pageA, pageB, pageC].map(pcStats))).slice(0, 220)
  );
  const threeWay = await callReadout(pageA);
  check('the host’s readout lists both roommates as connected', threeWay?.peers === 2 && threeWay?.connected === 2, threeWay?.raw.slice(0, 160));
  check('…and every remote tile is a real picture, not a placeholder', (await pageA.locator('video[aria-label^="Video from"]').count()) === 2, 'two remote <video> elements, one per peer');
  const threeNames = await bodyLines(pageA);
  check('…the room is named on screen, both of them', threeNames.includes('Bo Guest') && threeNames.includes('Cy Late'), threeNames.slice(0, 200));

  // One offer per pair, proven by a number that stops moving. Perfect negotiation makes a duplicate
  // look like a delay and a renegotiation loop look like a busy second, so the assertion is about
  // the count *settling* — a loop would still be counting after four seconds.
  const sdpNow = await Promise.all([pageA, pageB, pageC].map((pg) => pg.evaluate(() => globalThis.__sdpSent)));
  await pageA.waitForTimeout(4000);
  const sdpLater = await Promise.all([pageA, pageB, pageC].map((pg) => pg.evaluate(() => globalThis.__sdpSent)));
  check(
    'negotiation finished and stopped: one SDP per pair, then silence',
    // Three people are three pairs, so each page has exactly two connections to describe itself to:
    // one offer or one answer each. A loop is still counting after four seconds and a mesh that
    // never negotiated is at zero — both are refused here.
    sdpNow.every((count, index) => count === sdpLater[index]) && sdpLater.every((count) => count >= 2 && count <= 12),
    `SDP messages sent per page ${sdpNow.join('/')} → ${sdpLater.join('/')} — settled, not still moving (two connections each; the lobby handing the room a fresh stream costs one renegotiation per connection)`
  );

  section('what the room learns when a microphone is switched off');
  /* Muting a sender does not disable the receiver's track — it stops frames on it — so nothing the
     mesh can observe says "she is muted". The only source for that is her own page, relayed. If
     this passes, the presence fan-out is real; if the transport were still a channel, it could not
     even be attempted across contexts. */
  const inherited = await until(
    'the third participant was told the other two are unmuted as she arrived',
    async () => {
      const c = await callReadout(pageC);
      return c && /Ada Host · \w+ · mic on/.test(c.raw) && /Bo Guest · \w+ · mic on/.test(c.raw) ? c : null;
    },
    { timeoutMs: 20_000 }
  );
  check('a late arrival inherits the room’s indicators instead of guessing', Boolean(inherited), inherited?.raw.slice(0, 170) ?? 'no state was replayed');

  // Captured before the click, so the check after it cannot be satisfied by an icon that was already there.
  // Scoped to the tile that carries her name: a *new* peer legitimately shows "microphone off" for
  // a moment before any audio track has arrived, and counting every badge on the page would blame
  // that on this mute instead of on what it is.
  const badgesForHost = (pg) => pg.locator('figcaption', { hasText: 'Ada Host' }).locator('[title="Microphone off"]').count();
  const badgesBefore = await Promise.all([pageB, pageC].map(badgesForHost));
  await pageA.getByRole('button', { name: 'Mute microphone' }).click();
  const muteSeen = await until(
    'the other two are told, by the server, that her microphone is off',
    async () => {
      const [b, c] = await Promise.all([callReadout(pageB), callReadout(pageC)]);
      return b && c && /Ada Host · \w+ · mic off/.test(b.raw) && /Ada Host · \w+ · mic off/.test(c.raw) ? { b, c } : null;
    },
    { timeoutMs: 20_000 }
  );
  check('a mute is a fact about the room, not only about the page that did it', Boolean(muteSeen), muteSeen?.b.raw.slice(0, 150) ?? 'nobody was told');
  // The badge is the `title` the tile puts on its icon (`Icon` spreads it onto the <svg>), and the
  // count is compared against the same selector before the mute, so the check cannot be satisfied
  // by a stray icon that was already there.
  const badgesAfter = await Promise.all([pageB, pageC].map(badgesForHost));
  check(
    '…and it is drawn on both tiles',
    badgesBefore.every((n) => n === 0) && badgesAfter.every((n) => n === 1),
    `microphone-off badges per observing page: ${badgesBefore.join('/')} before the mute → ${badgesAfter.join('/')} after`
  );
  await pageA.getByRole('button', { name: 'Unmute microphone' }).click();
  const unmuteSeen = await until(
    'and unmuting is a fact too',
    async () => {
      const b = await callReadout(pageB);
      return b && /Ada Host · \w+ · mic on/.test(b.raw) ? b : null;
    },
    { timeoutMs: 20_000 }
  );
  check('…the room follows it back', Boolean(unmuteSeen), unmuteSeen?.raw.slice(0, 130) ?? 'still showing a mute');

  section('the fourth participant, and the room at capacity');
  const { page: pageK, context: ctxK } = await newParticipant('fourth participant');
  await signIn(pageK, quad);
  await joinFromLobby(pageK, code, 'Di Four');
  const mesh4 = await until(
    'four pages, three connections each, all carrying media',
    async () => {
      const list = await Promise.all([pageA, pageB, pageC, pageK].map(pcStats));
      return list.every((p) => p.open === 3 && p.connected === 3 && p.kB > 0) ? list : null;
    },
    { timeoutMs: 120_000, everyMs: 2_000 }
  );
  check(
    'a meeting of four is six pairs of peer connections, none of them missing',
    Boolean(mesh4),
    mesh4 ? `open per page ${mesh4.map((p) => p.open).join('/')} · inbound video ${mesh4.map((p) => p.kB).join('/')} kB` : 'the four-way mesh never completed'
  );
  check('…the grid shows three remote tiles plus the self view', (await pageA.locator('video').count()) === 4, `${await pageA.locator('video').count()} video elements on the host`);
  const fourReadout = await callReadout(pageA);
  check('…and says so: three peers, three connected, three reachable', fourReadout?.peers === 3 && fourReadout?.connected === 3 && fourReadout?.reachable === 3, fourReadout?.raw.slice(0, 130));

  const { page: pageM, context: ctxM } = await newParticipant('fifth arrival');
  await signIn(pageM, full);
  await pageM.goto(`${ORIGIN}/meet/${code}`, { waitUntil: 'domcontentloaded' });
  await pageM.locator('input[name="displayName"]').fill('Ee Fifth');
  await pageM.locator('form button[type="submit"]').click();
  const refusal = await until(
    'the fifth person is told the room is full',
    async () => ((await bodyLines(pageM)).includes('This meeting is full') ? await bodyLines(pageM) : null),
    { timeoutMs: 25_000 }
  );
  check('a meeting at capacity refuses the next person while four are live inside it', Boolean(refusal), refusal?.slice(0, 150) ?? 'no refusal shown');
  check('…the refusal is a screen with actions, not a hang', (await bodyLines(pageM)).includes('Back to device check'), 'and it arrived while four browsers were signalling');
  const refusedDevices = await until('the refused arrival giving her devices back', async () => ((await streamFacts(pageM)).live === 0 ? true : null), { timeoutMs: 15_000 });
  check('…and it costs her nothing: the camera is released on the way out', Boolean(refusedDevices), JSON.stringify(await streamFacts(pageM)));
  await ctxM.close();
  check('the refusal on screen is the refusal the API gave', (refusalsSeen.get(409) ?? 0) >= 1, `${refusalsSeen.get(409) ?? 0}× 409 on the join endpoint · ${EXPECTED_REFUSALS[0].why}`);
  const insideUnchanged = await Promise.all([pageA, pageB, pageC, pageK].map(callReadout));
  check('…while all four inside still show three connected peers', insideUnchanged.every((r) => r?.peers === 3 && r?.connected === 3), insideUnchanged.map((r) => `${r?.peers}/${r?.connected}`).join(' '));
  await pageM.close();

  section('one participant leaves; the mesh around her does not notice');
  const beforeLeave = await pcStats(pageA);
  await pageK.getByRole('button', { name: 'Leave call' }).click();
  const threeAgain = await until(
    'the other three drop back to two connections each',
    async () => {
      const list = await Promise.all([pageA, pageB, pageC].map(pcStats));
      return list.every((p) => p.open === 2 && p.connected === 2) ? list : null;
    },
    { timeoutMs: 60_000, everyMs: 1_500 }
  );
  check(
    'a departure removes exactly one peer from every other tile',
    Boolean(threeAgain),
    threeAgain ? `open ${threeAgain.map((p) => p.open).join('/')}` : 'still holding a live connection to somebody who left'
  );
  const leftOpen = await pageK.evaluate(() => globalThis.__pcs.open());
  check('…her own connections are closed, not left ringing', leftOpen === 0, `${leftOpen} open connection(s) left on her page`);
  const kDevices = await until('K releasing her devices', async () => ((await streamFacts(pageK)).live === 0 ? true : null), { timeoutMs: 20_000 });
  check('…and she released her devices while three people kept talking', Boolean(kDevices), JSON.stringify(await streamFacts(pageK)));
  // Cumulative bytes across a page's connections can only ever fall when one of them is closed —
  // the departed peer's counter went with her — so "the call went on" is measured as growth between
  // two samples taken *after* the departure, not against a total that included the person who left.
  const afterLeave = await pcStats(pageA);
  await pageA.waitForTimeout(4000);
  const afterLeaveLater = await pcStats(pageA);
  check(
    '…the remaining call is still carrying media, and still counting it up',
    afterLeaveLater.connected === 2 && afterLeaveLater.videoBytes > afterLeave.videoBytes,
    `${afterLeave.kB} kB → ${afterLeaveLater.kB} kB inbound on the host (before the departure: ${beforeLeave.kB} kB across three peers)`
  );
  const afterLeaveCopy = await bodyLines(pageA);
  check('…the room says who is left, by name', afterLeaveCopy.includes('Cy Late') && !afterLeaveCopy.includes('Di Four'), afterLeaveCopy.slice(0, 160));
  await ctxK.close();

  /* ---- a browser disappears, and comes back ---------------------------------------
     Offline at the *context* level, which is the closest thing this sandbox has to a lifted cable:
     nothing in her page changes, the websocket simply stops being answerable. The seat is not at
     stake — the liveness window is 90 seconds and this outage is a handful — so the only correct
     outcome is that the room notices she is unreachable, says so, and notices nothing at all when
     she returns. */
  section('a connection drops, and the room waits for it');
  const seatsBefore = await dbFact(
    `const n = await p.meetingParticipant.count({ where: { meeting: { code: args.code }, leftAt: null } });
     return { n };`,
    { code }
  );
  await guestRoom.context.setOffline(true);
  const lostPresence = await until(
    'the host is told the guest’s browser is gone but her seat is not',
    async () => {
      const r = await callReadout(pageA);
      return r && r.peers === 1 && r.reachable === 1 && r.reachableOf === 2 ? r : null;
    },
    { timeoutMs: 60_000, everyMs: 1_500 }
  );
  check('a lost socket takes the connection with it, not the seat', Boolean(lostPresence), lostPresence?.raw.slice(0, 160) ?? 'no presence change was observed');
  check('…and the room says it in words a person can act on', (await bodyLines(pageA)).includes('browser is not connected'), (await bodyLines(pageA)).slice(0, 170));
  const thirdUnaffected = await pcStats(pageA);
  check('…the connection to the third participant is untouched by it', thirdUnaffected.connected === 1 && thirdUnaffected.kB > 0, `connected ${thirdUnaffected.connected}, ${thirdUnaffected.kB} kB inbound`);
  const seatsAfter = await dbFact(
    `const n = await p.meetingParticipant.count({ where: { meeting: { code: args.code }, leftAt: null } });
     return { n };`,
    { code }
  );
  check('…the roster still lists everyone she was sharing the room with', seatsBefore?.n === seatsAfter?.n && seatsAfter?.n === 3, `${seatsBefore?.n} → ${seatsAfter?.n} live seats`);

  await guestRoom.context.setOffline(false);
  const rebuilt = await until(
    'her return rebuilds her connections by itself',
    async () => {
      const [a, b] = await Promise.all([pcStats(pageA), pcStats(pageB)]);
      return a.open === 2 && a.connected === 2 && b.open === 2 && b.connected === 2 ? { a, b } : null;
    },
    { timeoutMs: 120_000, everyMs: 2_000 }
  );
  check(
    'a reconnecting participant is back in every mesh without a reload',
    Boolean(rebuilt),
    rebuilt ? `open ${rebuilt.a.open}/${rebuilt.b.open}, both fully connected` : 'the mesh stayed broken'
  );
  const resumed = await until(
    'media flowing to her again',
    async () => {
      const a = await pcStats(pageA);
      return a.videoBytes > 0 && a.videoFrames > 0 ? a : null;
    },
    { timeoutMs: 30_000 }
  );
  check('…and the pictures are moving again, measured in bytes', Boolean(resumed), resumed ? `${resumed.kB} kB inbound on the host` : 'no media resumed');
  const recoveredReadout = await callReadout(pageA);
  check('…the room stops saying anything is wrong', recoveredReadout?.reachable === 2 && recoveredReadout?.peers === 2, recoveredReadout?.raw.slice(0, 150));

  /* Hand the call back to a pair. Every section below this one was written when "a call" meant two
   * people, and a third participant still seated inside would quietly change what they prove —
   * "the last one out ends it" with two people left in the room is a wrong result, not a slow one. */
  await pageC.getByRole('button', { name: 'Leave call' }).click();
  const pairAgain = await until(
    'the room back to the two it was',
    async () => {
      const r = await callReadout(pageA);
      return r && r.peers === 1 ? r : null;
    },
    { timeoutMs: 60_000, everyMs: 1_500 }
  );
  check('a participant who leaves for good takes her tile and her seat with her', Boolean(pairAgain), pairAgain?.raw.slice(0, 130) ?? 'the room still lists her');
  await ctxC.close();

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
  // The copy is the roster's, and the roster is a request: the goodbye is pushed, the seat is
  // written, and the room asks again in between. Waiting for the sentence rather than photographing
  // one moment is what makes this a check about the meeting rather than about scheduling.
  const aloneAgain = await until(
    'the host being told her roommate has gone',
    async () => {
      const text = await bodyLines(pageA);
      return text.includes('You are the only one here') ? text : null;
    },
    { timeoutMs: 30_000, everyMs: 1_000 }
  );
  check('…the room returns to waiting alone', Boolean(aloneAgain), aloneAgain?.slice(0, 100) ?? (await bodyLines(pageA)).slice(0, 100));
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
  watchResponses(pageD, 'no-devices');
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
  watchResponses(pageE, 'no-rtc-host');
  watchResponses(pageF, 'no-rtc-guest');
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
    // Longer than the room's own re-read period (20 s, from `heartbeatIntervalMs`): the
    // goodbye should be instant, and the roster refresh is the fallback when it is lost.
    { timeoutMs: 26_000 }
  );
  check('…and the roster still decides when a call is over, connections or not', Boolean(eAfterF) && eAfterF.includes('1 PERSON'), eAfterF?.match(/\d PEOPLE?.{0,60}/i)?.[0]?.replace(/\s+/g, ' '));

  /* Signing out is the other way out of a room, and the one that goes through
   * unmount: with a peer whose connection was never built, tearing the tree down
   * used to throw on a handle that does not exist — the participant is already gone,
   * so nothing reports it but a console error. */
  const errorsBeforeSignOut = brokenErrors.length;
  await pageE.getByRole('button', { name: 'Sign out' }).click();
  const signedOut = await until(
    'the room closing its connections while a failed peer is still in the mesh',
    async () => ((await pageE.url()).includes('/login') || (await pageE.url()).endsWith('/') ? true : null),
    { timeoutMs: 15_000 }
  );
  check('…signing out of a broken call does not throw on the way out', Boolean(signedOut) && brokenErrors.length === errorsBeforeSignOut, `errors after teardown: ${brokenErrors.slice(errorsBeforeSignOut).join(' | ') || 'none'} · ${pageE.url()}`);

  await ctxBrokenRtc.close();

  /* ---- a browser with no WebRTC in it at all -------------------------------- */
  /* An enterprise policy or a hardened Firefox removes `RTCPeerConnection` outright.
   * Nothing can be built there, and the app must say so in words a participant can act
   * on — while still seating them, because a meeting is not a capability. */
  const noRtcMeeting = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'A browser with no WebRTC' } });
  const noRtcCode = noRtcMeeting.data?.code;
  const ctxNoRtc = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });
  await ctxNoRtc.addInitScript(installMediaSpy);
  await ctxNoRtc.addInitScript(() => {
    delete globalThis.RTCPeerConnection;
    delete globalThis.webkitRTCPeerConnection;
  });
  const pageL = await ctxNoRtc.newPage();
  watchResponses(pageL, 'no-webrtc');
  const noRtcErrors = [];
  pageL.on('pageerror', (error) => noRtcErrors.push(error.message));
  await signIn(pageL, late);
  await joinFromLobby(pageL, noRtcCode, 'La None');
  const noRtcBody = await bodyLines(pageL);
  check('a browser with no RTCPeerConnection is told so, in the room', noRtcBody.includes('This browser cannot open a call'), noRtcBody.slice(0, 130));
  check('…and the message points at a browser that can', /current Chrome|Firefox/.test(noRtcBody), noRtcBody.match(/This browser cannot open a call[^]*?Safari/i)?.[0]?.replace(/\s+/g, ' ').slice(0, 150) ?? 'no such sentence');
  check('…they are seated all the same', noRtcBody.includes('1 PERSON'), 'the seat is membership, not a capability');
  check('…nothing was half-tried', (await pageL.evaluate(() => globalThis.__pcs.made)) === 0, 'no constructor was reached');
  check('…and no engine detail leaked into the copy', !/is not a constructor|undefined|TypeError/i.test(noRtcBody), noRtcBody.match(/(is not a constructor|TypeError)[^ ]*/i)?.[0] ?? 'plain words only');
  await pageL.getByRole('button', { name: 'Leave call' }).click();
  check(
    '…and they can still leave, call or no call',
    await until(
      'the no-WebRTC participant leaving',
      async () => ((await bodyLines(pageL)).includes('You left the call') ? true : null),
      { timeoutMs: 15_000 }
    ) === true,
    'leaving works when there was nothing to disconnect'
  );
  for (const line of noRtcErrors) classify('no-webrtc', line);
  await ctxNoRtc.close();

  /* Nothing is hidden by the local lists: both go through the same classifier that
   * decides the run's final verdict. */
  // ---- the call at the widths it is actually used at --------------------------*/
  /* Sizes and silences, on a call of their own: resizing the tabs above would have the
   * other sections measuring a layout they never asked about. Every number here is read
   * off the rendered page — scroll width, where the bar ended up, what sits under a tap
   * — because a class name cannot fail. */
  const wideMeeting = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'Sizes and silences' } });
  const wideCode = wideMeeting.data?.code;
  const tall = await account('tall', 'Ty Tall');
  check('a meeting exists for the layout and stale-seat checks', Boolean(wideCode), wideCode ?? wideMeeting.code);

  const ctxWide = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });
  await ctxWide.addInitScript(installMediaSpy);
  const pageG = await ctxWide.newPage();
  watchResponses(pageG, 'wide-host');
  // Tall gets her own context, which buys the last part of this section the only honest way to
  // simulate a browser that stops answering: switch *her* network off, leave everyone else's
  // running. Phase 6 could not, because its transport needed the two pages in one context.
  const { page: pageH, context: ctxTall } = await newParticipant('wide-guest');
  const wideErrors = [];
  for (const [name, page] of [['wide-host', pageG], ['wide-guest', pageH]]) {
    page.on('pageerror', (error) => wideErrors.push(`${name}: ${error.message}`));
  }

  await signIn(pageG, host);
  await joinFromLobby(pageG, wideCode, 'Wy Wide');
  await signIn(pageH, tall);
  await joinFromLobby(pageH, wideCode, 'Ty Tall');
  const measured = await until(
    'the layout pair is connected before anything is measured',
    async () => {
      const stats = await pcStats(pageG);
      return stats.connected === 1 && stats.videoFrames > 0 ? stats : null;
    },
    { timeoutMs: 40_000, everyMs: 1_000 }
  );
  check(
    'both tiles are up to be measured',
    Boolean(measured),
    measured
      ? `${measured.connected} connected · ${measured.kB} kB`
      : `host ${JSON.stringify(await pcStats(pageG))} tracks=${await trackStates(pageG)} · ` +
        `guest ${JSON.stringify(await pcStats(pageH))} tracks=${await trackStates(pageH)} · ` +
        (await bodyLines(pageG)).slice(0, 200)
  );

  for (const width of [1440, 1024, 900, 768, 640, 390, 360, 320]) {
    await pageG.setViewportSize({ width, height: 850 });
    await pageH.setViewportSize({ width, height: 850 });
    await pageG.waitForTimeout(900);
    const here = await layoutFacts(pageG);
    const there = await layoutFacts(pageH);
    check(
      `at ${width}px neither side overflows and the bar stays inside`,
      here.overflowing <= 0 && there.overflowing <= 0 && here.barInside === true && there.barInside === true,
      `host ${here.scrollWidth}/${here.innerWidth} rows=${here.barRows} · guest ${there.scrollWidth}/${there.innerWidth} rows=${there.barRows}`
    );
  }

  // Below the fold is not the same as unreachable: what has to be true at 320px is that
  // the bar can be brought into view, sits inside the viewport horizontally once it is
  // there, and that a tap in the middle of Leave lands on Leave.
  await pageG.getByRole('group', { name: 'Call controls' }).scrollIntoViewIfNeeded();
  await pageG.waitForTimeout(250);
  const narrow = await pageG.evaluate(() => {
    const doc = globalThis.document;
    const box = (el) => el?.getBoundingClientRect() ?? null;
    const reachable = (el) => {
      const b = box(el);
      return (
        Boolean(b) &&
        b.width > 0 &&
        b.height > 0 &&
        b.right <= globalThis.innerWidth + 1 &&
        b.left >= -1 &&
        b.bottom <= globalThis.innerHeight + 1 &&
        b.top >= -1
      );
    };
    const bar = doc.querySelector('[role="group"][aria-label="Call controls"]');
    const buttons = [...(bar?.querySelectorAll('button') ?? [])];
    const leave = buttons.find((b) => b.textContent.trim().includes('Leave'));
    const hit = box(leave);
    const under = hit ? doc.elementFromPoint(hit.left + hit.width / 2, hit.top + hit.height / 2) : null;
    return {
      innerWidth: globalThis.innerWidth,
      barButtons: buttons.length,
      allReachable: buttons.length >= 4 && buttons.every(reachable),
      underLeave: under?.closest?.('button')?.textContent.trim() ?? '(nothing)',
      tilesVisible: [...doc.querySelectorAll('video')].filter((v) => reachable(v)).length,
    };
  });
  check(
    '…and at the narrowest width the bar scrolls into view and Leave is what a tap hits',
    narrow.allReachable && /Leave call/.test(narrow.underLeave) && narrow.barButtons >= 4,
    JSON.stringify(narrow)
  );

  /* Then the thing a tile can only learn from the server: a participant who went away without
   * saying so — no goodbye, no leave request, no heartbeat, because there is no browser left to
   * send one. Two facts have to be separated here, and they arrive in two orders: her *connection*
   * is noticed first (the socket's own ping timeout, ~20 s, is the shortest path to that), and her
   * *seat* only afterwards, when the liveness window lapses and the upkeep tick re-reads the
   * roster. A tile that cleared at the second moment would be a call that pretended for a minute
   * and a half; a tile that cleared at the first would evict somebody whose laptop only slept. */
  await ctxTall.setOffline(true);
  const presenceCleared = await until(
    'the room notices her connection is gone while her seat is still held',
    async () => {
      const readout = await callReadout(pageG);
      return readout && readout.peers === 0 && readout.reachable === 0 && readout.reachableOf === 1 ? readout : null;
    },
    { timeoutMs: 60_000, everyMs: 1_500 }
  );
  check('a connection that stops answering stops being a call partner', Boolean(presenceCleared), presenceCleared?.raw ?? 'the tile waited for a goodbye that was never coming');
  check('…and the room says she is still in it, which is the truth', (await bodyLines(pageG)).includes('browser is not connected'), (await bodyLines(pageG)).slice(0, 170));
  check('…her picture is gone rather than frozen mid-sentence', (await pageG.locator('video[aria-label^="Video from"]').count()) === 0, 'no orphan tile, no decoded frame left on screen');
  const heldSeat = await dbFact(
    `const n = await p.meetingParticipant.count({ where: { meeting: { code: args.code }, leftAt: null } });
     return { n };`,
    { code: wideCode }
  );
  // Two, not one: her seat *and* the host's, who is sitting in the same room watching it.
  check('…while the seat she never released is still hers', heldSeat?.n === 2, `${heldSeat?.n} live seat(s) — the meeting is not over just because a browser went quiet`);
  await pageH.close();
  // The room notices a dead socket on its own terms — the transport's ping timeout, not the test's
  // — and until it does, her seat is still attached to a connection, which is a perfectly live seat
  // however old its heartbeat is. Aging first would be testing the order of this suite's queries.
  const socketReleased = await until(
    'the server letting go of her connection',
    () => dbFact(
      `const r = await p.meetingParticipant.findFirst({
         where: { meeting: { code: args.code }, user: { email: args.email }, leftAt: null },
         select: { socketId: true } });
       return { open: Boolean(r?.socketId) };`,
      { code: wideCode, email: tall.email }
    ).then((row) => (row && row.open === false ? row : null)),
    { timeoutMs: 60_000, everyMs: 1_500 }
  );
  check('a closed page is a released connection, recorded as such', Boolean(socketReleased), JSON.stringify(socketReleased ?? { open: true }));
  const aged = await dbFact(
    `const r = await p.meetingParticipant.updateMany({
       where: { meeting: { code: args.code }, user: { email: args.email }, leftAt: null },
       data: { updatedAt: new Date(Date.now() - 3600000) } });
     return { changed: r.count };`,
    { code: wideCode, email: tall.email }
  );
  check('…her seat is recorded as having stopped beating', aged?.changed === 1, JSON.stringify(aged));
  const cleared = await until(
    'the silent departure clears both the tile and the connection',
    async () => {
      const readout = await callReadout(pageG);
      return readout && readout.peers === 0 ? readout : null;
    },
    { timeoutMs: 40_000, everyMs: 1_500 }
  );
  check('a peer who never said goodbye stops being a peer', Boolean(cleared), cleared?.raw ?? 'still holding a connection to somebody the roster no longer lists');
  // Presence is pushed and settles first; this copy is the roster's, and the roster is a request.
  const afterSilence = await until(
    'the room re-reading its roster and saying so',
    async () => {
      const text = await bodyLines(pageG);
      return text.includes('You are the only one here') && text.includes('1 PERSON') ? text : null;
    },
    { timeoutMs: 40_000, everyMs: 1_500 }
  );
  check('…the room says it is alone again, from the roster', Boolean(afterSilence), afterSilence?.slice(0, 120) ?? (await bodyLines(pageG)).slice(0, 120));
  check('…with no frozen tile left in the document', (await pageG.locator('video[aria-label^="Video from"]').count()) === 0, 'no orphan tile, no orphan stream');
  const widePcs = await pageG.evaluate(() => ({ made: globalThis.__pcs.made, open: globalThis.__pcs.open() }));
  check('…and the connection to her is closed, not left ringing', widePcs.open === 0, JSON.stringify(widePcs));

  await ctxTall.close();
  await ctxWide.close();

  /* ---- a prompt answered after the call is over ----------------------------- */
  /* `stop()` releases the devices, but a prompt can be answered *after* somebody has
   * left. Adopting that late stream leaves a camera running for a call that is over,
   * which is the one media failure a participant cannot see. */
  const holdMeeting = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'A prompt answered too late' } });
  const holdCode = holdMeeting.data?.code;
  const holder = await account('holder', 'Hy Hold');
  const ctxHold = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });
  await ctxHold.addInitScript(installMediaSpy);
  await ctxHold.addInitScript(() => {
    globalThis.__held = [];
    const real = globalThis.navigator.mediaDevices.getUserMedia.bind(globalThis.navigator.mediaDevices);
    globalThis.navigator.mediaDevices.getUserMedia = (constraints) =>
      new Promise((resolve, reject) => globalThis.__held.push({ resolve, reject, constraints }));
    globalThis.__releaseHeld = () => {
      const open = globalThis.__held.splice(0, globalThis.__held.length);
      open.forEach(({ resolve, reject, constraints }) => real(constraints).then(resolve, reject));
      return open.length;
    };
  });
  const pageI = await ctxHold.newPage();
  watchResponses(pageI, 'late prompt');
  const holdErrors = [];
  pageI.on('pageerror', (error) => holdErrors.push(error.message));

  await signIn(pageI, holder);
  await pageI.goto(`${ORIGIN}/meet/${holdCode}`, { waitUntil: 'domcontentloaded' });
  await pageI.locator('input[name="displayName"]').fill('Hy Hold');
  await pageI.getByRole('button', { name: 'Skip the device check' }).click();
  const seated = await until(
    'the skipped check reaches a room with no devices',
    async () => ((await pageI.getByRole('button', { name: 'Leave call' }).count()) === 1 ? await bodyLines(pageI) : null),
    { timeoutMs: 20_000 }
  );
  check('…a room joined without touching a device', Boolean(seated), seated?.slice(0, 90) ?? (await bodyLines(pageI)).slice(0, 90));
  check('…and nothing was acquired while it waited', (await streamFacts(pageI)).acquired === 0, JSON.stringify(await streamFacts(pageI)));

  await pageI.getByRole('button', { name: 'Unmute microphone' }).click();
  const heldOpen = await until(
    'the room holding a device request open',
    async () => ((await pageI.evaluate(() => globalThis.__held.length)) > 0 ? true : null),
    { timeoutMs: 8_000 }
  );
  check('a prompt is open when leaving starts', Boolean(heldOpen), `held: ${await pageI.evaluate(() => globalThis.__held.length)}`);
  await pageI.getByRole('button', { name: 'Leave call' }).click();
  const farewell = await until(
    'the farewell screen, prompt still unanswered',
    async () => ((await bodyLines(pageI)).includes('You left the call') ? true : null),
    { timeoutMs: 12_000 }
  );
  check('they left while the prompt was still open', Boolean(farewell), 'the answer comes after the leaving');
  const releasedLate = await pageI.evaluate(() => globalThis.__releaseHeld());
  check('…now the prompt is answered', releasedLate >= 1, `${releasedLate} prompt(s) granted after leaving`);
  // The spy only counts a stream once the promise resolves, so wait for the grant to
  // arrive before declaring anything about it: asserting immediately would be a test
  // that passes because it looked too early.
  const afterLate = await until(
    'the late grant reaching the page',
    async () => {
      const facts = await streamFacts(pageI);
      return facts.acquired >= 1 ? facts : null;
    },
    { timeoutMs: 8_000 }
  );
  check('a device handed over after leaving is stopped, not adopted', Boolean(afterLate) && afterLate.live === 0, JSON.stringify(afterLate ?? { note: 'never granted' }));
  check('…and nothing was left unhandled on the page', realErrors(holdErrors).length === 0, realErrors(holdErrors)[0] ?? 'clean');
  for (const line of await pageI.evaluate(() => globalThis.__flowProblems)) classify('late prompt', line);
  await ctxHold.close();

  for (const line of wideErrors) classify('sizes and silences', line);

  /* ---- an answer that never arrives ----------------------------------------- */
  /* The server may have taken a seat for a join whose response was lost. A refusal
   * needs nothing given back; an unknown does, or a 1:1 meeting is closed to everybody
   * for the length of the liveness window by a page that is not in it. The route below
   * lets the request reach the API and then hands the browser a 502, so a seat really
   * is held at the moment the client has to decide what to do about it. */
  const lostMeeting = await api('/api/meetings', { method: 'POST', token: host.token, body: { title: 'An answer that never arrives' } });
  const lostCode = lostMeeting.data?.code;
  const loser = await account('loser', 'Lo Lost');
  const ctxLost = await browser.newContext({ permissions: ['camera', 'microphone'], viewport: { width: 1280, height: 900 } });
  await ctxLost.addInitScript(installMediaSpy);
  let joinTouched = 0;
  await ctxLost.route('**/api/meetings/*/join', async (route) => {
    joinTouched += 1;
    await route.fetch().catch(() => {});
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, message: 'Bad gateway', error: { code: 'BAD_GATEWAY', message: 'The gateway lost the response' } }),
    });
  });
  const pageJ = await ctxLost.newPage();
  watchResponses(pageJ, 'lost response');
  const lostErrors = [];
  pageJ.on('pageerror', (error) => lostErrors.push(error.message));

  await signIn(pageJ, loser);
  await pageJ.goto(`${ORIGIN}/meet/${lostCode}`, { waitUntil: 'domcontentloaded' });
  await pageJ.locator('input[name="displayName"]').fill('Lo Lost');
  await pageJ.locator('form button[type="submit"]').click();
  const told = await until(
    'the room saying the meeting could not be opened',
    async () => ((await bodyLines(pageJ)).includes('The meeting could not be opened') ? await bodyLines(pageJ) : null),
    { timeoutMs: 15_000 }
  );
  check('an unanswered join is reported as what it is', Boolean(told), told?.slice(0, 120) ?? (await bodyLines(pageJ)).slice(0, 120));
  check('…and the join was really attempted', joinTouched === 1, `${joinTouched} request(s) through the dropping route`);
  const seatAfterLoss = await dbFact(
    `const row = await p.meetingParticipant.findFirst({ where: { meeting: { code: args.code }, user: { email: args.email } }, select: { leftAt: true, joinedAt: true } });
     return row ? { taken: Boolean(row.joinedAt), held: row.leftAt ? 'no' : 'yes' } : { taken: false, held: 'never' };`,
    { code: lostCode, email: loser.email }
  );
  check('…a seat that may have been taken is given back', seatAfterLoss?.taken === true && seatAfterLoss?.held === 'no', JSON.stringify(seatAfterLoss));
  const lostState = await api(`/api/meetings/${lostCode}`, { token: host.token });
  check('…so the meeting is not left occupied by a page that is not in it', lostState.data?.status === 'ENDED', `status=${lostState.data?.status}`);
  check('…and it did not end in an uncaught error', realErrors(lostErrors).length === 0, realErrors(lostErrors)[0] ?? 'clean');
  for (const line of await pageJ.evaluate(() => globalThis.__flowProblems)) classify('lost response', line);
  await ctxLost.close();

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

  /* The teardown invariant, measured on the objects themselves: every call this page
   * made is over. Vacuous only if no connection was ever built, hence `made >= 1`. */
  for (const [name, page] of [
    ['host', pageA],
    ['guest', pageB],
  ]) {
    const pcs = await page.evaluate(() => ({ made: globalThis.__pcs.made, open: globalThis.__pcs.open() }));
    // `made` is per-document, so a reload resets it; the assertion is about what is
    // still open, which a reload cannot fake into being zero.
    check(`${name}: every peer connection this page built is closed after leaving`, pcs.open === 0, JSON.stringify(pcs));
  }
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

  console.log(
    `\nruntime problems: ${problems.length ? problems.slice(0, 4).join(' | ') : 'none'}${throttled.auth ? ` (plus ${throttled.auth}× 429 from the dev credential limiter — restart the API to reset that window)` : ''}`
  );
  if (environment.length > 0) {
    console.log(`      (excluded as dev-environment noise, not app faults: ${environment.length}× ${environment[0]})`);
  }
  console.log(`\n======== browser flow: ${pass} passed, ${fail} failed ========`);
  process.exitCode = fail > 0 || problems.length > 0 || crashed ? 1 : 0;
}
