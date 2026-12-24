import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer test-token' })),
  loadCachedSession: vi.fn(() => ({ access_token: 'test-token', refresh_token: 'test-refresh' })),
  persistSession: vi.fn(),
  refreshAccessTokenOnce: vi.fn(),
  TokenRefreshTransportError: class TokenRefreshTransportError extends Error {
    constructor(message = 'Token refresh endpoint unreachable') {
      super(message);
      this.name = 'TokenRefreshTransportError';
    }
  },
}));

import {
  DEGRADED_KEY_LIMIT,
  DEGRADED_UNAVAILABLE,
} from '../../../../shared/test-fixtures/dm-degraded-envelope';
import { DmProviderKeyLimitError, llmApiClient } from '../rest-client';

import { markAuthReady } from '@/lib/auth-gate';

const jsonResponse = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const params = { prompt: 'I look around the hall.' };
const streamOf = (events: Array<Record<string, unknown>>): Response =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
const outage = (reason: string): Record<string, unknown> => ({
  name: 'DmProviderKeyLimitError',
  reason,
});

// #350, #46: a degraded turn arrives as HTTP 200. The client raises it, whatever its reason, so the
// turn shows the outage message and Retry instead of saving the server text as a DM reply.
describe('LlmApiClient.generateText degraded turn (#350, #46)', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    markAuthReady();
  });

  it.each([DEGRADED_KEY_LIMIT, DEGRADED_UNAVAILABLE])('throws for JSON: $reason', async (body) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, body));

    const error = await llmApiClient.generateText(params).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DmProviderKeyLimitError);
    expect(error).toMatchObject(outage(body.reason));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([DEGRADED_KEY_LIMIT, DEGRADED_UNAVAILABLE])(
    'throws for a stream and clears its preview: $reason',
    async (payload) => {
      fetchMock.mockResolvedValueOnce(
        streamOf([
          { type: 'delta', text: 'The hall is ' },
          { type: 'done', payload },
        ]),
      );
      const onStreamReset = vi.fn();
      const onResponseMetadata = vi.fn();

      await expect(
        llmApiClient.generateText({
          ...params,
          onStream: vi.fn(),
          onStreamReset,
          onResponseMetadata,
        }),
      ).rejects.toMatchObject(outage(payload.reason));
      expect(onStreamReset).toHaveBeenCalledTimes(1);
      expect(onResponseMetadata).not.toHaveBeenCalled();
    },
  );

  it.each(['openrouter', 'gemini'] as const)(
    'throws when the second provider after %s is degraded too',
    async (provider) => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(503, { error: 'down', retryable: true }))
        .mockResolvedValueOnce(jsonResponse(200, DEGRADED_UNAVAILABLE));

      await expect(llmApiClient.generateText({ ...params, provider })).rejects.toMatchObject(
        outage('llm_generate_unavailable'),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('throws for a degraded envelope with no reason or an unknown one', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { degraded: true }))
      .mockResolvedValueOnce(jsonResponse(200, { degraded: true, reason: 'later', text: 'x' }));

    await expect(llmApiClient.generateText(params)).rejects.toMatchObject(outage('unknown'));
    await expect(llmApiClient.generateText(params)).rejects.toMatchObject(outage('later'));
  });

  it('keeps a real reply, also one that says it is degraded in its prose', async () => {
    const text = 'The signal degraded. "degraded": true, reads the rune.';
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { text }))
      .mockResolvedValueOnce(jsonResponse(200, { text, degraded: false }));

    await expect(llmApiClient.generateText(params)).resolves.toBe(text);
    await expect(llmApiClient.generateText(params)).resolves.toBe(text);
  });
});
