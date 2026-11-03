'use strict';

const chatService = require('../services/chat.service');
const { sendSuccess } = require('../utils/apiResponse');

async function getMessages(req, res, next) {
  try {
    const meeting = await chatService.resolveMeeting(req.params.meetingRef);
    await chatService.requireMembership(meeting.id, req.user.id);
    const history = await chatService.getHistory({ meetingId: meeting.id, ...req.query });
    return sendSuccess(res, { message: 'Messages loaded', data: history });
  } catch (error) {
    return next(error);
  }
}

async function createMessage(req, res, next) {
  try {
    const meeting = await chatService.resolveMeeting(req.params.meetingRef);
    const participant = await chatService.requireMembership(meeting.id, req.user.id);
    const result = await chatService.createMessage({
      meetingId: meeting.id,
      senderId: req.user.id,
      senderName: participant.displayName,
      message: req.body.message,
      clientMessageId: req.body.clientMessageId ?? null,
    });
    return sendSuccess(res, {
      status: result.created ? 201 : 200,
      message: result.created ? 'Message sent' : 'Message already sent',
      data: result.message,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { getMessages, createMessage };
