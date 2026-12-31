/**
 * Feedback route: POST /v1/feedback
 *
 * Backs the "Send feedback" modal (game header and /app/account). Open to signed-out callers,
 * so the user id is attached only when a valid bearer token is present. Rate limited per IP and
 * per user. Each submission is logged as ANALYTICS_FEEDBACK and stored in the `feedback` table.
 * No email is sent.
 *
 * A session id is kept only when the session is the caller's own (#2354). Any other one is dropped
 * and the message is still stored: a report is worth more than its label.
 */
import { and, eq, or } from 'drizzle-orm';
import { Elysia, t } from 'elysia';

import { db } from '../../../../db/client';
import {
  campaigns,
  characters,
  feedback,
  gameSessions,
  starterCampaigns,
} from '../../../../db/schema/index';
import { authenticateRequest } from '../../lib/auth.js';
import { logger } from '../../lib/logger.js';
import { planRateLimit } from '../../middleware/rate-limit.js';

export const FEEDBACK_MESSAGE_MAX = 4_000;

const FEEDBACK_RATE = {
  key: 'feedback',
  perIp: { windowMs: 3_600_000, maxByPlan: { free: 20, pro: 20, enterprise: 20 } },
  perUser: { windowMs: 3_600_000, maxByPlan: { free: 10, pro: 10, enterprise: 10 } },
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The caller's own session and the slug of its shipped adventure, or null when it is not his. */
async function ownSession(
  sessionId: string | undefined,
  userId: string | undefined,
): Promise<{ id: string; campaignSlug: string | null } | null> {
  if (!sessionId || !userId || !UUID_PATTERN.test(sessionId)) return null;
  try {
    const [session] = await db
      .select({ id: gameSessions.id, campaignSlug: starterCampaigns.slug })
      .from(gameSessions)
      .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
      .leftJoin(characters, eq(gameSessions.characterId, characters.id))
      .leftJoin(starterCampaigns, eq(gameSessions.starterCampaignId, starterCampaigns.id))
      .where(
        and(
          eq(gameSessions.id, sessionId),
          or(
            eq(campaigns.userId, userId),
            eq(characters.userId, userId),
            eq(characters.ownerId, userId),
          ),
        ),
      )
      .limit(1);
    return session ?? null;
  } catch (error) {
    logger.warn({ msg: 'FEEDBACK_SESSION_LOOKUP_FAILED', error });
    return null;
  }
}

export const feedbackRoutes = new Elysia({ prefix: '/v1/feedback' })
  // Attach `user` when a valid token is sent; planRateLimit reads it for the per-user bucket.
  .resolve({ as: 'scoped' }, async ({ request }) => {
    if (!request.headers.get('authorization')) return { user: null };
    const { user } = await authenticateRequest(request);
    return { user };
  })
  .use(planRateLimit(FEEDBACK_RATE))
  .post(
    '/',
    async ({ body, user, set }) => {
      const message = body.message.trim();
      if (!message) {
        set.status = 400;
        return { error: 'Message is required' };
      }

      const session = await ownSession(body.sessionId, user?.userId);
      const row = {
        message,
        page: body.page,
        build: body.build ?? null,
        campaignSlug: session?.campaignSlug ?? body.campaignSlug ?? null,
        sessionId: session?.id ?? null,
        userId: user?.userId ?? null,
      };

      logger.info({
        msg: 'ANALYTICS_FEEDBACK',
        page: row.page,
        build: row.build,
        campaignSlug: row.campaignSlug,
        sessionId: row.sessionId,
        userId: row.userId,
        message: row.message,
      });

      try {
        await db.insert(feedback).values(row);
      } catch (error) {
        logger.error({ msg: 'FEEDBACK_INSERT_FAILED', error });
        set.status = 503;
        return { error: 'Could not save feedback' };
      }

      set.status = 201;
      return { success: true };
    },
    {
      body: t.Object({
        message: t.String({ minLength: 1, maxLength: FEEDBACK_MESSAGE_MAX }),
        page: t.String({ minLength: 1, maxLength: 300 }),
        build: t.Optional(t.String({ maxLength: 100 })),
        campaignSlug: t.Optional(t.String({ maxLength: 200 })),
        sessionId: t.Optional(t.String({ maxLength: 200 })),
      }),
    },
  );
