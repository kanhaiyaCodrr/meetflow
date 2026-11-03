'use strict';

/**
 * Room membership for Phase 6: join, leave, liveness, and the meeting lifecycle
 * that follows from there being someone actually in the room.
 *
 * Deliberately REST, not Socket.IO. This module owns *durable* facts — who is in a
 * meeting, when they arrived, whether the meeting is live — while the realtime layer
 * (Phase 7) owns transient ones. That split is why an SFU or a websocket presence
 * system can replace the liveness heuristic here without touching a single line of
 * peer code: `updatedAt` as a heartbeat stamp exists only because Phase 6 has no
 * socket to ask.
 *
 * Two rules carry the weight of the phase:
 *
 * - **Capacity is measured, not assumed.** A joiner past `config.room.capacity` is
 *   refused. Because that is the first invariant in this app that concurrent requests
 *   can break, the join path takes a row lock on the meeting
 *   (`GET_LOCK`, the MySQL equivalent of `SELECT … FOR UPDATE` on this row) and counts
 *   inside that transaction. A unique index stops one user double-joining; only the
 *   lock stops N users overfilling the room at once — which is what a group call makes
 *   likely, since N people can press the same link at the same second.
 * - **A dead tab must not occupy a seat forever.** There is no socket to notice a
 *   disconnect yet, so a participant counts as present only while their heartbeat is
 *   recent. Without that, a crash or a closed tab would lock a meeting permanently.
 */

const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/prisma');
const { config } = require('../config/env');
const { ApiError } = require('../utils/apiError');
const logger = require('../utils/logger');
const { normalizeMeetingCode } = require('../utils/meetingCode');
const { meetingPath, meetingUrl } = require('./meeting.service');

/**
 * How many live seats a meeting holds — configuration, not a property of this file. Phase 6 hardcoded
 * 2 because a 1:1 call is what the room could actually build; Phase 7's mesh reads the operator's
 * number instead, and publishes it to clients through `webrtcConfig()` so a full room is refused with
 * the same figure the client is showing.
 */
const ROOM_CAPACITY = config.room.capacity;

/**
 * How long a participant counts as present without beating. Comfortably above the
 * client's cadence so one lost request (sleeping laptop, throttled background tab)
 * does not evict somebody from a call they are still in.
 */
const LIVENESS_WINDOW_MS = 90_000;
/** The client beats at this interval; published so the two sides cannot drift. */
const HEARTBEAT_INTERVAL_MS = 20_000;

const JOIN_LOCK_TIMEOUT_MS = 5_000;

const ROSTER_FIELDS = {
  id: true,
  displayName: true,
  role: true,
  joinedAt: true,
  userId: true,
};

function livenessCutoff(now = new Date()) {
  return new Date(now.getTime() - LIVENESS_WINDOW_MS);
}

function isUniqueViolation(error) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * What the SPA needs to run a call, from one place: ICE servers (never hardcoded in
 * the client, because the TURN credentials that arrive in Phase 13 must not require
 * a frontend change) and the room tuning constants the liveness rule depends on.
 */
function webrtcConfig(iceServers) {
  return {
    iceServers,
    room: {
      capacity: ROOM_CAPACITY,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
      livenessWindowMs: LIVENESS_WINDOW_MS,
    },
  };
}

/** Roster shape sent to a participant: who is here, and which row is mine. */
function toRoster(rows, selfId) {
  return rows.map((row) => ({
    id: row.id,
    displayName: row.displayName,
    role: row.role,
    joinedAt: row.joinedAt.toISOString(),
    isSelf: row.id === selfId,
  }));
}

/**
 * The room as a participant sees it. `peers` is who to connect to, and it is derived
 * from the server's live rows rather than from whatever the client last saw — that
 * is what makes a reload land back in the right call instead of a lonely tab.
 */
function roomView({ meeting, participant, roster, rejoined }) {
  const mine = toRoster([participant], participant.id)[0];

  return {
    rejoined,
    participant: mine,
    peers: roster.filter((row) => row.id !== participant.id),
    roster,
    meeting: {
      code: meeting.code,
      title: meeting.title,
      status: meeting.status,
      startedAt: meeting.startedAt?.toISOString() ?? null,
      endedAt: meeting.endedAt?.toISOString() ?? null,
      capacity: ROOM_CAPACITY,
    },
    path: meetingPath(meeting.code),
    url: meetingUrl(meeting.code),
  };
}

async function loadRoom(tx, code) {
  const meeting = await tx.meeting.findUnique({
    where: { code },
    select: { id: true, code: true, title: true, status: true, hostId: true, startedAt: true, endedAt: true, capacity: true, isLocked: true },
  });

  if (!meeting) {
    throw ApiError.notFound('No meeting found with that code', {
      code: 'MEETING_NOT_FOUND',
      details: { fields: { code: 'Check the code and try again' } },
    });
  }

  return meeting;
}

/**
 * Enter the room, or re-enter it.
 *
 * Idempotent by design: the same user joining twice (a reload, a retry after a
 * dropped request, a second tab that failed over) keeps one row and one seat, so a
 * flaky network can never consume a meeting's capacity with ghosts — which matters
 * more the moment the room holds more than two, because ghost seats then push real
 * people out of the room rather than out of a pair.
 */
async function joinRoom(code, user, { displayName }) {
  const canonical = normalizeMeetingCode(code);

  return prisma.$transaction(
    async (tx) => {
      // Serialises joins for this meeting: the capacity check below is only true if
      // nobody else is counting at the same moment.
      await tx.$executeRawUnsafe(`SELECT GET_LOCK(?, ${JOIN_LOCK_TIMEOUT_MS})`, `meetflow:meeting:${canonical}`);

      try {
        const meeting = await loadRoom(tx, canonical);

        if (meeting.status === 'CANCELLED' || meeting.status === 'ENDED') {
          throw ApiError.conflict(
            meeting.status === 'ENDED' ? 'This meeting has already ended' : 'This meeting was cancelled',
            { code: meeting.status === 'ENDED' ? 'MEETING_ENDED' : 'MEETING_CANCELLED' }
          );
        }

        const cutoff = livenessCutoff();
        const live = await tx.meetingParticipant.findMany({
          where: { meetingId: meeting.id, leftAt: null, updatedAt: { gte: cutoff } },
          select: ROSTER_FIELDS,
        });

        const existing = live.find((row) => row.userId === user.id);

        if (existing) {
          const touched = await tx.meetingParticipant.update({
            where: { id: existing.id },
            data: { displayName },
            select: ROSTER_FIELDS,
          });
          const roster = await tx.meetingParticipant.findMany({
            where: { meetingId: meeting.id, leftAt: null, updatedAt: { gte: cutoff } },
            select: ROSTER_FIELDS,
          });

          logger.info('Participant rejoined the room', { code: canonical, participantId: touched.id });

          return roomView({ meeting, participant: touched, roster: toRoster(roster, touched.id), rejoined: true });
        }
        
        if (meeting.isLocked && meeting.hostId !== user.id) {
          throw ApiError.forbidden('The host has locked this meeting', { code: 'MEETING_LOCKED' });
        }

        const effectiveCapacity = meeting.capacity;
        if (effectiveCapacity && live.length >= effectiveCapacity) {
          throw ApiError.conflict(`This meeting is full — it holds ${effectiveCapacity} people at a time`, {
            code: 'MEETING_FULL',
            details: { capacity: effectiveCapacity, waiting: live.length },
          });
        }

        let participant;
        try {
          participant = await tx.meetingParticipant.create({
            data: {
              meetingId: meeting.id,
              // From the verified token, never the request body.
              userId: user.id,
              displayName,
              role: meeting.hostId === user.id ? 'HOST' : 'PARTICIPANT',
            },
            select: ROSTER_FIELDS,
          });
        } catch (error) {
          // The (meetingId, userId) unique index is the real guard against a double
          // seat; a collision here means another request for this user won it, so
          // adopt that row instead of failing the join.
          if (!isUniqueViolation(error)) throw error;

          participant = await tx.meetingParticipant.upsert({
            where: { meetingId_userId: { meetingId: meeting.id, userId: user.id } },
            update: { leftAt: null, displayName, updatedAt: new Date() },
            create: { meetingId: meeting.id, userId: user.id, displayName },
            select: ROSTER_FIELDS,
          });
        }

        // A room becomes live when somebody is actually in it — not before, so
        // `status` never claims a call that nobody joined.
        if (meeting.status === 'SCHEDULED') {
          await tx.meeting.update({
            where: { id: meeting.id },
            data: { status: 'ACTIVE', startedAt: meeting.startedAt ?? new Date() },
          });
          meeting.status = 'ACTIVE';
          meeting.startedAt = meeting.startedAt ?? new Date();
        }

        const roster = await tx.meetingParticipant.findMany({
          where: { meetingId: meeting.id, leftAt: null, updatedAt: { gte: cutoff } },
          select: ROSTER_FIELDS,
          orderBy: { joinedAt: 'asc' },
        });

        logger.info('Participant joined the room', {
          code: canonical,
          participantId: participant.id,
          role: participant.role,
          roomSize: roster.length,
        });

        return roomView({ meeting, participant, roster: toRoster(roster, participant.id), rejoined: false });
      } finally {
        await tx.$executeRawUnsafe(`SELECT RELEASE_LOCK(?)`, `meetflow:meeting:${canonical}`);
      }
    },
    // The lock only holds for the milliseconds this transaction needs; a long
    // timeout would turn a database stall into a long wait for the whole room.
    { maxWait: 3_000, timeout: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
  );
}

/** Leave the room, and end the meeting when the last person goes. */
async function leaveRoom(code, user) {
  const canonical = normalizeMeetingCode(code);

  return prisma.$transaction(
    async (tx) => {
      const meeting = await loadRoom(tx, canonical);
      const cutoff = livenessCutoff();

      const live = await tx.meetingParticipant.findMany({
        where: { meetingId: meeting.id, leftAt: null, userId: user.id },
        select: { id: true, joinedAt: true },
      });

      if (live.length === 0) {
        // Idempotent: a heartbeat eviction, a double Leave click or a retry after a
        // dropped request all land here, and none of them is the user's problem.
        // Same shape as a real leave, so the SPA never has to branch on a missing key.
        return { left: false, ended: false, roster: [], meeting: { code: meeting.code, title: meeting.title, status: meeting.status } };
      }

      const ids = live.map((row) => row.id);
      await tx.meetingParticipant.updateMany({
        where: { id: { in: ids } },
        // `socketId` goes with the seat, not with the connection: a departed participant whose tab
        // never sent a goodbye (a killed browser, a closed laptop) would otherwise leave the row
        // pointing at a websocket that no longer belongs to anybody. The gateway clears it on an
        // orderly disconnect too; this is the clearing that does not depend on the client.
        data: { leftAt: new Date(), disconnectedAbruptly: false, socketId: null },
      });

      const stillLive = await tx.meetingParticipant.count({
        where: { meetingId: meeting.id, leftAt: null, updatedAt: { gte: cutoff } },
      });

      let ended = false;
      if (stillLive === 0 && meeting.status === 'ACTIVE') {
        await tx.meeting.update({
          where: { id: meeting.id },
          data: { status: 'ENDED', endedAt: new Date() },
        });
        ended = true;
      }

      const roster = await tx.meetingParticipant.findMany({
        where: { meetingId: meeting.id, leftAt: null, updatedAt: { gte: cutoff } },
        select: ROSTER_FIELDS,
      });

      logger.info('Participant left the room', { code: canonical, meetingEnded: ended, roomSize: roster.length });

      return {
        left: true,
        ended,
        roster: toRoster(roster, null),
        // The title travels with the farewell: the screen a participant lands on
        // after leaving still has to say which meeting that was.
        meeting: {
          code: meeting.code,
          title: meeting.title,
          status: ended ? 'ENDED' : meeting.status,
          endedAt: ended ? new Date().toISOString() : null,
        },
      };
    },
    { maxWait: 3_000, timeout: 10_000 }
  );
}

/**
 * "Still here." The heartbeat is what tells the *durable* roster that a seat is still
 * occupied; since Phase 7 the socket says the sharper thing — whether that participant
 * is reachable right now — so a tile can clear the moment a connection drops instead of
 * after the window. Both are needed: a sleeping laptop keeps its seat and loses its
 * socket, and a reconnecting one gets both back.
 */
async function beat(code, user) {
  const canonical = normalizeMeetingCode(code);
  const meeting = await prisma.meeting.findUnique({ where: { code: canonical }, select: { id: true } });

  if (!meeting) {
    throw ApiError.notFound('No meeting found with that code', {
      code: 'MEETING_NOT_FOUND',
      details: { fields: { code: 'Check the code and try again' } },
    });
  }

  const updated = await prisma.meetingParticipant.updateMany({
    where: { meetingId: meeting.id, userId: user.id, leftAt: null },
    data: { updatedAt: new Date() },
  });

  if (updated.count === 0) {
    throw ApiError.forbidden('You are not in this meeting any more', { code: 'NOT_IN_ROOM' });
  }

  return { beatAt: new Date().toISOString(), livenessWindowMs: LIVENESS_WINDOW_MS };
}

/**
 * The seat as the realtime layer needs it: does this user hold a live seat in this meeting,
 * right now?
 *
 * Read-only by design. Taking a seat is `POST /:code/join`'s job — it is the one path that
 * counts capacity inside the meeting lock, and a socket that helped itself to a seat would
 * be a second membership system with a second, weaker rule. So a connection that cannot find
 * a seat here is refused signalling rather than given one, which is also what makes the
 * realtime half unexploitable: no seat, no room, nobody else's offers.
 *
 * The same liveness window the roster is built with decides this, deliberately: a page whose
 * heartbeat has lapsed is not in the meeting as far as the room is concerned, so its socket
 * must not linger in the signalling room either. The two answers cannot disagree.
 */
async function seatFor(code, user) {
  const canonical = normalizeMeetingCode(code);
  if (!canonical) return null;

  const meeting = await prisma.meeting.findUnique({ where: { code: canonical }, select: { id: true, status: true } });

  if (!meeting) return null;

  const row = await prisma.meetingParticipant.findFirst({
    where: { meetingId: meeting.id, userId: user.id, leftAt: null, updatedAt: { gte: livenessCutoff() } },
    select: { id: true, displayName: true, role: true },
  });

  if (!row) return null;

  return {
    participantId: row.id,
    displayName: row.displayName,
    role: row.role,
    meetingId: meeting.id,
    meetingStatus: meeting.status,
    code: canonical,
  };
}

/**
 * Which of these ids still hold a live seat, for the realtime layer's sweep.
 *
 * Presence is only *reachability*; what makes a connection allowed to keep speaking is the seat,
 * and a seat can go away underneath a socket in two ways the socket cannot see: REST released it
 * (handled by `evictSeat`), or its heartbeat lapsed while the tab slept. Both need the same
 * question answered in bulk — one query per room rather than one per participant, because a sweep
 * that out-talks the traffic it protects is the wrong shape of check.
 */
async function liveSeatIds(code, participantIds) {
  if (!Array.isArray(participantIds) || participantIds.length === 0) return new Set();
  const canonical = normalizeMeetingCode(code);
  if (!canonical) return new Set();

  const rows = await prisma.meetingParticipant.findMany({
    where: {
      meeting: { code: canonical },
      id: { in: participantIds },
      leftAt: null,
      updatedAt: { gte: livenessCutoff() },
    },
    select: { id: true },
  });

  return new Set(rows.map((row) => row.id));
}

/**
 * Records which signalling connection a seat is currently riding on, and clears it again.
 *
 * `socketId` has been in the schema since Phase 1 and unused until now, because until Phase 7
 * there was no connection to name. It is a *diagnostic* write: routing a signal uses the
 * gateway's own room index, never this column, so a missed clear (a process killed mid-call)
 * is a stale string in a row rather than a broken call — and the next join overwrites it.
 */
async function markSocket(participantId, socketId) {
  const updated = await prisma.meetingParticipant.updateMany({
    where: { id: participantId, leftAt: null },
    data: { socketId },
  });
  return updated.count;
}

/**
 * Get participant by ID for internal use (e.g., chat service needs meeting ID).
 */
async function getParticipantById(participantId) {
  const participant = await prisma.meetingParticipant.findUnique({
    where: { id: participantId },
    select: {
      id: true,
      meetingId: true,
      userId: true,
      displayName: true,
      role: true,
    },
  });
  return participant;
}

module.exports = {
  joinRoom,
  leaveRoom,
  beat,
  webrtcConfig,
  seatFor,
  liveSeatIds,
  markSocket,
  getParticipantById,
  ROOM_CAPACITY,
  LIVENESS_WINDOW_MS,
  HEARTBEAT_INTERVAL_MS,
};
