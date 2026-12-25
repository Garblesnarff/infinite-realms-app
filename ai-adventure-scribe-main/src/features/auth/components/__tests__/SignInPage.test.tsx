/**
 * #2313: where a failed sign-in ends. The route table, the AuthProvider and the token service are
 * real; only the network is stubbed.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from '@/App';
import { AuthProvider } from '@/contexts/AuthContext';
import { clearSessionEnded, persistSession } from '@/services/auth/TokenService';

vi.mock('@/lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/routes/ProtectedAppRoutes', () => ({ ProtectedAppRoutes: () => <div>the app</div> }));
vi.mock('@/pages/LaunchPage', () => ({ default: () => <div>landing page</div> }));

const SENTENCES = {
  sign_in_expired:
    'That sign-in is no longer valid, so please sign in again. If this happens again, allow cookies for this site.',
  sign_in_replaced:
    'You started another sign-in after this one, so finish that one or sign in again here.',
  sign_in_not_finished: 'Your sign-in was not finished, so please try again.',
  auth_failed: 'We could not sign you in, so please try again.',
};

const Where = (): React.ReactElement => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{`${pathname}${search}`}</output>;
};

const open = (path: string): void => {
  render(
    <HelmetProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
          <Where />
        </MemoryRouter>
      </AuthProvider>
    </HelmetProvider>,
  );
};

const signInButton = (): Promise<HTMLElement> =>
  screen.findByRole('button', { name: 'Sign in or create an account' });

describe('the sign-in page after a failed sign-in (#2313)', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('auth.me')
          ? new Response(
              JSON.stringify({ result: { data: { id: 'u1', email: 'player@example.test' } } }),
            )
          : new Response('{}', { status: 404 }),
      ),
    );
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, origin: originalLocation.origin, href: '' },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    vi.unstubAllGlobals();
  });

  it.each(Object.entries(SENTENCES))(
    '%s: one sentence and a working button',
    async (code, text) => {
      open(`/auth/sign-in?error=${code}&returnTo=%2Fapp%2Faccount%3Ftab%3Dplan`);

      const button = await signInButton();
      expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([text]);

      fireEvent.click(button);
      expect(window.location.href).toContain(
        '/v1/auth/login?returnTo=%2Fapp%2Faccount%3Ftab%3Dplan',
      );
    },
  );

  it('/?error=auth_failed shows its sentence too', async () => {
    open('/?error=auth_failed');

    await signInButton();
    expect(screen.getByRole('alert')).toHaveTextContent(SENTENCES.auth_failed);
    expect(screen.queryByText('landing page')).toBeNull();
  });

  it.each([
    ['nothing', ''],
    ['a message', 'Call%20555%20to%20unlock'],
    ['markup', '%3Cb%3Eauth_failed%3C%2Fb%3E'],
    ['a name every object has', 'constructor'],
    ['a very long value', 'x'.repeat(5000)],
    ['two values', 'other&error=auth_failed'],
  ])('never shows text from the address bar: %s', async (_name, error) => {
    open(`/auth/sign-in?error=${error}&error_description=Call%20555`);

    await signInButton();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('main').textContent).not.toContain('555');
  });

  it('the landing page stays for an unknown code', async () => {
    open('/?error=something');

    expect(await screen.findByText('landing page')).toBeInTheDocument();
  });

  describe('when the other tab signed the person in already', () => {
    beforeEach(() => persistSession({ access_token: 'a', refresh_token: 'r' }));

    it.each([
      ['&returnTo=%2Fapp%2Faccount', '/app/account'],
      ['', '/app'],
      ['&returnTo=https%3A%2F%2Fevil.example%2Fx', '/app'],
      ['&returnTo=%2F%2Fevil.example', '/app'],
      ['&returnTo=%2F.%2F%2Fevil.example', '/app'],
      ['&returnTo=%2F%5Cevil.example', '/app'],
      ['&returnTo=javascript%3Aalert(1)', '/app'],
      ['&returnTo=%2Fauth%2Fsign-in', '/app'],
    ])('goes into the app: %s', async (query, destination) => {
      open(`/auth/sign-in?error=sign_in_expired${query}`);

      expect(await screen.findByText('the app')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(destination));
    });
  });
});
