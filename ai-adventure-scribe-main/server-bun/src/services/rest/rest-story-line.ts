/**
 * #2336: a rest by the sheet's button changed the hero and left no word in the story, so neither
 * the player's log nor the DM knew that a night had passed. It now writes the line that a rest in
 * the story writes.
 */
import { logger } from '../../lib/logger.js';

import type { LongRestResult, ShortRestResult } from '../../types/rest.js';

const SAME_MOMENT_MS = 2000;

/** Null when it cannot be read: then the line does not speak of slots. The rest goes on. */
export async function usedSlotsBeforeRest(characterId: string): Promise<number | null> {
  try {
    const { usedSpellSlots } = await import('../dm/story-rest.js');
    return await usedSpellSlots(characterId);
  } catch {
    return null;
  }
}

/**
 * The story the line belongs to: the given session, else the hero's running session that was
 * played last. Only one that has begun: a line before the opening scene would take the place of
 * the opening ("Rest first?" on a new session rests before the first scene).
 */
async function storyOf(
  characterId: string,
  userId: string,
  sessionId?: string,
): Promise<string | null> {
  const { db } = await import('../../../../db/client');
  const { and, desc, eq, exists, sql } = await import('drizzle-orm');
  const { dialogueHistory, gameSessions } = await import('../../../../db/schema/index');
  const { getOwnershipCondition } = await import('../session/session-authorization.js');
  const [story] = await db
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.characterId, characterId),
        eq(gameSessions.status, 'active'),
        sessionId ? eq(gameSessions.id, sessionId) : undefined,
        getOwnershipCondition(userId),
        exists(
          db
            .select({ one: sql`1` })
            .from(dialogueHistory)
            .where(
              and(
                eq(dialogueHistory.sessionId, gameSessions.id),
                eq(dialogueHistory.speakerType, 'dm'),
              ),
            ),
        ),
      ),
    )
    .orderBy(sql`${gameSessions.updatedAt} DESC NULLS LAST`, desc(gameSessions.createdAt))
    .limit(1);
  return story?.id ?? null;
}

/** Writes the line. Never throws: the rest is done, and a lost line does not undo it. */
export async function sayRestInStory(input: {
  userId: string;
  sessionId?: string;
  rest: ShortRestResult | LongRestResult;
  /** Spell slots in use before a long rest. */
  slotsUsed?: number | null;
}): Promise<void> {
  const { userId, sessionId, rest, slotsUsed } = input;
  try {
    const storyId = await storyOf(rest.characterId, userId, sessionId);
    if (!storyId) return;
    const { longRestLineText, shortRestLineText } = await import('../dm/story-rest.js');
    const { engineChatLineExists, postEngineChatLine } = await import('../engine-chat-line.js');
    // Two presses at one moment are one night. Each short rest spends its own dice.
    const moment = Math.floor(Date.now() / SAME_MOMENT_MS);
    const longSeed = (at: number): string => `sheet-long-rest:${rest.characterId}:${at}`;
    if (rest.restType === 'long' && (await engineChatLineExists(longSeed(moment - 1)))) return;
    await postEngineChatLine({
      sessionId: storyId,
      userId,
      idSeed: rest.restType === 'long' ? longSeed(moment) : `sheet-rest:${rest.restEventId}`,
      text:
        rest.restType === 'long'
          ? longRestLineText({ ...rest, spellSlotsRestored: (slotsUsed ?? 0) > 0 })
          : await shortRestLineText(rest, userId),
      context: { intent: 'sheet_rest' },
    });
  } catch (error) {
    logger.warn({ msg: 'SHEET_REST_LINE_FAILED', characterId: rest.characterId, error });
  }
}
