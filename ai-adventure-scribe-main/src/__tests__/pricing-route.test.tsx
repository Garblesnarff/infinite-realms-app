import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import App from '../App';

import { REFUND_WORDS } from '@/config/legal';
import { launchPageContent } from '@/data/launchPageContent';
import { persistSession } from '@/services/auth/TokenService';

// /pricing is public and needs no auth; the protected /app subtree is not under test here.
vi.mock('../routes/ProtectedAppRoutes', () => ({
  ProtectedAppRoutes: () => <div>app subtree</div>,
}));

describe('/pricing route (#227)', () => {
  afterEach(() => {
    window.history.pushState({}, '', '/');
  });

  it('renders the landing pricing section on its own URL', async () => {
    window.history.pushState({}, '', '/pricing');
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: launchPageContent.pricing.headline }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/pricing');
  });
});

describe('/pricing for a player who is signed in (#2393)', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    window.history.pushState({}, '', '/');
  });

  let signIns = 0;
  /** The answers of the server: who he is, and his plan. */
  const open = async (me: () => Promise<Response>, quota: () => Promise<Response>) => {
    // A read of the plan that still runs is shared for one token.
    signIns += 1;
    persistSession({ access_token: `access-${signIns}`, refresh_token: 'refresh' });
    const asked = vi.fn((input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('auth.me')) return me();
      if (url.includes('/v1/llm/quota')) return quota();
      return Promise.resolve(Response.json({}, { status: 404 }));
    });
    vi.stubGlobal('fetch', asked);
    window.history.pushState({}, '', '/pricing');
    render(<App />);
    await screen.findByRole(
      'heading',
      { name: launchPageContent.pricing.headline },
      { timeout: 10_000 },
    );
    const wasAsked = (path: string) =>
      waitFor(() =>
        expect(asked.mock.calls.some(([url]) => String(url).includes(path))).toBe(true),
      );
    return { wasAsked };
  };
  const signedIn = async () =>
    Response.json({ result: { data: { id: 'u1', email: 'a@example.test' } } });
  const never = () => new Promise<Response>(() => undefined);
  const cards = () =>
    [...document.querySelectorAll('#pricing a')].map(
      (link) => `${link.textContent} ${link.getAttribute('href')}`,
    );
  const PLAIN = ['Choose an adventure /explore', 'See your plan /app/account'];
  const expectNoOffer = () => {
    expect(cards()).toEqual(PLAIN);
    expect(document.querySelector('#pricing')).not.toHaveTextContent(REFUND_WORDS);
    expect(screen.queryByText('This is your plan.')).toBeNull();
  };

  it('offers nothing while it is not known who he is', async () => {
    const { wasAsked } = await open(never, never);
    await wasAsked('auth.me');
    expectNoOffer();
  });

  it('offers nothing while his plan loads', async () => {
    const { wasAsked } = await open(signedIn, never);
    await wasAsked('/v1/llm/quota');
    expectNoOffer();
  });

  it('offers nothing when his plan cannot be read', async () => {
    const { wasAsked } = await open(signedIn, async () => Response.json({}, { status: 500 }));
    await wasAsked('/v1/llm/quota');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expectNoOffer();
  });

  it('offers nothing when the server cannot say who he is', async () => {
    const { wasAsked } = await open(async () => Response.json({}, { status: 502 }), never);
    await wasAsked('auth.me');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expectNoOffer();
  });

  it('shows the Free offer when his plan is Free', async () => {
    await open(signedIn, async () => Response.json({ plan: 'free' }));
    await waitFor(() =>
      expect(cards()).toEqual(['Play free /explore', 'Upgrade to Legend /app/account']),
    );
  });

  it('tells a tester that his limits are not those of Legend', async () => {
    await open(signedIn, async () => Response.json({ plan: 'tester' }));
    expect(
      await screen.findByText('You have a tester account. It plays as Legend, with higher limits.'),
    ).toBeInTheDocument();
    expect(cards()).toEqual(PLAIN);
    expect(screen.queryByText('This is your plan.')).toBeNull();
  });
});
