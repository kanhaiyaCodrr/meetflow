'use strict';

/**
 * What the relay accepts, and how often.
 *
 * A signalling channel is the one place in this app where a client's message is forwarded to
 * another client verbatim, so the two questions asked here are "could this be a signal at all"
 * and "is this rate a signal's rate". Nothing inspects the *media* meaning of a payload: an SDP
 * offer is parsed by the browser that made it, and the far side's browser is the only thing that
 * can act on it. Rebuilding the relayed object from checked fields (rather than forwarding what
 * arrived) is what keeps that split honest — and keeps a client from inventing a key the room
 * will later trust.
 *
 * The numbers are chosen for the mesh, not for a pair. Eight participants means seven connections
 * each, and each setup trickles a dozen or more candidates: a burst of ~200 messages in a few
 * seconds is a *normal* group call starting up. A limit under that would be a load test the app
 * fails by itself, which is a worse outcome than a slightly generous flood brake.
 */

const { normalizeMeetingCode } = require('../../utils/meetingCode');

/** A Chrome SDP with a full candidate set is a few kB; 32 kB is room to grow, not to abuse. */
const MAX_SDP_CHARS = 32_768;
const MAX_CANDIDATE_CHARS = 512;
const MAX_ID_CHARS = 64;

/** The three things `peerConnection` ever sends. Anything else is not a signal. */
const SIGNAL_TYPES = new Set(['sdp', 'candidate', 'bye']);
const SDP_TYPES = new Set(['offer', 'answer', 'pranswer', 'rollback']);

/** Per socket: `MAX_SIGNALS` messages per `WINDOW_MS`, then refusals until the window rolls. */
const SIGNAL_WINDOW_MS = 10_000;
const MAX_SIGNALS_PER_WINDOW = 400;
const MAX_CHAT_MESSAGES_PER_WINDOW = 12;
const CHAT_WINDOW_MS = 10_000;

const SOCKET_ERROR = {
  NOT_SEATED: { code: 'NOT_SEATED', message: 'You need a seat in this meeting before its signalling room can be joined', retriable: true },
  BAD_CODE: { code: 'BAD_CODE', message: 'That does not look like a meeting code', retriable: false },
  BAD_SIGNAL: { code: 'BAD_SIGNAL', message: 'That signalling message is not something this room can relay', retriable: false },
  UNKNOWN_PEER: { code: 'UNKNOWN_PEER', message: 'Nobody in this meeting has that id', retriable: true },
  BAD_STATE: { code: 'BAD_STATE', message: 'Presence state is two booleans: microphone and camera', retriable: false },
  SLOW_DOWN: { code: 'SLOW_DOWN', message: 'Too many signalling messages at once — the room is still connected', retriable: true },
};

/** The socket room for a meeting. One rule, so no handler assembles room names by hand. */
function meetingRoom(code) {
  return `meetflow:meeting:${normalizeMeetingCode(code)}`;
}

/**
 * The canonical code, or `null`.
 *
 * A socket may be handed a code a person typed — `abc x7k p92`, lowercase, no dashes — so this
 * canonicalises rather than comparing, and a caller that gets `null` refuses before anything
 * reaches the database. `normalizeMeetingCode` already answers junk with `null` instead of throwing,
 * which is exactly the shape a socket handler needs: an exception here would surface as a
 * 500-shaped refusal for a typo in an address bar.
 */
function canonicalCode(code) {
  return normalizeMeetingCode(code);
}

function isIdString(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS && /^[A-Za-z0-9-]+$/.test(value);
}

/**
 * @returns {{ ok: true, payload: object } | { ok: false, error: {code,message,retriable} }}
 *   `payload` is the *rebuilt* signal: only checked fields, in the shape the receiving
 *   `handleSignal` already accepts.
 */
function checkSignal(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return reject('BAD_SIGNAL');
  if (!isIdString(raw.to)) return reject('BAD_SIGNAL');
  if (!SIGNAL_TYPES.has(raw.type)) return reject('BAD_SIGNAL');

  if (raw.type === 'bye') return { ok: true, payload: { to: raw.to, type: 'bye' } };

  if (raw.type === 'sdp') {
    const sdp = raw.sdp;
    if (!sdp || typeof sdp !== 'object' || Array.isArray(sdp)) return reject('BAD_SIGNAL');
    if (!SDP_TYPES.has(sdp.type)) return reject('BAD_SIGNAL');
    if (typeof sdp.sdp !== 'string' || sdp.sdp.length === 0 || sdp.sdp.length > MAX_SDP_CHARS) return reject('BAD_SIGNAL');
    return { ok: true, payload: { to: raw.to, type: 'sdp', sdp: { type: sdp.type, sdp: sdp.sdp } } };
  }

  // `candidate: null` is a real message — end of candidates — so a null is accepted; an
  // *object* has to look like the serialised `RTCIceCandidate` the far side will rebuild.
  if (raw.candidate === null || raw.candidate === undefined) {
    return { ok: true, payload: { to: raw.to, type: 'candidate', candidate: null } };
  }
  const candidate = raw.candidate;
  if (typeof candidate !== 'object' || Array.isArray(candidate)) return reject('BAD_SIGNAL');
  if (typeof candidate.candidate !== 'string' || candidate.candidate.length === 0 || candidate.candidate.length > MAX_CANDIDATE_CHARS) {
    return reject('BAD_SIGNAL');
  }
  if (candidate.sdpMid !== undefined && typeof candidate.sdpMid !== 'string') return reject('BAD_SIGNAL');
  if (candidate.sdpMLineIndex !== undefined && !Number.isInteger(candidate.sdpMLineIndex)) return reject('BAD_SIGNAL');

  return {
    ok: true,
    payload: {
      to: raw.to,
      type: 'candidate',
      candidate: {
        candidate: candidate.candidate,
        ...(candidate.sdpMid !== undefined ? { sdpMid: candidate.sdpMid } : {}),
        ...(candidate.sdpMLineIndex !== undefined ? { sdpMLineIndex: candidate.sdpMLineIndex } : {}),
      },
    },
  };
}

/** Mic/camera flags and screen sharing state a participant may publish about themselves. */
function checkState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.audio !== 'boolean' || typeof raw.video !== 'boolean') return null;
  return { audio: raw.audio, video: raw.video, screen: Boolean(raw.screen) };
}

const ALLOWED_REACTIONS = new Set(['👍', '👏', '❤️', '😂', '🎉', '🔥']);

function checkReaction(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.emoji !== 'string' || !ALLOWED_REACTIONS.has(raw.emoji)) return null;
  return { emoji: raw.emoji };
}

function checkChat(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.message !== 'string') return null;
  const message = raw.message.trim();
  if (message.length === 0 || message.length > 500) return null;
  if (typeof raw.clientMessageId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw.clientMessageId)) return null;
  return { message, clientMessageId: raw.clientMessageId };
}

const ALLOWED_RECORDING_STATES = new Set(['started', 'paused', 'resumed', 'stopped']);

function checkRecording(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.status !== 'string' || !ALLOWED_RECORDING_STATES.has(raw.status)) return null;
  return { status: raw.status };
}

/**
 * A fixed window, not a token bucket: all this has to answer is "is this socket sending at a
 * rate no browser produces", and a window is one `Date.now()` comparison per message instead
 * of a timer per connection.
 */
function createRateGate({ windowMs = SIGNAL_WINDOW_MS, max = MAX_SIGNALS_PER_WINDOW } = {}) {
  let count = 0;
  let windowStart = 0;

  return {
    allow(now = Date.now()) {
      if (now - windowStart >= windowMs) {
        windowStart = now;
        count = 0;
      }
      count += 1;
      return count <= max;
    },
    /** Test seam and honest reporting: how much of the window is spent. */
    peek() {
      return { count, max, windowMs };
    },
  };
}

function reject(kind) {
  return { ok: false, error: SOCKET_ERROR[kind] };
}

module.exports = {
  MAX_SDP_CHARS,
  canonicalCode,
  MAX_SIGNALS_PER_WINDOW,
  MAX_CHAT_MESSAGES_PER_WINDOW,
  CHAT_WINDOW_MS,
  SIGNAL_WINDOW_MS,
  SOCKET_ERROR,
  checkSignal,
  checkState,
  checkReaction,
  checkChat,
  checkRecording,
  createRateGate,
  isIdString,
  meetingRoom,
};
