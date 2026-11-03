'use strict';

const { z } = require('zod');

const { normalizeMeetingCode } = require('../utils/meetingCode');

/**
 * Request schemas for /api/meetings.
 *
 * Every schema is `.strict()`: a client that sends `hostId`, `userId` or `code`
 * gets a 400 rather than having the field quietly ignored. Silently dropping
 * unknown keys is how "the SPA sent a hostId and it worked for a while" turns
 * into an authorisation bug later — an error is the honest answer.
 */

const TITLE_MAX = 120; // meetings.title @db.VarChar(120)
const DESCRIPTION_MAX = 2000; // @db.Text, but a meeting note is not a document
const DEFAULT_TITLE = 'MeetFlow meeting';

/** Tolerance for clock skew: "now" on a laptop need not be perfectly synced. */
const PAST_GRACE_MS = 5 * 60 * 1000;
const MAX_HORIZON_DAYS = 366;

const optionalTrimmed = (maxLength, message) =>
  z
    .string()
    .trim()
    .max(maxLength, message)
    .optional()
    .transform((value) => (value === '' ? undefined : value));

const scheduledAt = z
  .string()
  .trim()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === '') return undefined;

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use a valid date and time' });
      return z.NEVER;
    }

    const now = Date.now();
    if (date.getTime() < now - PAST_GRACE_MS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Pick a time in the future' });
      return z.NEVER;
    }
    if (date.getTime() > now + MAX_HORIZON_DAYS * 86_400_000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Schedule no more than ${MAX_HORIZON_DAYS} days ahead`,
      });
      return z.NEVER;
    }

    return date;
  });

const createMeetingSchema = z
  .object({
    title: optionalTrimmed(TITLE_MAX, `Use ${TITLE_MAX} characters or fewer`),
    description: optionalTrimmed(DESCRIPTION_MAX, `Use ${DESCRIPTION_MAX} characters or fewer`),
    scheduledAt,
  })
  .strict();

const listMeetingsQuerySchema = z
  .object({
    limit: z.coerce
      .number({ invalid_type_error: 'Limit must be a number' })
      .int('Limit must be a whole number')
      .min(1, 'Limit must be at least 1')
      .max(50, 'Return at most 50 meetings per page')
      .default(10),
  })
  .strict();

/**
 * Accepts anything a human could type into the join box and produces the stored
 * canonical form, so the service only ever queries one shape.
 */
const meetingCodeParamsSchema = z
  .object({
    code: z.string().transform((value, ctx) => {
      const canonical = normalizeMeetingCode(value);
      if (!canonical) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Enter a meeting code like abc-x7k-p92',
        });
        return z.NEVER;
      }
      return canonical;
    }),
  })
  .strict();

/**
 * Room membership. `displayName` is the name a call shows for this person, so it is
 * validated here exactly as the lobby validates it in `utils/displayName` — same
 * 2–60 character rule, which also stays inside `meeting_participants.displayName`'s
 * VarChar(80). A client-side limit is convenience; this one is the contract.
 */
const DISPLAY_NAME_MAX = 60;
const DISPLAY_NAME_MIN = 2;

const joinMeetingSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(DISPLAY_NAME_MIN, `Use at least ${DISPLAY_NAME_MIN} characters`)
      .max(DISPLAY_NAME_MAX, `Use ${DISPLAY_NAME_MAX} characters or fewer`)
      .transform((value) => value.replace(/\s+/g, ' ')),
  })
  .strict();

/** `/leave` and `/beat` take no fields; `strict()` means sending any is a 400. */
const emptyBodySchema = z.object({}).strict();

const updateSettingsSchema = z
  .object({
    title: optionalTrimmed(TITLE_MAX, `Use ${TITLE_MAX} characters or fewer`),
    capacity: z.number().int().min(2).max(100).optional().nullable(),
    isLocked: z.boolean().optional(),
    permissions: z
      .object({
        canChat: z.boolean().optional(),
        canReact: z.boolean().optional(),
        canShareScreen: z.boolean().optional(),
      })
      .optional()
      .nullable(),
  })
  .strict()
  .refine(
    (data) => Object.keys(data).length > 0,
    { message: "Provide at least one setting to update" }
  );

const lockMeetingSchema = z
  .object({
    locked: z.boolean(),
  })
  .strict();

const participantIdParamsSchema = meetingCodeParamsSchema.extend({
  participantId: z.string().uuid('Must be a valid participant ID'),
});

const muteParticipantSchema = z
  .object({
    muted: z.boolean(),
  })
  .strict();

const chatHistoryQuerySchema = z
  .object({
    limit: z.coerce
      .number({ invalid_type_error: 'Limit must be a number' })
      .int('Limit must be a whole number')
      .min(1, 'Limit must be at least 1')
      .max(200, 'Return at most 200 messages per page')
      .default(50),
    before: z.string().regex(/^\d+$/, 'Cursor must be a message ID').optional(),
  })
  .strict();

const createChatMessageSchema = z
  .object({
    message: z.string().trim().min(1, 'Message cannot be empty').max(500, 'Message must be 500 characters or fewer'),
    clientMessageId: z.string().uuid('Client message ID must be a UUID').optional(),
  })
  .strict();

module.exports = {
  createMeetingSchema,
  joinMeetingSchema,
  emptyBodySchema,
  DISPLAY_NAME_MAX,
  listMeetingsQuerySchema,
  meetingCodeParamsSchema,
  DEFAULT_TITLE,
  TITLE_MAX,
  DESCRIPTION_MAX,
  updateSettingsSchema,
  lockMeetingSchema,
  participantIdParamsSchema,
  muteParticipantSchema,
  chatHistoryQuerySchema,
  createChatMessageSchema,
};
