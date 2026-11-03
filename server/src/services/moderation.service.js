'use strict';

const { prisma } = require('../config/prisma');
const { ApiError } = require('../utils/apiError');
const { normalizeMeetingCode } = require('../utils/meetingCode');
const logger = require('../utils/logger');

async function _verifyHost(code, hostUserId) {
  const canonical = normalizeMeetingCode(code);
  const meeting = await prisma.meeting.findUnique({ where: { code: canonical } });
  if (!meeting) {
    throw ApiError.notFound('No meeting found with that code', { code: 'MEETING_NOT_FOUND' });
  }
  if (meeting.hostId !== hostUserId) {
    throw ApiError.forbidden('Only the host can perform this action', { code: 'NOT_HOST' });
  }
  return meeting;
}

async function lockMeeting(code, hostUserId, locked) {
  const meeting = await _verifyHost(code, hostUserId);
  await prisma.meeting.update({
    where: { id: meeting.id },
    data: { isLocked: locked }
  });
  logger.info(`Meeting ${locked ? 'locked' : 'unlocked'} by host`, { code: meeting.code });
  return { locked };
}

async function removeParticipant(code, hostUserId, targetParticipantId) {
  const meeting = await _verifyHost(code, hostUserId);
  
  const target = await prisma.meetingParticipant.findFirst({
    where: { id: targetParticipantId, meetingId: meeting.id, leftAt: null }
  });

  if (!target) {
    throw ApiError.notFound('Participant not found or already left', { code: 'PARTICIPANT_NOT_FOUND' });
  }

  if (target.userId === hostUserId) {
    throw ApiError.conflict('Host cannot remove themselves', { code: 'CANNOT_REMOVE_SELF' });
  }

  await prisma.meetingParticipant.update({
    where: { id: target.id },
    data: { leftAt: new Date(), disconnectedAbruptly: false, socketId: null }
  });

  logger.info('Participant removed by host', { code: meeting.code, participantId: target.id });
  return { removedId: target.id, code: meeting.code };
}

async function endMeetingForAll(code, hostUserId) {
  const meeting = await _verifyHost(code, hostUserId);
  
  if (meeting.status === 'ENDED' || meeting.status === 'CANCELLED') {
    throw ApiError.conflict('Meeting already ended', { code: 'MEETING_ENDED' });
  }

  await prisma.$transaction([
    prisma.meeting.update({
      where: { id: meeting.id },
      data: { status: 'ENDED', endedAt: new Date() }
    }),
    prisma.meetingParticipant.updateMany({
      where: { meetingId: meeting.id, leftAt: null },
      data: { leftAt: new Date(), socketId: null, disconnectedAbruptly: false }
    })
  ]);

  logger.info('Meeting ended for all by host', { code: meeting.code });
  return { ended: true, code: meeting.code };
}

async function muteParticipant(code, hostUserId, targetParticipantId, muted) {
  const meeting = await _verifyHost(code, hostUserId);
  
  const target = await prisma.meetingParticipant.findFirst({
    where: { id: targetParticipantId, meetingId: meeting.id, leftAt: null }
  });

  if (!target) {
    throw ApiError.notFound('Participant not found or already left', { code: 'PARTICIPANT_NOT_FOUND' });
  }

  if (target.userId === hostUserId) {
    throw ApiError.conflict('Host cannot mute themselves', { code: 'CANNOT_MUTE_SELF' });
  }

  await prisma.meetingParticipant.update({
    where: { id: target.id },
    data: { muted }
  });

  logger.info(`Participant ${muted ? 'muted' : 'unmuted'} by host`, { code: meeting.code, participantId: target.id, muted });
  return { participantId: target.id, muted, code: meeting.code };
}

module.exports = {
  lockMeeting,
  removeParticipant,
  muteParticipant,
  endMeetingForAll
};
