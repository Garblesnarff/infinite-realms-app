import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionValidator } from './SessionValidator';

import type * as UserDataApiModule from '@/services/user-data-api';

import { useGoneSessionId } from '@/hooks/gone-session';
import { isNetworkError, SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import {
  TokenRefreshTransientError,
  TokenRefreshTransportError,
} from '@/services/auth/TokenService';
import { UserDataApiRequestError, userDataApi } from '@/services/user-data-api';

const toast = vi.fn();

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast }),
}));

vi.mock('@/lib/logger', () => ({
  default: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('@/services/user-data-api', async (importOriginal) => {
  const actual = await importOriginal<typeof UserDataApiModule>();
  return {
    ...actual,
    userDataApi: {
      getSession: vi.fn(),
      listSessions: vi.fn(),
    },
  };
});

describe('useSessionValidator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs the validation error object with the failure message', async () => {
    const error = new Error('session lookup failed');
    vi.mocked(userDataApi.getSession).mockRejectedValueOnce(error);

    const { result } = renderHook(() =>
      useSessionValidator({
        sessionId: 'session-1',
        campaignId: 'campaign-1',
        characterId: 'character-1',
      }),
    );

    await act(async () => {
      await expect(result.current()).rejects.toSatisfy(isNetworkError);
    });

    expect(logger.error).toHaveBeenCalledWith('Session validation failed:', { error });
  });

  it('does not mislabel an authentication failure as an invalid game session', async () => {
    vi.mocked(userDataApi.getSession).mockRejectedValueOnce(new SessionExpiredError());

    const { result } = renderHook(() =>
      useSessionValidator({
        sessionId: 'session-1',
        campaignId: 'campaign-1',
        characterId: 'character-1',
      }),
    );

    // The send handler has the words for it, and the composer keeps the text.
    await act(async () => {
      await expect(result.current()).rejects.toBeInstanceOf(SessionExpiredError);
    });

    expect(toast).not.toHaveBeenCalled();
  });

  // #2320: false ended the send as a success and deleted the typed text.
  it.each([
    ['a 404, which the server also sends when its own read fails', 404],
    ['a 403', 403],
    ['a 429', 429],
    ['a 500', 500],
    ['a 502', 502],
  ])('fails the send on %s, so the text stays', async (_name, status) => {
    vi.mocked(userDataApi.getSession).mockRejectedValueOnce(
      new UserDataApiRequestError('No session', status, {}),
    );

    const { result } = renderHook(() =>
      useSessionValidator({
        sessionId: 'session-1',
        campaignId: 'campaign-1',
        characterId: 'character-1',
      }),
    );

    await act(async () => {
      await expect(result.current()).rejects.toSatisfy(isNetworkError);
    });
    expect(toast).not.toHaveBeenCalled();
  });

  it('fails the send as a lost connection when the refresh endpoint fails transiently (#1113)', async () => {
    vi.mocked(userDataApi.getSession).mockRejectedValueOnce(
      new TokenRefreshTransientError('Token refresh failed with status 503', 503),
    );

    const { result } = renderHook(() =>
      useSessionValidator({
        sessionId: 'session-1',
        campaignId: 'campaign-1',
        characterId: 'character-1',
      }),
    );

    // A rejection, not false: false ends the send as a success and clears the typed text.
    await act(async () => {
      await expect(result.current()).rejects.toSatisfy(isNetworkError);
    });

    // The send handler tells the player; a second toast would cover its Retry on a phone.
    expect(toast).not.toHaveBeenCalled();
  });

  it('fails the send as a lost connection when the refresh endpoint is unreachable (#1113)', async () => {
    vi.mocked(userDataApi.getSession).mockRejectedValueOnce(new TokenRefreshTransportError());

    const { result } = renderHook(() =>
      useSessionValidator({
        sessionId: 'session-1',
        campaignId: 'campaign-1',
        characterId: 'character-1',
      }),
    );

    await act(async () => {
      await expect(result.current()).rejects.toSatisfy(isNetworkError);
    });

    // The send handler tells the player; a second toast would cover its Retry on a phone.
    expect(toast).not.toHaveBeenCalled();
  });

  it('fails the send when the session belongs to another campaign or character (#1113, #2320)', async () => {
    vi.mocked(userDataApi.getSession).mockResolvedValueOnce({
      campaign_id: 'campaign-2',
      character_id: 'character-1',
    });

    const { result } = renderHook(() =>
      useSessionValidator({
        sessionId: 'session-1',
        campaignId: 'campaign-1',
        characterId: 'character-1',
      }),
    );

    await act(async () => {
      await expect(result.current()).rejects.toSatisfy(isNetworkError);
    });
    expect(toast).not.toHaveBeenCalled();
  });

  describe('a session that is not there any more (#2320)', () => {
    const IDS = { sessionId: 'session-1', campaignId: 'campaign-1', characterId: 'character-1' };
    const notFound = (): Error => new UserDataApiRequestError('Not found (404)', 404, {});
    const other = (id: string): never => ({ id }) as never;

    it.each<[string, () => Promise<never[]>]>([
      ['the list still holds it', async () => [other('session-1')]],
      ['the list cannot be read either', async () => Promise.reject(new Error('500'))],
      [
        'the list is full, so an older session can be missing from it',
        async () => Array.from({ length: 100 }, (_, index) => other(`s-${index}`)),
      ],
    ])('a 404 alone is no proof: %s', async (_name, list) => {
      vi.mocked(userDataApi.getSession).mockRejectedValueOnce(notFound());
      vi.mocked(userDataApi.listSessions).mockImplementationOnce(list);
      const { result } = renderHook(() => ({
        validate: useSessionValidator(IDS),
        gone: useGoneSessionId(),
      }));
      await act(async () => {
        await expect(result.current.validate()).rejects.toSatisfy(isNetworkError);
      });
      expect(result.current.gone).toBeNull();
    });

    it('a 404 with a list that does not hold it: the session is gone', async () => {
      vi.mocked(userDataApi.getSession).mockRejectedValueOnce(notFound());
      vi.mocked(userDataApi.listSessions).mockResolvedValueOnce([other('session-9')]);
      const { result } = renderHook(() => ({
        validate: useSessionValidator(IDS),
        gone: useGoneSessionId(),
      }));
      // Nothing is sent, and no "connection was lost" stands beside the page that says so.
      await act(async () => {
        await expect(result.current.validate()).resolves.toBe(false);
      });
      expect(result.current.gone).toBe('session-1');
    });
  });
});
