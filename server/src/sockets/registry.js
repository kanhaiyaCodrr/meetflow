'use strict';

/**
 * Registry of Socket.IO feature handlers.
 *
 * Each realtime feature (meeting signalling, chat, presence) ships as a module
 * exposing `register(io)`. Keeping the list here — instead of inline handlers in
 * index.js — means the transport layer and the feature layer stay independent,
 * which is also where an SFU bridge will plug in later.
 *
 * The Phase 7 contract, as it actually shipped — one namespace (`/`), rooms named
 * `meetflow:meeting:<CODE>`, and `meeting:join` authorised against a live seat in MySQL:
 *
 *   client -> server : meeting:join { code } -> ack { ok }, meeting:leave,
 *                      webrtc:signal { to, type: 'sdp'|'candidate'|'bye', sdp?, candidate? },
 *                      participant:state { audio, video }
 *   server -> client : meeting:participants { participantId, capacity, participants[] },
 *                      participant:joined { participantId }, participant:left { participantId },
 *                      webrtc:signal { from, ...payload } — unicast to `to`,
 *                      participant:state { participantId, audio, video },
 *                      socket:error { code, message, retriable }
 *
 * Names from the original sketch that are deliberately not implemented, each for a reason:
 * `peer:offer`/`peer:answer`/`peer:ice-candidate` would make the relay parse SDP to tell them
 * apart, and the whole point of the transport interface is that the server treats a signal as
 * opaque bytes (docs/ARCHITECTURE.md); the payload's own `type` field already says which of the
 * three it is. `webrtc:restart-ice` is a local act on a connection the far side does not own —
 * the re-offer rides the existing relay. `meeting:ended` has no audience: a capacity-limited
 * meeting ends exactly when its last live seat leaves, and the room is empty at that moment.
 * A per-meeting *namespace* was dropped for the same reason as the parse — `socket.join()` gives
 * the identical isolation without a per-meeting object to create, authenticate and reap.
 *
 * Still planned, deliberately not stubbed:
 *
 *   Phase 9 — same rooms
 *     client -> server : chat:send { body }
 *     server -> client : message:new, message:history
 *
 *   Phase 12 — one-time guest tokens, so a call may be authorised without an account, and the
 *   Redis adapter that lets the room index above span more than one API process.
 */

const logger = require('../utils/logger');

const features = [
  {
    id: 'meeting-signalling',
    // Required lazily, like the rest of this list: a transport that boots before the services
    // it authorises against would make the require order a correctness question.
    register: (io) => require('./meetings/meeting.gateway').registerMeetingGateway(io),
  },
  // Phase 9: require('./chat/chat.gateway')
];

function registerSocketHandlers(io) {
  for (const feature of features) {
    feature.register(io);
  }
  if (features.length === 0) {
    logger.debug('No realtime feature handlers registered');
  }
}

module.exports = { registerSocketHandlers };
