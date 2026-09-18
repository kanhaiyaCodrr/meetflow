'use strict';

const { asyncHandler } = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const logger = require('../utils/logger');
const participantService = require('../services/participant.service');

/**
 * Room endpoints for Phase 6.
 *
 * `req.user.id` is the only identity anyone can claim here: a join cannot pick its
 * own user, and a leave cannot evict somebody else by naming them. The display name
 * is the single field a participant controls, and it is validated against the same
 * rule the lobby applies.
 */

/** Enter (or re-enter) the room. Answers the roster and the peers to connect to. */
const join = asyncHandler(async (req, res) => {
  const result = await participantService.joinRoom(req.params.code, req.user, req.body);

  return sendSuccess(res, {
    status: result.rejoined ? 200 : 201,
    message: result.rejoined ? 'Already in this meeting — your seat was kept' : 'You are in the meeting',
    data: result,
  });
});

/** Leave. Ending the call for everybody is a consequence, not a command. */
const leave = asyncHandler(async (req, res) => {
  const result = await participantService.leaveRoom(req.params.code, req.user);

  // The seat is gone, so the signalling room must not go on pretending this participant is
  // reachable. Best-effort by design: the response the user gets is about their departure, and a
  // realtime layer that throws must never turn a successful leave into a 500 in front of a
  // participant who has already gone. The gateway's own sweep catches the case if this is missed.
  try {
    req.app.get('io')?.meetflow?.evictUser(req.params.code, req.user.id);
  } catch (error) {
    logger.warn('Signalling eviction after leave failed', { message: error.message });
  }

  return sendSuccess(res, {
    message: result.left ? (result.ended ? 'You left — the meeting has ended' : 'You left the meeting') : 'You were not in this meeting',
    data: result,
  });
});

/** "Still here" — the only thing keeping a closed tab from holding a seat. */
const beat = asyncHandler(async (req, res) => {
  const result = await participantService.beat(req.params.code, req.user);

  return sendSuccess(res, { message: 'Room membership refreshed', data: result });
});

module.exports = { join, leave, beat };
