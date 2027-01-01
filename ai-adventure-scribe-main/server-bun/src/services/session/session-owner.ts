import { and, eq } from 'drizzle-orm';

import { getOwnershipCondition } from './session-authorization.js';
import { db } from '../../../../db/client';
import { gameSessions } from '../../../../db/schema/index';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True when the session exists and the user owns it (the rule of `getOwnershipCondition`).
 * An id that is not a UUID names no session. Reads one column, for a route that needs only the
 * answer and not the session row.
 */
export async function ownsSession(sessionId: string, userId: string): Promise<boolean> {
  if (!UUID_PATTERN.test(sessionId)) return false;
  const rows = await db
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(and(eq(gameSessions.id, sessionId), getOwnershipCondition(userId)))
    .limit(1);
  return rows.length > 0;
}
