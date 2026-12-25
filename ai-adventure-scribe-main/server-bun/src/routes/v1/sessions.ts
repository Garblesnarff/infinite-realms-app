/* eslint-disable import/order, max-lines */
/**
 * Session Routes for Elysia
 *
 * Provides game session endpoints:
 * - POST /v1/sessions - Create game session
 * - GET /v1/sessions/:id - Get session
 * - GET /v1/sessions/:id/context - Get joined gameplay context
 * - POST /v1/sessions/:id/complete - Complete session
 *
 * Refactored to use SessionService with proper ownership verification
 * and existence masking.
 */

import { Elysia, t } from 'elysia';
import { and, eq } from 'drizzle-orm';

import { HERO_FALLEN } from '../../../../shared/hero-fallen.js';
import { planHasPaidFeatures } from '../../../../shared/plan-features.js';
import { logger } from '../../lib/logger.js';
import { resolveUserPlanStrict } from '../../lib/user-plan.js';
import { otherAdventureRefusal } from '../../lib/legend-gate.js';
import { NotFoundError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { planRateLimit } from '../../middleware/rate-limit.js';
import { loadStoredStoryTrackers } from '../../services/dm/story-tracker.js';
import { SessionService, type ResumeRefusal } from '../../services/session-service.js';
import { getOwnershipCondition } from '../../services/session/session-authorization.js';
import { activeSessionOfPair, heroIsDead } from '../../services/session/session-start.js';
import { db } from '../../../../db/client';
import { combatEncounters, gameSessions, sessionChronicles } from '../../../../db/schema/index';
import { chronicleGenerator, persistChronicleFailure } from '../../services/chronicle-generator.js';
import { getSessionContextRouteResult } from './session-context-handler.js';
import { getSessionListRouteResult } from './session-list-handler.js';
import { lethalActRoutes } from './lethal-act.js';
import { deathSaveRoutes } from './death-save.js';

import type { GameSession } from '../../../../db/schema/index';

/**
 * #1885: a fight open in an ended session ends here, when the player starts a NEW session for the
 * same hero in the same campaign. End session itself leaves the fight active so Resume restores it.
 * `concludeEncounter` with reason 'abandoned' claims the ending once, tears down the tactical map
 * and tells the DM the party broke off. One engine line in the old session's log says so. It writes
 * no XP and no chronicle. Owner-filtered through the session's campaign or character. Never fails
 * the create: each failure is logged and the session is still created.
 */
async function abandonOpenEncountersForNewSession(
  campaignId: string,
  characterId: string,
  userId: string,
): Promise<void> {
  try {
    // Loaded here, not at the top of the file, as story-xp.js is: the route-contract tests mock the
    // logger without `combatLogger`, and combat-ending.js needs it at import time.
    const { concludeEncounter } = await import('../../services/combat/combat-ending.js');
    const { CombatEncounterService } =
      await import('../../services/combat/combat-encounter-service.js');
    const { writeEngineLineRow } = await import('../../services/combat/npc-engine-row.js');
    const openEncounters = await db
      .select({ id: combatEncounters.id, sessionId: combatEncounters.sessionId })
      .from(combatEncounters)
      .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
      .where(
        and(
          eq(gameSessions.campaignId, campaignId),
          eq(gameSessions.characterId, characterId),
          eq(combatEncounters.status, 'active'),
          getOwnershipCondition(userId),
        ),
      );
    for (const encounter of openEncounters) {
      try {
        // The state read is only for the engine line; a failed read must not leave the fight open.
        const state = await CombatEncounterService.getCombatState(encounter.id, userId).catch(
          () => null,
        );
        await concludeEncounter(encounter.id, encounter.sessionId, userId, 'abandoned');
        if (state) {
          await writeEngineLineRow(
            state,
            'session-abandoned',
            'The fight was abandoned: a new session was started while it was still open.',
            userId,
          );
        }
      } catch (error) {
        logger.warn({
          msg: 'SESSION_NEW_ENCOUNTER_ABANDON_FAILED',
          sessionId: encounter.sessionId,
          encounterId: encounter.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } catch (error) {
    logger.warn({
      msg: 'SESSION_NEW_ENCOUNTER_LOOKUP_FAILED',
      campaignId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * #2336: the next session starts with what is true at the end of the last one. The session is made
 * already, so a failure here does not refuse it; it is reported, because the story then forgets.
 * Two later calls try again while the session is still empty: a second start of it, and the read for
 * its opening, which comes before the DM is asked for anything.
 */
async function continueStory(session: GameSession, userId: string): Promise<GameSession> {
  if ((session.sessionNumber ?? 1) <= 1 || session.status !== 'active') return session;
  try {
    const { carryStoryForward } = await import('../../services/session/next-session.js');
    return await carryStoryForward(session, userId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error({ msg: 'SESSION_STORY_CARRY_FAILED', sessionId: session.id, error: reason });
    const { alert } = await import('../../lib/alerting.js');
    alert('session_story_carry_failed', { sessionId: session.id, error: reason });
    return session;
  }
}

/**
 * Helper to map camelCase Session to snake_case for API compatibility
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mapSessionToApi = (session: GameSession): any => ({
  id: session.id,
  campaign_id: session.campaignId,
  character_id: session.characterId,
  session_number: session.sessionNumber,
  start_time: session.startTime,
  end_time: session.endTime,
  status: session.status,
  current_scene_description: session.currentSceneDescription,
  summary: session.summary,
  session_notes: session.sessionNotes,
  turn_count: session.turnCount,
  session_state: session.sessionState,
  starter_campaign_id: session.starterCampaignId,
  campaign_version: session.campaignVersion,
  ruleset: session.ruleset,
  created_at: session.createdAt,
  updated_at: session.updatedAt,
});

/**
 * Validation schema for creating a session
 */
const createSessionSchema = t.Object({
  campaign_id: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 255 }))),
  character_id: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 255 }))),
  session_number: t.Optional(t.Number({ minimum: 1, maximum: 100_000 })),
  status: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
  summary: t.Optional(t.Nullable(t.String({ maxLength: 100_000 }))),
  current_scene_description: t.Optional(t.Nullable(t.String({ maxLength: 100_000 }))),
  session_notes: t.Optional(t.Nullable(t.String({ maxLength: 100_000 }))),
  turn_count: t.Optional(t.Number({ minimum: 0, maximum: 10_000_000 })),
  starter_campaign_id: t.Optional(t.Nullable(t.String({ minLength: 1, maxLength: 255 }))),
  campaign_version: t.Optional(t.Nullable(t.Number({ minimum: 0, maximum: 1_000_000 }))),
});

const updateSessionSchema = t.Partial(
  t.Object({
    status: t.String({ minLength: 1, maxLength: 100 }),
    summary: t.Nullable(t.String({ maxLength: 100_000 })),
    current_scene_description: t.Nullable(t.String({ maxLength: 100_000 })),
    session_notes: t.Nullable(t.String({ maxLength: 100_000 })),
    turn_count: t.Number({ minimum: 0, maximum: 10_000_000 }),
    session_state: t.Any(),
    starter_campaign_id: t.Nullable(t.String({ minLength: 1, maxLength: 255 })),
    campaign_version: t.Nullable(t.Number({ minimum: 0, maximum: 1_000_000 })),
    end_time: t.Nullable(t.String({ minLength: 1, maxLength: 100 })),
  }),
);

const sessionIdParams = t.Object({
  id: t.String({ minLength: 1, maxLength: 255 }),
});

const listSessionsQuery = t.Object({
  campaign_id: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  character_id: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  status: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
  starter_only: t.Optional(t.String({ minLength: 1, maxLength: 10 })),
  limit: t.Optional(t.String({ minLength: 1, maxLength: 6 })),
  offset: t.Optional(t.String({ minLength: 1, maxLength: 10 })),
});

const completeSessionSchema = t.Object({
  summary: t.Optional(t.String({ maxLength: 100_000 })),
});

const resumableSessionsQuery = t.Object({
  campaign_id: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  character_id: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
});

/** #1669: the words the client shows for each refusal of Resume session (409). */
const RESUME_REFUSAL_MESSAGES: Record<ResumeRefusal, string> = {
  not_completed: 'Only an ended session can be resumed.',
  not_resumable: 'This session is missing its campaign or character and cannot be resumed.',
  fallen: 'This hero has fallen. Start a new session instead.',
  one_shot: 'This adventure is a one-shot and has no more sessions to resume.',
  already_active: 'This hero already has an active session in this adventure.',
};

export const sessionsRoutes = new Elysia({ prefix: '/v1/sessions' })
  .use(requireAuth)
  .resolve({ as: 'scoped' }, async ({ user, params }) => {
    let session = null;
    if (user && params?.id) {
      try {
        session = await SessionService.getSessionById(
          params.id,
          (user as { userId: string }).userId,
        );
      } catch (_error) {
        // Return null so onBeforeHandle can respond with 404
      }
    }
    return { session };
  })
  .onBeforeHandle(async ({ params, session, set }) => {
    if (params?.id && !session) {
      set.status = 404;
      return { error: 'Not found' };
    }
  })
  // #468 item 2: confirmed lethal free-text acts. Lives here so it inherits
  // session auth; app.ts is unchanged.
  .use(lethalActRoutes)
  // #1811: death saving throws outside a fight.
  .use(deathSaveRoutes)

  /**
   * POST /v1/sessions
   * Create a new game session
   */
  .use(planRateLimit('default'))
  .post(
    '/',
    async ({ body, set, user }) => {
      const { campaign_id, character_id, session_number, status } = body;
      const userId = (user as { userId: string }).userId;

      try {
        if (campaign_id && character_id) {
          // #2326: a running story is opened, never replaced: the create below would end it.
          if (!status || status === 'active') {
            const active = await activeSessionOfPair(campaign_id, character_id, userId);
            if (active) return mapSessionToApi(await continueStory(active, userId));
          }
          // #2314: before the create, which writes.
          const refusal = await otherAdventureRefusal(userId, campaign_id, () =>
            SessionService.heroAdventures(character_id, userId),
          );
          if (refusal) {
            set.status = refusal.status;
            return refusal.body;
          }
          if (await heroIsDead(character_id, userId)) {
            set.status = 409;
            return HERO_FALLEN;
          }
        }
        let session = await SessionService.createSession(
          {
            campaignId: campaign_id,
            characterId: character_id,
            sessionNumber: session_number,
            status: status || undefined,
            summary: body.summary,
            currentSceneDescription: body.current_scene_description,
            sessionNotes: body.session_notes,
            turnCount: body.turn_count,
            starterCampaignId: body.starter_campaign_id,
            campaignVersion: body.campaign_version,
          },
          userId,
          { openRunning: true },
        );
        // #1885: "Start new session" is where an open fight of this hero ends as abandoned. It runs
        // after createSession, which checks that the caller owns the campaign and the hero, so a
        // failed create leaves the fight open for Resume.
        if (campaign_id && character_id && session.status === 'active') {
          await abandonOpenEncountersForNewSession(campaign_id, character_id, userId);
          // #2336: after the open fight ended, because its dead go into the facts then.
          session = await continueStory(session, userId);
        }

        set.status = 201;
        return mapSessionToApi(session);
      } catch (error) {
        if (error instanceof NotFoundError) {
          set.status = 404;
          return { error: error.message };
        }
        logger.error({ msg: 'SESSION_CREATE error', error });
        set.status = 500;
        return { error: 'Failed to create session' };
      }
    },
    {
      body: createSessionSchema,
    },
  )

  .get(
    '/',
    async ({ query, user }) =>
      getSessionListRouteResult(
        query,
        (user as { userId: string }).userId,
        SessionService.listSessions,
      ),
    { query: listSessionsQuery },
  )

  /**
   * GET /v1/sessions/resumable
   * #1669: the completed sessions this user can resume, optionally for one campaign.
   */
  .get(
    '/resumable',
    async ({ query, user }) => {
      const rows = await SessionService.listResumableSessions(
        (user as { userId: string }).userId,
        query.campaign_id,
        query.character_id,
      );
      return rows.map(mapSessionToApi);
    },
    { query: resumableSessionsQuery },
  )

  /**
   * GET /v1/sessions/:id
   * Get a session by ID (with ownership verification)
   */
  .get(
    '/:id',
    async ({ session }) => {
      return mapSessionToApi(session as GameSession);
    },
    { params: sessionIdParams },
  )

  /**
   * GET /v1/sessions/:id/context
   * Get session, campaign, character, and stats with ownership verification.
   */
  .get(
    '/:id/context',
    async ({ params, set, user }) => {
      try {
        const result = await getSessionContextRouteResult(
          params.id,
          (user as { userId: string }).userId,
          SessionService.getSessionContext,
        );
        set.status = result.status;
        return result.body;
      } catch (error) {
        logger.error({ msg: 'SESSION_CONTEXT_GET error', sessionId: params.id, error });
        set.status = 500;
        return { error: 'Failed to fetch session context' };
      }
    },
    { params: sessionIdParams },
  )

  /**
   * GET /v1/sessions/:id/trackers
   * #1095: the session's campaign trackers from latest server state —
   * the GET fallback for turns the DM reply envelope did not carry
   * story_trackers (the tracker step runs only on some turns), for the
   * greeting, and for the tracker sheet. Reuses the #1062 envelope
   * read, so the fallback and the envelope can never disagree. The
   * ownership guard above 404s unknown or foreign sessions; a failed
   * read yields an empty list, never invented state.
   */
  .get(
    '/:id/trackers',
    async ({ params, user }) => {
      const trackers = await loadStoredStoryTrackers({
        sessionId: params.id,
        userId: (user as { userId: string }).userId,
      });
      return { trackers: trackers ?? [] };
    },
    { params: sessionIdParams },
  )

  /**
   * GET /v1/sessions/:id/story-before
   * #2336: what the opening of a later session continues: the last scene, and the recap or else the
   * last lines of the session before it. Null when this session starts from the beginning.
   */
  .get(
    '/:id/story-before',
    async ({ session, user }) => {
      const { storyToContinue } = await import('../../services/session/next-session.js');
      const userId = (user as { userId: string }).userId;
      const current = await continueStory(session as GameSession, userId);
      return { story: await storyToContinue(current, userId) };
    },
    { params: sessionIdParams },
  )

  .patch(
    '/:id',
    async ({ params, body, set, user }) => {
      try {
        const updated = await SessionService.updateSession(
          params.id,
          (user as { userId: string }).userId,
          {
            status: body.status,
            summary: body.summary,
            currentSceneDescription: body.current_scene_description,
            sessionNotes: body.session_notes,
            turnCount: body.turn_count,
            sessionState: body.session_state,
            // #2326: the link is the server's. An old copy in a tab must not erase or change it.
            campaignVersion: body.campaign_version,
            endTime:
              typeof body.end_time === 'string'
                ? new Date(body.end_time)
                : body.end_time === null
                  ? null
                  : undefined,
          },
        );
        return mapSessionToApi(updated);
      } catch (error) {
        if (error instanceof NotFoundError) {
          set.status = 404;
          return { error: 'Not found' };
        }
        throw error;
      }
    },
    { params: sessionIdParams, body: updateSessionSchema },
  )

  /**
   * POST /v1/sessions/:id/resume
   * #1669: Resume session. The ended session becomes active again with its messages and trackers.
   * The ownership guard above 404s sessions the user does not own; refusals answer 409.
   */
  .post(
    '/:id/resume',
    async ({ params, set, user }) => {
      try {
        const result = await SessionService.resumeSession(
          params.id,
          (user as { userId: string }).userId,
        );
        if (!result.ok) {
          set.status = 409;
          return { error: RESUME_REFUSAL_MESSAGES[result.reason], reason: result.reason };
        }
        return mapSessionToApi(result.session);
      } catch (error) {
        if (error instanceof NotFoundError) {
          set.status = 404;
          return { error: 'Not found' };
        }
        logger.error({ msg: 'SESSION_RESUME error', sessionId: params.id, error });
        set.status = 500;
        return { error: 'Failed to resume session' };
      }
    },
    { params: sessionIdParams },
  )

  /**
   * POST /v1/sessions/:id/complete
   * Mark a session as complete
   */
  .post(
    '/:id/complete',
    async ({ params, body, set, user }) => {
      const { id } = params;
      const { summary } = body;

      try {
        // #1139: a deferred ending award pays on manual end too. The
        // campaign_ending path already paid and cleared it, so this is a
        // no-op there — but a session ended by the End Session button never
        // reaches `applyStoryEnding`, and without this the deferred award
        // would strand on the completed session, an XP loss this deferral
        // introduced. The whole block is guarded: the payment is a side
        // path, and a failure in it (including the latest-message lookup)
        // must never fail the manual end itself — the route-contract tests
        // exercise this handler without a real database.
        try {
          const { payPendingEndingXp } = await import('../../services/dm/story-xp.js');
          const { playerMessage } = await import('../../services/dm/story-spell-slots.js');
          const lastPlayerMessage = await playerMessage(id);
          if (lastPlayerMessage?.createdAt) {
            await payPendingEndingXp({
              sessionId: id,
              userId: (user as { userId: string }).userId,
              since: lastPlayerMessage.createdAt,
            });
          }
        } catch (pendingError) {
          logger.warn({
            msg: '[Sessions] Deferred ending XP payment skipped on manual end',
            sessionId: id,
            error: pendingError instanceof Error ? pendingError.message : String(pendingError),
          });
        }
        const session = await SessionService.completeSession(
          id,
          (user as { userId: string }).userId,
          summary,
        );
        // #1885: an open fight stays active here, so Resume session restores it. It ends as
        // 'abandoned' when a new session is started (POST /v1/sessions).

        // Auto-generate chronicle for Pro/Enterprise users (fire-and-forget, never blocks response)
        // #1344: the plan on the request is lenient (authenticateRequest fails open to
        // 'free'), so re-resolve strictly: a DB blip must never silently skip a Pro
        // chronicle. A lookup error cannot 503 this response (the session IS completed
        // by now), so the failure is recorded as a failed chronicle row — retryable
        // via the chronicle endpoint — and logged loudly instead.
        const sessionUserId = (user as { userId: string }).userId;
        let userPlan: string | undefined;
        try {
          userPlan = await resolveUserPlanStrict(sessionUserId);
        } catch (planErr) {
          logger.error({
            msg: '[Sessions] Chronicle plan lookup failed',
            sessionId: id,
            error: planErr,
          });
          try {
            const [failedRow] = await db.transaction(async (tx) => {
              const [row] = await tx
                .insert(sessionChronicles)
                .values({
                  sessionId: id,
                  userId: sessionUserId,
                  status: 'generating',
                })
                .returning({ id: sessionChronicles.id });
              if (!row) throw new Error('Failed to create chronicle row');
              return [row];
            });
            if (failedRow)
              await persistChronicleFailure(db, failedRow.id, planErr, 'plan_lookup_failed');
          } catch (rowErr) {
            logger.error({
              msg: '[Sessions] Chronicle failure row insert failed',
              sessionId: id,
              error: rowErr,
            });
          }
        }
        if (userPlan && planHasPaidFeatures(userPlan)) {
          const sessionIdForChronicle = id;
          (async () => {
            let chronicleId: string | undefined;
            try {
              chronicleId = await db.transaction(async (tx) => {
                const [row] = await tx
                  .insert(sessionChronicles)
                  .values({
                    sessionId: sessionIdForChronicle,
                    userId: sessionUserId,
                    status: 'generating',
                  })
                  .returning({ id: sessionChronicles.id });
                if (!row) throw new Error('Failed to create chronicle row');
                return row.id;
              });

              const content = await chronicleGenerator.generateProChronicle(
                sessionIdForChronicle,
                sessionUserId,
                userPlan || 'free',
              );
              const illustrationUrl = await chronicleGenerator.generateIllustration(
                content.illustrationPrompt,
              );
              if (!chronicleId) throw new Error('Chronicle row was not created');
              const completedChronicleId = chronicleId;

              await db.transaction(async (tx) => {
                await tx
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
                  .where(eq(sessionChronicles.id, completedChronicleId));
              });

              logger.info({
                msg: '[Sessions] Chronicle generated',
                sessionId: sessionIdForChronicle,
              });
            } catch (err) {
              if (chronicleId) {
                try {
                  await persistChronicleFailure(db, chronicleId, err);
                } catch (statusError) {
                  logger.error({
                    msg: '[Sessions] Chronicle failure status update failed',
                    sessionId: sessionIdForChronicle,
                    chronicleId,
                    error: statusError,
                  });
                }
              }
              logger.error({
                msg: '[Sessions] Auto chronicle failed',
                sessionId: sessionIdForChronicle,
                error: err,
              });
            }
          })();
        }

        return mapSessionToApi(session);
      } catch (error) {
        if (error instanceof NotFoundError) {
          set.status = 404;
          return { error: 'Not found' };
        }
        logger.error({ msg: 'SESSION_COMPLETE error', error });
        set.status = 500;
        return { error: 'Failed to complete session' };
      }
    },
    { params: sessionIdParams, body: completeSessionSchema },
  );
