/**
 * The voice route speaks through a provider id. ElevenLabs stays the default.
 * A stand-in host proves launch can swap the call without a second quota formula.
 */
import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia, status } from 'elysia';

import type { VoiceSynthesisProvider } from '../../../services/voice/voice-synthesis-provider.js';
import type { TtsRouteOptions } from '../tts.js';

type TtsUsageService = NonNullable<TtsRouteOptions['usageService']>;

const envKeys = ['DATABASE_URL', 'NODE_ENV', 'ELEVENLABS_API_KEY', 'VOICE_SYNTHESIS_PROVIDER'];
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

Object.assign(process.env, {
  DATABASE_URL: 'postgres://test:test@localhost:5432/test',
  NODE_ENV: 'test',
  ELEVENLABS_API_KEY: 'server-test-provider-key',
});
delete process.env.VOICE_SYNTHESIS_PROVIDER;

mock.module('../../../lib/db.js', () => ({ sql: async () => [] }));
mock.module('../../../lib/env.js', () => ({ env: { WORKOS_CLIENT_ID: 'test-workos-client' } }));
mock.module('../../../lib/logger.js', () => ({
  logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));
mock.module('../../../lib/auth.js', () => ({
  authenticateRequest: async () => ({ user: null, error: 'Unauthorized' }),
}));
mock.module('../../../lib/user-plan.js', () => ({
  resolveUserPlanStrict: async () => 'pro',
}));
mock.module('../../../services/ai-usage-service.js', () => ({
  AIUsageService: {
    checkQuotaAndConsume: async () => ({ allowed: true }),
    assertUsageStoreAvailable: async () => {},
    getQuotaStatus: async () => ({ remaining: 54_000 }),
    recordProviderUsage: async () => {},
    refundQuota: async () => {},
  },
  elevenLabsCharacterCostUsd: (characters: number) => (characters * 0.05) / 1000,
  voiceQuotaUnits: (characters: number) => Math.max(0, Math.floor(characters)),
}));

const { createTtsRoutes } = await import('../tts.js');
const { createElevenLabsVoiceProvider, resolveVoiceSynthesisProvider, selectedVoiceProviderId } =
  await import('../../../services/voice/voice-synthesis-provider.js');

const testUsers: Record<string, string> = {
  'Bearer tts-provider-user': 'tts-provider-user',
};

const testAuth = new Elysia({ name: 'test-tts-provider-auth' }).resolve(
  { as: 'scoped' },
  ({ request }) => {
    const userId = testUsers[request.headers.get('authorization') || ''];
    if (!userId) return status(401, { error: 'Unauthorized' });
    return { user: { userId, email: `${userId}@example.test`, plan: 'pro' } };
  },
);

const quotaConsumes: Array<{ units?: number; type: string; userId: string; plan: string }> = [];
const providerUsage: Array<Record<string, unknown>> = [];
const fetched: Array<{ url: string; init?: RequestInit }> = [];

const hosted: VoiceSynthesisProvider = {
  id: 'hosted',
  modelId: () => 'hosted-model',
  credential: () => 'hosted-key',
  requestUrl: (voiceId) => `https://voice.example/hosted/${encodeURIComponent(voiceId)}`,
  headers: (credential) => ({
    Accept: 'audio/mpeg',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${credential}`,
  }),
  fallbackVoiceId: () => null,
  costUsd: () => 0,
};

const routeOptions: TtsRouteOptions = {
  auth: testAuth as unknown as TtsRouteOptions['auth'],
  rateLimit: new Elysia({
    name: 'test-tts-provider-limit',
  }) as unknown as TtsRouteOptions['rateLimit'],
  providers: [createElevenLabsVoiceProvider(), hosted],
  usageService: {
    assertUsageStoreAvailable: async () => {},
    getQuotaStatus: async () => ({ remaining: 1000 }),
    checkQuotaAndConsume: async (opts: Parameters<TtsUsageService['checkQuotaAndConsume']>[0]) => {
      quotaConsumes.push(opts);
      return {
        allowed: true,
        remaining: 1,
        resetAt: new Date().toISOString(),
        usageId: 1,
        periodStart: '2026-01-01',
      };
    },
    recordProviderUsage: async (opts: Parameters<TtsUsageService['recordProviderUsage']>[0]) => {
      providerUsage.push(opts);
    },
    refundQuota: async () => {},
  } as unknown as TtsRouteOptions['usageService'],
  fetchImpl: async (input, init) => {
    fetched.push({ url: String(input), init });
    const voiceId = String(input).split('/').at(-1);
    const statusCode = voiceId === 'missing-voice' ? 404 : 200;
    return new Response(statusCode === 200 ? 'audio-bytes' : 'missing', {
      status: statusCode,
      headers: { 'content-type': 'audio/mpeg' },
    });
  },
};

const app = new Elysia().use(createTtsRoutes(routeOptions));

beforeEach(() => {
  quotaConsumes.length = 0;
  providerUsage.length = 0;
  fetched.length = 0;
  delete routeOptions.providerId;
  delete process.env.VOICE_SYNTHESIS_PROVIDER;
});

afterAll(() => {
  for (const key of envKeys) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function speak(voiceId: string, text: string): Request {
  return new Request(`http://localhost/v1/ai-proxy/voice/${voiceId}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer tts-provider-user',
    },
    body: JSON.stringify({ text, model_id: 'client-model' }),
  });
}

describe('voice synthesis provider', () => {
  it('keeps ElevenLabs when the selector is blank and finds a host by id', () => {
    expect(selectedVoiceProviderId({ VOICE_SYNTHESIS_PROVIDER: '  ' })).toBe('elevenlabs');
    expect(selectedVoiceProviderId({ VOICE_SYNTHESIS_PROVIDER: ' hosted ' })).toBe('hosted');
    const providers = [createElevenLabsVoiceProvider(), hosted];
    expect(resolveVoiceSynthesisProvider('fish', providers)).toBeNull();
    expect(resolveVoiceSynthesisProvider('hosted', providers)?.id).toBe('hosted');
  });

  it('speaks through the selected host and charges the existing voice units', async () => {
    routeOptions.providerId = 'hosted';
    const text = 'a'.repeat(101);
    const response = await app.handle(speak('voice-1', text));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('audio-bytes');
    expect(fetched).toHaveLength(1);
    expect(fetched[0]?.url).toBe('https://voice.example/hosted/voice-1');
    const headers = new Headers(fetched[0]?.init?.headers);
    expect(headers.get('xi-api-key')).toBeNull();
    expect(headers.get('authorization')).toBe('Bearer hosted-key');
    expect(JSON.parse(String(fetched[0]?.init?.body))).toMatchObject({
      text,
      model_id: 'hosted-model',
    });
    expect(quotaConsumes).toEqual([
      expect.objectContaining({
        userId: 'tts-provider-user',
        plan: 'pro',
        type: 'voice',
        units: 101,
      }),
    ]);
    expect(providerUsage).toEqual([
      expect.objectContaining({
        provider: 'hosted',
        model: 'hosted-model',
        type: 'voice',
        inputTokens: 101,
        costUsd: 0,
        periodStart: '2026-01-01',
      }),
    ]);
  });

  it('does not call or charge an unknown provider id', async () => {
    routeOptions.providerId = 'fish';
    const response = await app.handle(speak('voice-1', 'The lantern flickers.'));

    expect(response.status).toBe(503);
    expect(fetched).toHaveLength(0);
    expect(quotaConsumes).toHaveLength(0);
    expect(providerUsage).toHaveLength(0);
  });

  it('does not retry a host that has no fallback voice', async () => {
    routeOptions.providerId = 'hosted';
    const response = await app.handle(speak('missing-voice', 'The lantern flickers.'));

    const body = (await response.json()) as { code?: string };

    expect(response.status).toBe(502);
    expect(body.code).toBe('voice_not_found');
    expect(fetched.map((call) => call.url)).toEqual(['https://voice.example/hosted/missing-voice']);
    expect(providerUsage).toHaveLength(0);
  });
});
