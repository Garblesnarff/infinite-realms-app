/* eslint-disable max-lines */
/**
 * Chronicles Router
 *
 * tRPC procedures for Session Chronicle operations including:
 * - Fetching chronicles by session ID
 * - Generating chronicles (Pro/Free tier)
 * - Polling chronicle generation status
 * - "Previously On" summaries for session continuity
 * - Public share token access (no auth required)
 */

import { TRPCError } from '@trpc/server';
import { and, eq, isNotNull, isNull, or } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '../../../../db/client';
import {
  sessionChronicles,
  gameSessions,
  campaigns,
  characters,
  characterStats,
} from '../../../../db/schema/index';
import { planHasPaidFeatures } from '../../../../shared/plan-features.js';
import { logger } from '../../lib/logger.js';
import { resolveUserPlanStrict } from '../../lib/user-plan.js';
import { chronicleGenerator } from '../../services/chronicle-generator.js';
import {
  chosenChronicle,
  chroniclesOfEnd,
  sessionChronicleId,
} from '../../services/session/chronicle-rows.js';
import { getOwnedCampaignSessionNumbers } from '../../services/session/owned-campaign-session-numbers.js';
import { storyEnd, type StoryEndFacts } from '../../services/session/story-end.js';
import { claimAgain, writeFullChronicle } from '../../services/session-chronicle.js';
import { protectedProcedure, publicProcedure, router } from '../trpc.js';

import type { Context } from '../context.js';

/** What `storyEnd` reads. */
const END_FACTS = {
  characterId: gameSessions.characterId,
  status: gameSessions.status,
  summary: gameSessions.summary,
  campaignLength: campaigns.campaignLength,
  vitalState: characterStats.vitalState,
  diedAt: characterStats.diedAt,
};

// ─── Ownership helper ────────────────────────────────────────────────────────

/**
 * Verify that the requesting user owns the given session.
 * Ownership is determined by the campaign's userId or the character's userId.
 * Throws NOT_FOUND (masked) if the session doesn't exist or isn't owned by the user.
 */
export async function verifySessionOwnership(
  ctx: Context & { user: NonNullable<Context['user']> },
  sessionId: string,
): Promise<
  {
    campaignId: string | null;
    sessionNumber: number | null;
    campaignUserId: string | null;
    characterUserId: string | null;
    characterOwnerId: string | null;
  } & StoryEndFacts
> {
  const rows = await ctx.db
    .select({
      sessionId: gameSessions.id,
      campaignId: gameSessions.campaignId,
      sessionNumber: gameSessions.sessionNumber,
      campaignUserId: campaigns.userId,
      characterUserId: characters.userId,
      characterOwnerId: characters.ownerId,
      ...END_FACTS,
    })
    .from(gameSessions)
    .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
    .leftJoin(characters, eq(gameSessions.characterId, characters.id))
    .leftJoin(characterStats, eq(characterStats.characterId, gameSessions.characterId))
    .where(
      and(
        eq(gameSessions.id, sessionId),
        or(
          eq(campaigns.userId, ctx.user.userId),
          eq(characters.userId, ctx.user.userId),
          eq(characters.ownerId, ctx.user.userId),
        ),
      ),
    )
    .limit(1);

  const row = rows[0];

  if (!row) {
    throw new TRPCError({ code: 'NOT_FOUND' });
  }

  return row;
}

// ─── Router ──────────────────────────────────────────────────────────────────

export const chroniclesRouter = router({
  /**
   * getBySessionId
   * Fetch the chronicle for a specific session (owned by the calling user).
   */
  getBySessionId: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      // ⚡ Bolt: Combined session ownership verification and chronicle lookup into a single joined query.
      // This reduces database round-trips from 2 to 1 while maintaining existence masking for unauthorized access.
      // Explicitly select columns to avoid over-fetching and follow performance best practices.
      const rows = await ctx.db
        .select({
          id: sessionChronicles.id,
          sessionId: sessionChronicles.sessionId,
          userId: sessionChronicles.userId,
          status: sessionChronicles.status,
          chronicleText: sessionChronicles.chronicleText,
          chapterTitle: sessionChronicles.chapterTitle,
          previouslyOn: sessionChronicles.previouslyOn,
          illustrationUrl: sessionChronicles.illustrationUrl,
          shareToken: sessionChronicles.shareToken,
          shareEnabled: sessionChronicles.shareEnabled,
          sessionNumber: gameSessions.sessionNumber,
          campaignId: gameSessions.campaignId,
          generatedAt: sessionChronicles.generatedAt,
          errorMessage: sessionChronicles.errorMessage,
          createdAt: sessionChronicles.createdAt,
          updatedAt: sessionChronicles.updatedAt,
          endFacts: END_FACTS,
        })
        .from(gameSessions)
        .leftJoin(
          sessionChronicles,
          and(
            eq(sessionChronicles.sessionId, gameSessions.id),
            eq(sessionChronicles.userId, ctx.user.userId),
          ),
        )
        .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
        .leftJoin(characters, eq(gameSessions.characterId, characters.id))
        .leftJoin(characterStats, eq(characterStats.characterId, gameSessions.characterId))
        .where(
          and(
            eq(gameSessions.id, input.sessionId),
            or(
              eq(campaigns.userId, ctx.user.userId),
              eq(characters.userId, ctx.user.userId),
              eq(characters.ownerId, ctx.user.userId),
            ),
          ),
        );

      if (rows.length === 0) {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }

      // If the left join resulted in nulls for chronicle columns, then no chronicle exists for this user/session.
      // We check for the presence of the chronicle ID to determine existence.
      const { endFacts } = rows[0];
      const end = endFacts
        ? await storyEnd(ctx.db, { sessionId: input.sessionId, ...endFacts })
        : null;
      const ownId = sessionChronicleId(input.sessionId, ctx.user.userId, end);
      const ofEnd = chosenChronicle(chroniclesOfEnd(rows, end, ownId));
      // A chapter from before the end can still be read; the end screens then offer a new one.
      const older = end ? chosenChronicle(chroniclesOfEnd(rows, null, ownId)) : null;
      const row = ofEnd && (ofEnd.status !== 'failed' || !older) ? ofEnd : (older ?? ofEnd);
      if (!row) return null;
      const olderThanEnd: 'none' | 'failed' | null =
        row.id === ofEnd?.id || !end ? null : ofEnd ? 'failed' : 'none';

      // #1592: the eyebrow shows the same owner-scoped rank the sessions list shows.
      // The stored session_number is never shown.
      const numbers = row.campaignId
        ? await getOwnedCampaignSessionNumbers(ctx.db, row.campaignId, ctx.user.userId)
        : new Map<string, number>();
      const sessionNumber = numbers.get(input.sessionId) ?? null;

      const { campaignId: _campaignId, endFacts: _endFacts, ...chronicle } = row;
      return { ...chronicle, sessionNumber, olderThanEnd };
    }),

  /**
   * generate
   * Trigger chronicle generation for a session.
   * Returns immediately; generation happens in the background.
   */
  generate: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const { sessionId } = input;

      const session = await verifySessionOwnership(ctx, sessionId);

      // Check for an existing chronicle for THIS user
      const existing = await ctx.db
        .select({
          id: sessionChronicles.id,
          status: sessionChronicles.status,
          chapterTitle: sessionChronicles.chapterTitle,
          createdAt: sessionChronicles.createdAt,
          updatedAt: sessionChronicles.updatedAt,
        })
        .from(sessionChronicles)
        .where(
          and(
            eq(sessionChronicles.sessionId, sessionId),
            eq(sessionChronicles.userId, ctx.user.userId),
          ),
        );

      const end = await storyEnd(ctx.db, { ...session, sessionId });
      const ownId = sessionChronicleId(sessionId, ctx.user.userId, end);
      const existingRow = chosenChronicle(chroniclesOfEnd(existing, end, ownId));

      if (existingRow?.status === 'ready') {
        if (existingRow.chapterTitle != null) {
          return { chronicleId: existingRow.id, alreadyExists: true };
        }
        // Summary-only row from the free producer: a paid owner upgrades it
        // to a full Pro chronicle instead of keeping the summary.
        let upgradePlan: string;
        try {
          upgradePlan = await resolveUserPlanStrict(ctx.user.userId);
        } catch {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Plan lookup unavailable',
          });
        }
        if (!planHasPaidFeatures(upgradePlan)) {
          return { chronicleId: existingRow.id, alreadyExists: true };
        }
      }

      if (existingRow?.status === 'generating') {
        return { chronicleId: existingRow.id, generating: true };
      }

      // Upsert: insert new row or update a failed/pending one to 'generating'
      let chronicleId: string;

      if (existingRow) {
        // Update failed/pending row back to generating with atomic ownership check
        chronicleId = existingRow.id;
        if (!(await claimAgain(ctx.db, chronicleId, ctx.user.userId))) {
          return { chronicleId, generating: true };
        }
      } else {
        // The id is the claim: a second tab, or the ending itself, finds the row (#2373).
        const [inserted] = await ctx.db
          .insert(sessionChronicles)
          .values({
            id: ownId,
            sessionId,
            userId: ctx.user.userId,
            status: 'generating',
          })
          .onConflictDoNothing()
          .returning({ id: sessionChronicles.id });
        if (!inserted) {
          return { chronicleId: ownId, generating: true };
        }
        chronicleId = inserted.id;
      }

      // #1344: ctx.user.plan is lenient (trpc/context resolves via resolveUserPlan,
      // which fails open to 'free') — the shared context is deliberately NOT changed
      // (other callers depend on it). Re-resolve strictly for this gate: on a lookup
      // error the row goes to 'failed' (retryable via this same upsert) and the
      // caller gets an error instead of a silently downgraded free chronicle.
      // tRPC has no 503 code; INTERNAL_SERVER_ERROR is the equivalent.
      let userPlan: string;
      try {
        userPlan = await resolveUserPlanStrict(ctx.user.userId);
      } catch (planErr) {
        // Raw error goes to the server log only; the row stores a fixed reason,
        // never raw error text (a plan-lookup blip must not leak DB internals
        // into a user-visible row, and the reason must stay greppable).
        logger.error({
          msg: '[Chronicles] Plan lookup failed',
          error: planErr,
        });
        await ctx.db
          .update(sessionChronicles)
          .set({
            status: 'failed',
            errorMessage: 'plan_lookup_failed',
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(sessionChronicles.id, chronicleId),
              eq(sessionChronicles.userId, ctx.user.userId),
            ),
          );
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Plan lookup unavailable' });
      }
      // Capture values needed in the background IIFE before ctx may GC
      const capturedChronicleId = chronicleId;
      const capturedSessionId = sessionId;
      const capturedUserId = ctx.user.userId;

      // Fire-and-forget background generation
      (async () => {
        try {
          if (planHasPaidFeatures(userPlan)) {
            await writeFullChronicle({
              chronicleId: capturedChronicleId,
              sessionId: capturedSessionId,
              userId: capturedUserId,
              plan: userPlan,
            });
          } else {
            // Free tier: plain summary, no illustration, no shareToken
            const content = await chronicleGenerator.generateFreeChronicle(
              capturedSessionId,
              capturedUserId,
              userPlan || 'free',
            );

            await db
              .update(sessionChronicles)
              .set({
                status: 'ready',
                chronicleText: content.summaryText,
                previouslyOn: content.previouslyOn,
                generatedAt: new Date(),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(sessionChronicles.id, capturedChronicleId),
                  eq(sessionChronicles.userId, capturedUserId),
                ),
              );
          }
        } catch (err) {
          await db
            .update(sessionChronicles)
            .set({
              status: 'failed',
              errorMessage: err instanceof Error ? err.message : String(err),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(sessionChronicles.id, capturedChronicleId),
                eq(sessionChronicles.userId, capturedUserId),
              ),
            );
        }
      })();

      return { chronicleId, generating: true };
    }),

  /**
   * getStatus
   * Poll a specific chronicle by ID (must belong to the calling user).
   */
  getStatus: protectedProcedure
    .input(z.object({ chronicleId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const rows = await ctx.db
        .select()
        .from(sessionChronicles)
        .where(
          and(
            eq(sessionChronicles.id, input.chronicleId),
            eq(sessionChronicles.userId, ctx.user.userId),
          ),
        )
        .limit(1);

      if (!rows[0]) {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }

      return rows[0];
    }),

  /**
   * getPreviouslyOn
   * Fetch the "Previously On" text from the chronicle of the session prior to
   * the given new session within the same campaign.
   */
  getPreviouslyOn: protectedProcedure
    .input(
      z.object({
        newSessionId: z.string().uuid(),
        campaignId: z.string().uuid(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const { newSessionId, campaignId } = input;

      // 🛡️ Sentinel: Verify ownership of the session while fetching its data.
      // This incorporates dual-ownership (userId/ownerId) checks and masks existence.
      const session = await verifySessionOwnership(ctx, newSessionId);

      // Verify that the session belongs to the provided campaignId
      if (session.campaignId !== campaignId) {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }

      if (!session.sessionNumber || session.sessionNumber <= 1) {
        return null;
      }

      const previousSessionNumber = session.sessionNumber - 1;

      // ⚡ Bolt: Combined session ownership verification and chronicle lookup into a single joined query.
      // This eliminates the 1+1 query pattern and ensures atomic security checks for session continuity.
      const chronicleRows = await ctx.db
        .select({ previouslyOn: sessionChronicles.previouslyOn })
        .from(sessionChronicles)
        .innerJoin(gameSessions, eq(sessionChronicles.sessionId, gameSessions.id))
        .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
        .leftJoin(characters, eq(gameSessions.characterId, characters.id))
        .where(
          and(
            eq(gameSessions.campaignId, campaignId),
            // session_number counts per character, so "the session before this one" is the
            // previous session of the same character, not of any character in the campaign.
            session.characterId
              ? eq(gameSessions.characterId, session.characterId)
              : isNull(gameSessions.characterId),
            eq(gameSessions.sessionNumber, previousSessionNumber),
            eq(sessionChronicles.status, 'ready'),
            eq(sessionChronicles.userId, ctx.user.userId),
            or(
              eq(campaigns.userId, ctx.user.userId),
              eq(characters.userId, ctx.user.userId),
              eq(characters.ownerId, ctx.user.userId),
            ),
          ),
        )
        .limit(1);

      const chronicle = chronicleRows[0];
      if (!chronicle) {
        return null;
      }

      return { previouslyOn: chronicle.previouslyOn };
    }),

  /**
   * getByShareToken
   * Public access — no auth required.
   * Returns safe public data for a shared chronicle.
   */
  getByShareToken: publicProcedure
    .input(z.object({ token: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      // ⚡ Bolt: Combined chronicle, session, and campaign queries into a single joined query
      // to eliminate the 1+1 query pattern and reduce database round-trips for public views.
      const rows = await ctx.db
        .select({
          chapterTitle: sessionChronicles.chapterTitle,
          chronicleText: sessionChronicles.chronicleText,
          illustrationUrl: sessionChronicles.illustrationUrl,
          generatedAt: sessionChronicles.generatedAt,
          sessionNumber: gameSessions.sessionNumber,
          campaignName: campaigns.name,
        })
        .from(sessionChronicles)
        .leftJoin(gameSessions, eq(sessionChronicles.sessionId, gameSessions.id))
        .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
        .where(
          and(
            eq(sessionChronicles.shareToken, input.token),
            eq(sessionChronicles.shareEnabled, true),
            eq(sessionChronicles.status, 'ready'),
            isNotNull(sessionChronicles.chapterTitle),
          ),
        )
        .limit(1);

      const chronicle = rows[0];

      if (!chronicle || !chronicle.chapterTitle) {
        throw new TRPCError({ code: 'NOT_FOUND' });
      }

      return {
        chapterTitle: chronicle.chapterTitle,
        chronicleText: chronicle.chronicleText,
        illustrationUrl: chronicle.illustrationUrl,
        generatedAt: chronicle.generatedAt,
        sessionNumber: chronicle.sessionNumber ?? null,
        campaignName: chronicle.campaignName ?? null,
      };
    }),
});

export type ChroniclesRouter = typeof chroniclesRouter;
