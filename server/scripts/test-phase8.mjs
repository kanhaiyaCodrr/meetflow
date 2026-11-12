import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { PrismaClient } from '@prisma/client';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
dotenv.config({ path: path.join(serverRoot, '.env') });

const BASE = 'http://127.0.0.1:4000';
const prisma = new PrismaClient();
const STAMP = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

let passed = 0;
let failed = 0;

function assert(title, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`✅ PASS: ${title} ${detail ? `(${detail})` : ''}`);
  } else {
    failed++;
    console.error(`❌ FAIL: ${title} ${detail ? `(${detail})` : ''}`);
  }
}

async function api(path, options = {}) {
  const url = `${BASE}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

async function run() {
  console.log(`\n🚀 Starting Phase 8 Verification Tests against ${BASE} (Stamp: ${STAMP})\n`);

  try {
    // 1. Register Host User
    const hostEmail = `host-${STAMP}@test.com`;
    const regHost = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Host Tester', email: hostEmail, password: 'password123' },
    });
    assert('Host registered successfully', regHost.status === 201 && regHost.data?.data?.user);
    const hostToken = regHost.data?.data?.accessToken;
    const _hostUser = regHost.data?.data?.user;

    // 2. Register Participant User
    const guestEmail = `guest-${STAMP}@test.com`;
    const regGuest = await api('/api/auth/register', {
      method: 'POST',
      body: { name: 'Guest Tester', email: guestEmail, password: 'password123' },
    });
    assert('Guest registered successfully', regGuest.status === 201 && regGuest.data?.data?.user);
    const guestToken = regGuest.data?.data?.accessToken;
    const _guestUser = regGuest.data?.data?.user;

    // 3. Host creates a meeting
    const createRes = await api('/api/meetings', {
      method: 'POST',
      token: hostToken,
      body: { title: `Phase 8 Room ${STAMP}` },
    });
    const meetingCode = createRes.data?.data?.code;
    assert('Meeting created', createRes.status === 201 && Boolean(meetingCode), `code: ${meetingCode}`);

    // 4. Test 1: One participant joins (Host)
    const hostJoin = await api(`/api/meetings/${meetingCode}/join`, {
      method: 'POST',
      token: hostToken,
      body: { displayName: 'Host Tester' },
    });
    assert('Host joined meeting', (hostJoin.status === 200 || hostJoin.status === 201) && hostJoin.data?.data?.roster);
    assert('Host roster has 1 participant', hostJoin.data?.data?.roster?.length === 1);
    const hostMember = hostJoin.data?.data?.participant;
    assert('Host has role HOST', hostMember?.role === 'HOST');
    assert('Host badge verified via authenticated meeting data', hostMember?.isSelf === true && hostMember?.role === 'HOST');

    // Connect Host via Socket.IO
    const hostSocket = io(BASE, {
      path: '/socket.io',
      transports: ['websocket'],
      auth: { token: hostToken },
    });
    await new Promise((resolve) => hostSocket.on('connect', resolve));
    assert('Host socket connected', hostSocket.connected);

    const hostJoinedSocket = await new Promise((resolve) => {
      hostSocket.emit('meeting:join', { code: meetingCode }, (ack) => resolve(ack));
    });
    assert('Host admitted to socket meeting', hostJoinedSocket?.ok === true);

    // 5. Test 2: Multiple participants join (Guest joins)
    const guestSocketEvents = [];
    const hostSocketEvents = [];

    hostSocket.on('participant:joined', (e) => hostSocketEvents.push({ event: 'participant:joined', ...e }));
    hostSocket.on('participant:left', (e) => hostSocketEvents.push({ event: 'participant:left', ...e }));
    hostSocket.on('participant:muted', (e) => hostSocketEvents.push({ event: 'participant:muted', ...e }));
    hostSocket.on('meeting:locked', (e) => hostSocketEvents.push({ event: 'meeting:locked', ...e }));

    const guestJoin = await api(`/api/meetings/${meetingCode}/join`, {
      method: 'POST',
      token: guestToken,
      body: { displayName: 'Guest Tester' },
    });
    assert('Guest joined meeting', (guestJoin.status === 200 || guestJoin.status === 201) && guestJoin.data?.data?.roster);
    assert('Roster now has 2 participants', guestJoin.data?.data?.roster?.length === 2);

    const guestMember = guestJoin.data?.data?.participant;
    assert('Guest has role PARTICIPANT', guestMember?.role === 'PARTICIPANT');

    const hostInGuestRoster = guestJoin.data?.data?.roster?.find((p) => p.id === hostMember.id);
    assert('Host badge displayed to guest in roster', hostInGuestRoster?.role === 'HOST');

    // Connect Guest via Socket.IO
    const guestSocket = io(BASE, {
      path: '/socket.io',
      transports: ['websocket'],
      auth: { token: guestToken },
    });
    await new Promise((resolve) => guestSocket.on('connect', resolve));
    assert('Guest socket connected', guestSocket.connected);

    guestSocket.on('participant:muted', (e) => guestSocketEvents.push({ event: 'participant:muted', ...e }));

    const guestJoinedSocket = await new Promise((resolve) => {
      guestSocket.emit('meeting:join', { code: meetingCode }, (ack) => resolve(ack));
    });
    assert('Guest admitted to socket meeting', guestJoinedSocket?.ok === true);

    await new Promise((r) => setTimeout(r, 400));
    assert('Host received participant:joined event', hostSocketEvents.some((e) => e.event === 'participant:joined'));

    // 6. Test 3: Host Moderation — Mute Participant
    const muteRes = await api(`/api/meetings/${meetingCode}/participants/${guestMember.id}/mute`, {
      method: 'PATCH',
      token: hostToken,
      body: { muted: true },
    });
    assert('Host muted participant via API', muteRes.status === 200 && (muteRes.data?.muted === true || muteRes.data?.data?.muted === true));

    // Check DB muted column
    const dbParticipant = await prisma.meetingParticipant.findUnique({
      where: { id: guestMember.id },
    });
    assert('Database persisted muted: true', dbParticipant?.muted === true);

    await new Promise((r) => setTimeout(r, 400));
    assert('Guest received participant:muted socket event', guestSocketEvents.some((e) => e.event === 'participant:muted' && e.muted === true));

    // Non-host cannot mute
    const unauthorizedMute = await api(`/api/meetings/${meetingCode}/participants/${hostMember.id}/mute`, {
      method: 'PATCH',
      token: guestToken,
      body: { muted: true },
    });
    assert('Non-host cannot mute (403 Forbidden)', unauthorizedMute.status === 403);

    // 7. Test 4: Host locks meeting
    const lockRes = await api(`/api/meetings/${meetingCode}/lock`, {
      method: 'POST',
      token: hostToken,
      body: { locked: true },
    });
    assert('Host locked meeting', lockRes.status === 200 && (lockRes.data?.locked === true || lockRes.data?.data?.locked === true));

    // 8. Test 5: Host removes participant
    const removeRes = await api(`/api/meetings/${meetingCode}/participants/${guestMember.id}`, {
      method: 'DELETE',
      token: hostToken,
    });
    assert('Host removed participant', removeRes.status === 200 && (removeRes.data?.removedId === guestMember.id || removeRes.data?.data?.removedId === guestMember.id));

    const dbRemoved = await prisma.meetingParticipant.findUnique({
      where: { id: guestMember.id },
    });
    assert('Participant marked as left in database (leftAt not null)', dbRemoved?.leftAt !== null);

    // 9. Test 6: Host ends meeting
    const endRes = await api(`/api/meetings/${meetingCode}/end`, {
      method: 'POST',
      token: hostToken,
    });
    assert('Host ended meeting for all', endRes.status === 200 && (endRes.data?.ended === true || endRes.data?.data?.ended === true));

    const dbMeeting = await prisma.meeting.findUnique({
      where: { code: meetingCode },
    });
    assert('Meeting marked as ENDED in DB', dbMeeting?.status === 'ENDED');

    // Clean up sockets
    hostSocket.disconnect();
    guestSocket.disconnect();

  } catch (err) {
    console.error('Unhandled test exception:', err);
    failed++;
  } finally {
    await prisma.$disconnect();
    console.log(`\n========================================`);
    console.log(`Tests Complete: ${passed} PASSED, ${failed} FAILED`);
    console.log(`========================================\n`);
    process.exit(failed > 0 ? 1 : 0);
  }
}

run();
