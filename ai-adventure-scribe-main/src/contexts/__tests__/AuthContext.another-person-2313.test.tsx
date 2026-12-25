/**
 * #2313: a tab that is open under the old name when another person signs in. AuthProvider, the
 * route guard, the token service and the composer are real; the network, the clock and
 * `location.reload` are fakes.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider, useAuth } from '../AuthContext';

import { ProtectedRoute } from '@/features/auth';
import { ChatInput } from '@/features/game-session/components/chat/ChatInput';
import {
  clearSessionEnded,
  persistSession,
  SESSION_STORAGE_KEY,
} from '@/services/auth/TokenService';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/user-data-api', () => ({ userDataApi: { reportClientFailure: vi.fn() } }));
vi.mock('@/hooks/auth/use-blog-role', () => ({ useBlogRole: () => ({}) }));
vi.mock('@/hooks/auth/use-user-plan', () => ({ useUserPlan: () => ({}) }));

const pairOf = (sub: string, seconds = 300): { access_token: string; refresh_token: string } => ({
  access_token: `h.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + seconds }))}.s`,
  refresh_token: `${sub}-${seconds}`,
});

describe('another person signs in while a tab is open (#2313)', () => {
  const originalLocation = window.location;
  const reload = vi.fn();
  /** Whom the server names for a token. Normally the person in the token. */
  let nameOf: (sub: string) => string;

  beforeEach(() => {
    vi.useFakeTimers();
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    reload.mockClear();
    nameOf = (sub) => sub;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const token = new Headers(init?.headers).get('Authorization') ?? '';
        const { sub } = JSON.parse(atob(token.split('.')[1])) as { sub: string };
        return new Response(JSON.stringify({ result: { data: { id: nameOf(sub), email: 'x' } } }));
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

  const settle = (): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(200)));
  const Name = (): React.ReactElement => <output>{useAuth().user?.id}</output>;
  /** Loads the page, as `location.reload` does. */
  const load = async (): Promise<void> => {
    cleanup();
    render(
      <AuthProvider>
        <MemoryRouter>
          <ProtectedRoute>
            <Name />
            <ChatInput sessionId="g1" onSendMessage={vi.fn()} isDisabled={false} />
          </ProtectedRoute>
        </MemoryRouter>
      </AuthProvider>,
    );
    await settle();
  };
  const box = (): HTMLTextAreaElement =>
    screen.getByLabelText<HTMLTextAreaElement>('Describe what your character would like to do');
  const storeInAnotherTab = (pair: { access_token: string; refresh_token: string }): void => {
    window.localStorage.setItem('workos_access_token', pair.access_token);
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(pair));
  };
  const storageEvent = async (): Promise<void> => {
    const event = new Event('storage');
    Object.assign(event, {
      key: SESSION_STORAGE_KEY,
      newValue: window.localStorage.getItem(SESSION_STORAGE_KEY),
    });
    act(() => void window.dispatchEvent(event));
    await settle();
  };

  it('loads the page again one time, and the text of the old person stays theirs', async () => {
    persistSession(pairOf('ann'));
    await load();
    fireEvent.change(box(), { target: { value: 'I open the iron door' } });

    storeInAnotherTab(pairOf('bob'));
    await storageEvent();
    expect(reload).toHaveBeenCalledTimes(1);

    await load();
    expect(screen.getByRole('status')).toHaveTextContent('bob');
    expect(box()).toHaveValue('');
    await storageEvent();
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(reload).toHaveBeenCalledTimes(1);

    // Back to the first person: the tab loads again for them too.
    storeInAnotherTab(pairOf('ann', 301));
    await storageEvent();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it.each(['focus', 'pageshow'])(
    'a frozen tab got no storage event: it looks on %s',
    async (name) => {
      persistSession(pairOf('ann'));
      await load();
      storeInAnotherTab(pairOf('bob'));
      expect(reload).not.toHaveBeenCalled();

      act(() => void window.dispatchEvent(new Event(name)));
      expect(reload).toHaveBeenCalledTimes(1);
    },
  );

  it('new tokens of the same person never load the page again, and the text stays', async () => {
    persistSession(pairOf('ann'));
    await load();
    fireEvent.change(box(), { target: { value: 'I open the iron door' } });

    storeInAnotherTab(pairOf('ann', 600));
    await storageEvent();
    act(() => void window.dispatchEvent(new Event('focus')));

    expect(reload).not.toHaveBeenCalled();
    expect(box()).toHaveValue('I open the iron door');
  });

  it('a token that names no person never loads the page again', async () => {
    persistSession(pairOf('ann'));
    await load();
    storeInAnotherTab({ access_token: 'opaque', refresh_token: 'r' });
    await storageEvent();

    expect(reload).not.toHaveBeenCalled();
  });

  it('no loop when the server and the token name different people', async () => {
    nameOf = () => 'someone';
    persistSession(pairOf('ann'));
    for (let i = 0; i < 4; i += 1) await load();

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
