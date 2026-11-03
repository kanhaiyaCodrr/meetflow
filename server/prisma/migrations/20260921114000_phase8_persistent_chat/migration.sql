-- Phase 8: persistent, retry-safe chat messages.
-- The messages table already exists from the initial schema. This migration is
-- additive: it retains all existing rows and adds a client idempotency key.

ALTER TABLE `messages`
    ADD COLUMN `clientMessageId` CHAR(36) NULL;

CREATE INDEX `messages_meetingId_sentAt_id_idx`
    ON `messages`(`meetingId`, `sentAt`, `id`);

CREATE UNIQUE INDEX `messages_meetingId_clientMessageId_key`
    ON `messages`(`meetingId`, `clientMessageId`);
