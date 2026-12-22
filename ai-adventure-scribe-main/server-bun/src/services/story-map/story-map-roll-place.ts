/**
 * #2100 (c): the place a roll reply carried, kept until that roll resolves.
 *
 * A reply that asks for a roll does not move the hero (`llm.ts` drops its `place` with reason
 * `roll_requested`), because the roll can still change what happens. The place was then lost:
 * the resolution reply only moved the hero if the DM sent `place` again. This keeps one place per
 * session, under the roll reply's DM row id, in `game_sessions.session_state`. The generate call
 * that answers that roll (`dmReply.rollRequestId` = `<row id>:roll:<index>`) takes it back.
 *
 * The value is engine-owned: a client whole-blob `session_state` write keeps the stored value
 * (`storyMapRollPlacePreservingState`), the same way the pending combat entry is kept (#913).
 */
import { and, eq, sql, type SQL } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { gameSessions } from '../../../../db/schema/index';
import { getOwnershipCondition } from '../session/session-authorization.js';

export const STORY_MAP_ROLL_PLACE_KEY = 'storyMapRollPlace';

interface KeptRollPlace {
  messageId: string;
  place: string;
}

/** Keep `place` for the roll reply `messageId`; it replaces any place kept before. */
export async function keepRollPlace(input: {
  sessionId: string;
  userId: string;
  messageId: string;
  place: string;
}): Promise<void> {
  const kept: KeptRollPlace = { messageId: input.messageId, place: input.place };
  await db
    .update(gameSessions)
    .set({
      sessionState: sql`jsonb_set(COALESCE(${gameSessions.sessionState}, '{}'::jsonb), '{storyMapRollPlace}', ${JSON.stringify(kept)}::jsonb, true)`,
    })
    .where(and(eq(gameSessions.id, input.sessionId), getOwnershipCondition(input.userId)));
}

/**
 * The place kept for the roll reply that `rollRequestId` answers, or null. A match is cleared, so
 * one roll reply moves the hero at most once. A kept place for another reply is left alone.
 */
export async function takeKeptRollPlace(input: {
  sessionId: string;
  userId: string;
  rollRequestId: string;
}): Promise<string | null> {
  const messageId = input.rollRequestId.match(/^(.+):roll:\d+$/)?.[1];
  if (!messageId) return null;
  const stored = sql`${gameSessions.sessionState} -> ${STORY_MAP_ROLL_PLACE_KEY}`;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ kept: stored })
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.id, input.sessionId),
          getOwnershipCondition(input.userId),
          sql`${stored} ->> 'messageId' = ${messageId}`,
        ),
      )
      .for('update');
    const kept = row?.kept as Partial<KeptRollPlace> | null | undefined;
    if (!kept || typeof kept.place !== 'string') return null;
    await tx
      .update(gameSessions)
      .set({ sessionState: sql`${gameSessions.sessionState} - ${STORY_MAP_ROLL_PLACE_KEY}` })
      .where(eq(gameSessions.id, input.sessionId));
    return kept.place;
  });
}

/**
 * Client `session_state` writes replace the blob. The kept roll place is engine-owned, so the
 * live row's value wins; without a valid stored value the client's key is stripped.
 */
export function storyMapRollPlacePreservingState(merged: SQL): SQL {
  const stored = sql`${gameSessions.sessionState} -> ${STORY_MAP_ROLL_PLACE_KEY}`;
  const validStored = sql`jsonb_typeof(${stored}) = 'object'
    AND jsonb_typeof(${stored} -> 'messageId') = 'string'
    AND jsonb_typeof(${stored} -> 'place') = 'string'`;
  return sql`CASE WHEN ${validStored}
    THEN (${merged} - ${STORY_MAP_ROLL_PLACE_KEY}) || jsonb_build_object(${STORY_MAP_ROLL_PLACE_KEY}::text, ${stored})
    ELSE ${merged} - ${STORY_MAP_ROLL_PLACE_KEY} END`;
}
