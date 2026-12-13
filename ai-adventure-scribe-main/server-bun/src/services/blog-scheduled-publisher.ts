/**
 * BLOG_SCHEDULED_PUBLISH - publishes blog posts whose scheduled time has come (#1997).
 *
 * `POST /v1/blog/posts` stores `status = 'scheduled'` with `scheduled_for`, and the public reads
 * only return `status = 'published'` with `published_at <= now`. Nothing flipped one into the
 * other, so a scheduled post sat hidden forever. This is the flip.
 *
 * The rule:
 *  - A post publishes when `status = 'scheduled'` and `scheduled_for <= now()`, where `now()` is
 *    the database clock. Never a client or app-process clock: the pipeline sends `scheduledFor`
 *    in UTC, and the comparison happens where the row lives.
 *  - `published_at` is set to `scheduled_for`, not to the moment of the flip. The post's date is
 *    the one it was scheduled for; a late tick (restart, DB blip) does not change it.
 *  - `scheduled_for` is cleared, matching what `normalizeStatusPayload` writes for 'published'.
 *
 * Safe to run twice or late, because the whole flip is ONE `UPDATE ... WHERE status = 'scheduled'
 * AND scheduled_for <= now() RETURNING`:
 *  - Two runs at once (a deploy handoff, an overlapping tick): Postgres row-locks the row for the
 *    first UPDATE; the second re-checks its WHERE against the committed row, sees 'published',
 *    and skips it. One publish.
 *  - A late run: the WHERE is `<=`, so an overdue post is still picked up. Late, not lost.
 *  - A pulled post (Rob set it to draft/archived, or deleted it): its status is no longer
 *    'scheduled', so the WHERE never matches it.
 *
 * @module server/services/blog-scheduled-publisher
 */
import { sql } from 'drizzle-orm';

import { db } from '../../../db/client';
import { logger } from '../lib/logger.js';

/** How often the server checks. The pipeline schedules at 9:00 Central; a post goes live by 9:05. */
export const BLOG_PUBLISH_INTERVAL_MS = 5 * 60 * 1000;

/** One post the flip published. */
export interface PublishedBlogPost {
  id: string;
  slug: string;
  /** `published_at` exactly as the database returned it (timestamptz text). */
  publishedAt: string;
}

/** True while a tick is running, so a slow tick cannot start a second one on top of it. */
let publishInFlight = false;

/**
 * Publish every scheduled post that is due, in one statement. Returns the posts this call
 * published; a post another run already published is not in the list.
 */
export async function publishDueBlogPosts(): Promise<PublishedBlogPost[]> {
  const rows = await db.execute<{ id: string; slug: string; published_at: string | Date }>(sql`
    UPDATE blog_posts
       SET status = 'published',
           published_at = scheduled_for,
           scheduled_for = NULL,
           updated_at = now()
     WHERE status = 'scheduled'
       AND scheduled_for <= now()
    RETURNING id, slug, published_at
  `);

  // No parsing here: this runs after the UPDATE committed, so nothing may throw before the
  // publish lines are logged.
  const published = Array.from(rows, (row) => ({
    id: row.id,
    slug: row.slug,
    publishedAt: String(row.published_at),
  }));

  for (const post of published) {
    logger.info({
      msg: 'BLOG_SCHEDULED_POST_PUBLISHED',
      postId: post.id,
      slug: post.slug,
      publishedAt: post.publishedAt,
    });
  }

  return published;
}

/**
 * One tick: publish what is due, never let a failure escape, never overlap itself.
 *
 * `publish` is injectable so the failure and overlap guarantees can be asserted directly;
 * production passes the real one. A failed tick logs `BLOG_SCHEDULED_PUBLISH_FAILED` and the next
 * tick retries: the due posts are still 'scheduled', so they publish late rather than never.
 */
export async function runBlogPublishTick(
  publish: () => Promise<unknown> = publishDueBlogPosts,
): Promise<void> {
  if (publishInFlight) {
    logger.warn({ msg: 'BLOG_SCHEDULED_PUBLISH_SKIPPED', reason: 'tick_already_in_flight' });
    return;
  }
  publishInFlight = true;
  try {
    await publish();
  } catch (error) {
    // Name and code only: a Postgres message can quote row values.
    logger.error({
      msg: 'BLOG_SCHEDULED_PUBLISH_FAILED',
      errorName: error instanceof Error ? error.name : typeof error,
      code: (error as { code?: unknown } | null)?.code ?? null,
    });
  } finally {
    publishInFlight = false;
  }
}

/**
 * Off switch: `BLOG_SCHEDULED_PUBLISH=0` (or `false`/`off`) stops the job from starting, with no
 * code change. Anything else, including unset, leaves it on. Read when the server starts.
 */
export function isBlogScheduledPublishEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.BLOG_SCHEDULED_PUBLISH?.trim().toLowerCase();
  return !(value === '0' || value === 'false' || value === 'off');
}

/**
 * Start the publisher: one tick now, so posts that came due while the server was down publish at
 * boot, then one every `BLOG_PUBLISH_INTERVAL_MS`. Started from `index.ts` beside the other
 * sweeps, and not on the deploy standby, so no host cron is needed. Returns null, and starts
 * nothing, when `BLOG_SCHEDULED_PUBLISH` turns the job off.
 */
export function startBlogScheduledPublisher(): ReturnType<typeof setInterval> | null {
  if (!isBlogScheduledPublishEnabled()) {
    logger.info({ msg: 'BLOG_SCHEDULED_PUBLISH_DISABLED', env: 'BLOG_SCHEDULED_PUBLISH' });
    return null;
  }
  void runBlogPublishTick();
  const interval = setInterval(() => void runBlogPublishTick(), BLOG_PUBLISH_INTERVAL_MS);
  if (typeof interval.unref === 'function') interval.unref();
  return interval;
}
