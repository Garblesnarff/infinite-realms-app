/**
 * #1997: scheduled blog posts publish at their time, once, late rather than never, and never after
 * they were pulled. Real database: the flip is one UPDATE ... WHERE ... RETURNING judged by the
 * database clock, so a mocked `db` could not show any of the guarantees below.
 *
 * Every time here is seeded with SQL (`now() + interval`), never a JS Date, so the test uses the
 * same clock the publisher does.
 *
 * Visibility is asserted on the row with the public list's own predicate (`status = 'published'
 * AND published_at <= now()`, `GET /v1/blog/posts` in routes/v1/blog/posts.ts). The public route
 * itself reads through the Supabase/PostgREST client, which the real-DB CI job does not run.
 *
 * The RSS check calls the real `GET /rss.xml` route (routes/seo.ts -> BlogService). Only the
 * PostgREST hop is replaced: `lib/supabase.js` is a shim that runs the route's OWN `.eq`/`.lte`
 * filters as SQL against this real database, so a flipped row is visible to the feed exactly when
 * the route's filters say it is. Relations (author, categories, tags) come back empty.
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';

import {
  closeRealDb,
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDb,
  realDbUrl,
  testId,
} from './fixtures/real-db.js';

const logCalls: Array<Record<string, unknown>> = [];
const recordingLogger = (): Record<string, unknown> => {
  const record = (entry: unknown): void => {
    if (entry && typeof entry === 'object') logCalls.push(entry as Record<string, unknown>);
  };
  const logger: Record<string, unknown> = {
    info: record,
    warn: record,
    error: record,
    debug: record,
  };
  logger.child = () => logger;
  return logger;
};
mock.module('../../lib/logger.js', () => ({
  logger: recordingLogger(),
  combatLogger: recordingLogger(),
  spellLogger: recordingLogger(),
  progressionLogger: recordingLogger(),
  errorLogSerializers: {},
  default: recordingLogger(),
}));

let shimClient: ReturnType<typeof postgres> | null = null;
/** PostgREST stand-in for the blog list read: applies the caller's eq/lte filters in SQL. */
function postgrestShim(table: string): Record<string, unknown> {
  const filters: Array<{ op: '=' | '<='; column: string; value: unknown }> = [];
  const query: Record<string, unknown> = {};
  query.select = () => query;
  query.order = () => query;
  query.eq = (column: string, value: unknown) => {
    filters.push({ op: '=', column, value });
    return query;
  };
  query.lte = (column: string, value: unknown) => {
    filters.push({ op: '<=', column, value });
    return query;
  };
  query.then = async (resolve: (value: unknown) => unknown) => {
    shimClient ??= postgres(realDbUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
    const raw = shimClient;
    const where = filters.map((f) =>
      f.op === '='
        ? raw`${raw(f.column)} = ${f.value as string}`
        : raw`${raw(f.column)} <= ${f.value as string}`,
    );
    const clause = where.reduce(
      (acc, part, i) => (i === 0 ? part : raw`${acc} AND ${part}`),
      raw`TRUE`,
    );
    const rows = await raw`
      SELECT id, slug, title, summary, featured_image_url, hero_image_alt, seo_title,
             seo_description, seo_keywords, canonical_url, status, metadata,
             to_json(published_at) #>> '{}' AS published_at,
             to_json(updated_at) #>> '{}' AS updated_at,
             NULL AS author, '[]'::json AS categories, '[]'::json AS tags
        FROM ${raw(table)}
       WHERE ${clause}
       ORDER BY published_at DESC
    `;
    return resolve({ data: rows, error: null });
  };
  return query;
}
mock.module('../../lib/supabase.js', () => ({
  supabase: { from: postgrestShim },
  supabaseService: { from: postgrestShim },
}));
if (hasRealDb) {
  process.env.SUPABASE_URL ??= 'http://localhost:54321';
  process.env.SUPABASE_ANON_KEY ??= 'test-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-service-role-key';
}

import type * as PublisherModule from '../blog-scheduled-publisher.js';

type PostRow = {
  status: string;
  scheduled_for: string | null;
  published_at: string | null;
  publicly_visible: boolean;
};

describeWithDb('blog scheduled publisher (#1997)', () => {
  let db: ReturnType<typeof realDb>;
  let publisher: typeof PublisherModule;
  let rss: () => Promise<string>;
  let authorId = '';
  const postIds: string[] = [];

  /** Insert a post with `scheduled_for = now() + offset` on the database clock. */
  async function insertPost(status: string, offset: string): Promise<string> {
    const slug = testId('post-1997');
    const rows = await db.execute<{ id: string }>(sql`
      INSERT INTO blog_posts (author_id, title, slug, content, status, scheduled_for)
      VALUES (${authorId}, ${slug}, ${slug}, 'Patch notes body', ${status},
              now() + ${offset}::interval)
      RETURNING id
    `);
    const id = Array.from(rows)[0].id;
    postIds.push(id);
    return id;
  }

  async function readPost(id: string): Promise<PostRow> {
    const rows = await db.execute<PostRow>(sql`
      SELECT status,
             scheduled_for::text AS scheduled_for,
             published_at::text AS published_at,
             (status = 'published' AND published_at <= now()) AS publicly_visible
        FROM blog_posts WHERE id = ${id}
    `);
    return Array.from(rows)[0];
  }

  /** Ids among `mine` that a publish run returned (the scratch DB is shared with other suites). */
  function publishedIds(result: PublisherModule.PublishedBlogPost[], mine: string[]): string[] {
    return result.map((post) => post.id).filter((id) => mine.includes(id));
  }

  beforeAll(async () => {
    db = realDb();
    publisher = await importWithRealDb(() => import('../blog-scheduled-publisher.js'));
    rss = await importWithRealDb(async () => {
      const { createRequestPipelineApp } = await import('../../http-pipeline.js');
      const { seoRoutes } = await import('../../routes/seo.js');
      const app = createRequestPipelineApp().use(seoRoutes);
      return async () => (await app.handle(new Request('http://localhost/rss.xml'))).text();
    });
    const slug = testId('author-1997');
    const rows = await db.execute<{ id: string }>(sql`
      INSERT INTO blog_authors (display_name, slug) VALUES ('Patch Notes', ${slug}) RETURNING id
    `);
    authorId = Array.from(rows)[0].id;
  });

  afterAll(async () => {
    if (authorId) {
      // blog_posts.author_id cascades, so this removes every post the suite made.
      await db.execute(sql`DELETE FROM blog_authors WHERE id = ${authorId}`);
    }
    await shimClient?.end({ timeout: 5 });
    await closeRealDb();
  });

  test('a post scheduled for the future is not published and not visible', async () => {
    const id = await insertPost('scheduled', '1 hour');
    const result = await publisher.publishDueBlogPosts();

    expect(publishedIds(result, [id])).toEqual([]);
    const row = await readPost(id);
    expect(row.status).toBe('scheduled');
    expect(row.scheduled_for).not.toBeNull();
    expect(row.published_at).toBeNull();
    expect(row.publicly_visible).toBe(false);
  });

  test('a post publishes at its time, dated to its scheduled time', async () => {
    const id = await insertPost('scheduled', '2 seconds');
    const before = await readPost(id);

    expect(publishedIds(await publisher.publishDueBlogPosts(), [id])).toEqual([]);
    expect((await readPost(id)).status).toBe('scheduled');

    await Bun.sleep(2500);
    const result = await publisher.publishDueBlogPosts();

    expect(publishedIds(result, [id])).toEqual([id]);
    const after = await readPost(id);
    expect(after.status).toBe('published');
    expect(after.published_at).toBe(before.scheduled_for);
    expect(after.scheduled_for).toBeNull();
    expect(after.publicly_visible).toBe(true);
  }, 15000);

  test('a pulled post (status changed before its time) is never published', async () => {
    const drafted = await insertPost('scheduled', '-1 minute');
    const archived = await insertPost('scheduled', '-1 minute');
    // Rob pulls both after they were scheduled; the time has already passed.
    await db.execute(sql`UPDATE blog_posts SET status = 'draft' WHERE id = ${drafted}`);
    await db.execute(sql`UPDATE blog_posts SET status = 'archived' WHERE id = ${archived}`);

    const result = await publisher.publishDueBlogPosts();

    expect(publishedIds(result, [drafted, archived])).toEqual([]);
    expect((await readPost(drafted)).status).toBe('draft');
    expect((await readPost(drafted)).publicly_visible).toBe(false);
    expect((await readPost(archived)).status).toBe('archived');
    expect((await readPost(archived)).publicly_visible).toBe(false);
  });

  test('two concurrent runs and a repeat run publish a due post exactly once', async () => {
    const id = await insertPost('scheduled', '-1 second');
    const before = await readPost(id);

    const [first, second] = await Promise.all([
      publisher.publishDueBlogPosts(),
      publisher.publishDueBlogPosts(),
    ]);
    const third = await publisher.publishDueBlogPosts();

    const all = [
      ...publishedIds(first, [id]),
      ...publishedIds(second, [id]),
      ...publishedIds(third, [id]),
    ];
    expect(all).toEqual([id]);
    const after = await readPost(id);
    expect(after.status).toBe('published');
    expect(after.published_at).toBe(before.scheduled_for);
  });

  test('an overdue post publishes late, keeping its scheduled date', async () => {
    const id = await insertPost('scheduled', '-3 days');
    const before = await readPost(id);

    const result = await publisher.publishDueBlogPosts();

    expect(publishedIds(result, [id])).toEqual([id]);
    const after = await readPost(id);
    expect(after.status).toBe('published');
    expect(after.published_at).toBe(before.scheduled_for);
    expect(after.publicly_visible).toBe(true);
  });

  test('a failed run is logged and does not throw; the next run publishes the post', async () => {
    const id = await insertPost('scheduled', '-1 minute');

    await publisher.runBlogPublishTick(() => Promise.reject(new Error('db blip')));
    expect((await readPost(id)).status).toBe('scheduled');

    await publisher.runBlogPublishTick();
    expect((await readPost(id)).status).toBe('published');
  });

  test('a tick started while another is running does nothing', async () => {
    let release: () => void = () => {};
    let secondCalled = false;
    const first = publisher.runBlogPublishTick(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    await publisher.runBlogPublishTick(async () => {
      secondCalled = true;
    });
    release();
    await first;

    expect(secondCalled).toBe(false);
  });

  test('a failed tick logs the error name and code, never the message', async () => {
    logCalls.length = 0;
    const failure = Object.assign(new Error('value "secret-row-text" violates something'), {
      code: '23514',
    });

    await publisher.runBlogPublishTick(() => Promise.reject(failure));

    const entry = logCalls.find((call) => call.msg === 'BLOG_SCHEDULED_PUBLISH_FAILED');
    expect(entry).toEqual({
      msg: 'BLOG_SCHEDULED_PUBLISH_FAILED',
      errorName: 'Error',
      code: '23514',
    });
    expect(JSON.stringify(logCalls)).not.toContain('secret-row-text');
  });

  test('BLOG_SCHEDULED_PUBLISH=0 turns the job off; unset or anything else leaves it on', () => {
    for (const off of ['0', 'false', 'OFF', ' off ']) {
      expect(publisher.isBlogScheduledPublishEnabled({ BLOG_SCHEDULED_PUBLISH: off })).toBe(false);
    }
    for (const on of [undefined, '1', 'true', '']) {
      expect(publisher.isBlogScheduledPublishEnabled({ BLOG_SCHEDULED_PUBLISH: on })).toBe(true);
    }

    const previous = process.env.BLOG_SCHEDULED_PUBLISH;
    process.env.BLOG_SCHEDULED_PUBLISH = '0';
    try {
      logCalls.length = 0;
      expect(publisher.startBlogScheduledPublisher()).toBeNull();
      expect(logCalls.map((call) => call.msg)).toEqual(['BLOG_SCHEDULED_PUBLISH_DISABLED']);
    } finally {
      if (previous === undefined) delete process.env.BLOG_SCHEDULED_PUBLISH;
      else process.env.BLOG_SCHEDULED_PUBLISH = previous;
    }
  });

  test('the RSS feed shows a scheduled post only after the flip', async () => {
    const id = await insertPost('scheduled', '-1 minute');
    const [{ slug }] = Array.from(
      await db.execute<{ slug: string }>(sql`SELECT slug FROM blog_posts WHERE id = ${id}`),
    );

    expect(await rss()).not.toContain(slug);

    const published = await publisher.publishDueBlogPosts();
    expect(publishedIds(published, [id])).toEqual([id]);

    const feed = await rss();
    expect(feed).toContain('<rss version="2.0"');
    expect(feed).toContain(slug);
  });
});
