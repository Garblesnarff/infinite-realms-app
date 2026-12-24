/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  clearPendingLateWorkForTests,
  clearSessionEnded,
  getAccessToken,
  getAuthHeaders,
  getTokenExpiry,
  isTokenExpiringSoon,
  isSessionEnded,
  refreshAccessToken,
  refreshAccessTokenOnce,
  loadCachedSession,
  persistSession,
  SESSION_STORAGE_KEY,
  TOKEN_REFRESH_BODY_TIMEOUT_MS,
  TOKEN_REFRESH_OVERALL_TIMEOUT_MS,
  TokenRefreshTransportError,
} from '../TokenService';

import logger from '@/lib/logger';

// Mock logger
vi.mock('@/lib/logger', () => ({
  default: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe('TokenService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T12:00:00Z'));

    // Mock localStorage and sessionStorage
    const storageMock = () => {
      let store: Record<string, string> = {};
      return {
        getItem: vi.fn((key: string) => store[key] || null),
        setItem: vi.fn((key: string, value: string) => {
          store[key] = value.toString();
        }),
        removeItem: vi.fn((key: string) => {
          delete store[key];
        }),
        clear: vi.fn(() => {
          store = {};
        }),
      };
    };

    vi.stubGlobal('localStorage', storageMock());
    vi.stubGlobal('sessionStorage', storageMock());
    vi.stubGlobal('fetch', vi.fn());
    clearSessionEnded();
    persistSession(null);
    // The late-work slot is module state: without this reset, a test that
    // leaves an entry pending would be awaited (up to the 10 s cap) by the
    // next test's terminal failure (#1275).
    clearPendingLateWorkForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('getAccessToken', () => {
    it('reads the current WorkOS token from localStorage', () => {
      localStorage.setItem('workos_access_token', 'access');

      expect(getAccessToken()).toBe('access');
    });

    it('returns null when no WorkOS token is stored', () => {
      expect(getAccessToken()).toBeNull();
    });
  });

  describe('getAuthHeaders', () => {
    it('returns an authorization header when a WorkOS token is stored', () => {
      localStorage.setItem('workos_access_token', 'access');

      expect(getAuthHeaders()).toEqual({ Authorization: 'Bearer access' });
    });

    it('returns no authorization header when anonymous requests are allowed', () => {
      expect(getAuthHeaders()).toEqual({});
    });

    it('preserves the legacy empty bearer header when requested', () => {
      expect(getAuthHeaders({ includeEmptyToken: true })).toEqual({ Authorization: 'Bearer ' });
    });
  });

  describe('getTokenExpiry', () => {
    it('should return expiry in milliseconds for a valid token', () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const token = 'a.' + btoa(JSON.stringify({ exp })) + '.b';
      expect(getTokenExpiry(token)).toBe(exp * 1000);
    });

    it('should return null for token without exp', () => {
      const token = 'a.' + btoa(JSON.stringify({ foo: 'bar' })) + '.b';
      expect(getTokenExpiry(token)).toBeNull();
    });

    it('should return null for malformed token', () => {
      expect(getTokenExpiry('invalid-token')).toBeNull();
      expect(getTokenExpiry('a.b')).toBeNull();
    });

    it('should return null for non-base64 payload', () => {
      expect(getTokenExpiry('a.!!!.b')).toBeNull();
    });

    it('should parse a base64url payload without padding', () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const payload = btoa(JSON.stringify({ exp }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      expect(getTokenExpiry(`a.${payload}.b`)).toBe(exp * 1000);
    });
  });

  describe('isTokenExpiringSoon', () => {
    it('should return false for token with far expiry', () => {
      const exp = Math.floor(Date.now() / 1000) + 7200; // 2 hours
      const token = 'a.' + btoa(JSON.stringify({ exp })) + '.b';
      expect(isTokenExpiringSoon(token)).toBe(false);
    });

    it('should return true for token with near expiry', () => {
      const exp = Math.floor(Date.now() / 1000) + 90; // 90 seconds (margin is 2 minutes)
      const token = 'a.' + btoa(JSON.stringify({ exp })) + '.b';
      expect(isTokenExpiringSoon(token)).toBe(true);
    });

    it('should return true for expired token', () => {
      const exp = Math.floor(Date.now() / 1000) - 3600;
      const token = 'a.' + btoa(JSON.stringify({ exp })) + '.b';
      expect(isTokenExpiringSoon(token)).toBe(true);
    });

    it('should not refresh repeatedly when an opaque token has no expiry claim', () => {
      expect(isTokenExpiringSoon('opaque-workos-token')).toBe(false);
    });
  });

  describe('refreshAccessToken', () => {
    it('should return new tokens on successful refresh', async () => {
      const mockResponse = {
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
      };
      (fetch as any).mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      const refreshPromise = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      const result = await refreshPromise;
      expect(result).toEqual({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
      });
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/v1/auth/refresh'),
        expect.any(Object),
      );
    });

    it('should return null and log warning on failed refresh', async () => {
      (fetch as any).mockResolvedValue({
        ok: false,
        status: 401,
      });

      const refreshPromise = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      const result = await refreshPromise;
      expect(result).toBeNull();
      expect(logger.warn).toHaveBeenCalled();
    });

    it('should return null and log error on fetch exception', async () => {
      (fetch as any).mockRejectedValue(new Error('Network error'));

      const refreshPromise = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      const result = await refreshPromise;
      expect(result).toBeNull();
      expect(logger.error).toHaveBeenCalled();
    });

    it('shares one in-flight refresh between concurrent callers', async () => {
      let resolveFetch!: (response: unknown) => void;
      (fetch as any).mockReturnValue(
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      );

      const first = refreshAccessTokenOnce('old-refresh');
      const second = refreshAccessTokenOnce('old-refresh');

      await vi.advanceTimersByTimeAsync(40);
      expect(fetch).toHaveBeenCalledTimes(1);

      resolveFetch({
        ok: true,
        json: async () => ({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
      });

      await expect(Promise.all([first, second])).resolves.toEqual([
        { accessToken: 'new-access', refreshToken: 'new-refresh' },
        { accessToken: 'new-access', refreshToken: 'new-refresh' },
      ]);
    });

    it('does not spend the refresh token of a session that was signed out while it waited (#1113)', async () => {
      persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
      // Another tab holds the refresh lease, and then signs out.
      localStorage.setItem(
        'aas_workos_token_refresh_lease',
        JSON.stringify({ owner: 'other-tab', expiresAt: Date.now() + 1_000 }),
      );
      const refresh = refreshAccessToken('old-refresh', 'old-access');
      await vi.advanceTimersByTimeAsync(200);
      persistSession(null);
      await vi.advanceTimersByTimeAsync(2_000);

      await expect(refresh).resolves.toBeNull();
      expect(fetch).not.toHaveBeenCalled();
      expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
      expect(isSessionEnded()).toBe(false);
    });

    it('releases the single-flight refresh after a response body stalls past the overall deadline', async () => {
      let responseBody: Promise<unknown> = new Promise(() => {});
      (fetch as any).mockImplementation(() =>
        Promise.resolve({
          ok: true,
          json: () => responseBody,
        }),
      );

      const stalled = refreshAccessToken('old-refresh');
      const stalledExpectation = expect(stalled).rejects.toBeInstanceOf(TokenRefreshTransportError);
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledExpectation;

      responseBody = Promise.resolve({ accessToken: 'new-access', refreshToken: 'new-refresh' });
      const recovered = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await Promise.resolve();
      await expect(recovered).resolves.toEqual({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('persists a late refresh success that lands after the overall deadline (#1263)', async () => {
      persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
      let resolveBody!: (value: unknown) => void;
      const bodyPromise = new Promise((resolve) => {
        resolveBody = resolve;
      });
      (fetch as any).mockImplementation(() =>
        Promise.resolve({
          ok: true,
          json: () => bodyPromise,
        }),
      );

      const stalled = refreshAccessToken('old-refresh');
      const stalledExpectation = expect(stalled).rejects.toBeInstanceOf(TokenRefreshTransportError);
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledExpectation;
      expect(fetch).toHaveBeenCalledTimes(1);

      // The server-side exchange completes after the deadline: WorkOS
      // rotated the refresh token, and the late pair must be kept — the
      // next refresh with the spent token would get invalid_grant.
      resolveBody({ accessToken: 'late-access', refreshToken: 'late-refresh' });
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(getAccessToken()).toBe('late-access');
      expect(loadCachedSession()).toEqual({
        access_token: 'late-access',
        refresh_token: 'late-refresh',
      });
      expect(isSessionEnded()).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);

      // The next refresh uses the late pair, not the spent one.
      (fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ accessToken: 'next-access', refreshToken: 'next-refresh' }),
      });
      const recovered = refreshAccessToken('late-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await expect(recovered).resolves.toEqual({
        accessToken: 'next-access',
        refreshToken: 'next-refresh',
      });
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/v1/auth/refresh'),
        expect.objectContaining({ body: JSON.stringify({ refreshToken: 'late-refresh' }) }),
      );
    });

    it('keeps the session when a 401 refresh fails before the late pair lands (#1263)', async () => {
      persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
      let resolveBody!: (value: unknown) => void;
      const bodyPromise = new Promise((resolve) => {
        resolveBody = resolve;
      });
      (fetch as any)
        .mockImplementationOnce(() =>
          Promise.resolve({
            ok: true,
            json: () => bodyPromise,
          }),
        )
        .mockImplementation(() =>
          Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({ error: 'invalid_grant' }),
          }),
        );

      // First exchange stalls past the deadline; its body is still unsettled.
      const stalled = refreshAccessToken('old-refresh');
      const stalledExpectation = expect(stalled).rejects.toBeInstanceOf(TokenRefreshTransportError);
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledExpectation;
      expect(fetch).toHaveBeenCalledTimes(1);

      // A 401-driven refresh sends the already-spent token and gets
      // invalid_grant before the late body settles.
      const failed = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await Promise.resolve();
      await Promise.resolve();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/v1/auth/refresh'),
        expect.objectContaining({ body: JSON.stringify({ refreshToken: 'old-refresh' }) }),
      );

      // The failed refresh must still be parked (not resolved, session not
      // ended) before the late body resolves — otherwise this test could
      // pass without exercising the wait path.
      let failedSettled = false;
      void failed.then(
        () => {
          failedSettled = true;
        },
        () => {
          failedSettled = true;
        },
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(failedSettled).toBe(false);
      expect(isSessionEnded()).toBe(false);

      // The late body resolves: the rotated pair must be adopted and the
      // failed refresh must not have ended the session.
      resolveBody({ accessToken: 'late-access', refreshToken: 'late-refresh' });
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      await expect(failed).resolves.toEqual({
        accessToken: 'late-access',
        refreshToken: 'late-refresh',
      });
      expect(isSessionEnded()).toBe(false);
      expect(loadCachedSession()).toEqual({
        access_token: 'late-access',
        refresh_token: 'late-refresh',
      });

      // The next refresh uses the late pair, not the spent one.
      (fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ accessToken: 'next-access', refreshToken: 'next-refresh' }),
      });
      const recovered = refreshAccessToken('late-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await expect(recovered).resolves.toEqual({
        accessToken: 'next-access',
        refreshToken: 'next-refresh',
      });
      expect(fetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/v1/auth/refresh'),
        expect.objectContaining({ body: JSON.stringify({ refreshToken: 'late-refresh' }) }),
      );
    });

    it('keeps a newer stored pair when a late refresh success resolves (#1263)', async () => {
      persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
      let resolveBody!: (value: unknown) => void;
      const bodyPromise = new Promise((resolve) => {
        resolveBody = resolve;
      });
      (fetch as any).mockImplementation(() =>
        Promise.resolve({
          ok: true,
          json: () => bodyPromise,
        }),
      );

      const stalled = refreshAccessToken('old-refresh');
      const stalledExpectation = expect(stalled).rejects.toBeInstanceOf(TokenRefreshTransportError);
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledExpectation;

      // Another tab published a newer pair while the exchange was stalled.
      persistSession({ access_token: 'new-access', refresh_token: 'new-refresh' });

      resolveBody({ accessToken: 'late-access', refreshToken: 'late-refresh' });
      await vi.advanceTimersByTimeAsync(10);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(loadCachedSession()).toEqual({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
      });
      expect(getAccessToken()).toBe('new-access');
      expect(isSessionEnded()).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('does not let a never-settling body pin the next terminal failure for 10 s (#1275)', async () => {
      persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
      (fetch as any)
        .mockImplementationOnce(() =>
          Promise.resolve({
            ok: true,
            json: () => new Promise(() => {}), // headers arrive, body never settles
          }),
        )
        .mockImplementation(() =>
          Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({ error: 'invalid_grant' }),
          }),
        );

      // First exchange: the deadline fires while the body is still unsettled.
      const stalled = refreshAccessToken('old-refresh');
      const stalledExpectation = expect(stalled).rejects.toBeInstanceOf(TokenRefreshTransportError);
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledExpectation;

      // Past the body budget the slot clears on its own — no second
      // deadline, no further refresh needed.
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_BODY_TIMEOUT_MS + 1);
      await Promise.resolve();

      // The terminal failure must end the session WITHOUT a 10 s wait: only
      // the lease settle (40 ms) is advanced, never the late-work bound.
      const failed = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await expect(failed).resolves.toBeNull();
      expect(isSessionEnded()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('waits for every pending late entry, not just the newest (#1275)', async () => {
      persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
      let resolveBodyA!: (value: unknown) => void;
      let resolveBodyB!: (value: unknown) => void;
      const bodyA = new Promise((resolve) => {
        resolveBodyA = resolve;
      });
      const bodyB = new Promise((resolve) => {
        resolveBodyB = resolve;
      });
      (fetch as any)
        // First exchange: slow headers (12 s) so its body is still inside
        // the 30 s budget when the second exchange's deadline fires.
        .mockImplementationOnce(
          () =>
            new Promise((resolve) =>
              setTimeout(
                () =>
                  resolve({
                    ok: true,
                    json: () => bodyA,
                  }),
                12_000,
              ),
            ),
        )
        .mockImplementationOnce(() =>
          Promise.resolve({
            ok: true,
            json: () => bodyB,
          }),
        )
        .mockImplementation(() =>
          Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({ error: 'invalid_grant' }),
          }),
        );

      // Two deadline-fired exchanges; both bodies still unsettled.
      const stalledA = refreshAccessToken('old-refresh');
      const stalledAExpectation = expect(stalledA).rejects.toBeInstanceOf(
        TokenRefreshTransportError,
      );
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledAExpectation;
      const stalledB = refreshAccessToken('old-refresh');
      const stalledBExpectation = expect(stalledB).rejects.toBeInstanceOf(
        TokenRefreshTransportError,
      );
      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_OVERALL_TIMEOUT_MS + 1);
      await stalledBExpectation;
      expect(fetch).toHaveBeenCalledTimes(2);

      // Terminal failure starts waiting for both entries.
      const failed = refreshAccessToken('old-refresh');
      await vi.advanceTimersByTimeAsync(40);
      let failedSettled = false;
      void failed.then(
        () => {
          failedSettled = true;
        },
        () => {
          failedSettled = true;
        },
      );
      await Promise.resolve();
      await Promise.resolve();

      // The newer entry settles first — the wait must NOT end while the
      // older entry is still pending.
      resolveBodyB({ accessToken: 'late-b-access', refreshToken: 'late-b-refresh' });
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(failedSettled).toBe(false);
      expect(isSessionEnded()).toBe(false);

      // The older entry settles: its pair must NOT overwrite the newer
      // published pair (contender rule), and the wait ends with the newer
      // pair adopted, session kept.
      resolveBodyA({ accessToken: 'late-a-access', refreshToken: 'late-a-refresh' });
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      await Promise.resolve();
      await expect(failed).resolves.toEqual({
        accessToken: 'late-b-access',
        refreshToken: 'late-b-refresh',
      });
      expect(isSessionEnded()).toBe(false);
      expect(loadCachedSession()).toEqual({
        access_token: 'late-b-access',
        refresh_token: 'late-b-refresh',
      });
    });

    it('enters a terminal state on a refresh 401 and never retries', async () => {
      (fetch as any).mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: 'invalid_grant' }),
      });

      const secondRefreshPromise = refreshAccessTokenOnce('ended-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await expect(secondRefreshPromise).resolves.toBeNull();
      expect(isSessionEnded()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(getAccessToken()).toBeNull();

      const refreshPromise = refreshAccessTokenOnce('ended-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await expect(refreshPromise).resolves.toBeNull();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('enters a terminal state when refresh returns invalid_grant', async () => {
      (fetch as any).mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({ error: 'invalid_grant' }),
      });

      const refreshPromise = refreshAccessTokenOnce('ended-refresh');
      await vi.advanceTimersByTimeAsync(40);
      await expect(refreshPromise).resolves.toBeNull();
      expect(isSessionEnded()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('loadCachedSession', () => {
    it('should load session from individual localStorage keys', () => {
      localStorage.setItem('workos_access_token', 'access');
      localStorage.setItem('workos_refresh_token', 'refresh');

      const session = loadCachedSession();
      expect(session).toEqual({
        access_token: 'access',
        refresh_token: 'refresh',
      });
    });

    it('should prioritize sessionStorage for refresh token', () => {
      localStorage.setItem('workos_access_token', 'access');
      localStorage.setItem('workos_refresh_token', 'local-refresh');
      sessionStorage.setItem('workos_refresh_token', 'session-refresh');

      const session = loadCachedSession();
      expect(session?.refresh_token).toBe('session-refresh');
    });

    it('should fallback to SESSION_STORAGE_KEY if individual keys missing', () => {
      const oldSession = { access_token: 'old-access', refresh_token: 'old-refresh' };
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(oldSession));

      const session = loadCachedSession();
      expect(session).toEqual(oldSession);
    });

    it('should return null if no session cached', () => {
      expect(loadCachedSession()).toBeNull();
    });

    it('should return null and log warning for malformed old session', () => {
      localStorage.setItem(SESSION_STORAGE_KEY, 'invalid-json');
      const session = loadCachedSession();
      expect(session).toBeNull();
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  describe('persistSession', () => {
    it('should save session to all expected keys', () => {
      const session = { access_token: 'access', refresh_token: 'refresh' };
      persistSession(session);

      expect(localStorage.setItem).toHaveBeenCalledWith('workos_access_token', 'access');
      expect(sessionStorage.setItem).toHaveBeenCalledWith('workos_refresh_token', 'refresh');
      expect(localStorage.setItem).toHaveBeenCalledWith(
        SESSION_STORAGE_KEY,
        JSON.stringify(session),
      );
      expect(localStorage.removeItem).toHaveBeenCalledWith('workos_refresh_token');
    });

    it('should handle session without refresh token', () => {
      const session = { access_token: 'access' };
      persistSession(session);

      expect(localStorage.setItem).toHaveBeenCalledWith('workos_access_token', 'access');
      expect(sessionStorage.removeItem).toHaveBeenCalledWith('workos_refresh_token');
      expect(localStorage.removeItem).toHaveBeenCalledWith('workos_refresh_token');
    });

    it('should remove all keys when passing null', () => {
      persistSession(null);

      expect(localStorage.removeItem).toHaveBeenCalledWith('workos_access_token');
      expect(localStorage.removeItem).toHaveBeenCalledWith('workos_refresh_token');
      expect(sessionStorage.removeItem).toHaveBeenCalledWith('workos_refresh_token');
      expect(localStorage.removeItem).toHaveBeenCalledWith(SESSION_STORAGE_KEY);
    });
  });
});
