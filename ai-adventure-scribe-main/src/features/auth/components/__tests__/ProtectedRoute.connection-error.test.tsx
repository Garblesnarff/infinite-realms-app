import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import ProtectedRoute from '../ProtectedRoute';

const { useAuthMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: (...args: unknown[]) => useAuthMock(...args),
}));

vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    SESSION_ENDED_MESSAGE: 'Your session ended, sign in again',
  }),
);

const baseAuth = {
  user: null,
  session: null,
  sessionEnded: false,
  loading: false,
  connectionError: false,
  blogRole: null,
  blogRoleLoading: false,
  isBlogAdmin: false,
  refreshBlogRole: vi.fn(),
  userPlan: null,
  userPlanLoading: false,
  userPlanError: false,
  refreshUserPlan: vi.fn(),
  refreshAuth: vi.fn(),
  signUp: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
};

describe('ProtectedRoute connection error (#565)', () => {
  it('offers Retry instead of the sign-in page when the backend was unreachable', () => {
    const refreshAuth = vi.fn().mockResolvedValue(undefined);
    useAuthMock.mockReturnValue({ ...baseAuth, connectionError: true, refreshAuth });

    render(
      <ProtectedRoute>
        <div>app</div>
      </ProtectedRoute>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Connection issue');
    expect(screen.queryByText('app')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refreshAuth).toHaveBeenCalledTimes(1);
  });

  it('shows a connection notice over the game after transient refresh gives up (#33)', () => {
    const rearmTransientRefresh = vi.fn();
    useAuthMock.mockReturnValue({
      ...baseAuth,
      user: { id: 'u1', email: 'player@example.com' },
      transientRefreshPaused: true,
      rearmTransientRefresh,
    });

    render(
      <ProtectedRoute>
        <div>app</div>
      </ProtectedRoute>,
    );

    expect(screen.getByText('app')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Connection problem. Your sign-in is still saved.',
    );
    expect(
      screen.queryByRole('button', { name: /sign in or create an account/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Your session ended, sign in again')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(rearmTransientRefresh).toHaveBeenCalledTimes(1);
  });

  it('tells the page how much room the notice takes, and gives it back (#2313)', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(61);
    const taken = (): string => document.documentElement.style.getPropertyValue('--notice-height');
    const page = (
      <ProtectedRoute>
        <div>app</div>
      </ProtectedRoute>
    );
    const user = { id: 'u1', email: 'player@example.com' };
    useAuthMock.mockReturnValue({ ...baseAuth, user, transientRefreshPaused: true });
    const { rerender } = render(page);
    expect(taken()).toBe('61px');

    // A phone is turned: the buttons go to a second line.
    height.mockReturnValue(88);
    fireEvent(window, new Event('resize'));
    expect(taken()).toBe('88px');

    useAuthMock.mockReturnValue({ ...baseAuth, user, transientRefreshPaused: false });
    rerender(
      <ProtectedRoute>
        <div>app</div>
      </ProtectedRoute>,
    );
    expect(taken()).toBe('');
    height.mockRestore();
  });

  it('still renders children once the user is set, even with a stale connectionError', () => {
    useAuthMock.mockReturnValue({
      ...baseAuth,
      connectionError: true,
      user: { id: 'u1', email: 'player@example.com' },
    });

    render(
      <ProtectedRoute>
        <div>app</div>
      </ProtectedRoute>,
    );

    expect(screen.getByText('app')).toBeInTheDocument();
  });

  it('shows the ended-session message before the sign-in action', () => {
    useAuthMock.mockReturnValue({ ...baseAuth, sessionEnded: true });

    render(
      <MemoryRouter initialEntries={['/app?tab=combat#turn-3']}>
        <ProtectedRoute>
          <div>app</div>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Your session ended, sign in again');
    expect(screen.getByRole('button', { name: /sign in or create an account/i })).toBeVisible();
  });
});
