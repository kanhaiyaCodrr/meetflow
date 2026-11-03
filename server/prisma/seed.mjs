/**
 * Phase 1 seed: verifies the Prisma -> MySQL path end to end without creating
 * fake application data. Demo users/meetings are introduced in the phases that
 * own them (Phase 2 for accounts, Phase 3 for meetings).
 */
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '..', '.env'), quiet: true });

const prisma = new PrismaClient();

async function main() {
  const rows = await prisma.$queryRawUnsafe(
    'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name'
  );
  const tables = rows.map((row) => row.name ?? row.TABLE_NAME);

  console.log(`[seed] connected to MySQL — ${tables.length} table(s): ${tables.join(', ') || '(none)'}`);

  // Every table the app already relies on — refresh_tokens included, because a
  // half-applied migration set passes a shorter checklist and bites you later.
  const expected = ['users', 'refresh_tokens', 'meetings', 'meeting_participants', 'messages', 'message_receipts'];
  const missing = expected.filter((table) => !tables.includes(table));
  if (missing.length > 0) {
    throw new Error(`missing table(s): ${missing.join(', ')} — run "npm run prisma:migrate" first`);
  }

  const counts = {
    users: await prisma.user.count(),
    sessions: await prisma.refreshToken.count(),
    meetings: await prisma.meeting.count(),
    participants: await prisma.meetingParticipant.count(),
    messages: await prisma.chatMessage.count(),
  };
  console.log('[seed] schema is ready — row counts:', JSON.stringify(counts));
}

main()
  .catch((error) => {
    console.error(`[seed] ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
