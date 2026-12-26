/**
 * #2372: a person signs in with a second account while the first one's session is still in the
 * browser. AuthProvider, the sign-in, the token service and the request client are real; the
 * network, the clock and `location.reload` are fakes. "Another tab" is a second copy of the token
 * service on the same storage.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '../AuthContext';

import type * as TokenService from '@/services/auth/TokenService';

import { finishSignIn } from '@/features/auth/components/finish-sign-in';
import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import {
  clearSessionEnded,
  getTokenUserId,
  isSessionEnded,
  loadCachedSession,
  persistNewSignIn,
  resetLastRefreshCompletedAtForTests,
  SESSION_ENDED_STORAGE_KEY,
  SESSION_STORAGE_KEY,
} from '@/services/auth/TokenService';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/user-data-api', () => ({ userDataApi: { reportClientFailure: vi.fn() } }));
vi.mock('@/hooks/auth/use-blog-role', () => ({ useBlogRole: () => ({}) }));
vi.mock('@/hooks/auth/use-user-plan', () => ({ useUserPlan: () => ({}) }));

type Pair = { access_token: string; refresh_token: string };
const pairOf = (sub: string, seconds = 300): Pair => ({
  access_token: `h.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + seconds }))}.s`,
  refresh_token: `${sub}-${seconds}`,
});

describe('a newer sign-in always wins (#2372)', () => {
  const originalLocation = window.location;
  const reload = vi.fn();
  /** Answers that wait, by the person who asked. */
  let held: Record<string, Array<(response: Response) => void>>;
  let hold: Set<string>;

  beforeEach(() => {
    vi.useFakeTimers();
    clearSessionEnded();
    resetLastRefreshCompletedAtForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    reload.mockClear();
    held = {};
    hold = new Set();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const token = new Headers(init?.headers).get('Authorization') ?? '';
        const sub = token ? getTokenUserId(token) : null;
        const key = url.includes('/auth/refresh') ? 'refresh' : `${sub}`;
        if (hold.has(key)) {
          return new Promise<Response>((resolve) => (held[key] ??= []).push(resolve));
        }
        return Promise.resolve(me(sub!));
      }),
    );
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, origin: originalLocation.origin, reload },
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const me = (sub: string): Response =>
    new Response(JSON.stringify({ result: { data: { id: sub, email: 'x' } } }));
  const answer = (key: string, response: Response): void => {
    hold.delete(key);
    for (const resolve of held[key] ?? []) resolve(response);
  };
  const settle = (ms = 200): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const Name = (): React.ReactElement => <output>{useAuth().user?.id ?? 'nobody'}</output>;
  const open = async (): Promise<void> => {
    render(
      <AuthProvider>
        <Name />
      </AuthProvider>,
    );
    await settle();
  };
  const signIn = ({ access_token, refresh_token }: Pair): Promise<string | null> =>
    finishSignIn({ accessToken: access_token, refreshToken: refresh_token });
  const storedPerson = (): string | null => {
    const stored = loadCachedSession();
    return stored && getTokenUserId(stored.access_token);
  };
  const storageEvent = async (key: string, newValue: string | null): Promise<void> => {
    const event = new Event('storage');
    Object.assign(event, { key, newValue });
    act(() => void window.dispatchEvent(event));
    await settle();
  };
  const sharedJson = (): string | null => window.localStorage.getItem(SESSION_STORAGE_KEY);
  const otherTab = async (): Promise<typeof TokenService> => {
    vi.resetModules();
    return import('@/services/auth/TokenService');
  };

  it('the check of the old session ends just before the new sign-in is stored', async () => {
    persistNewSignIn(pairOf('ann'));
    hold.add('ann').add('bob');
    await open();

    // React draws what the old check set only after the new sign-in is stored.
    await act(async () => {
      answer('ann', me('ann'));
      await vi.advanceTimersByTimeAsync(0);
      void signIn(pairOf('bob'));
    });
    expect(storedPerson()).toBe('bob');
    expect(reload).not.toHaveBeenCalled();

    answer('bob', me('bob'));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('bob');
    expect(storedPerson()).toBe('bob');
    expect(loadCachedSession()?.refresh_token).toBe('bob-300');
  });

  it.each([
    ['ends just before', 'before'],
    ['ends after', 'after'],
  ])('a refresh of the old session that %s the new sign-in', async (_name, when) => {
    const ann = pairOf('ann', 60);
    persistNewSignIn(ann);
    hold.add('refresh').add('bob');
    await open();

    const refreshed = pairOf('ann', 600);
    const reply = new Response(
      JSON.stringify({ accessToken: refreshed.access_token, refreshToken: 'ann-600' }),
    );
    await act(async () => {
      if (when === 'before') {
        answer('refresh', reply);
        await vi.advanceTimersByTimeAsync(0);
        expect(storedPerson()).toBe('ann');
      }
      void signIn(pairOf('bob'));
      if (when === 'after') answer('refresh', reply);
    });
    expect(storedPerson()).toBe('bob');

    answer('bob', me('bob'));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('bob');
    expect(storedPerson()).toBe('bob');
  });

  describe('with the old account open in a second tab', () => {
    const signInHere = async (): Promise<void> => {
      await open();
      await act(async () => {
        void signIn(pairOf('bob'));
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByRole('status')).toHaveTextContent('bob');
    };

    it('its event about the old session comes late', async () => {
      persistNewSignIn(pairOf('ann'));
      const annRefreshed = JSON.stringify(pairOf('ann', 600));
      await signInHere();
      await storageEvent(SESSION_STORAGE_KEY, annRefreshed);
      await storageEvent(SESSION_STORAGE_KEY, null);
      await storageEvent(SESSION_ENDED_STORAGE_KEY, '1');

      expect(storedPerson()).toBe('bob');
      expect(isSessionEnded()).toBe(false);
      expect(screen.getByRole('status')).toHaveTextContent('bob');
      expect(reload).not.toHaveBeenCalled();
    });

    // The second tab does not know the new sign-in yet, so it still sees the old session as stored.
    it.each([
      ['stores its refreshed pair', false, true],
      ['ends its session', false, false],
      ['ends its session, from before this version', true, false],
    ])('it %s over the new one', async (_name, isLegacy, isRefresh) => {
      if (isLegacy) {
        const ann = pairOf('ann');
        window.localStorage.setItem('workos_access_token', ann.access_token);
        window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(ann));
      } else {
        persistNewSignIn(pairOf('ann'));
      }
      const annJson = sharedJson()!;
      const annAccess = loadCachedSession()!.access_token;
      await signInHere();

      const bobJson = sharedJson();
      window.localStorage.setItem('workos_access_token', annAccess);
      window.localStorage.setItem(SESSION_STORAGE_KEY, annJson);
      const tab = await otherTab();
      tab.persistSession(isRefresh ? pairOf('ann', 600) : null);
      if (!isRefresh) window.localStorage.setItem(SESSION_ENDED_STORAGE_KEY, '1');
      expect(storedPerson()).not.toBe('bob');
      await storageEvent(SESSION_STORAGE_KEY, sharedJson());
      if (!isRefresh) await storageEvent(SESSION_ENDED_STORAGE_KEY, '1');

      expect(sharedJson()).toBe(bobJson);
      expect(storedPerson()).toBe('bob');
      expect(isSessionEnded()).toBe(false);
      expect(screen.getByRole('status')).toHaveTextContent('bob');
      expect(reload).not.toHaveBeenCalled();
    });

    it('a tab that still runs the version before this one is not answered', async () => {
      persistNewSignIn(pairOf('ann'));
      await signInHere();
      const setItem = vi.spyOn(Storage.prototype, 'setItem');

      // The old version takes over what it sees and stores it again, without the time.
      for (const seconds of [300, 600]) {
        const { access_token, refresh_token } = pairOf('bob', seconds);
        const written = JSON.stringify({ access_token, refresh_token });
        window.localStorage.setItem('workos_access_token', access_token);
        window.localStorage.setItem(SESSION_STORAGE_KEY, written);
        setItem.mockClear();
        await storageEvent(SESSION_STORAGE_KEY, written);

        // A write of another value here is an event there, and so on without end.
        const answers = setItem.mock.calls.filter(([key]) => key === SESSION_STORAGE_KEY);
        expect(answers.filter(([, value]) => value !== written)).toEqual([]);
        expect(loadCachedSession()?.refresh_token).toBe(`bob-${seconds}`);
      }
      setItem.mockRestore();
      expect(screen.getByRole('status')).toHaveTextContent('bob');
      expect(isSessionEnded()).toBe(false);
    });

    it('a sign-out and a later sign-in there still count here', async () => {
      persistNewSignIn(pairOf('ann'));
      await signInHere();
      const tab = await otherTab();

      tab.persistSession(pairOf('bob', 600));
      await storageEvent(SESSION_STORAGE_KEY, sharedJson());
      expect(loadCachedSession()?.refresh_token).toBe('bob-600');

      tab.persistSession(null);
      await storageEvent(SESSION_STORAGE_KEY, null);
      expect(loadCachedSession()).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('nobody');

      tab.persistNewSignIn(pairOf('ann', 601));
      await storageEvent(SESSION_STORAGE_KEY, sharedJson());
      expect(storedPerson()).toBe('ann');
    });
  });

  it('a request of the old person that is refused late does not end the new session', async () => {
    persistNewSignIn(pairOf('ann'));
    hold.add('ann');
    const request = fetchWithAuth('/v1/characters').catch((error: Error) => error.name);
    await settle();
    const { refresh_token: _none, ...bob } = pairOf('bob');
    persistNewSignIn(bob);

    answer('ann', new Response('{}', { status: 401 }));
    await settle();
    expect(await request).toBe('SessionExpiredError');
    expect(storedPerson()).toBe('bob');
    expect(isSessionEnded()).toBe(false);
  });
});
