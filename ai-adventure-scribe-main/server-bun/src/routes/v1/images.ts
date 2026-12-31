/**
 * Image Generation Routes for Elysia
 *
 * Provides image generation API endpoints:
 * - GET /v1/images/quota - Get current quota status
 * - POST /v1/images/generate - Generate image via OpenRouter
 * - PATCH /v1/images/message/:id/images - Append image to message
 *
 * Ported from /server/src/routes/v1/images.ts
 */

import { Elysia, t } from 'elysia';

import { sql } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';
import { resolveUserPlanStrict } from '../../lib/user-plan.js';
import { planRateLimit } from '../../middleware/rate-limit.js';
import { requireUserAuth, resolveUser } from '../../middleware/require-user-auth.js';
import { AIUsageService } from '../../services/ai-usage-service.js';
import { createUpstreamModelErrorBody } from '../../services/llm-errors.js';
import { isProviderKeyLimitError } from '../../services/llm-key-limit.js';
import { getCircuitBreaker, CircuitOpenError } from '../../utils/circuit-breaker.js';

const IMAGE_PROVIDER_TIMEOUT_MS = 120_000;
const MAX_PROMPT_LENGTH = 4_000;
const MAX_REFERENCE_IMAGE_BYTES = 5 * 1024 * 1024;

export function estimateBase64Bytes(value: string): number {
  const base64 = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
  return (
    Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
  );
}

/**
 * Helper to find URL-like string
 */
const firstUrlLike = (val: any): string | null => {
  if (!val) return null;
  if (typeof val === 'string' && /^https?:\/\//i.test(val)) return val;
  if (typeof val === 'object' && typeof val.url === 'string') return val.url;
  return null;
};

/**
 * Helper to find data URI
 */
const firstDataUriLike = (val: any): string | null => {
  if (typeof val === 'string' && val.startsWith('data:image/')) return val;
  return null;
};

/**
 * Extract image from OpenRouter response message
 */
const extractFromMessage = (msg: any): string | null => {
  if (!msg) return null;

  // If array, try each
  if (Array.isArray(msg)) {
    for (const it of msg) {
      const nested = extractFromMessage(it);
      if (nested) return nested;
    }
  }

  // images array
  if (Array.isArray(msg?.images)) {
    for (const it of msg.images) {
      const u =
        firstUrlLike(it?.image_url) ||
        firstUrlLike(it?.url) ||
        firstDataUriLike(it?.image) ||
        firstDataUriLike(it?.data);
      if (u) return u;
    }
  }

  // content array
  if (Array.isArray(msg?.content)) {
    for (const p of msg.content) {
      if (p && typeof p === 'object') {
        if (['image', 'image_url', 'output_image'].includes(String(p.type || '').toLowerCase())) {
          const u =
            firstUrlLike(p?.image_url) ||
            firstUrlLike(p?.url) ||
            firstDataUriLike(p?.image) ||
            firstDataUriLike(p?.data);
          if (u) return u;
        }
        const nested = extractFromMessage(p);
        if (nested) return nested;
      } else if (typeof p === 'string') {
        const d = firstDataUriLike(p);
        if (d) return d;
        const m = p.match(/https?:\/\/\S+\.(?:png|jpe?g|webp|gif)/i);
        if (m) return m[0];
      }
    }
  }

  // string content
  if (typeof msg?.content === 'string') {
    const d = firstDataUriLike(msg.content);
    if (d) return d;
    const m = msg.content.match(/https?:\/\/\S+\.(?:png|jpe?g|webp|gif)/i);
    if (m) return m[0];
  }

  // simple fields
  const simple =
    firstUrlLike(msg?.image_url) || firstDataUriLike(msg?.image) || firstUrlLike(msg?.url);
  if (simple) return simple;

  // tool calls / attachments / nested
  if (Array.isArray(msg?.tool_calls)) {
    for (const tc of msg.tool_calls) {
      const nested = extractFromMessage(tc);
      if (nested) return nested;
    }
  }
  if (Array.isArray(msg?.attachments)) {
    for (const a of msg.attachments) {
      const nested = extractFromMessage(a);
      if (nested) return nested;
    }
  }

  return null;
};

/**
 * Normalize a dialogue_history.images value to an array. The PATCH's raw-sql
 * UPDATE...RETURNING hands back jsonb as a string under postgres.js 3.4.9
 * (verified: the SELECT read parses, the RETURNING read does not), while
 * drizzle selects parse it. Without this, the PATCH response returns a string
 * where callers expect the images array (#1371).
 */
function parseImageArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export const imageRoutes = new Elysia({ prefix: '/v1/images' })
  .use(resolveUser)
  .use(planRateLimit('images'))
  .use(requireUserAuth)

  /**
   * Get image quota status
   * GET /v1/images/quota
   */
  .get('/quota', async ({ user, set }) => {
    try {
      const quotaStatus = await AIUsageService.getQuotaStatus({
        userId: user.userId,
        plan: user.plan,
        type: 'image',
      });
      return quotaStatus;
    } catch (err) {
      logger.error({ msg: 'IMAGE_QUOTA_ERROR', error: err });
      set.status = 500;
      return { error: 'Failed to fetch quota status' };
    }
  })

  /**
   * Generate image via OpenRouter
   * POST /v1/images/generate
   */
  .post(
    '/generate',
    async ({ user, body, set }) => {
      const { prompt, referenceImages, sessionId } = body || {};

      if (!prompt || typeof prompt !== 'string') {
        set.status = 400;
        return { error: 'Missing prompt' };
      }
      if (prompt.length > MAX_PROMPT_LENGTH) {
        set.status = 400;
        return { error: `Prompt must be ${MAX_PROMPT_LENGTH} characters or fewer` };
      }
      if (
        referenceImages?.some(
          (image: string) => estimateBase64Bytes(image) > MAX_REFERENCE_IMAGE_BYTES,
        )
      ) {
        set.status = 400;
        return { error: 'Each reference image must be 5 MB or smaller' };
      }

      const userId = user.userId;
      // #1344: the plan on the request is lenient (authenticateRequest fails open
      // to 'free'), so re-resolve strictly before the quota check: a DB blip is a
      // 503, never a 402 against the free limit for a paying player.
      let plan: string;
      try {
        plan = await resolveUserPlanStrict(userId);
      } catch (err) {
        logger.error({ msg: 'IMAGES_PLAN_LOOKUP_ERROR', error: err });
        set.status = 503;
        return { error: 'Plan lookup unavailable', counted: false };
      }

      // Nothing to count when no call can be made.
      try {
        getCircuitBreaker('images:openrouter').allowOrThrow();
      } catch (e) {
        if (!(e instanceof CircuitOpenError)) throw e;
        set.status = 503;
        set.headers['Retry-After'] = String(Math.max(1, e.retryAfterSec));
        return { error: 'Provider temporarily unavailable', counted: false };
      }
      const apiKey = process.env.OPENROUTER_API_KEY;
      if (!apiKey) {
        set.status = 500;
        return { error: 'Service unavailable', counted: false };
      }

      // The picture is counted before the provider call, so requests at the same time cannot pass
      // the limit, and an answer that holds no picture has its cost on the count too.
      const quota = await AIUsageService.checkQuotaAndConsume({
        userId,
        plan,
        type: 'image',
        units: 1,
      });
      if (quota.failuresReached) {
        logger.warn({ msg: 'IMAGE_FAILURES_REACHED', userId });
        set.status = 429;
        return { error: 'Too many pictures failed today', counted: false };
      }
      if (!quota.allowed) {
        set.status = 402;
        set.headers['Retry-After'] = String(
          Math.max(1, Math.ceil((new Date(quota.resetAt).getTime() - Date.now()) / 1000)),
        );
        return {
          error: 'AI quota exceeded',
          remaining: quota.remaining,
          resetAt: quota.resetAt,
          plan,
          counted: false,
        };
      }
      // A picture that never came is always given back (#2676, #2373). The answer says so in
      // `counted`, because only the server knows. A dead provider key costs nothing, so it is not
      // one of the player's failed calls.
      const giveBack = async (keyLimit = false): Promise<{ counted: boolean }> => {
        const unit = { userId, plan, type: 'image' as const, periodStart: quota.periodStart };
        try {
          if (keyLimit) await AIUsageService.refundQuota(unit);
          else await AIUsageService.refundOutage(unit);
          return { counted: false };
        } catch (error) {
          logger.error({ msg: 'IMAGE_REFUND_FAILED', userId, error });
          return { counted: true };
        }
      };

      // #2157/#2158: the image model is server-controlled. gemini-2.5-flash-image
      // retires on 2026-10-02; Nano Banana 2 keeps reference-image support.
      const imageModel = process.env.OPENROUTER_IMAGE_MODEL || 'google/gemini-3.1-flash-image';

      let image: string;
      let inputTokens = 0;
      let outputTokens = 0;
      let imageOutputTokens: number | undefined;
      let cachedInputTokens: number | undefined;
      let cacheWriteTokens: number | undefined;
      try {
        const breaker = getCircuitBreaker('images:openrouter');

        // Build message content based on whether we have reference images
        let content: any = prompt;
        if (referenceImages && Array.isArray(referenceImages) && referenceImages.length > 0) {
          content = [
            { type: 'text', text: prompt },
            ...referenceImages.map((img: string) => ({
              type: 'image_url',
              image_url: { url: `data:image/png;base64,${img}` },
            })),
          ];
        }

        const reqBody = {
          model: imageModel,
          messages: [{ role: 'user', content }],
          modalities: ['image', 'text'],
          max_tokens: 2048,
          temperature: 0.7,
        } as any;

        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': process.env.APP_ORIGIN || 'http://localhost:3000',
            'X-Title': 'AI Adventure Scribe',
          },
          body: JSON.stringify(reqBody),
          signal: AbortSignal.timeout(IMAGE_PROVIDER_TIMEOUT_MS),
        });

        if (!response.ok) {
          const errText = await response.text();
          const status = response.status;
          const upstreamError = createUpstreamModelErrorBody('openrouter', imageModel, status);
          logger.error({ msg: 'IMAGE_OPENROUTER_ERROR', ...upstreamError, errText });
          breaker.onFailure();
          const given = await giveBack(isProviderKeyLimitError({ upstreamStatus: status }));
          set.status = 502;
          return { ...upstreamError, ...given };
        }

        breaker.onSuccess();

        // OpenRouter image-capable chat completion response (robust extraction)
        type ORImageResp = {
          choices?: { message?: any }[];
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
            completion_tokens_details?: { image_tokens?: number };
          };
          [k: string]: any;
        };
        const data = (await response.json()) as ORImageResp;

        inputTokens = data.usage?.prompt_tokens ?? 0;
        outputTokens = data.usage?.completion_tokens ?? 0;
        imageOutputTokens = data.usage?.completion_tokens_details?.image_tokens;
        cachedInputTokens = data.usage?.prompt_tokens_details?.cached_tokens;
        cacheWriteTokens = data.usage?.prompt_tokens_details?.cache_write_tokens;

        const choice = data.choices?.[0];
        const imageRef = extractFromMessage(choice?.message) || extractFromMessage(data);

        if (!imageRef) {
          logger.warn({
            msg: 'IMAGE_NO_DATA',
            details: 'OpenRouter parsing found no image fields',
          });
          const given = await giveBack();
          set.status = 502;
          return { error: 'No image data in provider response', ...given };
        }

        // Normalize to base64
        if (imageRef.startsWith('data:image/')) {
          const idx = imageRef.indexOf('base64,');
          image = idx !== -1 ? imageRef.substring(idx + 7) : '';
        } else {
          // Otherwise assume remote URL; fetch and convert
          try {
            const r2 = await fetch(imageRef, {
              signal: AbortSignal.timeout(IMAGE_PROVIDER_TIMEOUT_MS),
            });
            if (!r2.ok) {
              logger.warn({ msg: 'IMAGE_FETCH_FAILED', url: imageRef, status: r2.status });
              const given = await giveBack();
              set.status = 502;
              return { error: 'Failed to fetch image from provider', ...given };
            }
            image = Buffer.from(await r2.arrayBuffer()).toString('base64');
          } catch (fetchErr) {
            logger.error({ msg: 'IMAGE_FETCH_ERROR', url: imageRef, error: fetchErr });
            const given = await giveBack();
            set.status = 502;
            return { error: 'Error retrieving image from provider', ...given };
          }
        }
      } catch (e) {
        logger.error({ msg: 'IMAGE_ERROR', error: e });
        const given = await giveBack();
        if (e instanceof DOMException && e.name === 'TimeoutError') {
          getCircuitBreaker('images:openrouter').onFailure();
          set.status = 503;
          set.headers['Retry-After'] = '1';
          return { error: 'Image provider timed out; retry the request', ...given };
        }
        set.status = 500;
        return { error: 'Image generation failed', ...given };
      }

      // An empty image is not a usable result (#2676).
      if (!image) {
        const given = await giveBack();
        set.status = 502;
        return { error: 'No image data in provider response', ...given };
      }

      // Recording is not part of the provider try. A thrown insert must not turn a
      // successful image into a 500 (#2270, same as tts.ts in #2242).
      try {
        await AIUsageService.recordProviderUsage({
          userId,
          plan,
          type: 'image',
          provider: 'openrouter',
          model: imageModel,
          inputTokens,
          outputTokens,
          imageOutputTokens,
          cachedInputTokens,
          cacheWriteTokens,
          sessionId,
          periodStart: quota.periodStart,
        });
      } catch (error) {
        logger.warn({
          msg: 'IMAGE_USAGE_RECORD_FAILED',
          error: error instanceof Error ? error.message : error,
          userId,
        });
      }

      return { image };
    },
    {
      body: t.Object({
        prompt: t.String(),
        model: t.Optional(t.String()),
        // Absent for portraits and covers that are not part of a game session.
        sessionId: t.Optional(t.String({ maxLength: 255 })),
        referenceImages: t.Optional(t.Array(t.String(), { maxItems: 4 })),
      }),
    },
  )

  /**
   * Append a generated image record to a dialogue_history message
   * PATCH /v1/images/message/:id/images
   */
  .patch(
    '/message/:id/images',
    async ({ user, params, body, set }) => {
      const { id } = params;
      const userId = user.userId;

      const image = {
        url: String(body?.url || ''),
        prompt: typeof body?.prompt === 'string' ? body.prompt : undefined,
        model: typeof body?.model === 'string' ? body.model : undefined,
        createdAt: new Date().toISOString(),
      } as any;

      if (!id || !image.url) {
        set.status = 400;
        return { error: 'Missing id or image url' };
      }

      try {
        logger.info({ msg: 'IMAGE_PATCH_START', messageId: id, userId });

        // Fetch message only if ownership through session/campaign/character can be proven.
        const accessibleMessage = await sql`
          SELECT dh.id, dh.images, dh.session_id
          FROM dialogue_history dh
          INNER JOIN game_sessions gs ON gs.id = dh.session_id
          LEFT JOIN campaigns c ON c.id = gs.campaign_id
          LEFT JOIN characters ch ON ch.id = gs.character_id
          WHERE dh.id = ${id}
            AND (
              c.user_id = ${userId}
              OR ch.user_id = ${userId}
              OR ch.owner_id = ${userId}
            )
          LIMIT 1
        `;

        if (!accessibleMessage || accessibleMessage.length === 0) {
          logger.warn({ msg: 'IMAGE_PATCH_NOT_FOUND_OR_DENIED', messageId: id, userId });
          set.status = 404;
          return { error: 'Message not found' };
        }

        const message = accessibleMessage[0];
        logger.info({ msg: 'IMAGE_PATCH_ACCESS_VERIFIED', sessionId: message.session_id });

        // Prepare updated images array (max 5)
        const currentImages = parseImageArray(message.images);
        const updated = [...currentImages, image].slice(-5);

        // Update the message
        const result = await sql`
          UPDATE dialogue_history
          SET images = ${JSON.stringify(updated)}::jsonb, updated_at = NOW()
          WHERE id = ${id}
            AND session_id = ${message.session_id}
            AND EXISTS (
              SELECT 1
              FROM game_sessions gs
              LEFT JOIN campaigns c ON c.id = gs.campaign_id
              LEFT JOIN characters ch ON ch.id = gs.character_id
              WHERE gs.id = dialogue_history.session_id
                AND (
                  c.user_id = ${userId}
                  OR ch.user_id = ${userId}
                  OR ch.owner_id = ${userId}
                )
            )
          RETURNING images
        `;

        if (!result || result.length === 0) {
          logger.warn({ msg: 'IMAGE_PATCH_UPDATE_MISSED', messageId: id });
          set.status = 404;
          return { error: 'Message not found' };
        }

        logger.info({ msg: 'IMAGE_PATCH_SUCCESS' });
        return { images: parseImageArray(result[0]?.images) };
      } catch (e) {
        logger.error({ msg: 'IMAGE_PATCH_ERROR', error: e });
        set.status = 500;
        return { error: 'Failed to append image' };
      }
    },
    {
      body: t.Object({
        url: t.String(),
        prompt: t.Optional(t.String()),
        model: t.Optional(t.String()),
      }),
    },
  );
