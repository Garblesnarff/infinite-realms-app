/**
 * Auth for the blog post write routes: a WorkOS user, or a patch-notes API key (#1997).
 *
 * Used ONLY by POST/PUT/DELETE /v1/blog/posts. Every other blog route keeps `requireBlogAuth`,
 * which accepts a user only, so a key can never reach categories, media, users or settings.
 *
 * A key is recognised by its `ir_blog_` prefix (the prefix `generateApiKey` mints) and goes
 * through `verifyApiKey` alone; it never reaches the WorkOS verifier. Its scope:
 *  - Permissions are explicit per action (`PATCH_NOTES_PERMISSIONS`). `*` grants nothing here,
 *    so an existing release-post key (`create_release_post`, or `*`) gains no blog write access.
 *  - It may only create, edit and delete posts whose ONLY category is `patch-notes`.
 *  - It writes as the system author (`BLOG_SYSTEM_AUTHOR_ID`), never as a chosen author.
 *  - It may not publish directly (`status: 'published'` or `publishedAt`). It schedules, and the
 *    scheduled publisher (#2003, `services/blog-scheduled-publisher.ts`) flips the post at its
 *    time, so Rob's window to pull a post stays intact.
 *  - Once a post is published, a key may only pull it (status `draft` or `archived`, or delete
 *    it); it may not rewrite a live post.
 *
 * Every denial is decided here or in the route before any write, from the database (`sql`).
 * A wrong, expired or disabled key gets 401 `{ error: 'Unauthorized' }` and nothing else, and
 * counts toward the per-IP failed-attempt limit.
 */
import { isUuid, requireBlogAuth, type BlogRole } from './helpers.js';
import { sql } from '../../../lib/db.js';
import { getBearerToken } from '../../../lib/jwt.js';
import { logger } from '../../../lib/logger.js';
import { verifyApiKey } from '../../../middleware/api-key.js';
import { createFailedAttemptLimiter } from '../../../middleware/rate-limit.js';

import type { AuthUser } from '../../../lib/auth.js';

export const BLOG_API_KEY_PREFIX = 'ir_blog_';
export const PATCH_NOTES_CATEGORY_SLUG = 'patch-notes';

export const PATCH_NOTES_PERMISSIONS = {
  create: 'blog_patch_notes:create',
  update: 'blog_patch_notes:update',
  delete: 'blog_patch_notes:delete',
} as const;

export type BlogPostWriteAction = keyof typeof PATCH_NOTES_PERMISSIONS;

/** Ten failed key attempts from one client in 15 minutes, then 429 until the window ends. */
const failedKeyAttempts = createFailedAttemptLimiter({
  key: 'blog-api-key-failures',
  windowMs: 15 * 60 * 1000,
  max: 10,
});

interface UserWriter {
  authorized: true;
  kind: 'user';
  user: AuthUser;
  blogRole: BlogRole;
}

export interface ApiKeyWriter {
  authorized: true;
  kind: 'apiKey';
  keyId: string;
  patchNotesCategoryId: string;
}

interface WriteDenied {
  authorized: false;
  status: number;
  body: { error: string };
}

export type BlogPostWriteAuth = UserWriter | ApiKeyWriter | WriteDenied;

const UNAUTHORIZED: WriteDenied = {
  authorized: false,
  status: 401,
  body: { error: 'Unauthorized' },
};
const FORBIDDEN: WriteDenied = { authorized: false, status: 403, body: { error: 'Forbidden' } };

async function findPatchNotesCategoryId(): Promise<string | null> {
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM blog_categories WHERE slug = ${PATCH_NOTES_CATEGORY_SLUG} LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

/** Authorize a post write. A key also needs the permission for `action`. */
export async function requireBlogPostWriteAuth(
  request: Request,
  action: BlogPostWriteAction,
): Promise<BlogPostWriteAuth> {
  const authHeader = request.headers.get('authorization');
  const token = getBearerToken(authHeader);
  if (!token?.startsWith(BLOG_API_KEY_PREFIX)) {
    const auth = await requireBlogAuth(request);
    return auth.authorized ? { ...auth, kind: 'user' } : auth;
  }

  if (failedKeyAttempts.isLimited(request)) {
    return { authorized: false, status: 429, body: { error: 'Too many requests' } };
  }

  const key = await verifyApiKey(`Bearer ${token}`);
  if (!key) {
    failedKeyAttempts.recordFailure(request);
    logger.warn({ msg: 'BLOG_API_KEY_REJECTED', action });
    return UNAUTHORIZED;
  }

  if (!key.permissions.includes(PATCH_NOTES_PERMISSIONS[action])) {
    logger.warn({ msg: 'BLOG_API_KEY_FORBIDDEN', keyId: key.keyId, action, reason: 'permission' });
    return FORBIDDEN;
  }

  const patchNotesCategoryId = await findPatchNotesCategoryId();
  if (!patchNotesCategoryId) {
    logger.error({ msg: 'BLOG_PATCH_NOTES_CATEGORY_MISSING', slug: PATCH_NOTES_CATEGORY_SLUG });
    return {
      authorized: false,
      status: 500,
      body: { error: 'Patch-notes category is not configured' },
    };
  }

  return { authorized: true, kind: 'apiKey', keyId: key.keyId, patchNotesCategoryId };
}

/**
 * True when `categoryIds` is exactly `[patch-notes]`. Strict on purpose: a repeated id would pass
 * a set check, then fail the relation insert on the (post_id, category_id) key after the post row
 * was written, leaving a post with no category that the key could no longer reach.
 */
export function isPatchNotesOnly(
  categoryIds: string[] | undefined,
  patchNotesCategoryId: string,
): boolean {
  return categoryIds?.length === 1 && categoryIds[0] === patchNotesCategoryId;
}

/**
 * The post's status when it exists and its only category is patch-notes; null otherwise (missing,
 * uncategorised, or in any other category), which the routes answer as 404.
 */
export async function findPatchNotesPostStatus(
  postId: string,
  patchNotesCategoryId: string,
): Promise<string | null> {
  if (!isUuid(postId)) return null;
  const rows = await sql<{ status: string; category_ids: string[] | null }[]>`
    SELECT bp.status,
           array_remove(array_agg(DISTINCT bpc.category_id), NULL) AS category_ids
      FROM blog_posts bp
      LEFT JOIN blog_post_categories bpc ON bpc.post_id = bp.id
     WHERE bp.id = ${postId}
     GROUP BY bp.id, bp.status
  `;
  const row = rows[0];
  if (!row || !isPatchNotesOnly(row.category_ids ?? undefined, patchNotesCategoryId)) return null;
  return row.status;
}

/**
 * The system author a key writes as. Read when called, not at import, so a config change needs
 * only a restart. Null when the env var is unset or names no `blog_authors` row.
 */
export async function resolveSystemAuthorId(): Promise<string | null> {
  const authorId = process.env.BLOG_SYSTEM_AUTHOR_ID?.trim();
  if (!isUuid(authorId)) return null;
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM blog_authors WHERE id = ${authorId} LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

/** Log a key's successful write: key id and post id only. */
export function logApiKeyWrite(
  writer: ApiKeyWriter,
  action: BlogPostWriteAction,
  postId: string,
): void {
  logger.info({ msg: 'BLOG_API_KEY_WRITE', keyId: writer.keyId, action, postId });
}
