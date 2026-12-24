import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '../AuthContext';

import {
  clearSessionEnded,
  persistSession,
  SESSION_STORAGE_KEY,
} from '@/services/auth/TokenService';

/**
 * #1113 (carried over from #1302): another tab signs out while this tab has auth work due or in
 * flight. The signed-out session must not be used again or written back.
 */
vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: { reportClientFailure: vi.fn() },
}));
vi.mock('@/hooks/auth/use-blog-role', () => ({
  useBlogRole: () => ({
    blogRole: null,
    blogRoleLoading: false,
    isBlogAdmin: false,
    refreshBlogRole: vi.fn(),
  }),
}));
vi.mock('@/hooks/auth/use-user-plan', () => ({
  useUserPlan: () => ({
    userPlan: null,
    userPlanLoading: false,
    userPlanError: false,
    refreshUserPlan: vi.fn(),
  }),
}));

function Probe() {
  const { loading, session, user, sessionEnded } = useAuth();
  return (
    <div data-testid="probe">
      {JSON.stringify({
        loading,
        sessionEnded,
        accessToken: session?.access_token ?? null,
        signedIn: user !== null,
      })}
    </div>
  );
}

const probe = (): {
  loading: boolean;
  sessionEnded: boolean;
  accessToken: string | null;
  signedIn: boolean;
} => JSON.parse(screen.getByTestId('probe').textContent || '{}');

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const authMeOk = (): Response => json(200, { result: { data: { id: 'user-1', email: 'a' } } });

const jwt = (expiresInMs: number): string =>
  `h.${btoa(JSON.stringify({ exp: Math.floor((Date.now() + expiresInMs) / 1000) }))}.s`;

/** What tab A's sign-out does to the storage both tabs share. The event comes later. */
const signOutInOtherTab = (): void => {
  window.localStorage.removeItem('workos_access_token');
  window.localStorage.removeItem('workos_refresh_token');
  window.localStorage.removeItem(SESSION_STORAGE_KEY);
};
const deliverSignOutEvent = (): void => {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY, newValue: null }));
  });
};
const settle = (ms = 0): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const expectSignedOut = (): void => {
  expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  expect(window.localStorage.getItem('workos_access_token')).toBeNull();
  expect(window.sessionStorage.getItem('workos_refresh_token')).toBeNull();
  expect(probe()).toEqual({
    loading: false,
    sessionEnded: false,
    accessToken: null,
    signedIn: false,
  });
};

describe('sign-out in another tab while this tab has auth work open (#1113)', () => {
  let answerAuthMe: () => Promise<Response>;
  let answerRefresh: () => Promise<Response>;
  const refreshCalls = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    refreshCalls.mockClear();
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    answerAuthMe = async () => authMeOk();
    answerRefresh = async () =>
      json(200, { accessToken: 'new-access', refreshToken: 'new-refresh' });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (String(url).includes('/api/trpc/auth.me')) return answerAuthMe();
        if (String(url).includes('/v1/auth/refresh')) {
          refreshCalls();
          return answerRefresh();
        }
        return Promise.resolve(json(404, {}));
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const mount = (): void => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
  };

  it('(a) the refresh timer does not spend the old pair before the sign-out event arrives', async () => {
    // Due for refresh 60 s from now (the margin is two minutes).
    persistSession({ access_token: jwt(180_000), refresh_token: 'old-refresh' });
    mount();
    await waitFor(() => expect(probe().signedIn).toBe(true));
    await settle();
    signOutInOtherTab();
    await settle(62_000);

    expect(refreshCalls).not.toHaveBeenCalled();
    expectSignedOut();

    deliverSignOutEvent();
    await settle();
    expectSignedOut();
  });

  it('(b) a refresh that finishes after the sign-out does not store its new pair', async () => {
    let finishRefresh!: (response: Response) => void;
    answerRefresh = () => new Promise((resolve) => (finishRefresh = resolve));
    persistSession({ access_token: jwt(180_000), refresh_token: 'old-refresh' });
    mount();
    await waitFor(() => expect(probe().signedIn).toBe(true));
    await settle(62_000);
    expect(refreshCalls).toHaveBeenCalledTimes(1);

    signOutInOtherTab();
    deliverSignOutEvent();
    finishRefresh(json(200, { accessToken: 'new-access', refreshToken: 'new-refresh' }));
    await settle(100);

    expectSignedOut();
  });

  it.each([
    ['answers', authMeOk],
    ['fails with a 503', () => json(503, {})],
  ])('(b) a session check that %s after the sign-out does not sign back in', async (_n, answer) => {
    let finishAuthMe!: (response: Response) => void;
    answerAuthMe = () => new Promise((resolve) => (finishAuthMe = resolve));
    persistSession({ access_token: 'old-access', refresh_token: 'old-refresh' });
    mount();
    await waitFor(() => expect(finishAuthMe).toBeTypeOf('function'));

    signOutInOtherTab();
    deliverSignOutEvent();
    finishAuthMe(answer());
    await settle(100);

    expectSignedOut();
  });

  it('a timer refresh with no sign-out still stores the new pair', async () => {
    persistSession({ access_token: jwt(180_000), refresh_token: 'old-refresh' });
    mount();
    await waitFor(() => expect(probe().signedIn).toBe(true));
    await settle(62_000);

    expect(refreshCalls).toHaveBeenCalledTimes(1);
    expect(probe().accessToken).toBe('new-access');
    expect(JSON.parse(window.localStorage.getItem(SESSION_STORAGE_KEY)!)).toEqual({
      access_token: 'new-access',
      refresh_token: 'new-refresh',
    });
  });
});
