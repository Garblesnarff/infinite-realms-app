/**
 * #2313: the replies of the real refresh route (`auth-sign-in-2313.test.ts` asserts them) through
 * the real rest client and TokenService. Only the network and the clock are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  REFRESH_SESSION_OVER_REPLY,
  REFRESH_UNAVAILABLE_REPLY,
} from '../../../../shared/test-fixtures/auth-refresh-replies';

import { fetchWithAuth, SessionExpiredError } from '@/infrastructure/api/rest-client';
import {
  clearSessionEnded,
  endRefreshPause,
  isSessionEnded,
  isSignInAgainOffered,
  loadCachedSession,
  persistSession,
  SESSION_ENDED_STORAGE_KEY,
  SESSION_STORAGE_KEY,
} from '@/services/auth/TokenService';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const ROUTE = '/v1/sessions/session-1';
const tokenThatExpiresIn = (seconds: number): string =>
  `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds }))}.s`;
const reply = ({ status, body }: { status: number; body: unknown }): Response =>
  new Response(JSON.stringify(body), { status });

describe('refresh replies in play (#2313)', () => {
  let refreshReply: { status: number; body: unknown };
  let refreshTimes: number[];
  let beforeRefreshReply: () => void | Promise<void>;
  let sentTokens: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    refreshReply = REFRESH_UNAVAILABLE_REPLY;
    refreshTimes = [];
    beforeRefreshReply = () => undefined;
    sentTokens = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/v1/auth/refresh')) {
          refreshTimes.push(Date.now());
          await beforeRefreshReply();
          return reply(refreshReply);
        }
        const token = new Headers(init?.headers).get('Authorization')!.replace('Bearer ', '');
        sentTokens.push(token);
        const exp = (JSON.parse(atob(token.split('.')[1])) as { exp: number }).exp;
        return exp * 1000 > Date.now() ? new Response('{}') : new Response('{}', { status: 401 });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Settles to the status or the error name; the clock runs until then. */
  const request = async (): Promise<number | string> => {
    let outcome: number | string | undefined;
    void fetchWithAuth(ROUTE).then(
      (res) => (outcome = res.status),
      (error: Error) => (outcome = error.name),
    );
    while (outcome === undefined) await vi.advanceTimersByTimeAsync(50);
    return outcome;
  };

  it('a 503 while the token is due: the request goes out with the token that still works', async () => {
    const due = tokenThatExpiresIn(90);
    persistSession({ access_token: due, refresh_token: 'r' });

    for (let i = 0; i < 6; i += 1) expect(await request()).toBe(200);

    expect(sentTokens).toEqual(Array(6).fill(due));
    expect(isSessionEnded()).toBe(false);
  });

  it('a 503 after the token expired: signed in, and the next try works', async () => {
    const pair = { access_token: tokenThatExpiresIn(-60), refresh_token: 'r' };
    persistSession(pair);

    expect(await request()).toBe('TokenRefreshTransientError');
    expect(isSessionEnded()).toBe(false);
    expect(loadCachedSession()).toEqual(pair);

    const fresh = tokenThatExpiresIn(300);
    refreshReply = { status: 200, body: { accessToken: fresh, refreshToken: 'r2' } };
    expect(await request()).toBe(200);
    expect(loadCachedSession()).toEqual({ access_token: fresh, refresh_token: 'r2' });
  });

  it('polls do not hammer a service that stays down: the pause grows', async () => {
    persistSession({ access_token: tokenThatExpiresIn(-60), refresh_token: 'r' });

    const polls = setInterval(() => void fetchWithAuth(ROUTE).catch(() => undefined), 1_000);
    await vi.advanceTimersByTimeAsync(120_000);
    clearInterval(polls);

    const gaps = refreshTimes
      .slice(1)
      .map((time, i) => Math.round((time - refreshTimes[i]) / 1000));
    expect(gaps.length).toBeLessThan(15);
    expect(Math.min(...gaps.slice(5))).toBeGreaterThanOrEqual(15);
    expect(isSessionEnded()).toBe(false);

    // The service is back: the waiting game gets its new pair without help from the player.
    const fresh = tokenThatExpiresIn(300);
    refreshReply = { status: 200, body: { accessToken: fresh, refreshToken: 'r2' } };
    expect(await request()).toBe(200);
  });

  it('a clock that is set back does not stop the refresh', async () => {
    persistSession({ access_token: tokenThatExpiresIn(-7_200), refresh_token: 'r' });
    for (let i = 0; i < 8; i += 1) await request();
    const spent = refreshTimes.length;

    vi.setSystemTime(Date.now() - 3_600_000);
    void fetchWithAuth(ROUTE).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(15_100);

    expect(refreshTimes).toHaveLength(spent + 1);
  });

  it('"Try again" ends a wait that is running', async () => {
    persistSession({ access_token: tokenThatExpiresIn(-60), refresh_token: 'r' });
    for (let i = 0; i < 8; i += 1) await request();
    const spent = refreshTimes.length;

    void fetchWithAuth(ROUTE).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshTimes).toHaveLength(spent);

    endRefreshPause();
    await vi.advanceTimersByTimeAsync(100);
    expect(refreshTimes).toHaveLength(spent + 1);
  });

  describe('when a new sign-in is offered', () => {
    it('only after three refusals and the end of the token; a new pair takes it back', async () => {
      persistSession({ access_token: tokenThatExpiresIn(90), refresh_token: 'r' });
      for (let i = 0; i < 3; i += 1) await request();
      expect(refreshTimes).toHaveLength(3);
      expect(isSignInAgainOffered()).toBe(false);

      await vi.advanceTimersByTimeAsync(90_000);
      expect(isSignInAgainOffered()).toBe(true);
      // "Try again" does not hide it, and nothing is signed out.
      endRefreshPause();
      expect(isSignInAgainOffered()).toBe(true);
      expect(loadCachedSession()?.refresh_token).toBe('r');

      refreshReply = {
        status: 200,
        body: { accessToken: tokenThatExpiresIn(300), refreshToken: 'r2' },
      };
      expect(await request()).toBe(200);
      expect(isSignInAgainOffered()).toBe(false);
    });

    it('not after two refusals', async () => {
      persistSession({ access_token: tokenThatExpiresIn(-60), refresh_token: 'other' });
      await request();
      await request();
      expect(isSignInAgainOffered()).toBe(false);
    });

    it('also when the clock of the device is slow and our API refuses the token', async () => {
      persistSession({ access_token: tokenThatExpiresIn(3_600), refresh_token: 'r' });
      vi.mocked(fetch).mockImplementation(async (url) =>
        String(url).endsWith('/v1/auth/refresh')
          ? reply(refreshReply)
          : new Response('{}', { status: 401 }),
      );
      for (let i = 0; i < 3; i += 1) await request();
      expect(isSignInAgainOffered()).toBe(true);
    });
  });

  describe('a new sign-in while the old session is being renewed', () => {
    const oldPair = (): { access_token: string; refresh_token: string } => ({
      access_token: tokenThatExpiresIn(-60),
      refresh_token: 'old-person',
    });
    const renewed = (): { status: number; body: unknown } => ({
      status: 200,
      body: { accessToken: tokenThatExpiresIn(301), refreshToken: 'old-person-2' },
    });

    it.each([
      ['in this tab', async () => persistSession],
      [
        'in another tab',
        async () => {
          // A second copy of the module on the same storage is another tab.
          vi.resetModules();
          return (await import('@/services/auth/TokenService')).persistSession;
        },
      ],
    ])('stays, and the old result is dropped: %s', async (_name, tab) => {
      const signIn = await tab();
      persistSession(oldPair());
      refreshReply = renewed();
      const newPair = { access_token: tokenThatExpiresIn(300), refresh_token: 'new-person' };
      beforeRefreshReply = () => signIn(newPair);

      expect(await request()).toBe(200);

      expect(loadCachedSession()).toEqual(newPair);
      expect(sentTokens).toEqual([newPair.access_token]);
    });

    it.each([
      ['renewed', renewed],
      ['over', () => REFRESH_SESSION_OVER_REPLY],
    ])('stays when it has no refresh token and the old one is %s', async (_name, answer) => {
      persistSession(oldPair());
      refreshReply = answer();
      const access = tokenThatExpiresIn(300);
      beforeRefreshReply = () => persistSession({ access_token: access });

      // This one request fails and can be tried again; the new person stays signed in.
      expect(await request()).toBe('TokenRefreshTransportError');
      expect(isSessionEnded()).toBe(false);
      expect(loadCachedSession()?.access_token).toBe(access);
      expect(loadCachedSession()?.refresh_token).toBeUndefined();
      expect(await request()).toBe(200);
    });
  });

  it('a sign-out during the pause does not spend the old token', async () => {
    persistSession({ access_token: tokenThatExpiresIn(-60), refresh_token: 'r' });
    for (let i = 0; i < 3; i += 1) await request();
    const spent = refreshTimes.length;

    const waiting = fetchWithAuth(ROUTE).catch((error: Error) => error.name);
    // Another tab signs out: it empties the shared storage.
    window.localStorage.clear();
    window.sessionStorage.clear();
    await vi.advanceTimersByTimeAsync(20_000);
    await waiting;

    expect(refreshTimes).toHaveLength(spent);
  });

  it('a 401 is the end of the session, in every tab', async () => {
    persistSession({ access_token: tokenThatExpiresIn(-60), refresh_token: 'r' });
    refreshReply = REFRESH_SESSION_OVER_REPLY;

    expect(await request()).toBe(new SessionExpiredError().name);
    expect(isSessionEnded()).toBe(true);
    expect(loadCachedSession()).toBeNull();
    // Both keys are what the other tabs listen to (AuthContext).
    expect(window.localStorage.getItem(SESSION_ENDED_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(refreshTimes).toHaveLength(1);
  });
});
