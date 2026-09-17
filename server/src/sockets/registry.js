'use strict';

/**
 * Registry of Socket.IO feature handlers.
 *
 * Each realtime feature (meeting signalling, chat, presence) ships as a module
 * exposing `register(io)`. Keeping the list here — instead of inline handlers in
 * index.js — means the transport layer and the feature layer stay independent,
 * which is also where an SFU bridge will plug in later.
 *
 * Planned contracts (implemented in their own phases, deliberately not stubbed):
 *
 *   Phase 7 — namespace `/meetings/:meetingId`
 *     client -> server : meeting:join, meeting:leave, webrtc:signal
 *                       { to, from, description?, candidates? },
 *                       webrtc:restart-ice, participant:state
 *     server -> client : meeting:participants, participant:joined,
 *                       participant:left, peer:offer, peer:answer,
 *                       peer:ice-candidate, meeting:ended,
 *                       socket:error { code, message, retriable }
 *
 *   Phase 9 — same namespace
 *     client -> server : chat:send { body }
 *     server -> client : message:new, message:history
 *
 *   Phase 12 — handshake middleware `requireMeetingToken` verifies the JWT (or
 *   one-time guest token) before a socket may enter a room, so joining a
 *   meeting is authorised on the socket too, not only on the REST side.
 */

const logger = require('../utils/logger');

const features = [
  // Phase 7: require('./meetings/meeting.gateway')
  // Phase 9: require('./chat/chat.gateway')
];

function registerSocketHandlers(io) {
  for (const feature of features) {
    feature.register(io);
  }
  if (features.length === 0) {
    logger.debug('No realtime feature handlers registered yet (expected until Phase 6)');
  }
}

module.exports = { registerSocketHandlers };
