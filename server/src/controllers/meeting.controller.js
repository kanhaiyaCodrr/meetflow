'use strict';

const { asyncHandler } = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const meetingService = require('../services/meeting.service');

/**
 * Meeting endpoints for Phases 3–4.
 *
 * The host is always `req.user.id` — the identity proven by the bearer token.
 * Nothing in this file accepts a user or host identifier from the request, which
 * is what makes "create a meeting as somebody else" unrepresentable rather than
 * merely filtered out.
 */

const create = asyncHandler(async (req, res) => {
  const meeting = await meetingService.createMeeting(req.user.id, req.body);

  return sendSuccess(res, {
    status: 201,
    message: 'Meeting created',
    data: meeting,
  });
});

const list = asyncHandler(async (req, res) => {
  const { items, meta } = await meetingService.listMeetings(req.user.id, req.query);

  return sendSuccess(res, { message: 'OK', data: { items }, meta });
});

/** Code lookup for the join box. Safe projection only — see the service. */
const resolve = asyncHandler(async (req, res) => {
  const meeting = await meetingService.findMeetingByCode(req.params.code, req.user.id);

  return sendSuccess(res, { message: 'Meeting found', data: meeting });
});

/**
 * Link + QR for the share sheet. `no-store` because the payload is derived from
 * configuration: caching it behind a proxy would keep serving links for an origin
 * the deployment has since moved away from.
 */
const share = asyncHandler(async (req, res) => {
  const payload = await meetingService.getMeetingShare(req.params.code);

  res.setHeader('Cache-Control', 'private, no-store');

  return sendSuccess(res, { message: 'Share details ready', data: payload });
});

const remove = asyncHandler(async (req, res) => {
  const result = await meetingService.deleteMeeting(req.params.code, req.user.id);
  return sendSuccess(res, { message: 'Meeting deleted', data: result });
});

module.exports = { create, list, resolve, share, remove };
