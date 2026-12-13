/**
 * API Key Middleware for Elysia
 *
 * Provides API key authentication for internal/automated endpoints.
 * Keys are stored hashed in blog_api_keys table.
 *
 * Ported from /server/src/middleware/api-key.ts
 */

import crypto from 'crypto';

import { Elysia } from 'elysia';

import { sql } from '../lib/db.js';
import { logger } from '../lib/logger.js';

export interface ApiKeyPayload {
  keyId: string;
  name: string;
  permissions: string[];
}

/** SHA-256 hex of a presented key: the only form a key is stored or compared in. */
function hashApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Verify an API key from an Authorization header (`Bearer <key>`) against `blog_api_keys`.
 *
 * The one owner of key verification: `/v1/internal/release-post` and the blog post write routes
 * (#1997) both come here. The presented key is hashed, the row is found by its hash, and the two
 * hashes are compared in constant time. A disabled key and an expired key fail; expiry is judged
 * by the database clock. A key that passes gets `last_used_at` stamped.
 *
 * Every failure returns null with no reason, so a caller cannot tell a wrong key from a disabled
 * or expired one. Neither the key nor its hash is ever logged: a lookup failure logs the
 * Postgres error code only, because a Postgres message can quote the value it was given.
 */
export async function verifyApiKey(authHeader: string | null): Promise<ApiKeyPayload | null> {
  if (!authHeader?.startsWith('Bearer ')) {
    return null;
  }

  const apiKey = authHeader.slice(7);
  if (!apiKey) {
    return null;
  }

  try {
    const keyHash = hashApiKey(apiKey);

    const rows = await sql<
      {
        id: string;
        name: string;
        permissions: string[] | null;
        key_hash: string;
        active: boolean;
      }[]
    >`
      SELECT id, name, permissions, key_hash,
             (NOT disabled AND (expires_at IS NULL OR expires_at > now())) AS active
        FROM blog_api_keys
       WHERE key_hash = ${keyHash}
       LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      return null;
    }

    const presented = Buffer.from(keyHash, 'hex');
    const stored = Buffer.from(row.key_hash, 'hex');
    if (presented.length !== stored.length || !crypto.timingSafeEqual(presented, stored)) {
      return null;
    }

    if (!row.active) {
      return null;
    }

    // Best effort: a failed stamp must not turn a valid key into a 401.
    try {
      await sql`UPDATE blog_api_keys SET last_used_at = now() WHERE id = ${row.id}`;
    } catch (stampError) {
      logger.warn({
        msg: 'API_KEY_LAST_USED_STAMP_FAILED',
        keyId: row.id,
        code: (stampError as { code?: unknown } | null)?.code ?? null,
      });
    }

    return {
      keyId: row.id,
      name: row.name,
      permissions: row.permissions ?? [],
    };
  } catch (err) {
    logger.error({
      msg: 'API_KEY_VERIFY_FAILED',
      code: (err as { code?: unknown } | null)?.code ?? null,
    });
    return null;
  }
}

/**
 * Required API key plugin
 * Returns 401 if API key is missing or invalid
 */
export const requireApiKey = new Elysia({ name: 'require-api-key' })
  // 'scoped' is REQUIRED: Elysia hooks/derive are local by default, so a
  // hook-only plugin never applies to the routes of the instance that .use()s
  // it. Without this, requireApiKey was silently inert and
  // /v1/internal/release-post was unauthenticated (bead -4ru, 2026-07-14).
  .derive({ as: 'scoped' }, async ({ request, set }) => {
    const authHeader = request.headers.get('authorization');
    const apiKey = await verifyApiKey(authHeader);

    if (!apiKey) {
      set.status = 401;
      return {
        apiKey: null,
        error: { error: 'Missing or invalid API key' },
      };
    }

    return { apiKey, error: null };
  })
  .onBeforeHandle({ as: 'scoped' }, ({ apiKey: _apiKey, error, set }) => {
    if (error) {
      set.status = 401;
      return error;
    }
  });

/**
 * Check if API key has a specific permission
 */
export function hasPermission(permission: string) {
  return (
    new Elysia({ name: `has-permission-${permission}` })
      // 'scoped' is REQUIRED — see requireApiKey above.
      .onBeforeHandle({ as: 'scoped' }, (context) => {
        // `apiKey` is supplied by requireApiKey when this plugin is composed into
        // a route. Keep that dependency explicit without weakening the payload type.
        const { set } = context;
        const apiKey = (context as typeof context & { apiKey?: ApiKeyPayload | null }).apiKey;
        if (!apiKey) {
          set.status = 401;
          return { error: 'Unauthorized' };
        }

        if (!apiKey.permissions.includes(permission) && !apiKey.permissions.includes('*')) {
          set.status = 403;
          return { error: 'Forbidden' };
        }
      })
  );
}

/**
 * Generate a new API key (returns the raw key - store this securely!)
 */
export function generateApiKey(): { key: string; hash: string } {
  // Generate a secure random key with prefix for identification
  const rawKey = `ir_blog_${crypto.randomBytes(32).toString('base64url')}`;
  const hash = hashApiKey(rawKey);
  return { key: rawKey, hash };
}
