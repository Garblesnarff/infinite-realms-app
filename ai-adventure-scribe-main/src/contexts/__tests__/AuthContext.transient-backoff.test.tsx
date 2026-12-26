/**
 * #33: five transient refresh failures back off 2s, 4s, 8s, 16s and then stop.
 * A success starts the next delay at 2s. invalid_grant does not wait.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '../AuthContext';

import { ProtectedRoute } from '@/features/auth';
import {
  clearSessionEnded,
  getTokenExpiry,
  isSessionEnded,
  loadCachedSession,
  persistSession,
  SESSION_STORAGE_KEY,
} from '@/services/auth/TokenService';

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
  const { loading, transientRefreshPaused, user, sessionEnded } = useAuth();
  return (
    <div data-testid="probe">
      {JSON.stringify({
        loading,
        transientRefreshPaused,
        sessionEnded,
        userEmail: user?.email ?? null,
      })}
    </div>
  );
}

function probeState(): {
  loading: boolean;
  transientRefreshPaused: boolean;
  sessionEnded: boolean;
  userEmail: string | null;
} {
  return JSON.parse(screen.getByTestId('probe').textContent || '{}');
}

const jsonResponse = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const tokenWithExpiry = (secondsFromNow: number): string =>
  `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsFromNow }))}.signature`;

const signedIn = { result: { data: { id: 'u1', email: 'player@example.com' } } };

describe('AuthContext transient refresh backoff (#33)', () => {
  let refreshAttempts = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    refreshAttempts = 0;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function flush(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function installSession(accessToken: string): void {
    persistSession({ access_token: accessToken, refresh_token: 'old-refresh' });
  }

  /** Another tab's storage write. jsdom sometimes lacks StorageEvent. */
  function dispatchStorage(key: string, newValue: string, oldValue: string | null): void {
    let event: StorageEvent;
    try {
      event = new StorageEvent('storage', {
        key,
        newValue,
        oldValue,
        storageArea: window.localStorage,
      });
    } catch {
      event = new window.Event('storage') as StorageEvent;
      Object.defineProperties(event, {
        key: { value: key },
        newValue: { value: newValue },
        oldValue: { value: oldValue },
      });
    }
    act(() => {
      window.dispatchEvent(event);
    });
  }

  /** Walk the 2s/4s/8s/16s chain until the fifth 502 pauses the notice. */
  async function signInUntilPaused(): Promise<string> {
    const expiringToken = tokenWithExpiry(360);
    installSession(expiringToken);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/api/trpc/auth.me')) {
        return Promise.resolve(jsonResponse(200, signedIn));
      }
      if (String(url).includes('/v1/auth/refresh')) {
        refreshAttempts += 1;
        return Promise.resolve(jsonResponse(502));
      }
      return Promise.resolve(jsonResponse(404));
    });

    render(
      <AuthProvider>
        <ProtectedRoute>
          <Probe />
        </ProtectedRoute>
      </AuthProvider>,
    );
    await flush();
    const refreshDelay = getTokenExpiry(expiringToken)! - 2 * 60 * 1000 - Date.now();
    await advance(refreshDelay);
    await advance(100);
    await advance(33_000);
    expect(refreshAttempts).toBe(5);
    expect(probeState().transientRefreshPaused).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Connection problem. Your sign-in is still saved.',
    );
    return expiringToken;
  }

  it('stops after five transient failures and keeps the signed-in game', async () => {
    const expiringToken = tokenWithExpiry(360);
    installSession(expiringToken);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/api/trpc/auth.me')) {
        return Promise.resolve(jsonResponse(200, signedIn));
      }
      if (String(url).includes('/v1/auth/refresh')) {
        refreshAttempts += 1;
        return Promise.resolve(jsonResponse(502));
      }
      return Promise.resolve(jsonResponse(404));
    });

    render(
      <AuthProvider>
        <ProtectedRoute>
          <Probe />
        </ProtectedRoute>
      </AuthProvider>,
    );
    await flush();
    expect(probeState().userEmail).toBe('player@example.com');

    const refreshDelay = getTokenExpiry(expiringToken)! - 2 * 60 * 1000 - Date.now();
    await advance(refreshDelay);
    await advance(100);
    expect(refreshAttempts).toBe(1);

    let clock = 0;
    const go = async (ms: number): Promise<void> => {
      await advance(ms - clock);
      clock = ms;
    };
    // 2s, 4s, 8s, 16s, then no sixth call. Buckets leave room for the 100ms settle.
    await go(1_500);
    expect(refreshAttempts).toBe(1);
    await go(2_500);
    expect(refreshAttempts).toBe(2);
    await go(5_500);
    expect(refreshAttempts).toBe(2);
    await go(7_500);
    expect(refreshAttempts).toBe(3);
    await go(14_000);
    expect(refreshAttempts).toBe(3);
    await go(16_000);
    expect(refreshAttempts).toBe(4);
    await go(29_000);
    expect(refreshAttempts).toBe(4);
    await go(33_000);
    expect(refreshAttempts).toBe(5);

    await advance(60_000);
    expect(refreshAttempts).toBe(5);
    expect(probeState().transientRefreshPaused).toBe(true);
    expect(probeState().sessionEnded).toBe(false);
    expect(probeState().userEmail).toBe('player@example.com');
    expect(loadCachedSession()?.access_token).toBe(expiringToken);
    expect(isSessionEnded()).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Connection problem. Your sign-in is still saved.',
    );
    expect(screen.getByTestId('probe')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /sign in or create an account/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    await advance(2_000);
    expect(refreshAttempts).toBe(6);
  });

  it('starts the next backoff at 2s after a success', async () => {
    const expiringToken = tokenWithExpiry(360);
    installSession(expiringToken);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/api/trpc/auth.me')) {
        return Promise.resolve(jsonResponse(200, signedIn));
      }
      if (String(url).includes('/v1/auth/refresh')) {
        refreshAttempts += 1;
        if (refreshAttempts === 3) {
          return Promise.resolve(
            jsonResponse(200, { accessToken: expiringToken, refreshToken: 'fresh-refresh' }),
          );
        }
        return Promise.resolve(jsonResponse(502));
      }
      return Promise.resolve(jsonResponse(404));
    });

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await flush();

    const refreshDelay = getTokenExpiry(expiringToken)! - 2 * 60 * 1000 - Date.now();
    await advance(refreshDelay);
    await advance(100);
    expect(refreshAttempts).toBe(1);

    let clock = 0;
    const go = async (ms: number): Promise<void> => {
      await advance(ms - clock);
      clock = ms;
    };
    await go(2_500);
    expect(refreshAttempts).toBe(2);
    await go(6_200);
    expect(refreshAttempts).toBe(3);
    expect(loadCachedSession()?.refresh_token).toBe('fresh-refresh');
    // The same access token is still inside the two-minute window, so the next
    // try is soon. A reset count waits 2s after that failure, not 8s.
    await go(8_000);
    expect(refreshAttempts).toBe(4);
    await go(9_000);
    expect(refreshAttempts).toBe(4);
    await go(11_000);
    expect(refreshAttempts).toBe(5);
  });

  it('does not back off a terminal invalid_grant', async () => {
    const expiringToken = tokenWithExpiry(360);
    installSession(expiringToken);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/api/trpc/auth.me')) {
        return Promise.resolve(jsonResponse(200, signedIn));
      }
      if (String(url).includes('/v1/auth/refresh')) {
        refreshAttempts += 1;
        return Promise.resolve(jsonResponse(401, { error: 'invalid_grant' }));
      }
      return Promise.resolve(jsonResponse(404));
    });

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await flush();
    expect(probeState().userEmail).toBe('player@example.com');

    const refreshDelay = getTokenExpiry(expiringToken)! - 2 * 60 * 1000 - Date.now();
    await advance(refreshDelay);
    await advance(100);
    expect(refreshAttempts).toBe(1);
    expect(isSessionEnded()).toBe(true);
    expect(probeState().transientRefreshPaused).toBe(false);
    expect(probeState().userEmail).toBeNull();

    await advance(10_000);
    expect(refreshAttempts).toBe(1);
  });

  it('clears the notice when another tab stores a fresh token', async () => {
    const expiringToken = await signInUntilPaused();
    const fresh = tokenWithExpiry(3_600);
    const freshPair = JSON.stringify({ access_token: fresh, refresh_token: 'other-tab-refresh' });
    // The browser shows the new values before it sends the event.
    window.localStorage.setItem('workos_access_token', fresh);
    window.localStorage.setItem(SESSION_STORAGE_KEY, freshPair);
    dispatchStorage(
      SESSION_STORAGE_KEY,
      freshPair,
      JSON.stringify({ access_token: expiringToken, refresh_token: 'old-refresh' }),
    );
    await flush();

    expect(probeState().transientRefreshPaused).toBe(false);
    expect(probeState().userEmail).toBe('player@example.com');
    expect(probeState().sessionEnded).toBe(false);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe')).toBeInTheDocument();
    expect(refreshAttempts).toBe(5);
  });

  it('restarts the refresh when the browser comes online', async () => {
    await signInUntilPaused();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await flush();
    await advance(2_000);

    expect(refreshAttempts).toBe(6);
    expect(probeState().transientRefreshPaused).toBe(false);
    expect(probeState().userEmail).toBe('player@example.com');
    expect(probeState().sessionEnded).toBe(false);
  });

  it('backs off a non-terminal refresh error instead of retrying every second', async () => {
    const expiringToken = tokenWithExpiry(360);
    installSession(expiringToken);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/api/trpc/auth.me')) {
        return Promise.resolve(jsonResponse(200, signedIn));
      }
      if (String(url).includes('/v1/auth/refresh')) {
        refreshAttempts += 1;
        return Promise.reject(new Error('boom'));
      }
      return Promise.resolve(jsonResponse(404));
    });

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await flush();
    const refreshDelay = getTokenExpiry(expiringToken)! - 2 * 60 * 1000 - Date.now();
    await advance(refreshDelay);
    await advance(100);
    expect(refreshAttempts).toBe(1);
    expect(probeState().sessionEnded).toBe(false);
    expect(probeState().userEmail).toBe('player@example.com');

    await advance(1_500);
    expect(refreshAttempts).toBe(1);
    await advance(1_000);
    expect(refreshAttempts).toBe(2);
  });

  it('does not arm a refresh timer when the refresh resolves after unmount', async () => {
    let release: (response: Response) => void = () => {};
    const expiringToken = tokenWithExpiry(360);
    installSession(expiringToken);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/api/trpc/auth.me')) {
        return Promise.resolve(jsonResponse(200, signedIn));
      }
      if (String(url).includes('/v1/auth/refresh')) {
        refreshAttempts += 1;
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(jsonResponse(404));
    });

    const view = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await flush();
    const refreshDelay = getTokenExpiry(expiringToken)! - 2 * 60 * 1000 - Date.now();
    await advance(refreshDelay);
    await advance(100);
    expect(refreshAttempts).toBe(1);

    view.unmount();
    await act(async () => {
      release(jsonResponse(502));
      await Promise.resolve();
      await Promise.resolve();
    });
    await advance(10_000);
    expect(refreshAttempts).toBe(1);
  });
});
