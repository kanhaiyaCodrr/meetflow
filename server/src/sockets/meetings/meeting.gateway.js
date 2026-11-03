'use strict';

/**
 * Meeting signalling gateway — the realtime half of a call.
 *
 * What this owns is *reachability and routing*: which connection belongs to which seat, who is
 * in the room right now, and how a participant's signal reaches exactly one other participant.
 * What it pointedly does not own is membership. A seat is taken, held and released over REST
 * (`participant.service`), because that is where capacity is counted inside the meeting lock and
 * where the lifecycle in MySQL is decided. Two ways to become a participant would mean two ways to
 * be wrong, so this file only ever *asks* that service whether a seat exists.
 *
 * Three consequences of that split, and all three are deliberate:
 *
 * - A connection with no live seat is refused the room. Nobody can subscribe to somebody else's
 *   call, listen to their offers, or address a signal to a stranger — the authorisation is
 *   per-meeting, not per-account.
 * - Presence is the connection, so a tile clears the moment a peer's socket drops instead of after
 *   the 90-second liveness window. The window still decides who *has a seat*, which is what keeps
 *   a laptop that slept from being thrown out of its own meeting.
 * - Signals are validated and rebuilt, never forwarded. The relayed object carries a checked
 *   `type`, a checked `to`, and nothing else, so a client cannot smuggle a field the far side's
 *   mesh might trust.
 *
 * The routing table is per process. That is correct for one Node instance and is the first thing
 * a multi-instance deployment must replace with an adapter (see docs/ARCHITECTURE.md); nothing in
 * here pretends otherwise, because a room that silently only exists in one process is a bug that
 * shows up as a call that does not connect.
 */

const participantService = require('../../services/participant.service');
const chatService = require('../../services/chat.service');
const logger = require('../../utils/logger');
const {
  SOCKET_ERROR,
  canonicalCode,
  checkSignal,
  checkState,
  checkReaction,
  checkChat,
  checkRecording,
  createRateGate,
  MAX_CHAT_MESSAGES_PER_WINDOW,
  CHAT_WINDOW_MS,
  meetingRoom,
} = require('./signalPolicy');


/** Only ever sent to the room, and only when it would teach somebody something they can act on. */
const RATE_WARN_EVERY = 5;

/**
 * How often the room re-asks whether everybody in it still has a seat. Fifteen seconds is a third
 * of the liveness window: a seat that lapses without a goodbye is found within a third of the time
 * the roster would have taken to drop it anyway, and the query is one per occupied room, not per
 * participant. This is the backstop for the case a socket cannot observe — a tab that slept, a
 * laptop that was closed, a heartbeat that simply stopped.
 */
const SEAT_SWEEP_MS = 15_000;


function registerMeetingGateway(io) {
  /** code → Map<participantId, socketId>. The room's live connections, and the only router. */
  const rooms = new Map();
  /** socket → { code, participantId }, so every handler knows who is speaking without trusting a payload. */
  const seats = new WeakMap();
  /**
   * code → Map<participantId, { audio, video }>: the last thing each participant said about their
   * own devices, kept so it can be handed to whoever arrives next.
   *
   * Mic and camera flags are the only room state a client may publish, and they are published on
   * change, not on request — which means a participant who joins a call already in progress, or
   * reloads into one, would otherwise see six tiles with no idea who is muted and would be told
   * nothing until somebody happens to toggle something. Replaying the last value on admission costs
   * one array in a message the newcomer already receives.
   */
  const states = new Map();
  const gates = new WeakMap();
  const chatGates = new WeakMap();

  function indexOf(code) {
    let index = rooms.get(code);
    if (!index) {
      index = new Map();
      rooms.set(code, index);
    }
    return index;
  }

  function releaseIndexes(code, index) {
    if (index.size === 0) rooms.delete(code);
  }

  function fail(socket, error, ack, extra = {}) {
    if (!socket.connected) return;
    socket.emit('socket:error', { ...error, ...extra });
    if (typeof ack === 'function') ack({ ok: false, error });
  }

  /**
   * Subscribes this connection to one meeting's signalling, or refuses.
   *
   * The refusal is the security property of the phase, so it is worth being exact about what is
   * checked: a session that merely *exists* is not enough, and the meeting code is not trusted
   * either — `seatFor` resolves the code to a live seat belonging to *this* user, the same rule
   * and the same liveness window the REST roster uses.
   */
  async function joinMeeting(socket, raw, ack) {
    // Typed codes are welcome — `abc x7k p92` is the same room — but nothing that cannot be made
    // canonical is ever looked up, so a malformed address costs no query and reveals no shape.
    const code = canonicalCode(String(raw?.code ?? ''));

    if (!socket.data.user) return fail(socket, SOCKET_ERROR.NOT_SEATED, ack);
    if (!code) return fail(socket, SOCKET_ERROR.BAD_CODE, ack);

    let seat;
    try {
      seat = await participantService.seatFor(code, socket.data.user);
    } catch (error) {
      logger.error('Signalling authorisation failed', { message: error.message });
      return fail(socket, { ...SOCKET_ERROR.NOT_SEATED, message: 'The room could not confirm your seat just now' }, ack);
    }

    if (!seat) return fail(socket, SOCKET_ERROR.NOT_SEATED, ack);

    const room = meetingRoom(seat.code);
    const index = indexOf(seat.code);

    // One seat, one connection. A reload or a second tab that took the seat over replaces the
    // previous connection instead of opening a second mesh: two sockets for one participant id
    // is how a call ends up with duplicate offers and two copies of the same person's picture.
    const previous = index.get(seat.participantId);
    if (previous && previous !== socket.id) {
      const stale = io.sockets.sockets.get(previous);
      seats.delete(stale);
      void stale?.leave(room);
    }

    index.set(seat.participantId, socket.id);
    seats.set(socket, { code: seat.code, meetingId: seat.meetingId, participantId: seat.participantId });

    await socket.join(room);
    // Diagnostic, and deliberately not awaited by the reply: a database that is briefly unhappy
    // must not cost a participant their connection to the people already in the room.
    void participantService.markSocket(seat.participantId, socket.id).catch(() => {});

    const others = Array.from(index.keys()).filter((id) => id !== seat.participantId);
    const published = states.get(seat.code);

    // Who is reachable right now, in this meeting, over sockets. The client treats this as
    // "whom the mesh may open", and the *roster* stays the answer to "who is in the meeting".
    socket.emit('meeting:participants', {
      participantId: seat.participantId,
      capacity: participantService.ROOM_CAPACITY,
      participants: others,
      participantStates: others.map((id) => ({ participantId: id, ...(published?.get(id) ?? {}) })),
    });
    socket.to(room).emit('participant:joined', { participantId: seat.participantId });

    if (typeof ack === 'function') ack({ ok: true, participantId: seat.participantId });
  }

  /**
   * Drops the connection from the meeting's signalling. Presence only: the seat itself is
   * released by `POST /:code/leave`, which is what keeps "left the call" and "lost the wifi" two
   * different, correctly-handled facts.
   */
  function leaveMeeting(socket) {
    const held = seats.get(socket);
    if (!held) return null;
    seats.delete(socket);

    const remembered = states.get(held.code);
    if (remembered) {
      remembered.delete(held.participantId);
      if (remembered.size === 0) states.delete(held.code);
    }

    const index = rooms.get(held.code);
    if (index && index.get(held.participantId) === socket.id) {
      index.delete(held.participantId);
      releaseIndexes(held.code, index);
      socket.to(meetingRoom(held.code)).emit('participant:left', { participantId: held.participantId });
    }

    void participantService.markSocket(held.participantId, null).catch(() => {});
    return held;
  }

  /**
   * One hop of the mesh: `from` this connection's participant, `to` exactly one other participant
   * in this same meeting. Unicast, because a group call has no reason to show every candidate to
   * every browser, and a broadcast is also how one participant would end up with N copies of a
   * description meant for one peer connection.
   */
  function relaySignal(socket, raw) {
    const held = seats.get(socket);
    if (!held) return fail(socket, SOCKET_ERROR.NOT_SEATED);

    const gate = gateFor(socket);
    if (!gate.allow()) {
      const { count, max } = gate.peek();
      // Counted, not punished: the window rolls in ten seconds, a real call resumes on its own,
      // and disconnecting a participant for a burst they did not choose is a worse call than one
      // that stalls for a moment.
      if (count % RATE_WARN_EVERY === 0 || count === max + 1) {
        logger.warn('Signalling rate limited', { socketId: socket.id, code: held.code, count, max });
      }
      return fail(socket, SOCKET_ERROR.SLOW_DOWN);
    }

    const checked = checkSignal(raw);
    if (!checked.ok) return fail(socket, checked.error);

    const { to, ...payload } = checked.payload;

    // A signal addressed to nobody else is a loop the room does not need.
    if (to === held.participantId) return undefined;

    const target = rooms.get(held.code)?.get(to);
    if (!target) {
      // Either they left a moment ago (normal, and the mesh learns that from presence) or the id
      // is not in this meeting at all (refused, quietly: a stranger's id is not worth an error the
      // participant can do nothing about). Debug-only, because during teardown this is routine.
      logger.debug('Signalling dropped: no connection for that participant', { code: held.code, to });
      return undefined;
    }

    io.to(target).emit('webrtc:signal', { from: held.participantId, ...payload });
    return undefined;
  }

  function relayState(socket, raw) {
    const held = seats.get(socket);
    if (!held) return fail(socket, SOCKET_ERROR.NOT_SEATED);

    const state = checkState(raw);
    if (!state) return fail(socket, SOCKET_ERROR.BAD_STATE);

    // Remembered before it is relayed, so the next participant to arrive inherits the truth rather
    // than a guess — and so a room where nobody is toggling anything still has working indicators.
    if (!states.has(held.code)) states.set(held.code, new Map());
    states.get(held.code).set(held.participantId, state);

    socket.to(meetingRoom(held.code)).emit('participant:state', { participantId: held.participantId, ...state });
  }

  async function relayChat(socket, raw, ack) {
    const held = seats.get(socket);
    if (!held) return fail(socket, SOCKET_ERROR.NOT_SEATED, ack);

    const checked = checkChat(raw);
    if (!checked) return fail(socket, { code: 'INVALID_CHAT', message: 'Invalid chat message' }, ack);

    const chatGate = chatGateFor(socket);
    if (!chatGate.allow()) return fail(socket, SOCKET_ERROR.SLOW_DOWN, ack);

    try {
      // The socket was admitted only after `seatFor` checked this exact user and
      // meeting. Re-checking the row prevents a stale connection from writing
      // after its seat has been released.
      const participant = await participantService.getParticipantById(held.participantId);
      if (!participant || participant.userId !== socket.data.user?.id || participant.meetingId !== held.meetingId) {
        return fail(socket, SOCKET_ERROR.NOT_SEATED, ack);
      }

      const saved = await chatService.createMessage({
        meetingId: participant.meetingId,
        senderId: socket.data.user.id,
        senderName: participant.displayName,
        message: checked.message,
        clientMessageId: checked.clientMessageId,
      });
      const messagePayload = {
        ...saved.message,
        participantId: held.participantId,
      };

      // A retry returns the same row but does not publish it again.
      if (saved.created) io.to(meetingRoom(held.code)).emit('chat:message', messagePayload);
      if (typeof ack === 'function') ack({ ok: true, message: messagePayload });
    } catch (error) {
      logger.error('Failed to save chat message', { message: error.message, participantId: held.participantId });
      return fail(socket, { code: 'CHAT_SAVE_FAILED', message: 'Could not save message' }, ack);
    }
  }

  function relayReaction(socket, raw) {
    const held = seats.get(socket);
    if (!held) return;

    const checked = checkReaction(raw);
    if (!checked) return;

    const gate = gateFor(socket);
    if (!gate.allow()) return;

    io.to(meetingRoom(held.code)).emit('meeting:reaction', {
      participantId: held.participantId,
      senderName: socket.data.user?.name || 'Participant',
      emoji: checked.emoji,
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    });
  }

  function relayRecording(socket, raw) {
    const held = seats.get(socket);
    if (!held) return;

    const checked = checkRecording(raw);
    if (!checked) return;

    io.to(meetingRoom(held.code)).emit('recording:status', {
      status: checked.status,
      byParticipantId: held.participantId,
      timestamp: new Date().toISOString(),
    });
  }

  function gateFor(socket) {
    let gate = gates.get(socket);
    if (!gate) {
      gate = createRateGate();
      gates.set(socket, gate);
    }
    return gate;
  }

  function chatGateFor(socket) {
    let gate = chatGates.get(socket);
    if (!gate) {
      gate = createRateGate({ windowMs: CHAT_WINDOW_MS, max: MAX_CHAT_MESSAGES_PER_WINDOW });
      chatGates.set(socket, gate);
    }
    return gate;
  }


  /**
   * Kicks one participant out of one room, for a reason the room could not see by itself.
   *
   * Called from two places, and both are needed: the REST leave handler, so a departure clears the
   * other tiles immediately, and the sweep below, so a seat that lapsed silently does not leave a
   * connection that looks present but cannot be answered. Returning false when the participant was
   * not in the room is the normal case (they had no socket at all), not an error.
   */
  function evict(code, participantId, { announce = true, disconnect = true } = {}) {
    const canonical = canonicalCode(code);
    if (!canonical) return false;

    const index = rooms.get(canonical);
    const socketId = index?.get(participantId);
    if (!index || !socketId) return false;

    index.delete(participantId);
    states.get(canonical)?.delete(participantId);
    if (states.get(canonical)?.size === 0) states.delete(canonical);
    releaseIndexes(canonical, index);

    const socket = io.sockets.sockets.get(socketId);
    if (socket) {
      seats.delete(socket);
      void socket.leave(meetingRoom(canonical));
    }
    if (announce) io.to(meetingRoom(canonical)).emit('participant:left', { participantId, reason: 'SEAT_RELEASED' });
    if (disconnect) socket?.disconnect(true);
    void participantService.markSocket(participantId, null).catch(() => {});
    return true;
  }

  /** Re-checks every occupied room against the seats MySQL still considers live. */
  async function sweep() {
    for (const [code, index] of Array.from(rooms.entries())) {
      const ids = Array.from(index.keys());
      if (ids.length === 0) {
        rooms.delete(code);
        continue;
      }

      let live;
      try {
        live = await participantService.liveSeatIds(code, ids);
      } catch (error) {
        // A database that is briefly unhappy must not evict a whole call. Retry on the next sweep;
        // the wrong failure mode here is people thrown out of a working meeting.
        logger.warn('Seat sweep skipped for a room', { code, message: error.message });
        continue;
      }

      for (const id of ids) {
        if (!live.has(id)) {
          logger.info('Signalling evicted a seat that is no longer live', { code, participantId: id });
          evict(code, id);
        }
      }
    }
  }

  const sweepTimer = setInterval(() => void sweep().catch((error) => logger.warn('Seat sweep failed', { message: error.message })), SEAT_SWEEP_MS);

  /**
   * Evicts every connection belonging to one user in one meeting.
   *
   * Keyed by user rather than participant id because that is what the REST edge knows when somebody
   * leaves — and because a user with two open tabs has two connections to lose. The sweep below would
   * find this within a quarter-minute anyway; doing it here is what makes a Leave click clear
   * other people's tiles in the same breath instead of leaving a portrait of a person who has gone.
   */
  function evictUser(code, userId) {
    const canonical = canonicalCode(code);
    if (!canonical || !userId) return 0;

    let evicted = 0;
    for (const socket of io.sockets.sockets.values()) {
      const held = seats.get(socket);
      if (!held || held.code !== canonical || socket.data.user?.id !== userId) continue;
      evict(canonical, held.participantId);
      evicted += 1;
    }
    return evicted;
  }
  function evictRoom(code) {
    const canonical = canonicalCode(code);
    if (!canonical) return 0;
    
    const index = rooms.get(canonical);
    if (!index) return 0;
    
    let evicted = 0;
    for (const participantId of Array.from(index.keys())) {
      evict(canonical, participantId, { announce: false, disconnect: true });
      evicted += 1;
    }
    return evicted;
  }

  // A timer that keeps the process alive past `server.close()` would hang a deploy; this one is
  // convenience, not a service, and the runtime is allowed to ignore it.
  sweepTimer.unref();

  io.on('connection', (socket) => {
    // Everything here is un-trusted input by definition, so every handler answers with either the
    // relayed result or a named refusal — never a throw, which would take the socket down mid-call
    // for the other participants too.
    socket.on('meeting:join', (raw, ack) => {
      void joinMeeting(socket, raw, ack).catch((error) => {
        logger.error('Signalling join failed', { message: error?.message });
        fail(socket, { ...SOCKET_ERROR.NOT_SEATED, message: 'The room could not be joined just now' }, ack);
      });
    });

    socket.on('meeting:leave', (raw, ack) => {
      const held = leaveMeeting(socket);
      if (held) void socket.leave(meetingRoom(held.code));
      if (typeof ack === 'function') ack({ ok: true, left: Boolean(held) });
    });

    socket.on('webrtc:signal', (raw) => relaySignal(socket, raw));
    socket.on('participant:state', (raw) => relayState(socket, raw));
    socket.on('chat:send', (raw, ack) => relayChat(socket, raw, ack));
    socket.on('meeting:reaction', (raw) => relayReaction(socket, raw));
    socket.on('recording:status', (raw) => relayRecording(socket, raw));

    socket.on('error', (error) => {

      logger.warn('Socket error during signalling', { socketId: socket.id, message: error?.message });
    });

    socket.on('disconnect', (reason) => {
      const held = leaveMeeting(socket);
      if (held) {
        logger.debug('Signalling connection closed', { code: held.code, reason, participantId: held.participantId });
      }
    });
  });

  // `app.set('io', io)` exists in `server.js` for exactly this: the REST edge can tell the room
  // something without importing the room, so the dependency only ever points in the direction that
  // avoids a cycle (socket layer → services, controllers → the handle, never the reverse).
  io.meetflow = { evictUser, evict, evictRoom, meetingRoom, capacity: participantService.ROOM_CAPACITY };

  logger.info('Meeting signalling gateway ready', { capacity: participantService.ROOM_CAPACITY, sweepMs: SEAT_SWEEP_MS });

  return { rooms, seats, states, evict, evictRoom, evictUser, stop: () => clearInterval(sweepTimer) };
}

module.exports = { registerMeetingGateway };
