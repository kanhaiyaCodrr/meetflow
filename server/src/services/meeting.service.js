'use strict';

/**
 * Meeting domain logic: create, list, resolve a code, and build the share payload.
 *
 * Deliberately narrow. There is no membership, no roster, no signaling and no
 * media here. The pre-join lobby (Phase 5) is entirely client-side — `getUserMedia`
 * needs no server involvement, and storing a permission decision would be both
 * useless and a privacy problem — so nothing in that flow reaches this file. What
 * this file owns is the meeting row whose `code` is unique, and the links derived
 * from it.
 */

const { Prisma } = require('@prisma/client');

const { config } = require('../config/env');
const { prisma } = require('../config/prisma');
const { ApiError } = require('../utils/apiError');
const logger = require('../utils/logger');
const { generateMeetingCode } = require('../utils/meetingCode');
const { renderQrDataUrl } = require('../utils/qrCode');
const { DEFAULT_TITLE } = require('../validation/meeting.schemas');

/**
 * Fields a meeting may be serialized with. Written as a Prisma `select`
 * allow-list rather than a delete-from-row transform, so a column added later
 * (recording URL, dial-in PIN…) is not exposed until someone puts it here.
 *
 * `id` is intentionally absent: the client addresses meetings by `code` alone,
 * and there is no reason to publish internal row identifiers.
 */
const MEETING_FIELDS = Object.freeze({
  code: true,
  title: true,
  description: true,
  status: true,
  scheduledAt: true,
  startedAt: true,
  endedAt: true,
  createdAt: true,
  host: { select: { name: true } },
});

/**
 * Retries are cheap and bounded. With 32^9 possible codes a collision between
 * two *live* meetings is astronomically unlikely, but the UNIQUE index is what
 * makes it impossible — so the loop treats a collision as "draw again", never
 * as an error to show a user.
 */
const CODE_ATTEMPTS = 5;

function isUniqueViolation(error) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function meetingPath(code) {
  return `/meet/${code}`;
}

/**
 * The one place an absolute meeting link is built. `config.publicAppUrl` has no
 * trailing slash (normalised in config), so concatenation cannot produce
 * `//meet/…`. Nothing here reads a request header: an Origin-derived link would
 * be a different URL for whoever photographed the QR code later, and it would
 * hand an attacker a way to point printed codes at their own host.
 */
function meetingUrl(code) {
  return `${config.publicAppUrl}${meetingPath(code)}`;
}

function withLinks(meeting) {
  return {
    ...meeting,
    // Relative for in-app navigation, absolute for sharing.
    path: meetingPath(meeting.code),
    url: meetingUrl(meeting.code),
  };
}

async function createMeeting(hostUserId, { title, description, scheduledAt }) {
  for (let attempt = 1; attempt <= CODE_ATTEMPTS; attempt += 1) {
    const code = generateMeetingCode();

    try {
      // `create`, never `upsert`: an existing code must never be adopted, and
      // the insert is the atomic check-then-write (no findUnique race).
      const meeting = await prisma.meeting.create({
        data: {
          code,
          title: title || DEFAULT_TITLE,
          description: description ?? null,
          scheduledAt: scheduledAt ?? null,
          // The host is taken from the verified token, never the request body.
          hostId: hostUserId,
        },
        select: MEETING_FIELDS,
      });

      logger.info('Meeting created', { code: meeting.code, hostId: hostUserId });
      return withLinks(meeting);
    } catch (error) {
      if (isUniqueViolation(error)) {
        logger.warn('Meeting code already taken — drawing another', { code, attempt });
        continue;
      }
      throw error;
    }
  }

  throw ApiError.internal('Could not allocate a meeting code. Please try again.', {
    code: 'MEETING_CODE_EXHAUSTED',
  });
}

/**
 * The authenticated user's meetings, newest first.
 *
 * `where: { hostId }` is the whole authorisation model for this phase: the query
 * cannot return another user's meeting because it cannot be built to. Phase 5
 * adds joined meetings through `participants`, and that belongs to the phase
 * that actually creates participant rows.
 *
 * `take` is capped by the schema (≤50) and this is an index-backed
 * `(hostId, createdAt DESC)` scan, so a heavy account cannot slow the dashboard.
 */
async function listMeetings(hostUserId, { limit }) {
  const meetings = await prisma.meeting.findMany({
    where: { hostId: hostUserId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: MEETING_FIELDS,
  });

  return {
    items: meetings.map(withLinks),
    // `returned` < limit is the client's signal that there is no next page;
    // a cursor can arrive with history in Phase 11.
    meta: { limit, returned: meetings.length },
  };
}

/**
 * Resolve a typed/scanned code into the small amount of information a joiner
 * needs: what this meeting is, who hosts it, and whether it can be entered.
 *
 * A single message covers "no such meeting" and "you may not see it" — there is
 * nothing here to hide yet, but keeping one error shape means the endpoint cannot
 * become a probe that confirms which codes exist.
 */
async function findMeetingByCode(code, requestingUserId) {
  const meeting = await prisma.meeting.findUnique({
    where: { code },
    select: { ...MEETING_FIELDS, hostId: true },
  });

  if (!meeting) {
    throw ApiError.notFound('No meeting found with that code', {
      code: 'MEETING_NOT_FOUND',
      details: { fields: { code: 'Check the code and try again' } },
    });
  }

  const { hostId, ...safe } = meeting;

  return {
    ...withLinks(safe),
    isHost: hostId === requestingUserId,
    // Phase 3 meetings are always SCHEDULED: nothing starts a call yet, and the
    // room screen reads this instead of guessing.
    canJoin: meeting.status === 'ACTIVE',
  };
}

/**
 * Everything a host needs to share one meeting: the code, the link and a QR of
 * that exact link.
 *
 * Deliberately not the meeting record. A share payload has no title, no host, no
 * status and no description, because none of those are needed to invite someone —
 * and this is the one meeting endpoint whose response is likely to be
 * screenshotted, printed or forwarded.
 *
 * Any authenticated user may get a share payload for any resolvable code, which
 * grants nothing new: `GET /api/meetings/:code` already returns the same URL to
 * anyone with a session. Restricting sharing to the host would suggest the link is
 * a secret, and it is not — the code *is* the access control, which is why it is
 * random, and why Phase 5 will put the lobby in front of it.
 */
async function getMeetingShare(code) {
  const meeting = await prisma.meeting.findUnique({ where: { code }, select: { code: true } });

  if (!meeting) {
    throw ApiError.notFound('No meeting found with that code', {
      code: 'MEETING_NOT_FOUND',
      details: { fields: { code: 'Check the code and try again' } },
    });
  }

  const url = meetingUrl(meeting.code);

  return {
    code: meeting.code,
    path: meetingPath(meeting.code),
    url,
    qr: await renderQrDataUrl(url),
  };
}

module.exports = {
  createMeeting,
  listMeetings,
  findMeetingByCode,
  getMeetingShare,
  meetingUrl,
  meetingPath,
  MEETING_FIELDS,
};
