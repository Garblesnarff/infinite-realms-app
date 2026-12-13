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
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';

import {
  closeRealDb,
  describeWithDb,
  importWithRealDb,
  realDb,
  testId,
} from './fixtures/real-db.js';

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
});
