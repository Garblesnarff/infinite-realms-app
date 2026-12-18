/**
 * #1997: the blog post write routes accept a patch-notes API key from `blog_api_keys`, scoped to
 * the patch-notes category, and nothing wider.
 *
 * Real routes: `createRequestPipelineApp().use(blogApiRoutes)`. Real database for everything the
 * auth decision reads or writes: the key row (hash lookup, disabled, expiry by the DB clock,
 * `last_used_at`), the patch-notes category, the post's categories and the system author.
 *
 * PostgREST is stubbed for creation, user roles and reads. Key updates and deletes hit
 * PostgreSQL directly. The auth stub accepts one user session and rejects other tokens.
 *
 * Keys are minted with the real `generateApiKey()`, the producer the ops doc uses.
 */
import { afterAll, beforeAll, beforeEach, expect, it, mock } from 'bun:test';
import postgres from 'postgres';

import {
  describeWithDb,
  hasRealDb,
  importWithRealDb,
  realDbUrl,
  testId,
} from '../../../services/__tests__/fixtures/real-db.js';

const logCalls: unknown[][] = [];
const recordingLogger = () => {
  const record =
    () =>
    (...args: unknown[]) => {
      logCalls.push(args);
    };
  const logger: Record<string, unknown> = {
    info: record(),
    warn: record(),
    error: record(),
    debug: record(),
  };
  logger.child = () => logger;
  return logger;
};

mock.module('../../../lib/logger.js', () => ({
  logger: recordingLogger(),
  combatLogger: recordingLogger(),
  spellLogger: recordingLogger(),
  progressionLogger: recordingLogger(),
  errorLogSerializers: {},
  default: recordingLogger(),
}));

const USER_TOKEN = 'user-admin-session-token';
const USER_ID = '00000000-0000-4000-8000-000000001997';
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async (request: Request) =>
    request.headers.get('authorization') === `Bearer ${USER_TOKEN}`
      ? { user: { userId: USER_ID, plan: 'free' }, error: null }
      : { user: null, error: 'Unauthorized' },
  resolveUserPlan: async () => 'free',
}));

/** Writes that reached the PostgREST stub: only an authorized write may appear here. */
const supabaseWrites: Array<{ table: string; op: string; payload?: unknown }> = [];
let readFailure: Error | null = null;
let stubPostId = '';
let stubAuthorId = '';
let hasBlogRole = true;

function stubRow(): Record<string, unknown> {
  return {
    id: stubPostId,
    slug: 'patch-notes-stub',
    title: 'Patch Notes',
    summary: null,
    content: 'Body',
    status: 'scheduled',
    categories: [],
    tags: [],
    metadata: {},
    seo_keywords: [],
  };
}

function stubQuery(table: string): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'lte', 'order', 'range', 'or', 'in']) {
    query[name] = () => query;
  }
  query.insert = (payload: unknown) => {
    supabaseWrites.push({ table, op: 'insert', payload });
    return query;
  };
  query.update = (payload: unknown) => {
    supabaseWrites.push({ table, op: 'update', payload });
    return query;
  };
  query.delete = () => {
    supabaseWrites.push({ table, op: 'delete' });
    return query;
  };
  query.single = async () => ({ data: stubRow(), error: readFailure });
  query.maybeSingle = async () => {
    if (!hasBlogRole) return { data: null, error: null };
    if (table === 'user_profiles') return { data: { blog_role: 'admin' }, error: null };
    if (table === 'blog_authors') return { data: { id: stubAuthorId }, error: null };
    return { data: null, error: null };
  };
  query.then = (resolve: (value: unknown) => unknown) => resolve({ data: null, error: null });
  return query;
}

mock.module('../../../lib/supabase.js', () => ({
  supabase: { from: stubQuery },
  supabaseService: {
    from: stubQuery,
    rpc: async () => ({ data: false, error: null }),
  },
}));

if (hasRealDb && !process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (hasRealDb) {
  process.env.CORS_ORIGIN ??= 'http://localhost:5173';
  process.env.WORKOS_API_KEY ??= 'test-workos-api-key';
  process.env.WORKOS_CLIENT_ID ??= 'test-workos-client-id';
  process.env.SUPABASE_URL ??= 'http://localhost:54321';
  process.env.SUPABASE_ANON_KEY ??= 'test-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-service-role-key';
  process.env.PORT ??= '8888';
}

const loaded = await importWithRealDb(async () => {
  const { createRequestPipelineApp } = await import('../../../http-pipeline.js');
  const { blogApiRoutes } = await import('../blog/index.js');
  const apiKey = await import('../../../middleware/api-key.js');
  return {
    app: createRequestPipelineApp().use(blogApiRoutes),
    generateApiKey: apiKey.generateApiKey,
  };
});

let client: ReturnType<typeof postgres> | null = null;
const sql = (...args: Parameters<ReturnType<typeof postgres>>) => {
  client ??= postgres(realDbUrl, { max: 2, connect_timeout: 10, onnotice: () => {} });
  return client(...args);
};

const PERMS = {
  create: 'blog_patch_notes:create',
  update: 'blog_patch_notes:update',
  delete: 'blog_patch_notes:delete',
};

describeWithDb('blog post write routes: patch-notes API key (#1997)', () => {
  const keys: Record<string, { key: string; hash: string; id: string }> = {};
  const presentedSecrets: string[] = [];
  let authorId = '';
  let patchNotesCategoryId = '';
  let otherCategoryId = '';
  let createdPatchNotesCategory = false;
  let patchNotesPostId = '';
  let otherPostId = '';
  let unscopedPostId = '';
  let publishedPostId = '';
  let previousSystemAuthorId: string | undefined;

  async function makeKey(
    label: string,
    permissions: string[],
    options: { disabled?: boolean; expired?: boolean } = {},
  ): Promise<void> {
    const { key, hash } = loaded.generateApiKey();
    presentedSecrets.push(key, hash);
    const [row] = await sql`
      INSERT INTO blog_api_keys (name, key_hash, permissions, disabled, expires_at)
      VALUES (${testId(`key-1997-${label}`)}, ${hash}, ${permissions}, ${options.disabled ?? false},
              ${options.expired ? sql`now() - interval '1 hour'` : sql`now() + interval '1 day'`})
      RETURNING id
    `;
    keys[label] = { key, hash, id: row.id };
  }

  async function makePost(categoryIds: string[], status = 'scheduled'): Promise<string> {
    const slug = testId('post-1997');
    const [post] = await sql`
      INSERT INTO blog_posts (author_id, title, slug, status)
      VALUES (${authorId}, ${slug}, ${slug}, ${status}) RETURNING id
    `;
    for (const categoryId of categoryIds) {
      await sql`INSERT INTO blog_post_categories (post_id, category_id) VALUES (${post.id}, ${categoryId})`;
    }
    return post.id;
  }

  // Isolate the global per-IP limit between cases, keeping the same IP within each case.
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  let clientNumber = 0;
  function call(method: string, path: string, token: string, body?: unknown): Promise<Response> {
    return loaded.app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          'x-real-ip': `192.0.2.${clientNumber}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  function scheduledBody(categoryIds: string[], extra: Record<string, unknown> = {}) {
    const slug = testId('patch-notes-2026-12-13');
    return {
      title: 'Patch Notes: December 13',
      slug,
      content: '**New**\n- Something shipped.',
      status: 'scheduled',
      scheduledFor: '2026-12-14T15:00:00.000Z',
      categoryIds,
      ...extra,
    };
  }

  beforeAll(async () => {
    const [author] = await sql`
      INSERT INTO blog_authors (display_name, slug) VALUES ('Infinite Realms', ${testId('author-1997')})
      RETURNING id
    `;
    authorId = author.id;
    stubAuthorId = authorId;
    previousSystemAuthorId = process.env.BLOG_SYSTEM_AUTHOR_ID;
    process.env.BLOG_SYSTEM_AUTHOR_ID = authorId;

    const existing = await sql`SELECT id FROM blog_categories WHERE slug = 'patch-notes'`;
    if (existing.length > 0) {
      patchNotesCategoryId = existing[0].id;
    } else {
      const [created] = await sql`
        INSERT INTO blog_categories (name, slug) VALUES ('Patch Notes', 'patch-notes') RETURNING id
      `;
      patchNotesCategoryId = created.id;
      createdPatchNotesCategory = true;
    }
    const [other] = await sql`
      INSERT INTO blog_categories (name, slug) VALUES ('Dev Diary', ${testId('dev-diary-1997')})
      RETURNING id
    `;
    otherCategoryId = other.id;

    patchNotesPostId = await makePost([patchNotesCategoryId]);
    otherPostId = await makePost([otherCategoryId]);
    unscopedPostId = await makePost([patchNotesCategoryId, otherCategoryId]);
    publishedPostId = await makePost([patchNotesCategoryId], 'published');

    await makeKey('pipeline', [PERMS.create, PERMS.update, PERMS.delete]);
    await makeKey('createOnly', [PERMS.create]);
    await makeKey('updateOnly', [PERMS.update]);
    await makeKey('wildcard', ['*', 'create_release_post']);
    await makeKey('expired', [PERMS.create], { expired: true });
    await makeKey('disabled', [PERMS.create], { disabled: true });
  });

  beforeEach(() => {
    process.env.TRUST_PROXY_HEADERS = 'true';
    clientNumber += 1;
    supabaseWrites.length = 0;
    stubPostId = patchNotesPostId;
  });

  afterAll(async () => {
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previousTrust;
    if (Object.keys(keys).length > 0) {
      await sql`DELETE FROM blog_api_keys WHERE id = ANY(${Object.values(keys).map((k) => k.id)})`;
    }
    if (authorId) await sql`DELETE FROM blog_authors WHERE id = ${authorId}`; // cascades posts
    if (otherCategoryId) await sql`DELETE FROM blog_categories WHERE id = ${otherCategoryId}`;
    if (createdPatchNotesCategory) {
      await sql`DELETE FROM blog_categories WHERE id = ${patchNotesCategoryId}`;
    }
    if (previousSystemAuthorId === undefined) delete process.env.BLOG_SYSTEM_AUTHOR_ID;
    else process.env.BLOG_SYSTEM_AUTHOR_ID = previousSystemAuthorId;
    await client?.end({ timeout: 5 });
  });

  it('a valid key creates a scheduled patch-notes post as the system author and stamps last_used_at', async () => {
    const before = await sql`SELECT last_used_at FROM blog_api_keys WHERE id = ${keys.pipeline.id}`;
    expect(before[0].last_used_at).toBeNull();

    const response = await call(
      'POST',
      '/v1/blog/posts',
      keys.pipeline.key,
      scheduledBody([patchNotesCategoryId]),
    );

    expect(response.status).toBe(201);
    const insert = supabaseWrites.find((w) => w.table === 'blog_posts' && w.op === 'insert');
    expect(insert?.payload).toMatchObject({
      author_id: authorId,
      status: 'scheduled',
      scheduled_for: '2026-12-14T15:00:00.000Z',
      published_at: null,
    });
    const after = await sql`SELECT last_used_at FROM blog_api_keys WHERE id = ${keys.pipeline.id}`;
    expect(after[0].last_used_at).not.toBeNull();
  });

  it('a wrong key gets 401 with no detail and writes nothing', async () => {
    const wrong = loaded.generateApiKey();
    presentedSecrets.push(wrong.key, wrong.hash);
    const response = await call(
      'POST',
      '/v1/blog/posts',
      wrong.key,
      scheduledBody([patchNotesCategoryId]),
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(supabaseWrites).toEqual([]);
  });

  it('an expired key gets the same 401', async () => {
    const response = await call(
      'POST',
      '/v1/blog/posts',
      keys.expired.key,
      scheduledBody([patchNotesCategoryId]),
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(supabaseWrites).toEqual([]);
    const [row] = await sql`SELECT last_used_at FROM blog_api_keys WHERE id = ${keys.expired.id}`;
    expect(row.last_used_at).toBeNull();
  });

  it('a disabled key gets the same 401', async () => {
    const response = await call(
      'POST',
      '/v1/blog/posts',
      keys.disabled.key,
      scheduledBody([patchNotesCategoryId]),
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(supabaseWrites).toEqual([]);
  });

  it('a key without the permission for the action gets 403', async () => {
    const create = await call(
      'POST',
      '/v1/blog/posts',
      keys.updateOnly.key,
      scheduledBody([patchNotesCategoryId]),
    );
    const remove = await call('DELETE', `/v1/blog/posts/${patchNotesPostId}`, keys.updateOnly.key);

    expect(create.status).toBe(403);
    expect(remove.status).toBe(403);
    expect(supabaseWrites).toEqual([]);
  });

  it('refuses PUT with a create-only key before changing the post', async () => {
    const response = await call('PUT', `/v1/blog/posts/${patchNotesPostId}`, keys.createOnly.key, {
      title: 'Forbidden edit',
    });
    expect(response.status).toBe(403);
    const [post] = await sql`SELECT title FROM blog_posts WHERE id = ${patchNotesPostId}`;
    expect(post.title).not.toBe('Forbidden edit');
    expect(supabaseWrites).toEqual([]);
  });

  it('refuses a WorkOS user without a blog role or author row', async () => {
    hasBlogRole = false;
    try {
      const response = await call(
        'POST',
        '/v1/blog/posts',
        USER_TOKEN,
        scheduledBody([otherCategoryId]),
      );
      expect(response.status).toBe(403);
      expect(supabaseWrites).toEqual([]);
    } finally {
      hasBlogRole = true;
    }
  });

  it('returns 500 without a system author and creates nothing', async () => {
    delete process.env.BLOG_SYSTEM_AUTHOR_ID;
    try {
      const response = await call(
        'POST',
        '/v1/blog/posts',
        keys.pipeline.key,
        scheduledBody([patchNotesCategoryId]),
      );
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Blog system author is not configured' });
      expect(supabaseWrites).toEqual([]);
    } finally {
      process.env.BLOG_SYSTEM_AUTHOR_ID = authorId;
    }
  });

  it('returns 500 without the patch-notes category and creates nothing', async () => {
    await sql`UPDATE blog_categories SET slug = ${testId('hidden')} WHERE id = ${patchNotesCategoryId}`;
    try {
      const response = await call(
        'POST',
        '/v1/blog/posts',
        keys.pipeline.key,
        scheduledBody([patchNotesCategoryId]),
      );
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Patch-notes category is not configured' });
      expect(supabaseWrites).toEqual([]);
    } finally {
      await sql`UPDATE blog_categories SET slug = 'patch-notes' WHERE id = ${patchNotesCategoryId}`;
    }
  });

  it('a wildcard or release-post key gets no blog write access', async () => {
    const response = await call(
      'POST',
      '/v1/blog/posts',
      keys.wildcard.key,
      scheduledBody([patchNotesCategoryId]),
    );

    expect(response.status).toBe(403);
    expect(supabaseWrites).toEqual([]);
  });

  it('create outside the patch-notes category, as another author, or published directly is refused', async () => {
    const bodies = [
      scheduledBody([otherCategoryId]),
      scheduledBody([patchNotesCategoryId, otherCategoryId]),
      scheduledBody([patchNotesCategoryId, patchNotesCategoryId]),
      scheduledBody([]),
      { ...scheduledBody([patchNotesCategoryId]), categoryIds: undefined },
      scheduledBody([patchNotesCategoryId], { authorId }),
      scheduledBody([patchNotesCategoryId], { status: 'published', scheduledFor: undefined }),
    ];
    for (const body of bodies) {
      const response = await call('POST', '/v1/blog/posts', keys.pipeline.key, body);
      expect(response.status).toBe(403);
    }
    expect(supabaseWrites).toEqual([]);
  });

  it('a post outside the scope cannot be edited or deleted', async () => {
    for (const postId of [otherPostId, unscopedPostId]) {
      const edit = await call('PUT', `/v1/blog/posts/${postId}`, keys.pipeline.key, {
        title: 'Hijacked',
      });
      const remove = await call('DELETE', `/v1/blog/posts/${postId}`, keys.pipeline.key);
      expect(edit.status).toBe(404);
      expect(remove.status).toBe(404);
    }
    expect(supabaseWrites).toEqual([]);
    const rows =
      await sql`SELECT id, title FROM blog_posts WHERE id = ANY(${[otherPostId, unscopedPostId]})`;
    expect(rows.length).toBe(2);
    expect(rows.every((row) => row.title !== 'Hijacked')).toBe(true);
  });

  it('an edit may not move a patch-notes post out of the category, re-author it or publish it', async () => {
    const bodies = [
      { categoryIds: [otherCategoryId] },
      { categoryIds: [patchNotesCategoryId, otherCategoryId] },
      { categoryIds: [patchNotesCategoryId, patchNotesCategoryId] },
      { authorId },
      { status: 'published' },
      { publishedAt: '2026-12-14T15:00:00.000Z' },
    ];
    for (const body of bodies) {
      const response = await call(
        'PUT',
        `/v1/blog/posts/${patchNotesPostId}`,
        keys.pipeline.key,
        body,
      );
      expect(response.status).toBe(403);
    }
    expect(supabaseWrites).toEqual([]);
  });

  it('checks exact configured HTTPS hosts on key create and PUT', async () => {
    const beforeImage = process.env.BLOG_KEY_IMAGE_HOSTS;
    const beforeCanonical = process.env.BLOG_KEY_CANONICAL_HOSTS;
    const id = await makePost([patchNotesCategoryId]);
    const urls = {
      featuredImageUrl: 'https://assets.example.test/image.webp',
      canonicalUrl: 'https://blog.example.test/post',
    };
    const create = (fields: Record<string, string>) =>
      call(
        'POST',
        '/v1/blog/posts',
        keys.pipeline.key,
        scheduledBody([patchNotesCategoryId], fields),
      );
    const edit = (fields: Record<string, string | null>) =>
      call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, fields);
    try {
      delete process.env.BLOG_KEY_IMAGE_HOSTS;
      delete process.env.BLOG_KEY_CANONICAL_HOSTS;
      expect((await create(urls)).status).toBe(403);
      expect((await edit(urls)).status).toBe(403);
      process.env.BLOG_KEY_IMAGE_HOSTS = 'cdn.example.test, ASSETS.example.test';
      process.env.BLOG_KEY_CANONICAL_HOSTS = 'blog.example.test';
      const { allowedPatchNotesUrls } = await import('../blog/post-write-auth.js');
      for (const fields of [
        { featuredImageUrl: 'https://assets.example.test.evil.test/image' },
        { featuredImageUrl: 'http://assets.example.test/image' },
        { featuredImageUrl: 'not a URL' },
        { canonicalUrl: 'https://user@blog.example.test/x' },
        { canonicalUrl: 'https://blog.example.test:8080/x' },
        { canonicalUrl: urls.featuredImageUrl },
      ]) {
        expect(allowedPatchNotesUrls(fields)).toBe(false);
      }
      expect((await create({ canonicalUrl: urls.featuredImageUrl })).status).toBe(403);
      expect((await edit({ featuredImageUrl: urls.canonicalUrl })).status).toBe(403);
      expect(supabaseWrites).toEqual([]);
      const [unchanged] =
        await sql`SELECT featured_image_url, canonical_url FROM blog_posts WHERE id = ${id}`;
      expect(unchanged).toMatchObject({ featured_image_url: null, canonical_url: null });
      expect((await create(urls)).status).toBe(201);
      expect((await edit(urls)).status).toBe(200);
      const [saved] =
        await sql`SELECT featured_image_url, canonical_url FROM blog_posts WHERE id = ${id}`;
      expect(saved).toMatchObject({
        featured_image_url: urls.featuredImageUrl,
        canonical_url: urls.canonicalUrl,
      });
      expect((await edit({ featuredImageUrl: null, canonicalUrl: null })).status).toBe(200);
    } finally {
      if (beforeImage === undefined) delete process.env.BLOG_KEY_IMAGE_HOSTS;
      else process.env.BLOG_KEY_IMAGE_HOSTS = beforeImage;
      if (beforeCanonical === undefined) delete process.env.BLOG_KEY_CANONICAL_HOSTS;
      else process.env.BLOG_KEY_CANONICAL_HOSTS = beforeCanonical;
    }
  });

  for (const kind of ['content', 'title', 'full'] as const) {
    it(`updates a scheduled post by key with ${kind} fields (#2061)`, async () => {
      const id = await makePost([patchNotesCategoryId]);
      const scheduledFor = '2035-01-01T12:00:00.000Z';
      await sql`UPDATE blog_posts SET scheduled_for = ${scheduledFor} WHERE id = ${id}`;
      const full = scheduledBody([patchNotesCategoryId], { scheduledFor });
      const body = kind === 'full' ? full : { [kind]: full[kind] };
      const response = await call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, body);
      expect(response.status).toBe(200);
      const [post] =
        await sql`SELECT title, content, status, scheduled_for FROM blog_posts WHERE id = ${id}`;
      expect(post.status).toBe('scheduled');
      expect(post.scheduled_for.toISOString()).toBe(scheduledFor);
      if (kind !== 'title') expect(post.content).toBe(full.content);
      if (kind !== 'content') expect(post.title).toBe(full.title);
    });
  }

  it('can edit content without acquiring tag write locks', async () => {
    const id = await makePost([patchNotesCategoryId]);
    const blocker = postgres(realDbUrl, { max: 1 });
    try {
      await blocker.begin(async (tx) => {
        await tx`LOCK blog_post_tags IN SHARE MODE`;
        const edit = call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, { content: 'Updated' });
        const result = await Promise.race([edit, Bun.sleep(2500).then(() => null)]);
        expect(result?.status).toBe(200);
      });
    } finally {
      await blocker.end();
    }
  });

  it('rejects malformed and missing tags without changing content', async () => {
    const id = await makePost([patchNotesCategoryId]);
    for (const tag of ['bad-tag', crypto.randomUUID()]) {
      const result = await call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, {
        tagIds: [tag],
        content: 'Do not save',
      });
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({ error: expect.any(String) });
      expect((await sql`SELECT content FROM blog_posts WHERE id = ${id}`)[0].content).toBeNull();
    }
  });

  it('logs the name and diagnostic without key or rejected value on unexpected failure', async () => {
    const id = await makePost([patchNotesCategoryId]);
    readFailure = new Error('read failed: private content');
    try {
      const result = await call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, {
        content: 'private content',
      });
      expect(result.status).toBe(500);
      const entry = logCalls.find(
        ([item]) => (item as { msg?: string })?.msg === 'BLOG_POST_UPDATE_FAILED',
      );
      expect(entry?.[0]).toMatchObject({ name: 'Error', message: 'read failed' });
      expect(JSON.stringify(entry)).not.toContain(keys.pipeline.key);
      expect(JSON.stringify(entry)).not.toContain('private content');
    } finally {
      readFailure = null;
    }
  });

  it('rejects clearing the time alone on a scheduled post without changing any fields', async () => {
    const id = await makePost([patchNotesCategoryId]);
    const path = `/v1/blog/posts/${id}`;
    await sql`UPDATE blog_posts SET scheduled_for = now() + interval '1 day' WHERE id = ${id}`;
    const read = () => sql`SELECT status, scheduled_for, title FROM blog_posts WHERE id = ${id}`;
    const [before] = await read();
    const refused = await call('PUT', path, keys.pipeline.key, {
      scheduledFor: null,
      title: 'Lost',
    });
    expect(refused.status).toBe(400);
    expect((await read())[0]).toEqual(before);
    expect(
      (await call('PUT', path, keys.pipeline.key, { status: 'draft', scheduledFor: null })).status,
    ).toBe(200);
    expect((await read())[0]).toMatchObject({ status: 'draft', scheduled_for: null });
  });

  it('requires pulling a published post before key deletion', async () => {
    const id = await makePost([patchNotesCategoryId], 'published');
    const path = `/v1/blog/posts/${id}`;
    expect((await call('DELETE', path, keys.pipeline.key)).status).toBe(403);
    const [post] = await sql`SELECT status FROM blog_posts WHERE id = ${id}`;
    expect(post.status).toBe('published');
    expect((await call('PUT', path, keys.pipeline.key, { status: 'archived' })).status).toBe(200);
    expect((await call('DELETE', path, keys.pipeline.key)).status).toBe(204);
    expect(await sql`SELECT id FROM blog_posts WHERE id = ${id}`).toHaveLength(0);
  });

  it('rechecks published status when the publisher wins the row lock', async () => {
    const id = await makePost([patchNotesCategoryId]);
    const publisher = postgres(realDbUrl, { max: 1 });
    let edit: Promise<Response> | undefined;
    try {
      await publisher.begin(async (tx) => {
        await tx`
          UPDATE blog_posts SET status = 'published', published_at = now()
          WHERE id = ${id} AND status = 'scheduled'
        `;
        edit = call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, { title: 'Too late' });
        // Release the publisher lock only after the route is actually waiting for it.
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const [blocked] = await tx`
            SELECT 1 FROM pg_locks
            WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
          `;
          if (blocked) return;
          await Bun.sleep(10);
        }
        throw new Error('Key update did not wait for the publisher');
      });
      expect((await edit)?.status).toBe(403);
      const [post] = await sql`SELECT status, title FROM blog_posts WHERE id = ${id}`;
      expect(post.status).toBe('published');
      expect(post.title).not.toBe('Too late');
      expect(supabaseWrites).toEqual([]);
    } finally {
      await publisher.end();
    }
  });

  it('only changes tag membership for a successful scoped update', async () => {
    const [tag] = await sql`
      INSERT INTO blog_tags (name, slug) VALUES ('Release', ${testId('release')}) RETURNING id
    `;
    try {
      const editTags = (id: string, tagIds: string[]) =>
        call('PUT', `/v1/blog/posts/${id}`, keys.pipeline.key, { tagIds });
      expect((await editTags(publishedPostId, [tag.id])).status).toBe(403);
      expect((await editTags(otherPostId, [tag.id])).status).toBe(404);
      expect((await editTags(patchNotesPostId, [tag.id])).status).toBe(200);
      const rows = await sql`SELECT post_id FROM blog_post_tags WHERE tag_id = ${tag.id}`;
      expect(rows.map((row) => row.post_id)).toEqual([patchNotesPostId]);
      expect((await editTags(patchNotesPostId, [])).status).toBe(200);
      expect(await sql`SELECT post_id FROM blog_post_tags WHERE tag_id = ${tag.id}`).toHaveLength(
        0,
      );
    } finally {
      await sql`DELETE FROM blog_tags WHERE id = ${tag.id}`;
    }
  });

  it('a valid key can edit and pull a patch-notes post', async () => {
    const edit = await call('PUT', `/v1/blog/posts/${patchNotesPostId}`, keys.pipeline.key, {
      title: 'Patch Notes: December 13 (fixed)',
      status: 'draft',
      metadata: { version: 2 },
      seoKeywords: ['release', 'notes'],
      categoryIds: [patchNotesCategoryId],
    });
    expect(edit.status).toBe(200);
    const [post] = await sql`
      SELECT title, status, metadata, seo_keywords FROM blog_posts WHERE id = ${patchNotesPostId}
    `;
    expect(post).toMatchObject({
      title: 'Patch Notes: December 13 (fixed)',
      status: 'draft',
      metadata: { version: 2 },
      seo_keywords: ['release', 'notes'],
    });

    const remove = await call('DELETE', `/v1/blog/posts/${patchNotesPostId}`, keys.pipeline.key);
    expect(remove.status).toBe(204);
    expect(await sql`SELECT id FROM blog_posts WHERE id = ${patchNotesPostId}`).toHaveLength(0);
    expect(
      await sql`SELECT post_id FROM blog_post_categories WHERE post_id = ${patchNotesPostId}`,
    ).toHaveLength(0);
    expect(supabaseWrites).toEqual([]);
  });

  it('a valid key cannot touch categories or media', async () => {
    const category = await call('POST', '/v1/blog/categories', keys.pipeline.key, {
      name: 'Sneaky',
      slug: testId('sneaky'),
    });
    const media = await call('POST', '/v1/blog/media/sign-upload', keys.pipeline.key, {
      fileName: 'hero.png',
      contentType: 'image/png',
    });

    expect(category.status).toBe(401);
    expect(media.status).toBe(401);
    expect(supabaseWrites).toEqual([]);
  });

  it('never logs a key or its hash', () => {
    const logged = JSON.stringify(logCalls);
    // The suite did produce key log lines; the check below is not passing on an empty log.
    expect(logged).toContain('BLOG_API_KEY_REJECTED');
    expect(logged).toContain('BLOG_API_KEY_WRITE');
    for (const secret of presentedSecrets) {
      expect(logged.includes(secret)).toBe(false);
    }
  });

  it('a key must give scheduledFor when it schedules a post', async () => {
    const response = await call(
      'POST',
      '/v1/blog/posts',
      keys.pipeline.key,
      scheduledBody([patchNotesCategoryId], { scheduledFor: undefined }),
    );

    expect(response.status).toBe(400);
    expect(supabaseWrites).toEqual([]);
  });

  it('a key may pull a published patch-notes post but not rewrite it', async () => {
    for (const body of [
      { title: 'Rewritten' },
      { content: 'New body' },
      { status: 'draft', title: 'Rewritten while pulling' },
    ]) {
      const response = await call(
        'PUT',
        `/v1/blog/posts/${publishedPostId}`,
        keys.pipeline.key,
        body,
      );
      expect(response.status).toBe(403);
    }
    expect(supabaseWrites).toEqual([]);

    stubPostId = publishedPostId;
    const pull = await call('PUT', `/v1/blog/posts/${publishedPostId}`, keys.pipeline.key, {
      status: 'draft',
    });
    expect(pull.status).toBe(200);
    const [post] = await sql`
      SELECT status, published_at FROM blog_posts WHERE id = ${publishedPostId}
    `;
    expect(post).toMatchObject({ status: 'draft', published_at: null });
    expect(supabaseWrites).toEqual([]);
  });

  it('a signed-in blog admin still writes through the user path, unchanged', async () => {
    const response = await call(
      'POST',
      '/v1/blog/posts',
      USER_TOKEN,
      scheduledBody([otherCategoryId]),
    );

    expect(response.status).toBe(201);
    const insert = supabaseWrites.find((w) => w.table === 'blog_posts' && w.op === 'insert');
    expect(insert?.payload).toMatchObject({ author_id: authorId, status: 'scheduled' });
  });

  // Last: it uses up this client's failed-attempt allowance for the rest of the suite.
  it('repeated failed attempts are rate-limited, and then even a valid key is refused', async () => {
    let limited: Response | null = null;
    for (let attempt = 0; attempt < 11 && !limited; attempt += 1) {
      const response = await call(
        'POST',
        '/v1/blog/posts',
        loaded.generateApiKey().key,
        scheduledBody([patchNotesCategoryId]),
      );
      if (response.status === 429) limited = response;
      else expect(response.status).toBe(401);
    }
    expect(limited?.status).toBe(429);

    const valid = await call(
      'POST',
      '/v1/blog/posts',
      keys.pipeline.key,
      scheduledBody([patchNotesCategoryId]),
    );
    expect(valid.status).toBe(429);
    expect(supabaseWrites).toEqual([]);
  });
});
