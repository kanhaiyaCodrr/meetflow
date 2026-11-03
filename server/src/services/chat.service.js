'use strict';

const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/prisma');
const { ApiError } = require('../utils/apiError');
const { normalizeMeetingCode } = require('../utils/meetingCode');

const DEFAULT_MESSAGE_LIMIT = 50;
const MAX_MESSAGE_LIMIT = 100;
const MAX_MESSAGE_LENGTH = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID_RE = /^\d+$/;

const MESSAGE_SELECT = Object.freeze({
  id: true,
  meetingId: true,
  senderId: true,
  senderName: true,
  message: true,
  createdAt: true,
  clientMessageId: true,
});

function serialize(row) {
  return {
    id: String(row.id),
    meetingId: row.meetingId,
    senderId: row.senderId,
    senderName: row.senderName,
    message: row.message,
    createdAt: row.createdAt.toISOString(),
  };
}

function validateMessage(message) {
  if (typeof message !== 'string') throw ApiError.badRequest('Message must be text', { code: 'INVALID_MESSAGE' });
  const trimmed = message.trim();
  if (!trimmed) throw ApiError.badRequest('Message cannot be empty', { code: 'EMPTY_MESSAGE' });
  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    throw ApiError.badRequest(`Message must be ${MAX_MESSAGE_LENGTH} characters or fewer`, { code: 'MESSAGE_TOO_LONG' });
  }
  return trimmed;
}

async function resolveMeeting(meetingRef) {
  const ref = typeof meetingRef === 'string' ? meetingRef.trim() : '';
  const where = UUID_RE.test(ref) ? { id: ref } : { code: normalizeMeetingCode(ref) };
  if (!where.id && !where.code) throw ApiError.notFound('Meeting not found', { code: 'MEETING_NOT_FOUND' });

  const meeting = await prisma.meeting.findUnique({ where, select: { id: true, code: true } });
  if (!meeting) throw ApiError.notFound('Meeting not found', { code: 'MEETING_NOT_FOUND' });
  return meeting;
}

async function requireMembership(meetingId, userId) {
  const participant = await prisma.meetingParticipant.findUnique({
    where: { meetingId_userId: { meetingId, userId } },
    select: { id: true, displayName: true },
  });
  if (!participant) throw ApiError.forbidden('You are not a participant in this meeting', { code: 'NOT_PARTICIPANT' });
  return participant;
}

async function createMessage({ meetingId, senderId, senderName, message, clientMessageId = null }) {
  const cleanMessage = validateMessage(message);
  if (clientMessageId !== null && !UUID_RE.test(clientMessageId)) {
    throw ApiError.badRequest('Invalid client message id', { code: 'INVALID_MESSAGE_ID' });
  }

  try {
    const saved = await prisma.chatMessage.create({
      data: { meetingId, senderId, senderName, message: cleanMessage, clientMessageId },
      select: MESSAGE_SELECT,
    });
    return { message: serialize(saved), created: true };
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002' || !clientMessageId) throw error;
    const saved = await prisma.chatMessage.findUnique({
      where: { meetingId_clientMessageId: { meetingId, clientMessageId } },
      select: MESSAGE_SELECT,
    });
    if (!saved) throw error;
    return { message: serialize(saved), created: false };
  }
}

async function getHistory({ meetingId, limit = DEFAULT_MESSAGE_LIMIT, before = null }) {
  const take = Math.min(Math.max(Number(limit) || DEFAULT_MESSAGE_LIMIT, 1), MAX_MESSAGE_LIMIT);
  let cursor = null;

  if (before) {
    if (!ID_RE.test(before)) throw ApiError.badRequest('Invalid message cursor', { code: 'INVALID_CURSOR' });
    cursor = await prisma.chatMessage.findFirst({
      where: { id: BigInt(before), meetingId },
      select: { id: true, createdAt: true },
    });
    if (!cursor) throw ApiError.badRequest('Invalid message cursor', { code: 'INVALID_CURSOR' });
  }

  const rows = await prisma.chatMessage.findMany({
    where: {
      meetingId,
      ...(cursor
        ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: take + 1,
    select: MESSAGE_SELECT,
  });

  const hasMore = rows.length > take;
  const page = rows.slice(0, take).reverse().map(serialize);
  return { messages: page, page: { limit: take, hasMore, nextCursor: hasMore && page.length ? page[0].id : null } };
}

module.exports = {
  DEFAULT_MESSAGE_LIMIT,
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGE_LIMIT,
  createMessage,
  getHistory,
  requireMembership,
  resolveMeeting,
  validateMessage,
};
