import { and, desc, eq, lte } from 'drizzle-orm';

import { dialogueHistory, gameSessions } from '../../../../db/schema/index';
import { isFinishedOneShotSession } from '../../../../shared/one-shot-completion.js';
import { engineLineUuid } from '../engine-chat-line.js';

import type { db } from '../../../../db/client';

/** What the caller has read of the session and its hero. */
export interface StoryEndFacts {
  sessionId: string;
  characterId: string | null;
  status: string | null;
  summary: string | null;
  campaignLength: string | null;
  vitalState: string | null;
  diedAt: Date | null;
}

export interface StoryEnd {
  kind: 'ending' | 'death';
  /** When it came. The session's end time does not say it: "End session" moves that. */
  at: Date;
}

/** Without a time on record, every chronicle of the session counts as written after the end. */
const UNKNOWN = new Date(0);

/**
 * #2373: how this session's story ended for good, or null when it did not: the ending of a one-shot,
 * or the hero's death. The hero's state is the one of today, so a death counts only for the session
 * that he was playing when he died.
 */
export async function storyEnd(
  database: Pick<typeof db, 'select'>,
  facts: StoryEndFacts,
): Promise<StoryEnd | null> {
  if (isFinishedOneShotSession(facts)) {
    const [line] = await database
      .select({ at: dialogueHistory.createdAt })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.id, engineLineUuid(`campaign-ending:${facts.sessionId}`)))
      .limit(1);
    return { kind: 'ending', at: line?.at ?? UNKNOWN };
  }
  if (facts.vitalState !== 'dead' || !facts.characterId) return null;
  const [last] = await database
    .select({ sessionId: dialogueHistory.sessionId })
    .from(dialogueHistory)
    .innerJoin(gameSessions, eq(gameSessions.id, dialogueHistory.sessionId))
    .where(
      and(
        eq(gameSessions.characterId, facts.characterId),
        facts.diedAt ? lte(dialogueHistory.createdAt, facts.diedAt) : undefined,
      ),
    )
    .orderBy(desc(dialogueHistory.createdAt))
    .limit(1);
  return last && last.sessionId !== facts.sessionId
    ? null
    : { kind: 'death', at: facts.diedAt ?? UNKNOWN };
}
