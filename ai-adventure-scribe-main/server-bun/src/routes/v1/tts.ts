import { Elysia, t } from 'elysia';

import { VOICE_REQUEST_TEXT_MAX } from '../../../../shared/voice-request.js';
import { logger } from '../../lib/logger.js';
import { resolveUserPlanStrict } from '../../lib/user-plan.js';
import { requireAuth } from '../../middleware/auth.js';
import { planRateLimit } from '../../middleware/rate-limit.js';
import { AIUsageService, voiceQuotaUnits } from '../../services/ai-usage-service.js';
import {
  createElevenLabsVoiceProvider,
  resolveVoiceSynthesisProvider,
  selectedVoiceProviderId,
  voiceUpstreamFailure,
  type VoiceSynthesisProvider,
} from '../../services/voice/voice-synthesis-provider.js';

const VOICE_TIMEOUT_MS = 120_000;

// Give an overlapping synthesis a chance to finish within the client's 10s deadline.
const CONFLICT_WAIT_MS = 250;

/**
 * #1941: how long the provider may stay silent before a client that leaves counts as the
 * provider's fault. The client gives up on its own 10 s after the click; most of that is
 * spent here. The provider answers a healthy call much sooner.
 */
const PROVIDER_STALL_MS = 8_000;

/**
 * #1941: how long the provider may take over one clip in total. The client drops a clip that is
 * not complete after 60 s, and nobody hears it.
 */
const PROVIDER_SLOW_CLIP_MS = 50_000;

/**
 * #1941: passes the provider's clip on, and calls `onLost` once when it does not arrive in full
 * and the provider is the cause: it broke off, sent nothing, fell silent, or was too slow. Only
 * the time in which this side waits for the provider counts, so a client that reads slowly, or
 * leaves a healthy clip, does not make a clip lost.
 */
function watchClip(
  body: ReadableStream<Uint8Array>,
  request: Request,
  sentAt: number,
  onLost: (clip: { bytes: number; silentMs: number; waitedMs: number }) => Promise<void>,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let bytes = 0;
  let waitedMs = 0;
  // The wait for the first bytes began when the call was sent, as on the client.
  let waitingSince: number | null = sentAt;
  let over = false;

  const finish = async (end: 'complete' | 'broken' | 'stopped'): Promise<void> => {
    if (over) return;
    over = true;
    const silentMs = waitingSince === null ? 0 : Date.now() - waitingSince;
    const lost =
      end === 'broken' ||
      (end === 'complete' && bytes === 0) ||
      (end === 'stopped' &&
        (silentMs >= PROVIDER_STALL_MS || waitedMs + silentMs >= PROVIDER_SLOW_CLIP_MS));
    if (lost) await onLost({ bytes, silentMs, waitedMs: waitedMs + silentMs });
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const since = (waitingSince ??= Date.now());
      try {
        const { done, value } = await reader.read();
        waitedMs += Date.now() - since;
        waitingSince = null;
        if (done) {
          await finish('complete');
          controller.close();
          return;
        }
        bytes += value.byteLength;
        controller.enqueue(value);
      } catch (error) {
        // Our own time limit is not a break: a client that does not read runs into it too.
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        await finish(request.signal.aborted || timedOut ? 'stopped' : 'broken');
        controller.error(error);
      }
    },
    async cancel(reason) {
      await finish('stopped');
      await reader.cancel(reason);
    },
  });
}

async function upstreamExcerpt(
  response: Response,
  secrets: (string | undefined)[],
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  // Include enough lookahead to redact a credential crossing the excerpt boundary.
  const limit = 1200 + Math.max(...secrets.map((value) => value?.length ?? 0));
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, limit * 4), { stream: true });
    }
    text += decoder.decode();
  } catch {
    return '[unreadable]';
  } finally {
    void reader.cancel().catch(() => {});
  }
  for (const secret of secrets) {
    if (secret) text = text.replaceAll(secret, '[redacted]');
  }
  return Array.from(
    text
      .replace(
        /(["']?(?:(?:user|session|character)[_-]?id|(?:xi[_-]?)?api[_-]?key|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,}\n]+)/gi,
        '$1[redacted]',
      )
      .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, '[redacted]'),
  )
    .slice(0, 300)
    .join('');
}

type TtsFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const ttsRequestSchema = t.Object({
  // The client splits longer text into requests of this size (#1348).
  text: t.String({ minLength: 1, maxLength: VOICE_REQUEST_TEXT_MAX }),
  // Absent for voices that are not tied to a game session (previews, tools).
  sessionId: t.Optional(t.String({ maxLength: 255 })),
  // Accepted so existing clients keep validating; the server pins the model (#2158).
  model_id: t.Optional(t.String({ maxLength: 100 })),
  voice_settings: t.Optional(
    t.Object({
      stability: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
      similarity_boost: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
      style: t.Optional(t.Number({ minimum: 0, maximum: 1 })),
      use_speaker_boost: t.Optional(t.Boolean()),
    }),
  ),
});

export interface TtsRouteOptions {
  auth?: typeof requireAuth;
  rateLimit?: ReturnType<typeof planRateLimit>;
  usageService?: Pick<
    typeof AIUsageService,
    | 'assertUsageStoreAvailable'
    | 'checkQuotaAndConsume'
    | 'getQuotaStatus'
    | 'recordProviderUsage'
    | 'refundQuota'
  >;
  fetchImpl?: TtsFetch;
  /** Defaults to ElevenLabs. Tests pass a stand-in host here. */
  providers?: readonly VoiceSynthesisProvider[];
  /** Defaults to VOICE_SYNTHESIS_PROVIDER, then elevenlabs. */
  providerId?: string;
}

/**
 * Authenticated ElevenLabs proxy.
 *
 * The browser sends only the user's access token and synthesis parameters.
 * The provider credential is read from the Bun process environment and never
 * crosses the HTTP boundary to the client.
 */
export function createTtsRoutes(options: TtsRouteOptions = {}) {
  const auth = options.auth ?? requireAuth;
  const rateLimit = options.rateLimit ?? planRateLimit('voice');
  const usageService = options.usageService ?? AIUsageService;
  const providers = options.providers ?? [createElevenLabsVoiceProvider()];

  return (
    new Elysia({ prefix: '/v1/ai-proxy' })
      // Auth must run before the limiter so planRateLimit can use the user bucket.
      .use(auth)
      .use(rateLimit)
      .post(
        '/voice/:voiceId',
        async ({ params, body, set, user, request }) => {
          const characters = body.text.length;
          const { sessionId, model_id: _clientModelId, ...providerBody } = body;
          // Fail-fast read before the provider call. The atomic reserve below
          // is the gate: the pre-check alone cannot stop a parallel request
          // (#1789).
          const units = voiceQuotaUnits(characters);
          // #1344: the plan on the request is lenient (authenticateRequest fails open
          // to 'free'). Resolve strictly once, before any quota check or charge: a DB
          // blip is a 503, never a 429/402 against the free limit for a paying player,
          // and never a usage row under plan='free'.
          let plan: string;
          try {
            plan = await resolveUserPlanStrict(user.userId);
          } catch (err) {
            logger.error({ msg: 'TTS_PLAN_LOOKUP_ERROR', error: err });
            set.status = 503;
            return { error: 'Plan lookup unavailable' };
          }
          await usageService.assertUsageStoreAvailable();
          const quota = await usageService.getQuotaStatus({
            userId: user.userId,
            plan,
            type: 'voice',
          });
          if (quota.remaining < units) {
            set.status = 429;
            return { error: 'Voice quota exceeded' };
          }

          const providerId = options.providerId ?? selectedVoiceProviderId();
          const provider = resolveVoiceSynthesisProvider(providerId, providers);
          const apiKey = provider?.credential() ?? null;
          if (!provider || !apiKey) {
            set.status = 503;
            return { error: 'Voice service unavailable' };
          }
          const modelId = provider.modelId();

          // #1789: reserve the charge BEFORE the provider call. Two parallel
          // requests can both pass the getQuotaStatus read above, both reach
          // ElevenLabs, and both incur provider cost. checkQuotaAndConsume is
          // the atomic gate (advisory lock + guarded insert in the service):
          // the request that loses the race is refused here, before any
          // provider call. A throw here is ambiguous — the consume may have
          // committed with a lost ack (see memory-extraction-job.ts) — so it
          // is logged for reconciliation and rethrown to 503 (http-pipeline)
          // with no refund and no retry: blindly refunding could grant free
          // units.
          let reservation;
          try {
            reservation = await usageService.checkQuotaAndConsume({
              userId: user.userId,
              plan,
              type: 'voice',
              units,
            });
          } catch (error) {
            logger.error({
              msg: 'TTS_VOICE_RESERVE_AMBIGUOUS',
              error: error instanceof Error ? error.message : error,
              userId: user.userId,
              units,
            });
            throw error;
          }
          if (!reservation.allowed) {
            set.status = 429;
            return { error: 'Voice quota exceeded' };
          }

          // Give the reservation back when the provider call fails, so the
          // user is not charged for a clip that never arrived. A refund
          // failure is logged, never fatal: the response is already degraded
          // (#350 pattern in llm.ts). The guard makes the release at-most-once
          // even if a future edit adds a second call site. The refund carries
          // the reservation's pinned period key (#1804): a month rollover
          // between the reserve and this release must not move the refund
          // into the new period.
          let released = false;
          const releaseReservation = async (): Promise<void> => {
            if (released) return;
            released = true;
            try {
              await usageService.refundQuota({
                userId: user.userId,
                plan,
                type: 'voice',
                units,
                periodStart: reservation.periodStart,
              });
            } catch (error) {
              logger.error({
                msg: 'TTS_VOICE_REFUND_FAILED',
                error: error instanceof Error ? error.message : error,
                userId: user.userId,
              });
            }
          };

          // Recording is not part of the provider try. A thrown insert must not
          // turn a successful ElevenLabs response into a 503. The charge
          // detail carries the reservation's pinned period key (#1804) so the
          // cost lands in the period the units were charged in.
          const recordUsage = async (): Promise<void> => {
            try {
              await usageService.recordProviderUsage({
                userId: user.userId,
                plan,
                type: 'voice',
                provider: provider.id,
                model: modelId,
                inputTokens: characters,
                outputTokens: 0,
                costUsd: provider.costUsd(characters),
                sessionId,
                periodStart: reservation.periodStart,
              });
            } catch (error) {
              logger.warn({
                msg: 'TTS_USAGE_RECORD_FAILED',
                error: error instanceof Error ? error.message : error,
                userId: user.userId,
              });
            }
          };

          let retriedConflict = false;
          /** When the first call was sent. A retry does not start this clock again. */
          let firstSentAt: number | null = null;
          let waitingForAnswer = false;
          const synthesize = async (voiceId: string): Promise<Response> => {
            for (;;) {
              request.signal.throwIfAborted();
              firstSentAt ??= Date.now();
              waitingForAnswer = true;
              const response = await (options.fetchImpl ?? globalThis.fetch)(
                provider.requestUrl(voiceId),
                {
                  method: 'POST',
                  headers: provider.headers(apiKey),
                  // #1941: a client that leaves ends the provider call too.
                  signal: AbortSignal.any([request.signal, AbortSignal.timeout(VOICE_TIMEOUT_MS)]),
                  body: JSON.stringify({ ...providerBody, model_id: modelId }),
                },
              );
              waitingForAnswer = false;
              if (response.ok) return response;
              logger.warn({
                msg: 'TTS_UPSTREAM_RESPONSE',
                upstreamStatus: response.status,
                body: await upstreamExcerpt(response, [apiKey, user.userId, sessionId]),
              });
              if (response.status !== 409 || retriedConflict) return response;
              retriedConflict = true;
              await new Promise((resolve) => setTimeout(resolve, CONFLICT_WAIT_MS));
            }
          };
          // #1941: the client left before the provider answered. No call sent, or a provider
          // that was silent for PROVIDER_STALL_MS: the units go back. A call cut off sooner
          // stays charged, as before: the provider may bill it, and a refund would let a
          // caller send and cancel calls without end.
          const clientLeft = async (voiceId: string): Promise<{ error: string }> => {
            const waitedMs =
              waitingForAnswer && firstSentAt !== null ? Date.now() - firstSentAt : null;
            const charged = waitedMs !== null && waitedMs < PROVIDER_STALL_MS;
            if (charged) await recordUsage();
            else await releaseReservation();
            logger.warn({
              msg: 'TTS_CLIENT_LEFT',
              userId: user.userId,
              voiceId,
              characters,
              waitedMs,
              charged,
            });
            set.status = 499;
            return { error: 'Client closed the request' };
          };
          const fetchFailed = async (
            error: unknown,
            voiceId: string,
          ): Promise<{ error: string }> => {
            if (request.signal.aborted) return clientLeft(voiceId);
            // #1789: the provider call never ran, so the reservation goes back.
            await releaseReservation();
            // #1348: the proxy never logged provider failures, so a run of
            // 502s could not be told apart from a quota or a bad voice.
            logger.error({
              msg: 'TTS_UPSTREAM_FETCH_ERROR',
              error: error instanceof Error ? error.message : error,
              userId: user.userId,
              voiceId,
            });
            set.status = 503;
            return { error: 'Voice service unavailable' };
          };

          let attemptedVoiceId = params.voiceId;
          let upstream: Response;
          try {
            upstream = await synthesize(params.voiceId);
          } catch (error) {
            return fetchFailed(error, params.voiceId);
          }

          // #1406: an upstream 404 means the voice id is not on the
          // account's ElevenLabs "My Voices" list, so the server answers
          // 502 and the client falls back to Standard silently. Log the id
          // so the next run is visible, and retry once with the fallback
          // voice when one is configured (and different from the requested
          // id — retrying the same id would repeat the same 404).
          if (upstream.status === 404) {
            logger.error({
              msg: 'TTS_VOICE_NOT_FOUND',
              upstreamStatus: upstream.status,
              voiceId: params.voiceId,
            });
            const fallbackVoiceId = provider.fallbackVoiceId();
            if (fallbackVoiceId && fallbackVoiceId !== params.voiceId) {
              attemptedVoiceId = fallbackVoiceId;
              try {
                upstream = await synthesize(fallbackVoiceId);
              } catch (error) {
                return fetchFailed(error, fallbackVoiceId);
              }
              if (upstream.status === 404) {
                logger.error({
                  msg: 'TTS_VOICE_NOT_FOUND',
                  upstreamStatus: upstream.status,
                  voiceId: fallbackVoiceId,
                });
              }
            }
          }

          if (!upstream.ok) {
            // #1789: no usable clip, so the reservation goes back.
            await releaseReservation();
            // A provider 404 stays 502 with code voice_not_found. A provider
            // 5xx stays 503 with code provider_unavailable. Other 4xx stay 502
            // with code provider_rejected. The client reads `code`.
            const failure = voiceUpstreamFailure(upstream.status);
            logger.error({
              msg: 'TTS_UPSTREAM_ERROR',
              upstreamStatus: upstream.status,
              status: failure.status,
              code: failure.code,
              voiceId: attemptedVoiceId,
            });
            set.status = failure.status;
            return { error: 'Voice request failed', code: failure.code };
          }

          // The reservation made before the provider call stands as the charge
          // (#1789), unless the provider does not finish the clip (#1941). The
          // cost row stays: the provider may bill what it made.

          await recordUsage();

          const audio = watchClip(
            upstream.body ?? new Blob([]).stream(),
            request,
            firstSentAt ?? Date.now(),
            async (clip) => {
              await releaseReservation();
              logger.warn({
                msg: 'TTS_CLIP_LOST',
                userId: user.userId,
                voiceId: attemptedVoiceId,
                characters,
                ...clip,
              });
            },
          );

          return new Response(audio, {
            status: 200,
            headers: {
              'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
              'Cache-Control': 'private, max-age=3600',
            },
          });
        },
        { body: ttsRequestSchema },
      )
  );
}

export const ttsRoutes = createTtsRoutes();
