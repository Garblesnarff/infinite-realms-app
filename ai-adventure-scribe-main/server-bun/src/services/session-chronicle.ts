/**
 * #2373: one session has one chronicle for its owner, and a finished story gets it by itself.
 *
 * "End session" (POST /v1/sessions/:id/complete) made one; the real ending and a death did not.
 * The rules are the ones of that button: a paid plan only, the same generator, one `llm_system`
 * unit, no refund, one picture. The row's id comes from the session and the user, so its primary
 * key is the claim: two tabs, or a tab and the ending, write one chronicle.
 */

import { and, eq, lt, ne, or } from 'drizzle-orm';

import { chronicleGenerator, persistChronicleFailure } from './chronicle-generator.js';
import { engineLineUuid } from './engine-chat-line.js';
import { db } from '../../../db/client';
import { sessionChronicles } from '../../../db/schema/index';
import { deferUntilCommit } from '../../../db/transaction-context';
import { planHasPaidFeatures } from '../../../shared/plan-features.js';
import { logger } from '../lib/logger.js';
import { resolveUserPlanStrict } from '../lib/user-plan.js';

/** The text and the picture take a minute or two. After this the server that wrote it is gone. */
const WRITING_MS = 10 * 60_000;

export const sessionChronicleId = (sessionId: string, userId: string): string =>
  engineLineUuid(`chronicle:${sessionId}:${userId}`);

type ChronicleRow = {
  id: string | null;
  status: string | null;
  chapterTitle: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

/** A chronicle that was being written when the server stopped reads as failed: "Try again" works. */
const withReadStatus = <Row extends ChronicleRow>(row: Row): Row =>
  row.status === 'generating' && (row.updatedAt?.getTime() ?? 0) < Date.now() - WRITING_MS
    ? { ...row, status: 'failed' }
    : row;

/**
 * The one chronicle to show when a session has more than one row (a session that was ended twice):
 * the one in work, then the full one, then the short one; the newest of a kind. A row without an
 * id is the empty side of a left join.
 */
export function chosenChronicle<Row extends ChronicleRow>(rows: Row[]): Row | null {
  const rank = (row: Row): number =>
    row.status === 'generating' ? 0 : row.status === 'ready' ? (row.chapterTitle ? 1 : 2) : 3;
  const made = (row: Row): number => row.createdAt?.getTime() ?? 0;
  const [first] = rows
    .filter((row) => row.id)
    .map(withReadStatus)
    .sort((a, b) => rank(a) - rank(b) || made(b) - made(a));
  return first ?? null;
}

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
          lt(sessionChronicles.updatedAt, new Date(Date.now() - WRITING_MS)),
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
  const chronicleId = sessionChronicleId(sessionId, userId);
  try {
    let plan: string | null = null;
    let planError: unknown;
    try {
      plan = await resolveUserPlanStrict(userId);
    } catch (error) {
      planError = error;
    }
    if (plan !== null && !planHasPaidFeatures(plan)) return;

    const existing = await db
      .select({ id: sessionChronicles.id })
      .from(sessionChronicles)
      .where(and(eq(sessionChronicles.sessionId, sessionId), eq(sessionChronicles.userId, userId)))
      .limit(1);
    if (existing.length > 0) return;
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
