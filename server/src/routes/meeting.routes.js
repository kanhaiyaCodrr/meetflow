'use strict';

const express = require('express');

const meetingController = require('../controllers/meeting.controller');
const participantController = require('../controllers/participant.controller');
const moderationController = require('../controllers/moderation.controller');
const chatController = require('../controllers/chat.controller');
const { requireAuth } = require('../middleware/requireAuth');
const { validate } = require('../middleware/validate');
const {
  createMeetingSchema,
  listMeetingsQuerySchema,
  meetingCodeParamsSchema,
  joinMeetingSchema,
  emptyBodySchema,
  updateSettingsSchema,
  lockMeetingSchema,
  participantIdParamsSchema,
  muteParticipantSchema,
  chatHistoryQuerySchema,
  createChatMessageSchema
} = require('../validation/meeting.schemas');

/**
 * Meeting routes.
 *
 * `/share` is authenticated too, even though a QR looks like a public thing: an
 * open endpoint would let an anonymous caller mint printable codes for other
 * people's meetings and would turn image generation into free CPU for an attacker.
 * Phase 5 decides separately what the guest lobby may read.
 *
 * Phase 6 added the room itself — `/:code/join`, `/:code/leave`, `/:code/beat` — and
 * deliberately no `GET /:code/participants`: join and leave both answer with the
 * current roster, and recovering from a reload is a re-join, so every path that needs
 * to know who is here already has that in hand. The Phase 8 roster endpoint stays
 * unclaimed until something needs it without entering.
 *
 * Signalling is not here either. SDP offers, answers and ICE candidates belong to the
 * socket layer (Phase 7), because a REST round trip per candidate would put a request
 * in the middle of a call's setup. That split is also what keeps an SFU swappable:
 * the room's *membership* is durable REST state, its *signalling* is transient.
 *
 * `requireAuth` is applied to the whole router rather than per route: in Phase 3
 * there is no such thing as a public meeting endpoint — even code resolution is
 * an authenticated lookup, which keeps "which codes exist?" from becoming a
 * question a stranger can ask. Phase 5 decides separately what the guest lobby
 * may read, and will do so in one visible place.
 */
const router = express.Router();

router.use(requireAuth);

router.post('/', validate('body', createMeetingSchema), meetingController.create);
router.get('/', validate('query', listMeetingsQuerySchema), meetingController.list);
router.get('/:code', validate('params', meetingCodeParamsSchema), meetingController.resolve);
// Its own path rather than `?share=1` on the lookup above: the two answer
// different questions (what is this meeting vs how do I send someone here), and
// only one of them renders an image.
router.get('/:code/share', validate('params', meetingCodeParamsSchema), meetingController.share);
router.delete('/:code', validate('params', meetingCodeParamsSchema), meetingController.remove);

/* -------------------------------------------------------------------------- */
/* Room membership (Phase 6)                                                   */
/* -------------------------------------------------------------------------- */

/**
 * `validate` takes one request slot at a time, so the code and the body are checked
 * by two links in the chain: the code exactly as the other `:code` routes check it
 * (same normalisation, same 400 shape), then a body that may only carry a display
 * name. That strictness is the whole point of the join contract — a client cannot
 * persist "my camera was on" here, and cannot name the user it joins as.
 */
router.post(
  '/:code/join',
  validate('params', meetingCodeParamsSchema),
  validate('body', joinMeetingSchema),
  participantController.join
);

/**
 * No body validation on purpose: this is also fired from `pagehide` with
 * `keepalive`, where a JSON body and its Content-Type are exactly what a closing tab
 * may not get out in time. An absent body is a complete and correct farewell, and a
 * strict schema would turn a dropped keepalive into a seat nobody can leave.
 */
router.post('/:code/leave', validate('params', meetingCodeParamsSchema), participantController.leave);

/** Liveness. No fields, and `strict()` means a client that invents one is told so. */
router.post(
  '/:code/beat',
  validate('params', meetingCodeParamsSchema),
  validate('body', emptyBodySchema),
  participantController.beat
);

/* -------------------------------------------------------------------------- */
/* Moderation & Settings (Phase 8)                                             */
/* -------------------------------------------------------------------------- */

router.patch(
  '/:code/settings',
  validate('params', meetingCodeParamsSchema),
  validate('body', updateSettingsSchema),
  moderationController.updateSettings
);

router.post(
  '/:code/lock',
  validate('params', meetingCodeParamsSchema),
  validate('body', lockMeetingSchema),
  moderationController.lockMeeting
);

router.post(
  '/:code/end',
  validate('params', meetingCodeParamsSchema),
  validate('body', emptyBodySchema),
  moderationController.endMeetingForAll
);

router.delete(
  '/:code/participants/:participantId',
  validate('params', participantIdParamsSchema),
  moderationController.removeParticipant
);

router.patch(
  '/:code/participants/:participantId/mute',
  validate('params', participantIdParamsSchema),
  validate('body', muteParticipantSchema),
  moderationController.muteParticipant
);

/* -------------------------------------------------------------------------- */
/* Persistent chat (Phase 8)                                                  */
/* -------------------------------------------------------------------------- */

router.get(
  '/:meetingRef/messages',
  validate('query', chatHistoryQuerySchema),
  chatController.getMessages
);

router.post(
  '/:meetingRef/messages',
  validate('body', createChatMessageSchema),
  chatController.createMessage
);

module.exports = router;
