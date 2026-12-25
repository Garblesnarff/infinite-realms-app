/**
 * #2336: the next session of a story goes on where the last one stopped. A new session number is only
 * a new sitting: the same hero, in the same campaign, in the same world. The client asks for it with a
 * `session_number` above 1. Number 1 is a start from the beginning ("Start over", a new hero), and
 * nothing comes along.
 *
 * Facts, clocks and the scene still belong to a session, so they are copied, once, when the new
 * session is made. #3 plans one owner for them, the playthrough (docs/memory-system-design-v2.md,
 * phase 1). Its backfill reads the newest session of a pair, which holds everything after this copy.
 */
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import { getOwnershipCondition } from './session-authorization.js';
import { NEWEST_FIRST } from './session-message-service.js';
import { db } from '../../../../db/client';
import {
  campaigns,
  dialogueHistory,
  gameSessions,
  narrativeFacts,
  sessionChronicles,
  sessionTrackers,
  type GameSession,
} from '../../../../db/schema/index';
import { isFinishedOneShotSession } from '../../../../shared/one-shot-completion.js';

import type { TrackerPhaseState } from '../dm/story-tracker.js';

/** How many player and DM lines of the old session the opening request gets. */
const LAST_LINES = 12;
/** With a recap, which can miss the end of the session, as the scene text can. */
const LAST_LINES_WITH_RECAP = 6;

/** What a session holds before anything happened in it. */
const NO_SCENE = new Set(['', 'The adventure begins...', 'Continuing your adventure...']);

const sceneOf = (session: GameSession): string | null => {
  const scene = session.currentSceneDescription?.trim() ?? '';
  return NO_SCENE.has(scene) ? null : scene;
};

/** A line of the story itself, not an engine line and not the "Previously on" text. */
const toldLine = and(
  inArray(dialogueHistory.speakerType, ['player', 'dm']),
  // The mark that the client saves with a recap (`use-message-queue.ts`).
  sql`${dialogueHistory.context}->>'previously_on' IS DISTINCT FROM 'true'`,
);

/** One creator at a time for a hero in a campaign: two tabs, or a repeated press. */
export const pairLock = (campaignId: string, characterId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${`session-start:${campaignId}:${characterId}`}, 0))`;

/** The session whose story this one continues; null when this one starts from the beginning. */
async function storyBefore(
  session: Pick<GameSession, 'id' | 'campaignId' | 'characterId' | 'sessionNumber'>,
  userId: string,
): Promise<GameSession | null> {
  if (!session.campaignId || !session.characterId || (session.sessionNumber ?? 1) <= 1) return null;
  const earlier = await db
    .select({
      session: gameSessions,
      campaignLength: campaigns.campaignLength,
      told: sql<boolean>`exists (${db
        .select({ one: sql`1` })
        .from(dialogueHistory)
        .where(and(eq(dialogueHistory.sessionId, gameSessions.id), toldLine))})`,
    })
    .from(gameSessions)
    .innerJoin(campaigns, eq(campaigns.id, gameSessions.campaignId))
    .where(
      and(
        eq(gameSessions.campaignId, session.campaignId),
        eq(gameSessions.characterId, session.characterId),
        ne(gameSessions.id, session.id),
        getOwnershipCondition(userId),
      ),
    )
    // The one played last: an old session can be resumed and ended again.
    .orderBy(sql`${gameSessions.endTime} DESC NULLS LAST`, desc(gameSessions.createdAt));
  // A session with no line was opened and never told. When it was a start from the beginning, the
  // stories before it are over.
  const last = earlier.find((row) => row.told || (row.session.sessionNumber ?? 1) <= 1);
  if (!last?.told) return null;
  const finished = isFinishedOneShotSession({
    status: last.session.status,
    campaignLength: last.campaignLength,
    summary: last.session.summary,
  });
  return finished ? null : last.session;
}

/**
 * Give a new session what is true at the end of the one before it: the current facts (the dead stay
 * dead), the clocks with the climax they started, and the scene. The places on the story map belong to
 * the hero in the campaign already. Only an empty session gets the copy, so a second call does nothing.
 */
export async function carryStoryForward(
  session: GameSession,
  userId: string,
): Promise<GameSession> {
  const old = await storyBefore(session, userId);
  if (!old || !session.campaignId || !session.characterId) return session;
  const { campaignId, characterId } = session;
  return db.transaction(async (tx) => {
    await tx.execute(pairLock(campaignId, characterId));
    const [begun] = await tx
      .select({ one: sql`1` })
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.id, session.id),
          sql`(exists (select 1 from ${narrativeFacts} where ${narrativeFacts.sessionId} = ${session.id})
            or exists (select 1 from ${sessionTrackers} where ${sessionTrackers.sessionId} = ${session.id})
            or exists (select 1 from ${dialogueHistory} where ${dialogueHistory.sessionId} = ${session.id}))`,
        ),
      );
    if (begun) return session;

    const facts = await tx
      .select()
      .from(narrativeFacts)
      .where(and(eq(narrativeFacts.sessionId, old.id), isNull(narrativeFacts.invalidatedAt)));
    if (facts.length) {
      await tx
        .insert(narrativeFacts)
        .values(facts.map(({ id: _id, ...fact }) => ({ ...fact, sessionId: session.id })));
    }
    const clocks = await tx
      .select()
      .from(sessionTrackers)
      .where(eq(sessionTrackers.sessionId, old.id));
    if (clocks.length) {
      await tx
        .insert(sessionTrackers)
        .values(clocks.map(({ id: _id, ...clock }) => ({ ...clock, sessionId: session.id })));
    }
    const phase = (old.sessionState as { tracker?: TrackerPhaseState } | null)?.tracker;
    const [carried] = await tx
      .update(gameSessions)
      .set({
        currentSceneDescription: sceneOf(old) ?? session.currentSceneDescription,
        ...(phase?.phase === 'climax'
          ? {
              sessionState: sql`coalesce(${gameSessions.sessionState}, '{}'::jsonb) || ${JSON.stringify(
                { tracker: { ...phase, lastMessageId: null } },
              )}::jsonb`,
            }
          : {}),
      })
      .where(eq(gameSessions.id, session.id))
      .returning();
    return carried ?? session;
  });
}

export interface StoryToContinue {
  /** The short text of the last scene. */
  scene: string | null;
  /** The "Previously on" text of the chronicle, when the last session has one. */
  recap: string | null;
  /** The last player and DM lines, oldest first; fewer when there is a recap. */
  lines: Array<{ speaker: 'player' | 'dm'; text: string }>;
}

/** What the opening request of a later session tells the DM; null for a start from the beginning. */
export async function storyToContinue(
  session: GameSession,
  userId: string,
): Promise<StoryToContinue | null> {
  const old = await storyBefore(session, userId);
  if (!old) return null;
  const [chronicle] = await db
    .select({ recap: sessionChronicles.previouslyOn })
    .from(sessionChronicles)
    .where(
      and(
        eq(sessionChronicles.sessionId, old.id),
        eq(sessionChronicles.userId, userId),
        eq(sessionChronicles.status, 'ready'),
      ),
    )
    .orderBy(desc(sessionChronicles.createdAt))
    .limit(1);
  const recap = chronicle?.recap?.trim() || null;
  const rows = await db
    .select({ speaker: dialogueHistory.speakerType, text: dialogueHistory.message })
    .from(dialogueHistory)
    .where(and(eq(dialogueHistory.sessionId, old.id), toldLine))
    .orderBy(...NEWEST_FIRST)
    .limit(recap ? LAST_LINES_WITH_RECAP : LAST_LINES);
  return {
    scene: sceneOf(old),
    recap,
    lines: rows
      .reverse()
      .map(({ speaker, text }) => ({ speaker: speaker === 'player' ? 'player' : 'dm', text })),
  };
}
