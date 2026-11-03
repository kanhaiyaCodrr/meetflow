#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';

const base = process.env.CHAT_TEST_BASE || 'http://127.0.0.1:4000';
const stamp = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
const password = 'ChatTestPassword9';
const failures = [];
let passed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function api(method, path, { token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: await response.json() };
}

async function register(name) {
  const response = await api('POST', '/api/auth/register', {
    body: { name, email: `${name.replaceAll(' ', '.').toLowerCase()}.${stamp}@dev.meetflow.test`, password },
  });
  if (response.status !== 201) throw new Error(`Could not register ${name}: ${response.json.message}`);
  return response.json.data.accessToken;
}

function socketFor(token) {
  return io(base, { path: '/socket.io', transports: ['websocket'], auth: { token }, reconnection: false, timeout: 5000 });
}

function request(socket, event, payload) {
  return new Promise((resolve) => socket.timeout(5000).emit(event, payload, (error, result) => resolve({ error, result })));
}

async function waitFor(checker, timeout = 5000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = checker();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return null;
}

const sockets = [];
try {
  const hostToken = await register('Chat Host');
  const guestToken = await register('Chat Guest');
  const created = await api('POST', '/api/meetings', { token: hostToken, body: { title: `Chat test ${stamp}` } });
  const code = created.json.data?.code;
  check('create test meeting', created.status === 201 && Boolean(code));

  const hostJoin = await api('POST', `/api/meetings/${code}/join`, { token: hostToken, body: { displayName: 'Chat Host' } });
  const guestJoin = await api('POST', `/api/meetings/${code}/join`, { token: guestToken, body: { displayName: 'Chat Guest' } });
  check('host and guest join meeting', hostJoin.status === 201 && guestJoin.status === 201);

  const anonymous = await api('GET', `/api/meetings/${code}/messages`);
  check('history rejects anonymous caller', anonymous.status === 401 && anonymous.json.error?.code === 'TOKEN_MISSING');

  const invalidMeeting = await api('GET', '/api/meetings/not-a-meeting/messages', { token: hostToken });
  check('history rejects invalid meeting reference', invalidMeeting.status === 404 && invalidMeeting.json.error?.code === 'MEETING_NOT_FOUND');

  const empty = await api('POST', `/api/meetings/${code}/messages`, { token: hostToken, body: { message: '   ' } });
  check('REST rejects empty message', empty.status === 400 && empty.json.error?.code === 'VALIDATION_FAILED');

  const clientMessageId = randomUUID();
  const first = await api('POST', `/api/meetings/${code}/messages`, {
    token: hostToken,
    body: { message: 'Saved through REST', clientMessageId },
  });
  const retry = await api('POST', `/api/meetings/${code}/messages`, {
    token: hostToken,
    body: { message: 'Saved through REST', clientMessageId },
  });
  check('REST saves message with an id and timestamp', first.status === 201 && Boolean(first.json.data?.id) && Boolean(first.json.data?.createdAt));
  check('REST idempotency returns existing message', retry.status === 200 && retry.json.data?.id === first.json.data?.id);

  const initialHistory = await api('GET', `/api/meetings/${code}/messages?limit=50`, { token: guestToken });
  check('history persists REST message', initialHistory.status === 200 && initialHistory.json.data?.messages?.filter((message) => message.id === first.json.data?.id).length === 1);

  const hostSocket = socketFor(hostToken);
  const guestSocket = socketFor(guestToken);
  sockets.push(hostSocket, guestSocket);
  await Promise.all([
    new Promise((resolve, reject) => hostSocket.once('connect', resolve).once('connect_error', reject)),
    new Promise((resolve, reject) => guestSocket.once('connect', resolve).once('connect_error', reject)),
  ]);
  const hostAdmission = await request(hostSocket, 'meeting:join', { code });
  const guestAdmission = await request(guestSocket, 'meeting:join', { code });
  check('sockets admit authenticated participants', hostAdmission.result?.ok && guestAdmission.result?.ok);

  const received = [];
  guestSocket.on('chat:message', (message) => received.push(message));
  const socketId = randomUUID();
  const socketSend = await request(hostSocket, 'chat:send', { message: 'Saved through Socket.IO', clientMessageId: socketId });
  const delivered = await waitFor(() => received.find((message) => message.clientMessageId === undefined && message.message === 'Saved through Socket.IO'));
  check('socket saves then broadcasts one message', socketSend.result?.ok && Boolean(socketSend.result?.message?.id) && Boolean(delivered));

  const socketRetry = await request(hostSocket, 'chat:send', { message: 'Saved through Socket.IO', clientMessageId: socketId });
  await new Promise((resolve) => setTimeout(resolve, 200));
  check('socket retry is not broadcast twice', socketRetry.result?.message?.id === socketSend.result?.message?.id && received.filter((message) => message.id === socketSend.result?.message?.id).length === 1);

  const refreshedHistory = await api('GET', `/api/meetings/${code}/messages?limit=50`, { token: guestToken });
  check('refresh/rejoin history includes socket message once', refreshedHistory.json.data?.messages?.filter((message) => message.id === socketSend.result?.message?.id).length === 1);
} catch (error) {
  failures.push('test harness setup');
  console.log(`FAIL  test harness setup — ${error.message}`);
} finally {
  sockets.forEach((socket) => socket.disconnect());
}

console.log(`\n${passed} passed; ${failures.length} failed.`);
if (failures.length) process.exitCode = 1;
