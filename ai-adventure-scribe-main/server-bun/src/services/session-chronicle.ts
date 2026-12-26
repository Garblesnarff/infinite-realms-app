/**
 * #2373: each end of a session has one chronicle for its owner, and a finished story gets it by itself.
 *
 * "End session" (POST /v1/sessions/:id/complete) made one; the real ending and a death did not.
 * The rules are the ones of that button: a paid plan only, the same generator, one `llm_system`
 * unit, no refund, one picture. The row's id comes from the session, the user and the end, so its
 * primary key is the claim: two tabs, or a tab and the ending, write one chronicle.
 */

import { and, eq, lt, ne, or } from 'drizzle-orm';

import { chronicleGenerator, persistChronicleFailure } from './chronicle-generator.js';
import { engineLineUuid } from './engine-chat-line.js';
import { CHRONICLE_WRITING_MS, chroniclesOfEnd } from './session/chronicle-rows.js';
import { storyEnd, type StoryEnd } from './session/story-end.js';
import { db } from '../../../db/client';
import {
  campaigns,
  characterStats,
  gameSessions,
  sessionChronicles,
} from '../../../db/schema/index';
import { deferUntilCommit } from '../../../db/transaction-context';
import { planHasPaidFeatures } from '../../../shared/plan-features.js';
import { logger } from '../lib/logger.js';
import { resolveUserPlanStrict } from '../lib/user-plan.js';

/** One id for each end of a session: the ending, the death, or none yet (the player asked for it). */
export const sessionChronicleId = (
  sessionId: string,
  userId: string,
  end: StoryEnd | null,
): string => engineLineUuid(`chronicle:${sessionId}:${userId}${end ? `:${end.kind}` : ''}`);

/** Takes a row that nobody is writing back to 'generating'. False: another request has it. */
export async function claimAgain(
  database: Pick<typeof db, 'update'>,
  chronicleId: string,
  userId: string,
): Promise<boolean> {
  const claimed = await database
    .update(sessionChronicles)
    .set({ status: 'generating', errorMessage: null, updatedAt: new Date() })
    .where(
      and(
        eq(sessionChronicles.id, chronicleId),
        eq(sessionChronicles.userId, userId),
        or(
          ne(sessionChronicles.status, 'generating'),
          lt(sessionChronicles.updatedAt, new Date(Date.now() - CHRONICLE_WRITING_MS)),
        ),
      ),
    )
    .returning({ id: sessionChronicles.id });
  return claimed.length > 0;
}

/** The full chronicle with its picture, into a row that the caller has claimed. Throws on failure. */
export async function writeFullChronicle(input: {
  chronicleId: string;
  sessionId: string;
  userId: string;
  plan: string;
}): Promise<void> {
  const { chronicleId, sessionId, userId, plan } = input;
  const content = await chronicleGenerator.generateProChronicle(sessionId, userId, plan, true);
  const illustrationUrl = await chronicleGenerator.generateIllustration(content.illustrationPrompt);
  await db
    .update(sessionChronicles)
    .set({
      status: 'ready',
      chronicleText: content.chronicleText,
      chapterTitle: content.chapterTitle,
      previouslyOn: content.previouslyOn,
      illustrationUrl,
      shareToken: chronicleGenerator.generateShareToken(),
      generatedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(sessionChronicles.id, chronicleId), eq(sessionChronicles.userId, userId)));
}

/** Writes the chronicle of a finished story, once. A failed one waits for the player's "Try again". */
export async function writeFinishedStoryChronicle(input: {
  sessionId: string;
  userId: string;
}): Promise<void> {
  const { sessionId, userId } = input;
  try {
    let plan: string | null = null;
    let planError: unknown;
    try {
      plan = await resolveUserPlanStrict(userId);
    } catch (error) {
      planError = error;
    }
    if (plan !== null && !planHasPaidFeatures(plan)) return;

    const [facts] = await db
      .select({
        sessionId: gameSessions.id,
        characterId: gameSessions.characterId,
        status: gameSessions.status,
        summary: gameSessions.summary,
        campaignLength: campaigns.campaignLength,
        vitalState: characterStats.vitalState,
        diedAt: characterStats.diedAt,
      })
      .from(gameSessions)
      .leftJoin(campaigns, eq(campaigns.id, gameSessions.campaignId))
      .leftJoin(characterStats, eq(characterStats.characterId, gameSessions.characterId))
      .where(eq(gameSessions.id, sessionId))
      .limit(1);
    const end = facts ? await storyEnd(db, facts) : null;
    if (!end) return;
    const rows = await db
      .select()
      .from(sessionChronicles)
      .where(and(eq(sessionChronicles.sessionId, sessionId), eq(sessionChronicles.userId, userId)));
    if (chroniclesOfEnd(rows, end).length > 0) return;
    const chronicleId = sessionChronicleId(sessionId, userId, end);
    const claimed = await db
      .insert(sessionChronicles)
      .values({ id: chronicleId, sessionId, userId, status: 'generating' })
      .onConflictDoNothing()
      .returning({ id: sessionChronicles.id });
    if (claimed.length === 0) return;
    // #1344: the same mark "End session" leaves when the plan cannot be read.
    if (plan === null) {
      await persistChronicleFailure(db, chronicleId, planError, 'plan_lookup_failed');
      return;
    }
    try {
      await writeFullChronicle({ chronicleId, sessionId, userId, plan });
      logger.info({ msg: 'FINISHED_STORY_CHRONICLE', sessionId });
    } catch (error) {
      await persistChronicleFailure(db, chronicleId, error);
      throw error;
    }
  } catch (error) {
    logger.error({ msg: 'FINISHED_STORY_CHRONICLE_FAILED', sessionId, error });
  }
}

/** Starts it after the turn's transaction, so it reads the last page. The turn never waits for it. */
export function startFinishedStoryChronicle(input: { sessionId: string; userId: string }): void {
  const start = (): void => {
    void writeFinishedStoryChronicle(input);
  };
  if (!deferUntilCommit(start)) start();
}
