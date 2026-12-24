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
  DM_SCENE_CACHE_BODY,
  DM_SCENE_PREFIX,
} from '../../../../shared/test-fixtures/dm-scene-cache-body';
import { llmApiClient } from '../rest-client';

import { markAuthReady } from '@/lib/auth-gate';

describe('LlmApiClient.generateText scene cache prefix (#352)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    markAuthReady();
  });

  it('sends exactly the shared wire body', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ text: 'ok' }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await llmApiClient.generateText(DM_SCENE_CACHE_BODY);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(DM_SCENE_CACHE_BODY);
    expect(DM_SCENE_CACHE_BODY.promptCachePrefixChars).toBe(DM_SCENE_PREFIX.length);
  });
});
