import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EXPIRED_SESSION_COMPLETE_WIRE_BODY } from '../../../../shared/test-fixtures/expired-session-complete';
import { useSessionManagement } from '../use-session-management';

vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));
vi.mock('@/services/auth/TokenService', () => ({
  getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer access-token' })),
  loadCachedSession: vi.fn(),
}));

import { waitForAuth } from '@/lib/auth-gate';
import { loadCachedSession } from '@/services/auth/TokenService';

/**
 * #2015 (AGENTS §4): the game route expires a stale active session through cleanupSession. Its
 * POST /complete body must be the End session body, with no summary: a stored summary marks an
 * engine finish, and a one-shot expired with one opened as "Adventure complete" at 0 actions.
 * This drives the real hook and the real userDataApi; only fetch is stubbed. The real-DB suite
 * posts the same fixture through the real route.
 */
describe('expired session complete body (#2015)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(waitForAuth).mockResolvedValue(undefined);
    vi.mocked(loadCachedSession).mockReturnValue({ access_token: 'access-token' } as never);
    fetchMock.mockImplementation(async (url: string) => {
      const body = String(url).includes('/messages')
        ? {
            messages: [
              { speaker_type: 'dm', message: 'The garden gate creaks open.' },
              { speaker_type: 'player', message: 'I step inside.' },
            ],
          }
        : { id: 'sess-old', status: 'completed' };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });

  it('completes an expired session with exactly the fixture body (no summary)', async () => {
    const setSessionData = vi.fn();
    const { result } = renderHook(() =>
      useSessionManagement({
        setSessionData,
        setSessionState: vi.fn(),
        mountedRef: { current: true },
        toastRef: { current: vi.fn() },
      }),
    );

    await act(async () => {
      await result.current.cleanupSession('sess-old');
    });

    const completeCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/v1/sessions/sess-old/complete'),
    );
    expect(completeCalls).toHaveLength(1);
    const [, init] = completeCalls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(EXPIRED_SESSION_COMPLETE_WIRE_BODY);

    // The local copy matches the server row: completed, and no summary invented on the client.
    const updater = setSessionData.mock.calls.find(([arg]) => typeof arg === 'function')?.[0] as (
      prev: Record<string, unknown>,
    ) => Record<string, unknown>;
    const next = updater({ id: 'sess-old', status: 'active' });
    expect(next.status).toBe('completed');
    expect(next).not.toHaveProperty('summary');
  });
});
