#!/usr/bin/env node
/**
 * Phase 7 acceptance run: the realtime contract, driven by a real Socket.IO client.
 *
 *   node scripts/test-realtime.mjs                    # starts its own API on :4110
 *   REALTIME_TEST_BASE=http://127.0.0.1:4000 node scripts/test-realtime.mjs
 *
 * What `test-room.sh` proves is that a seat exists, is idempotent and costs capacity. What it
 * cannot prove is anything about *reaching* somebody, because the browser used to do that alone
 * between two tabs. This suite is the other half, and it is the part that a unit test would only
 * pretend to cover: the auth boundary, per-meeting room authorisation, who a signal is delivered
 * to, and what happens when a connection dies mid-call.
 *
 * Deliberately *not* here: SDP semantics and media. The relay never parses an offer, so there is
 * nothing to test in it beyond "did the right bytes reach the right one socket" — and media bytes
 * are counted by `client/scripts/browser-flow.mjs`, which sits in real browsers with real capture
 * devices. A mock peer connection here would prove the routing and nothing else, so the payloads
 * are opaque strings instead.
 *
 * Real MariaDB, real sockets, no mocks.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { io } from 'socket.io-client';
import { PrismaClient } from '@prisma/client';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
dotenv.config({ path: path.join(serverRoot, '.env'), quiet: true });

const PORT = Number(process.env.REALTIME_TEST_PORT || 4110);
const CAPACITY = 4;
const BASE = process.env.REALTIME_TEST_BASE || `http://127.0.0.1:${PORT}`;
const PW = 'correct horse 92';
const STAMP = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** Everything a socket says, recorded, so assertions read history instead of racing callbacks. */
const sockets = [];
let pass = 0;
const failures = [];

function check(name, expected, actual, evidence = '') {
  const ok = String(expected) === String(actual);
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name.padEnd(52)} ${evidence}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name.padEnd(52)} expected ${expected} got ${actual} | ${evidence}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until the condition holds. A missing event fails the suite; it never passes quietly. */
async function until(condition, { timeoutMs = 5000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

async function portIsOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.setTimeout(250);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function api(method, route, { token, body } = {}) {
  const response = await globalThis.fetch(`${BASE}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* an assertion will notice the shape */
  }
  return { status: response.status, json, text };
}

/**
 * One connection, with every event kept. `onAny` rather than per-event listeners because the
 * negative assertions matter as much as the positive ones — "nobody else in the room got this"
 * is a claim about events that did *not* arrive, and that is only visible in a full recording.
 */
function connect({ token, label }) {
  const socket = io(BASE, {
    path: '/socket.io',
    transports: ['websocket'],
    auth: token ? { token } : {},
    reconnection: false,
    timeout: 4000,
  });
  const box = { socket, label, events: [], connected: false, error: null };
  socket.onAny((event, payload) => box.events.push({ event, payload }));
  socket.on('connect', () => {
    box.connected = true;
  });
  socket.on('connect_error', (error) => {
    box.error = error;
  });
  sockets.push(box);
  return box;
}

const seen = (box, match) => box.events.filter(match);
const byEvent = (box, event) => seen(box, (entry) => entry.event === event);

function emit(box, event, payload) {
  box.socket.emit(event, payload);
}

/** A request that answers, so admission is a fact and not a hope. */
function request(box, event, payload) {
  return new Promise((resolve) => {
    box.socket.timeout(5000).emit(event, payload, (error, result) => resolve({ error: error?.message ?? null, result: result ?? null }));
  });
}

async function join(box, code) {
  return request(box, 'meeting:join', { code });
}

/**
 * Asserts a refusal *arrived*, rather than reading whatever happened to be in the log at the
 * moment the emit returned. Every negative-looking assertion below goes through this, because a
 * check that reads `at(-1)` immediately after `emit` is a check of timing, not of behaviour: it
 * passes when the server is slow in the wrong direction and fails when it is fast, and both of
 * those are useless results.
 */
async function expectRefusal(name, box, code, act, evidence) {
  const before = byEvent(box, 'socket:error').length;
  await act();
  const found = await until(
    () => seen(box, (e) => e.event === 'socket:error').slice(before).find((entry) => entry.payload?.code === code),
    { timeoutMs: 3000, intervalMs: 20 }
  );
  const got = found ? code : (seen(box, (e) => e.event === 'socket:error').slice(before).at(-1)?.payload?.code ?? '(none)');
  check(name, code, got, evidence);
  return Boolean(found);
}

/** The last event of a name, or an empty object — so a missing event fails its check, it does not
 * abort the run. A suite that throws on line 30 reports one problem; a suite that keeps going
 * reports all of them, which is what matters the first time somebody changes the gateway. */
const lastPayload = (box, event) => byEvent(box, event).at(-1)?.payload ?? {};

async function main() {
  // Spawning is the default because the suite needs an API configured *for this test* — capacity
  // 4, and a rate-limit budget big enough to burst. Pointing it at whatever is already listening
  // (REALTIME_TEST_BASE) is allowed for debugging, but never automatic: a stale process on the
  // port deciding the result is the worst kind of green.
  let child = null;
  if (!process.env.REALTIME_TEST_BASE) {
    if (await portIsOpen(PORT)) {
      // Not "reuse it" and not "pick another one": an occupied port here means a previous run left
      // something behind, and every number below would then describe that process instead of this
      // one. Say so and stop — a suite that silently tests the wrong server is worse than no suite.
      console.error(`FAIL  port ${PORT} is already in use — stop whatever is listening, or set REALTIME_TEST_BASE deliberately`);
      process.exit(1);
    }
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: serverRoot,
      env: {
        ...process.env,
        PORT: String(PORT),
        // The whole point of the phase is a room of more than two, so the suite runs with the
        // number it is testing rather than the number the developer's `.env` happens to hold.
        MEETING_MAX_PARTICIPANTS: String(CAPACITY),
        AUTH_RATE_LIMIT_MAX: '200',
        RATE_LIMIT_MAX: '5000',
        LOG_LEVEL: 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // A file, not a buffer: a crash mid-run has to leave the server's own log behind to read, which
    // is exactly the evidence an in-memory array loses when the process that collected it dies.
    const logPath = path.join(os.tmpdir(), 'realtime-test-api.log');
    const logStream = fs.createWriteStream(logPath);
    child.stdout.pipe(logStream);
    child.stderr.pipe(logStream);
    if (!(await until(() => portIsOpen(PORT), { timeoutMs: 20000, intervalMs: 200 }))) {
      console.error(`FAIL  the API this suite needed did not start; see ${logPath}`);
      process.exit(1);
    }
    console.log(`spawned a private API on :${PORT} (capacity ${CAPACITY}) — log: ${logPath}`);
  }

  const prisma = new PrismaClient();
  // Every path out of here has to take the spawned API with it, including the ones that leave by
  // exception: a run that dies mid-suite used to leave a server on the port, and the next run then
  // measured *that* instead of the code under test.
  const teardown = () => {
    try {
      prisma.$disconnect().catch(() => {});
    } catch {
      /* already gone */
    }
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      // Graceful shutdown may be waiting on a websocket this suite never closed; give it a moment,
      // then stop being polite. Without this the orphan holds the port for the next run.
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 3000).unref();
    }
  };
  process.on('exit', teardown);

  /* --- accounts, a meeting, and the seats that make a socket legitimate ------------ */

  const people = {};
  for (const key of ['A', 'B', 'C', 'D', 'E', 'X']) {
    const email = `p7${key}-${STAMP}@dev.meetflow.test`;
    const created = await api('POST', '/api/auth/register', { body: { name: `P7 ${key}`, email, password: PW } });
    people[key] = { email, token: created.json?.data?.accessToken ?? null, name: `P7 ${key}` };
  }
  check('six accounts for one group call', '6/6', `${Object.values(people).filter((p) => p.token).length}/6`, 'A-D seated, E over capacity, X never joins');

  const created = await api('POST', '/api/meetings', { token: people.A.token, body: { title: 'Group call' } });
  const code = created.json?.data?.code;
  check('meeting created for the mesh', 201, created.status, `code ${code}`);

  const participantIds = {};
  for (const key of ['A', 'B', 'C', 'D']) {
    const joined = await api('POST', `/api/meetings/${code}/join`, { token: people[key].token, body: { displayName: `P7 ${key}` } });
    participantIds[key] = joined.json?.data?.participant?.id ?? null;
    if (key !== 'A') check(`${key} holds a seat`, 201, joined.status, `roster ${joined.json?.data?.roster?.length}`);
  }
  check('a group of four is seated', 4, Object.values(participantIds).filter(Boolean).length, 'one id per participant, from the roster, never from a socket payload');

  const overflow = await api('POST', `/api/meetings/${code}/join`, { token: people.E.token, body: { displayName: 'P7 E' } });
  check('the fifth seat is refused by the API', 409, overflow.status, `code=${overflow.json?.error?.code}`);
  check('…with the configured capacity in the refusal', CAPACITY, overflow.json?.error?.details?.capacity, `MEETING_MAX_PARTICIPANTS=${CAPACITY} — the number came from the environment, not a constant`);

  /* --- the handshake: who may open a connection at all ---------------------------- */

  const anon = connect({ label: 'anonymous' });
  await until(() => anon.error !== null, { timeoutMs: 4000 });
  check('an unauthenticated socket is refused the handshake', true, anon.error !== null, `message: ${anon.error?.message}`);
  check('…and the refusal names itself', 'TOKEN_MISSING', anon.error?.data?.code ?? '(no code)', 'so a client can tell "sign in" from "the server is down"');

  const forged = connect({ token: 'header.payload.notsignature', label: 'forged token' });
  await until(() => forged.error !== null, { timeoutMs: 4000 });
  check('a forged token is refused too', true, forged.error !== null, `message: ${forged.error?.message}`);

  const stranger = connect({ token: people.X.token, label: 'X' });
  await until(() => stranger.connected, { timeoutMs: 4000 });
  const strangerJoin = await join(stranger, code);
  check('a signed-in stranger is admitted to the socket', true, stranger.connected, 'identity proves only who you are');
  check('…but not to somebody else’s meeting', 'NOT_SEATED', strangerJoin.result?.error?.code ?? JSON.stringify(strangerJoin), 'the meeting is authorised per room, against a live seat in MySQL');
  check('…and the refusal came back on the request', false, Boolean(strangerJoin.result?.ok), 'an ack the client can branch on, not a silent drop');
  check('…and the room never heard about them', 0, byEvent(stranger, 'webrtc:signal').length, 'no fan-out to an unauthorised connection');

  /* --- presence: joining a room is an event other people see ---------------------- */

  const A = connect({ token: people.A.token, label: 'A' });
  const B = connect({ token: people.B.token, label: 'B' });
  const C = connect({ token: people.C.token, label: 'C' });
  const D = connect({ token: people.D.token, label: 'D' });
  for (const box of [A, B, C, D]) await until(() => box.connected, { timeoutMs: 4000 });

  const aJoin = await join(A, code);
  check('the first connection is admitted', true, aJoin.result?.ok ?? JSON.stringify(aJoin), 'ack carries the verdict');
  check('…and finds nobody else reachable', '[]', JSON.stringify(lastPayload(A, 'meeting:participants').participants ?? null), 'the room is the presence list, so an empty room is an empty answer');
  check('…and publishes the capacity the API refused with', CAPACITY, lastPayload(A, 'meeting:participants').capacity, 'one number, from one place');

  await expectRefusal(
    'a signal before joining is refused',
    B,
    'NOT_SEATED',
    async () => emit(B, 'webrtc:signal', { to: participantIds.A, type: 'bye' }),
    'subscribing is what makes a participant addressable'
  );

  await join(B, code);
  check('the second connection sees the first arrive', participantIds.A, lastPayload(B, 'meeting:participants').participants?.[0] ?? '(none)', 'arrival discovery is the room’s answer, not a broadcast');
  await until(() => byEvent(A, 'participant:joined').length > 0, { timeoutMs: 3000 });
  check('…and the first sees the second', participantIds.B, lastPayload(A, 'participant:joined').participantId ?? '(none)', 'participant:joined carries an id, no names, no emails');
  check('…and nobody else is told about it', 0, byEvent(stranger, 'participant:joined').length, 'a room’s events stay in its room');

  await join(C, code);
  await join(D, code);
  await until(() => byEvent(A, 'participant:joined').length === 3, { timeoutMs: 4000 });
  check('all four are mutually reachable', '3', String(new Set(byEvent(A, 'participant:joined').map((e) => e.payload.participantId)).size), 'three roommates, three arrival events, each exactly one');

  const seatedNow = await prisma.meetingParticipant.count({ where: { meeting: { code }, leftAt: null } });
  check('the durable roster still lists four', 4, seatedNow, 'a live mesh added no row and released none — membership stayed REST’s job');

  /* --- routing: one signal, one recipient ---------------------------------------- */

  const offer = { type: 'sdp', sdp: { type: 'offer', sdp: 'v=0\r\nopaque-to-the-relay\r\n' } };
  emit(A, 'webrtc:signal', { to: participantIds.B, ...offer });
  await until(() => byEvent(B, 'webrtc:signal').length === 1, { timeoutMs: 3000 });
  const relayed = lastPayload(B, 'webrtc:signal');
  check('an offer reaches its addressee', participantIds.A, relayed.from, '`from` is the server’s record of the sender, not the payload’s');
  check('…with the payload intact', 'v=0\r\nopaque-to-the-relay\r\n', relayed.sdp.sdp, 'the relay neither parses nor rewrites an SDP');

  const answer = { type: 'sdp', sdp: { type: 'answer', sdp: 'v=0\r\nanswer\r\n' } };
  emit(B, 'webrtc:signal', { to: participantIds.A, ...answer });
  await until(() => byEvent(A, 'webrtc:signal').some((e) => e.payload.sdp?.type === 'answer'), { timeoutMs: 3000 });
  check('the answer comes back to the offerer', 'answer', byEvent(A, 'webrtc:signal').find((e) => e.payload.sdp?.type === 'answer')?.payload.sdp.type, 'both directions of one pair connection');

  const ice = { type: 'candidate', candidate: { candidate: 'candidate:1 1 udp 2113937151 192.0.2.4 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 } };
  emit(B, 'webrtc:signal', { to: participantIds.A, ...ice });
  await until(() => byEvent(A, 'webrtc:signal').some((e) => e.payload.type === 'candidate'), { timeoutMs: 3000 });
  check('a trickled ICE candidate is relayed', 'candidate:1 1 udp 2113937151 192.0.2.4 54321 typ host', byEvent(A, 'webrtc:signal').find((e) => e.payload.type === 'candidate')?.payload.candidate.candidate, 'the message that decides whether two browsers can find each other');
  check('…with its sdpMLineIndex kept', 0, byEvent(A, 'webrtc:signal').find((e) => e.payload.type === 'candidate')?.payload.candidate.sdpMLineIndex, 'dropping it would mis-attach the candidate on the far side');

  emit(A, 'webrtc:signal', { to: participantIds.B, type: 'bye' });
  await until(() => byEvent(B, 'webrtc:signal').some((e) => e.payload.type === 'bye'), { timeoutMs: 3000 });
  check('a goodbye reaches its peer', 'bye', lastPayload(B, 'webrtc:signal').type, 'so the tile is told by the far side, not by a timeout');

  await sleep(400);
  check('a mesh of four is not a broadcast', 0, byEvent(C, 'webrtc:signal').length + byEvent(D, 'webrtc:signal').length, 'C and D were in the room for every one of those messages and received none');
  check('…including the one addressed to nobody', 0, seen(A, (e) => e.event === 'webrtc:signal' && e.payload.to !== undefined).length, '`to` is a routing key, not something the receiver has to read');

  emit(B, 'webrtc:signal', { to: '11111111-1111-4111-8111-111111111111', type: 'bye' });
  emit(B, 'webrtc:signal', { to: participantIds.B, type: 'bye' });
  await sleep(350);
  check('a stranger id is dropped, not delivered', 0, byEvent(C, 'webrtc:signal').filter((e) => e.payload.from === participantIds.B).length, 'no mailbox for a participant the meeting does not list');
  check('…and the sender keeps their connection', true, B.socket.connected, 'a dropped message is a lost frame, not an evicted participant');

  /* --- the relay refuses what is not a signal ------------------------------------- */

  await expectRefusal(
    'an SDP type in the wire field is refused',
    A,
    'BAD_SIGNAL',
    async () => emit(A, 'webrtc:signal', { to: participantIds.B, type: 'offer', sdp: { type: 'offer', sdp: 'v=0' } }),
    'the vocabulary is offer/answer/candidate *inside* type:sdp'
  );
  await expectRefusal(
    'a 40 kB blob is refused',
    A,
    'BAD_SIGNAL',
    async () => emit(A, 'webrtc:signal', { to: participantIds.B, type: 'sdp', sdp: { type: 'offer', sdp: 'x'.repeat(40000) } }),
    'maxHttpBufferSize is not the only ceiling that matters'
  );
  await expectRefusal(
    'an over-long candidate is refused',
    A,
    'BAD_SIGNAL',
    async () => emit(A, 'webrtc:signal', { to: participantIds.B, type: 'candidate', candidate: { candidate: 'y'.repeat(900) } }),
    'no single field may become a payload dump'
  );
  emit(A, 'webrtc:signal', { to: participantIds.B, type: 'sdp', sdp: { type: 'offer', sdp: 'v=0\r\nclean\r\n' } });
  await sleep(250);
  emit(A, 'webrtc:signal', { to: participantIds.B, type: 'bye', from: participantIds.C, role: 'impersonator', dial: '+1' });
  await sleep(250);
  const lastToB = lastPayload(B, 'webrtc:signal');
  check('a forged `from` in the payload loses', participantIds.A, lastToB.from, 'identity is what the socket was authenticated as, always');
  check(
    '…and invented fields never cross the relay',
    'from,type',
    Object.keys(lastToB).sort().join(','),
    'the relayed object is rebuilt from checked fields — `role`, `dial` and even the routing key `to` stayed behind'
  );

  await expectRefusal(
    'an SDP type outside the four is refused',
    A,
    'BAD_SIGNAL',
    async () => emit(A, 'webrtc:signal', { to: participantIds.B, type: 'sdp', sdp: { type: 'nonsense', sdp: 'v=0' } }),
    'a description this browser cannot build is not a signal'
  );

  /* --- participant state: what a room learns about a microphone -------------------- */

  emit(A, 'participant:state', { audio: false, video: true });
  await until(() => byEvent(B, 'participant:state').length === 1, { timeoutMs: 3000 });
  const stateEvent = lastPayload(B, 'participant:state');
  check('a muted microphone is published to the room', 'false,true', `${stateEvent.audio},${stateEvent.video}`, 'the only state a participant may claim about themselves');
  check('…attributed to the sender', participantIds.A, stateEvent.participantId, 'a tile knows whose mute it is showing');
  check('…and not echoed back to the sender', 0, byEvent(A, 'participant:state').length, 'a room does not need to be told its own news');
  await expectRefusal(
    'state that is not two booleans is refused',
    C,
    'BAD_STATE',
    async () => emit(C, 'participant:state', { audio: 'yes', video: 'no' }),
    'an indicator that lies is worse than one that is missing'
  );
  await expectRefusal(
    'a stranger cannot publish presence',
    stranger,
    'NOT_SEATED',
    async () => emit(stranger, 'participant:state', { audio: false, video: false }),
    'no seat, no voice in the room'
  );

  /* --- one seat, one connection --------------------------------------------------- */

  const A2 = connect({ token: people.A.token, label: 'A2' });
  await until(() => A2.connected, { timeoutMs: 4000 });
  await join(A2, code);
  await sleep(350);
  // Addressed to A, so the question is which of A's two connections answers — and the answer has
  // to be exactly one of them, or the mesh has two copies of the same person.
  emit(C, 'webrtc:signal', { to: participantIds.A, type: 'sdp', sdp: { type: 'answer', sdp: 'v=0\r\nthe second socket\r\n' } });
  await until(() => byEvent(A2, 'webrtc:signal').some((e) => e.payload.from === participantIds.C), { timeoutMs: 3000 });
  await sleep(300);
  check('a reload replaces the seat’s connection', 1, byEvent(A2, 'webrtc:signal').filter((e) => e.payload.from === participantIds.C).length, 'the second socket gets the offers');
  check('…and the first stops receiving them', 0, byEvent(A, 'webrtc:signal').filter((e) => e.payload.from === participantIds.C).length, 'one seat never means two meshes with duplicate offers');
  check('…without telling the room somebody left', 0, byEvent(D, 'participant:left').filter((e) => e.payload.participantId === participantIds.A).length, 'a takeover is not a departure — the person is still in the call');

  const seatRow = await prisma.meetingParticipant.findUnique({ where: { id: participantIds.A }, select: { socketId: true } });
  check('the seat records which connection it rides', A2.socket.id, seatRow.socketId, 'the column Phase 1 reserved is now written, and only here');

  /* --- departure, and what the room does about it ---------------------------------- */

  const leftBefore = byEvent(A2, 'participant:left').length;
  B.socket.disconnect();
  await until(() => byEvent(A2, 'participant:left').length > leftBefore, { timeoutMs: 4000 });
  check('a dropped connection is a presence event', participantIds.B, lastPayload(A2, 'participant:left').participantId, 'a tile clears now, not after a 90-second window');
  const stillSeated = await prisma.meetingParticipant.count({ where: { meeting: { code }, leftAt: null } });
  check('…but not a lost seat', 4, stillSeated, 'a lost websocket and a lost meeting are different facts');

  const B2 = connect({ token: people.B.token, label: 'B2' });
  await until(() => B2.connected, { timeoutMs: 4000 });
  await join(B2, code);
  await until(() => byEvent(A2, 'participant:joined').some((e) => e.payload.participantId === participantIds.B), { timeoutMs: 4000 });
  const replayed = await until(() => byEvent(B2, 'meeting:participants').at(-1) ?? null, { timeoutMs: 4000 });
  check('a participant who arrives late inherits the room’s indicators', 'false,true', (() => {
    const mine = replayed?.payload?.participantStates ?? [];
    const ofA = mine.find((entry) => entry.participantId === participantIds.A) ?? {};
    return `${ofA.audio},${ofA.video}`;
  })(), 'state is replayed on admission, so a reloaded or late tile is not wrong until somebody toggles');

  check('the reconnected participant is back in every room', participantIds.B, lastPayload(A2, 'participant:joined').participantId, 'the mesh rebuilds from the same two events that built it');
  emit(A2, 'webrtc:signal', { to: participantIds.B, ...ice });
  await until(() => byEvent(B2, 'webrtc:signal').length > 0, { timeoutMs: 3000 });
  check('…and can be addressed again', participantIds.A, lastPayload(B2, 'webrtc:signal').from, 're-admission is what a reconnect is for');

  const endedElsewhere = await api('POST', `/api/meetings/${code}/leave`, { token: people.B.token, body: {} });
  check('leaving over REST still works with a socket open', true, endedElsewhere.json?.data?.left ?? JSON.stringify(endedElsewhere.json), 'membership stayed REST’s job');
  await until(() => byEvent(A2, 'participant:left').length >= 2, { timeoutMs: 4000 });
  const cleared = await prisma.meetingParticipant.findUnique({ where: { id: participantIds.B }, select: { socketId: true, leftAt: true } });
  check('…and clears the connection it held', null, String(cleared.socketId), 'a released seat must not keep pointing at a socket');
  const orphanJoin = await connect({ token: people.B.token, label: 'B3' });
  await until(() => orphanJoin.connected, { timeoutMs: 4000 });
  check('a participant who left cannot re-subscribe', 'NOT_SEATED', (await join(orphanJoin, code)).result?.error?.code ?? '(none)', 'the realtime room follows the roster exactly');

  /* --- a valid session is not a licence for every meeting ------------------------- */

  const second = await api('POST', '/api/meetings', { token: people.C.token, body: { title: 'Another call' } });
  const otherCode = second.json?.data?.code;
  const crossed = await join(A2, otherCode);
  check('subscribing is authorised per meeting', 'NOT_SEATED', crossed.result?.error?.code ?? JSON.stringify(crossed), 'A is in one meeting and cannot listen to another');
  const garbage = await request(A2, 'meeting:join', { code: 'nonsense' });
  check('a malformed code is refused before it is looked up', 'BAD_CODE', garbage.result?.error?.code ?? JSON.stringify(garbage), 'no query is spent on junk, and no code shape leaks');

  /* --- the flood brake ------------------------------------------------------------ */

  // A2 is A's live connection by now (the takeover above replaced A), so this counts what the
  // *current* holder of the seat received. Asking A would be asking a socket the room correctly
  // stopped routing to — which is exactly the duplicate-connection rule, tested from the other side.
  const deliveredBefore = byEvent(A2, 'webrtc:signal').filter((e) => e.payload.from === participantIds.D).length;
  for (let i = 0; i < 500; i += 1) emit(D, 'webrtc:signal', { to: participantIds.A, type: 'bye' });
  await sleep(700);
  const delivered = byEvent(A2, 'webrtc:signal').filter((e) => e.payload.from === participantIds.D).length - deliveredBefore;
  const throttled = byEvent(D, 'socket:error').filter((e) => e.payload.code === 'SLOW_DOWN').length;
  check('a burst of 500 signals stops at the window’s ceiling', true, delivered === 400, `${delivered} of 500 delivered to A2`);
  check('…and the surplus is named, not swallowed', true, throttled >= 50, `${throttled} SLOW_DOWN refusals`);
  check('…without dropping the connection', true, D.socket.connected, 'the room recovers by itself, which is why this is not a ban');
  await sleep(10_200);
  emit(D, 'webrtc:signal', { to: participantIds.A, type: 'bye' });
  const after = await until(() => byEvent(A2, 'webrtc:signal').filter((e) => e.payload.from === participantIds.D).length > deliveredBefore + delivered, { timeoutMs: 3000 });
  check('the window rolls and signalling resumes', true, after, 'a rate limit that never resets is an outage with extra steps');

  /* --- the backstop: a seat that lapses without a goodbye --------------------------

     C's connection is healthy and its seat is not: ageing `updatedAt` past the liveness window is
     what a closed laptop looks like from the server's side. Nothing tells the room — no leave, no
     disconnect — so only the sweep can, and this is the one check that has to wait for a timer. */

  await prisma.meetingParticipant.updateMany({
    where: { id: participantIds.C },
    data: { updatedAt: new Date(Date.now() - 120_000) },
  });
  const swept = await until(() => byEvent(A2, 'participant:left').some((e) => e.payload.participantId === participantIds.C), {
    timeoutMs: 25_000,
    intervalMs: 500,
  });
  check('a lapsed seat is evicted from the room', true, swept, 'the sweep runs every 15s and re-asks MySQL who still holds a seat');
  check('…and its connection is closed rather than ignored', false, C.socket.connected, 'a participant with no seat must not keep a websocket into other people’s calls');

  /* --- cleanup, and the state the room leaves behind ------------------------------ */

  emit(A2, 'meeting:leave', {});
  await sleep(250);
  // D witnesses this, not C: the sweep above disconnected C on purpose, and asking an evicted
  // connection to confirm an announcement would be testing that it is gone.
  check('leaving the room announces it', true, byEvent(D, 'participant:left').some((e) => e.payload.participantId === participantIds.A), 'meeting:leave is presence, not membership');
  const afterLeave = await prisma.meetingParticipant.findUnique({ where: { id: participantIds.A }, select: { socketId: true, leftAt: true } });
  check('…and unpoints the seat from the socket', null, String(afterLeave.socketId), 'no stale connection id survives a clean exit');
  check('…while the seat itself stays', null, String(afterLeave.leftAt), 'until REST says otherwise');

  const roomRows = await prisma.meetingParticipant.count({ where: { meeting: { code }, leftAt: null } });
  check('no socket event changed membership', 3, roomRows, 'three seated after B left: A, C, D — the relay cannot add or remove a row');

  /* Deliberately last: a second connection for A's seat *replaces* the first one, which is the
     takeover rule proved above, and a test that reorders the room's routing must not sit in the
     middle of the checks that depend on it. */
  const looseSocket = connect({ token: people.A.token, label: 'A3' });
  await until(() => looseSocket.connected, { timeoutMs: 4000 });
  const loose = await request(looseSocket, 'meeting:join', { code: code.toLowerCase().replace(/-/g, '') });
  check('a typed code reaches the same room', true, loose.result?.ok ?? JSON.stringify(loose.result), '`abcx7kp92` is canonicalised before it is authorised, never rejected for punctuation');

  for (const box of sockets) {
    try {
      box.socket.disconnect();
    } catch {
      /* already gone */
    }
  }
  teardown();

  console.log(`\n${failures.length === 0 ? '✓' : '✗'} ${pass} passed, ${failures.length} failed`);
  if (failures.length) console.log(failures.map((name) => `  - ${name}`).join('\n'));
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
