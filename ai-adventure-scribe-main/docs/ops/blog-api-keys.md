# Blog API keys: make, rotate, revoke (#1997)

The patch-notes pipeline (Muse) writes blog posts with an API key instead of a person's login.
This page explains how a key is made, handed over, rotated and revoked.

**The rule:** a key value is made on the server and goes to Muse through the secure vault.
It never goes in chat, a PR, an issue comment, a log, a commit, or anywhere in this repo.
If a key value shows up in any of those places, revoke it (below) and make a new one.

## What a key can do

Keys live in the `blog_api_keys` table. Only the SHA-256 hash is stored, never the key itself.

A key works on the blog post write routes only:

- `POST /v1/blog/posts`
- `PUT /v1/blog/posts/:postId`
- `DELETE /v1/blog/posts/:postId`

The code is in `server-bun/src/routes/v1/blog/post-write-auth.ts`.

Send the key as `Authorization: Bearer <key>`. Keys start with `ir_blog_`.

| Permission string | Allows |
| --- | --- |
| `blog_patch_notes:create` | create a post |
| `blog_patch_notes:update` | edit a post, including pulling it back to `draft` or `archived` |
| `blog_patch_notes:delete` | delete a post |

Even with all three permissions, a key:

- only touches posts whose **only** category is `patch-notes`. Any other post answers 404.
- must create with `categoryIds` set to exactly the patch-notes category, and may not move a post out of it.
- always writes as the system author, the `blog_authors` row named by the env var `BLOG_SYSTEM_AUTHOR_ID`. It may not set `authorId`.
- may not publish directly. `status: "published"` and `publishedAt` are refused.
  - It sends `scheduled` together with `scheduledFor`; `scheduled` without `scheduledFor` gets 400.
  - The server's scheduled publisher then publishes the post at that time. The publisher is `server-bun/src/services/blog-scheduled-publisher.ts` (PR #2003). It checks every 5 minutes against the database clock, and a due post that is picked up late still publishes. It is on in prod unless `BLOG_SCHEDULED_PUBLISH` is set to `0`, `false` or `off`.
  - To switch to review-first, the pipeline sends `draft` instead, and Rob publishes.
- may not rewrite a post once it is live. On a published post, the only allowed change is a pull: `status: "draft"` or `"archived"` and nothing else. A key DELETE returns 403 until the post is pulled.
- cannot clear `scheduledFor` on a scheduled post without changing its status (400). Send `status: "draft"` to cancel the schedule.
- may set `featuredImageUrl` only on hosts in `BLOG_KEY_IMAGE_HOSTS` and `canonicalUrl` only on hosts in `BLOG_KEY_CANONICAL_HOSTS`. Configure comma-separated exact hostnames without schemes, ports, paths or wildcards. Use HTTPS without credentials or a non-default port. Missing lists deny non-null URLs for that field. Omit the field to leave it unchanged or use null to clear it.
- must send `categoryIds` with exactly one id, the patch-notes category. A repeated id is refused.
- cannot reach categories, media, users, settings or any other route.

`*` does **not** grant blog write access. The older `create_release_post` permission (used by `/v1/internal/release-post`) does not grant it either.

A wrong, expired or disabled key gets `401 {"error":"Unauthorized"}` with no other detail. Ten failed key attempts from one client in 15 minutes get `429` until the window ends.

The limiter tells clients apart by IP. Unless `TRUST_PROXY_HEADERS` is set behind the proxy, every client counts as the same `unknown` IP. In that case, a burst of bad keys from anyone also pauses the pipeline's key for up to 15 minutes.

### One-time setup the routes need

Both of these are prod data or config changes, so they need Rob's typed line. When this page was last checked (2026-12-14), both were already in place: the `patch-notes` category row exists, and `BLOG_SYSTEM_AUTHOR_ID` names an existing `blog_authors` row. Check them again before relying on them.

- A `blog_categories` row with slug `patch-notes`. A key will not create it.
- `BLOG_SYSTEM_AUTHOR_ID` set in the server env to an existing `blog_authors.id`, followed by a server restart.

If either is missing, a key's requests fail with 500 and the server logs `BLOG_PATCH_NOTES_CATEGORY_MISSING`, or the response says `Blog system author is not configured`.

## Schedule the first patch-notes post

1. In the pipeline, load `BLOG_PATCH_NOTES_API_KEY` from the vault with create and update permissions. Use the category UUID for `PATCH_NOTES_CATEGORY_ID`, a unique lowercase hyphenated slug, and a future UTC timestamp ending in `Z` for `PATCH_NOTES_SCHEDULED_FOR`. These are pipeline variable names. The server supplies the author.
2. Send `POST /v1/blog/posts` with `Content-Type: application/json` and `Authorization: Bearer ${BLOG_PATCH_NOTES_API_KEY}`. Build the body with a JSON serializer so quotes and newlines in the notes are escaped.

   ```js
   const body = JSON.stringify({
     title: process.env.PATCH_NOTES_TITLE,
     slug: process.env.PATCH_NOTES_SLUG,
     content: process.env.PATCH_NOTES_CONTENT,
     status: 'scheduled',
     scheduledFor: process.env.PATCH_NOTES_SCHEDULED_FOR,
     categoryIds: [process.env.PATCH_NOTES_CATEGORY_ID],
   });
   ```

3. On **201**, save the returned `id` as `PATCH_NOTES_POST_ID` and check the scheduled time. On **409** (`Slug already exists`), the server creates no second post. Check the existing post before retrying. On **400**, correct the request fields, especially the slug and timestamp. On **403**, check the key permission and the single category ID. Omit author and publication fields and check any optional URLs against the host lists above.
4. To pull the post, send `PUT /v1/blog/posts/${PATCH_NOTES_POST_ID}` with the same headers and only `{"status":"archived"}`. Check for **200** and `status` equal to `archived`. This cancels a scheduled post or takes a live post down.

## Make a key (on the server)

Adding the row to prod is a prod data change and needs Rob's typed line first.

1. On the server, from `ai-adventure-scribe-main/server-bun/`, print a new key and its hash:

   ```bash
   bun -e "const { generateApiKey } = await import('./src/middleware/api-key.ts'); const k = generateApiKey(); console.log('KEY  ' + k.key); console.log('HASH ' + k.hash);"
   ```

   Run this in a terminal whose output is not logged or shared.
   - Put the `KEY` value straight into the secure vault entry for Muse.
   - Keep only the `HASH` value for step 2.
   - Clear the terminal afterwards.

2. Insert the row with the **hash**, never the key. Use the server's database connection:

   ```sql
   INSERT INTO blog_api_keys (name, key_hash, permissions, expires_at)
   VALUES ('patch-notes-pipeline-2026-12',
           '<HASH>',
           ARRAY['blog_patch_notes:create','blog_patch_notes:update','blog_patch_notes:delete'],
           now() + interval '90 days');
   ```

   Name the key by purpose and month, so the rotation step can tell keys apart. An expiry is strongly recommended.

3. Tell Muse that a new key is in the vault. Say only that; do not send the value.

## Check a key without seeing it

```sql
SELECT name, permissions, disabled, expires_at, last_used_at
  FROM blog_api_keys ORDER BY created_at DESC;
```

`last_used_at` is stamped each time a key is accepted. The stamp happens before the permission and scope checks, so a key that then gets 403 is stamped too. If the stamp itself fails, the request still goes through. Never select `key_hash` into a chat or a comment.

## Rotate

1. Make a new key, following the steps above.
2. Put it in the vault, then confirm `last_used_at` moves on the new row after Muse's next run.
3. Revoke the old key, as below.

Both keys work in the meantime, so the pipeline never stops.

## Revoke

```sql
UPDATE blog_api_keys SET disabled = true WHERE name = '<key name>';
```

The change takes effect on the next request, with no restart needed. A disabled row can stay for the record, or be deleted:

```sql
DELETE FROM blog_api_keys WHERE name = '<key name>';
```
