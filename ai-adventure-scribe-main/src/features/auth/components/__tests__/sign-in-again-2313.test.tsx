/**
 * #2313: a session that is over for a reason our server does not know answers 503 for ever. The
 * person gets a way out, and nothing is signed out before they press it. AuthProvider, the token
 * service, the route guard and the composer are real; only the network and the clock are fakes.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REFRESH_UNAVAILABLE_REPLY } from '../../../../../shared/test-fixtures/auth-refresh-replies';
import ProtectedRoute from '../ProtectedRoute';
import SignInPage from '../SignInPage';

import { AuthProvider } from '@/contexts/AuthContext';
import { ChatInput } from '@/features/game-session/components/chat/ChatInput';
import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import {
  clearSessionEnded,
  isSessionEnded,
  loadCachedSession,
  persistSession,
} from '@/services/auth/TokenService';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/user-data-api', () => ({ userDataApi: { reportClientFailure: vi.fn() } }));
vi.mock('@/hooks/auth/use-blog-role', () => ({ useBlogRole: () => ({}) }));
vi.mock('@/hooks/auth/use-user-plan', () => ({ useUserPlan: () => ({}) }));

const GAME = '/app/game/g1?tab=story';
const LOGIN = '/v1/auth/login?returnTo=';
const tokenThatExpiresIn = (seconds: number): string =>
  `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds }))}.s`;
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status });

const advance = (ms: number): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const signInAgain = (): HTMLElement | null =>
  screen.queryByRole('button', { name: 'Sign in again' });
/** A request of the page, as an open game makes them all the time. */
const pollOnce = (): void => void fetchWithAuth('/v1/sessions/g1').catch(() => undefined);
const box = (): HTMLTextAreaElement =>
  screen.getByLabelText<HTMLTextAreaElement>('Describe what your character would like to do');

describe('a sign-in that cannot be renewed (#2313)', () => {
  const originalLocation = window.location;
  let refreshReply: { status: number; body: unknown };
  let refreshes: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    refreshReply = REFRESH_UNAVAILABLE_REPLY;
    refreshes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/v1/auth/refresh')) {
          refreshes += 1;
          return json(refreshReply.status, refreshReply.body);
        }
        const token = new Headers(init?.headers).get('Authorization')!;
        const { exp } = JSON.parse(atob(token.split('.')[1])) as { exp: number };
        return exp * 1000 > Date.now()
          ? json(200, { result: { data: { id: 'u1', email: 'player@example.test' } } })
          : json(401, {});
      }),
    );
    const at = new URL(GAME, originalLocation.origin);
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { origin: at.origin, pathname: at.pathname, search: at.search, hash: '', href: '' },
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const open = (page: React.ReactElement, path = GAME): void => {
    render(
      <HelmetProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>
        </AuthProvider>
      </HelmetProvider>,
    );
  };
  const game = (
    <ProtectedRoute>
      <ChatInput onSendMessage={vi.fn()} isDisabled={false} />
    </ProtectedRoute>
  );

  it.each([
    ['the full page', game, GAME, GAME],
    [
      'the sign-in page',
      <SignInPage key="page" />,
      '/auth/sign-in?error=auth_failed&returnTo=%2Fapp%2Faccount',
      '/app/account',
    ],
  ])('%s offers a new sign-in after three tries', async (name, page, path, returnTo) => {
    const pair = { access_token: tokenThatExpiresIn(-60), refresh_token: name };
    persistSession(pair);
    open(page, path);
    await advance(500);

    expect(screen.getByRole('alert')).toHaveTextContent('Connection issue');
    expect(refreshes).toBe(1);
    expect(signInAgain()).toBeNull();

    await advance(15_000);
    expect(refreshes).toBeGreaterThanOrEqual(3);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(loadCachedSession()).toEqual(pair);

    fireEvent.click(signInAgain()!);
    expect(window.location.href).toContain(`${LOGIN}${encodeURIComponent(returnTo)}`);
    // A sign-in that is not finished loses nothing.
    expect(loadCachedSession()).toEqual(pair);
    expect(isSessionEnded()).toBe(false);
  });

  it('Retry on the full page goes out at once while a wait is running', async () => {
    persistSession({ access_token: tokenThatExpiresIn(-60), refresh_token: 'r' });
    open(game);
    // The try at 14 s was refused and started a pause; a request of the page waits in it.
    await advance(500); // React runs its effects after each `advance`.
    await advance(14_000);
    const spent = refreshes;
    pollOnce();
    await advance(500);
    expect(refreshes).toBe(spent);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await advance(200);
    expect(refreshes).toBe(spent + 1);
  });

  describe('in the game', () => {
    const playUntilTheTokenEnds = async (): Promise<void> => {
      persistSession({ access_token: tokenThatExpiresIn(300), refresh_token: 'r' });
      open(game);
      await advance(500);
      fireEvent.change(box(), { target: { value: 'I open the iron door ' } });
      // Due at 180 s; the fifth refusal shows the bar. The token still works until 300 s.
      await advance(270_000);
      expect(screen.getByRole('status')).toHaveTextContent(
        'Connection problem. Your sign-in is still saved.',
      );
      expect(signInAgain()).toBeNull();
      await advance(31_000);
    };

    it('the bar offers it when the token ends, and the typed text comes back', async () => {
      await playUntilTheTokenEnds();
      expect(box()).toHaveValue('I open the iron door ');

      // "Try again" that fails keeps the way out in place.
      for (let i = 0; i < 4; i += 1) {
        pollOnce();
        await advance(16_000);
      }
      const spent = refreshes;
      pollOnce();
      await advance(200);
      expect(refreshes).toBe(spent + 1);
      // This one waits, and "Try again" ends the wait.
      pollOnce();
      await advance(200);
      expect(refreshes).toBe(spent + 1);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await advance(200);
      expect(refreshes).toBe(spent + 2);

      fireEvent.click(signInAgain()!);
      expect(window.location.href).toContain(`${LOGIN}${encodeURIComponent(GAME)}`);
      expect(loadCachedSession()?.refresh_token).toBe('r');

      // The person comes back from the sign-in to a page that loads anew.
      cleanup();
      persistSession({ access_token: tokenThatExpiresIn(300), refresh_token: 'r2' });
      open(game);
      await advance(500);
      expect(box()).toHaveValue('I open the iron door ');
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('a fault that ends signs nobody out, and the offer goes away', async () => {
      await playUntilTheTokenEnds();
      refreshReply = {
        status: 200,
        body: { accessToken: tokenThatExpiresIn(300), refreshToken: 'r2' },
      };
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await advance(1_200);

      expect(screen.queryByRole('status')).toBeNull();
      expect(box()).toHaveValue('I open the iron door ');
      expect(loadCachedSession()?.refresh_token).toBe('r2');
    });
  });
});
