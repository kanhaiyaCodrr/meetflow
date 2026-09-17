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
 * - **Capacity is measured, not assumed.** Phase 6 is 1:1, so a third joiner is
 *   refused. Because that is the first invariant in this app that two concurrent
 *   requests can break, the join path takes a row lock on the meeting
 *   (`SELECT … FOR UPDATE`) and counts inside that transaction. A unique index stops
 *   one user double-joining; only the lock stops two users overfilling the room.
 * - **A dead tab must not occupy a seat forever.** There is no socket to notice a
 *   disconnect yet, so a participant counts as present only while their heartbeat is
 *   recent. Without that, a crash or a closed tab would lock a meeting permanently.
 */

const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/prisma');
const { ApiError } = require('../utils/apiError');
const logger = require('../utils/logger');
const { normalizeMeetingCode } = require('../utils/meetingCode');
const { meetingPath, meetingUrl } = require('./meeting.service');

/** Phase 6 is a one-to-one call. Phase 7 lifts this when the mesh exists. */
const ROOM_CAPACITY = 2;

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
    select: { id: true, code: true, title: true, status: true, hostId: true, startedAt: true, endedAt: true },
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
 * flaky network can never consume a 1:1 meeting's capacity with ghosts.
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

        if (live.length >= ROOM_CAPACITY) {
          throw ApiError.conflict('This meeting is full — it holds two people at a time for now', {
            code: 'MEETING_FULL',
            details: { capacity: ROOM_CAPACITY, waiting: live.length },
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
        data: { leftAt: new Date(), disconnectedAbruptly: false },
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
 * "Still here." Also the only thing that tells a 1:1 room a tab is alive, until
 * Phase 7's socket makes presence a property of the connection instead.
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

module.exports = {
  joinRoom,
  leaveRoom,
  beat,
  webrtcConfig,
  ROOM_CAPACITY,
  LIVENESS_WINDOW_MS,
  HEARTBEAT_INTERVAL_MS,
};
