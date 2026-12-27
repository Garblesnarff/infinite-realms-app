/**
 * #2344: after the payment. The real account page, plan hook, billing hook and notice; only `fetch`
 * is replaced, and it refuses plan reads by the server's own limit.
 */
import { readFileSync } from 'node:fs';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KeepHeroLegendNotice } from '@/components/character-creation/KeepHeroLegendNotice';
import { LegendGateCard } from '@/components/character-creation/LegendGateCard';
import { TakeHeroOffer } from '@/features/game-session/components/game/game-content/TakeHeroOffer';
import { keepLegendGoal, readWayBack } from '@/features/own-hero/legend-goal';
import { useUserPlan } from '@/hooks/auth/use-user-plan';
import AccountPage from '@/pages/AccountPage';

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => auth.value,
  useOptionalAuth: () => auth.value,
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn() }));
vi.mock('@/services/auth/TokenService', () => ({
  getAccessToken: () => 'token',
  getAuthHeaders: () => ({ Authorization: 'Bearer token' }),
  loadCachedSession: () => ({ access_token: 'token' }),
  refreshAccessToken: vi.fn(),
}));
vi.mock('@/components/feedback/SendFeedbackButton', () => ({ SendFeedbackButton: () => null }));

/** Reads of `/v1/llm/*` that one address may make in a minute on Free, from the server's code. */
const READS_A_MINUTE = Number(
  /RATE_LIMIT_LLM_IP_FREE', (\d+)/.exec(
    readFileSync('server-bun/src/middleware/rate-limit.ts', 'utf8'),
  )?.[1],
);

const net = {
  legendAt: 0,
  reads: [] as number[],
  refused: 0,
  sessions: [] as unknown[],
  /** Sessions of heroes who have fallen. */
  dead: [] as string[],
  /** How long the list of campaigns takes. */
  campaignsMs: 0,
  checkout: 'cs_1',
};
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const USER = { id: 'u1', email: 'player@example.test' };
/** Who is signed in. */
const player = { current: USER };
/** The account page inside the real plan hook, as AuthContext wires it. */
const Account = (): React.ReactElement => {
  const user = player.current;
  Object.assign(auth.value, { user }, useUserPlan({ user, loading: false }));
  return <AccountPage />;
};
const Where = (): React.ReactElement => {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="where">{pathname + search + hash}</output>;
};
const open = (entry: string, page: React.ReactElement = <Account />): void => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/app/account" element={<Account />} />
          <Route path="*" element={page} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const where = (): string | null => screen.getByTestId('where').textContent;

beforeEach(() => {
  vi.useFakeTimers();
  player.current = USER;
  sessionStorage.clear();
  localStorage.clear();
  auth.value = { user: USER, userPlan: 'free' };
  Object.assign(net, {
    legendAt: Date.now(),
    reads: [],
    refused: 0,
    sessions: [],
    dead: [],
    campaignsMs: 0,
    checkout: 'cs_1',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/llm/quota')) {
        const now = Date.now();
        net.reads.push(now);
        // The server's window starts with its first request.
        if (net.reads.filter((at) => now - at < 60_000).length > READS_A_MINUTE) {
          net.refused += 1;
          return json({ error: 'Too many requests' }, 429);
        }
        return json({
          plan: now >= net.legendAt ? 'pro' : 'free',
          usage: 0,
          limits: { daily: {} },
        });
      }
      if (url.includes('/v1/billing/subscription')) return json({ status: 'active' });
      if (url.includes('/v1/billing/create-checkout-session'))
        return json({ id: net.checkout, url: '#stripe' });
      if (url.includes('/v1/campaigns')) {
        if (net.campaignsMs) await new Promise((done) => setTimeout(done, net.campaignsMs));
        return json([
          { id: 'garden', name: "The Gardener's Heir", campaign_length: 'one-shot' },
          { id: 'mill', name: 'The Mill Road', campaign_length: 'full' },
        ]);
      }
      if (url.includes('/context')) {
        const dead = net.dead.some((id) => url.includes(id));
        return json({ character: { character_stats: dead ? [{ vital_state: 'dead' }] : [] } });
      }
      if (url.includes('/v1/sessions')) {
        const status = new URL(url, 'http://x.test').searchParams.get('status');
        return json(net.sessions.filter((row) => (row as { status: string }).status === status));
      }
      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the plan after the payment (#2344)', () => {
  it.each([0, 30_000, 45_000, 60_000, 100_000])(
    'shows Legend within 7 s of a payment message that comes %i ms late, and is never refused',
    async (late) => {
      net.legendAt = Date.now() + late;
      open('/app/account?success=true');
      await pass(late + 7_000);
      expect(screen.getByText('Legend Tier')).toBeInTheDocument();
      expect(net.refused).toBe(0);
    },
  );

  it('makes no storm of reads when the minute is used up already', async () => {
    // The reads of the game and of the page before the payment.
    net.reads = Array<number>(READS_A_MINUTE).fill(Date.now());
    net.legendAt = Date.now() + 45_000;
    open('/app/account?success=true');
    await pass(60_000);
    // The reads of the page load, one for each wait, and the first steps of the backoff.
    expect(net.reads.length - READS_A_MINUTE).toBeLessThanOrEqual(READS_A_MINUTE);
    await pass(7_000);
    expect(screen.getByText('Legend Tier')).toBeInTheDocument();
  });

  it('leaves room for the other reads of the page', async () => {
    net.legendAt = Number.POSITIVE_INFINITY;
    open('/app/account?success=true');
    await pass(180_000);
    const busiest = Math.max(
      ...net.reads.map((from) => net.reads.filter((at) => at >= from && at < from + 60_000).length),
    );
    expect(busiest).toBeLessThanOrEqual(READS_A_MINUTE - 5);
    expect(screen.getByRole('button', { name: 'Check my payment' })).toBeInTheDocument();
  });
});

describe('the way on after the payment (#2344)', () => {
  const story = {
    id: 's1',
    campaign_id: 'garden',
    character_id: 'h1',
    status: 'active',
    updated_at: '2026-12-25T20:00:00.000Z',
    character: { id: 'h1', name: 'Ilse' },
  };
  const afterPayment = async (): Promise<void> => {
    cleanup();
    open('/app/account?success=true');
    await pass(100);
    // The hero of a finished story is asked for only when no story runs (#2393).
    await pass(100);
  };

  it('goes back to the adventure that he wanted his own hero for, and offers the story', async () => {
    net.sessions = [story];
    open('/explore/mill', <KeepHeroLegendNotice goal="/explore/mill?hero=#heroes" />);
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    await afterPayment();

    expect(screen.getByRole('link', { name: 'Continue the story of Ilse' })).toHaveAttribute(
      'href',
      '/app/game/garden?character=h1&session=s1',
    );
    fireEvent.click(screen.getByRole('link', { name: 'Play with your own hero' }));
    expect(where()).toBe('/explore/mill?hero=#heroes');
  });

  it('shows no other way while the campaigns of his story load', async () => {
    net.sessions = [story];
    net.campaignsMs = 3_000;
    await afterPayment();
    expect(screen.getByText('Legend Tier')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Choose an adventure' })).toBeNull();
    await pass(3_100);
    expect(screen.getByRole('link', { name: 'Continue the story of Ilse' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Choose an adventure' })).toBeNull();
  });

  it.each([
    [
      '/app/game/garden?character=h1&starterCampaign=the-heir&new=true',
      '/app/game/garden?character=h1&starterCampaign=the-heir',
    ],
    ['/app/game/garden?new=true&character=h1#log', '/app/game/garden?character=h1#log'],
    ['/app/game/garden?new=true', '/app/game/garden'],
  ])('a refused game link does not start the story again: %s', async (refused, kept) => {
    open(refused, <KeepHeroLegendNotice />);
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    await afterPayment();
    fireEvent.click(screen.getByRole('link', { name: 'Go back to the adventure' }));
    expect(where()).toBe(kept);
  });

  it('goes back to the hero wizard, with its adventure', async () => {
    open(
      '/app/characters/create?adventure=mill',
      <LegendGateCard backTarget="/explore/mill" backLabel="Back" />,
    );
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    expect(where()).toBe('/app/account');
    await afterPayment();
    fireEvent.click(screen.getByRole('link', { name: 'Make your hero' }));
    expect(where()).toBe('/app/characters/create?adventure=mill');
  });

  it.each([
    ['days old', { path: '/explore/mill', at: Date.now() - 3 * 24 * 60 * 60 * 1000 }],
    ['another site', { path: 'https://evil.example/explore/', at: Date.now() }],
    ['not a path', { path: 7, at: Date.now() }],
  ])('does not use a kept goal that is %s', async (_name, kept) => {
    sessionStorage.setItem('ir-legend-goal', JSON.stringify({ userId: 'u1', ...kept }));
    await afterPayment();
    expect(screen.queryByRole('link', { name: 'Play with your own hero' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Choose an adventure' })).toBeInTheDocument();
  });

  it('offers nothing of this on a plain visit of a Legend', async () => {
    net.sessions = [story];
    open('/app/account');
    await pass(100);
    expect(screen.getByText('Legend Tier')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Continue/ })).toBeNull();
  });
});

describe('the end of a story, the plan page and the way on (#2393)', () => {
  const finished = (id: string, name: string, hour: number, more = {}): unknown => ({
    id,
    campaign_id: 'garden',
    character_id: `hero-${id}`,
    status: 'completed',
    summary: `${name} gave the hour back.`,
    updated_at: `2026-12-25T${hour}:00:00.000Z`,
    character: { id: `hero-${id}`, name },
    ...more,
  });
  const EndScreen = ({ name = 'Marek' }: { name?: string }): React.ReactElement => (
    <TakeHeroOffer name={name} characterId="hero-1" level={3} experience={900} />
  );
  const END = '/app/game/garden?character=hero-1&session=s1&new=true';
  const free = async (): Promise<void> => {
    net.legendAt = Number.POSITIVE_INFINITY;
    await pass(100);
  };
  const paid = async (): Promise<void> => {
    cleanup();
    net.legendAt = 0;
    open('/app/account?success=true');
    await pass(100);
    await pass(100);
  };

  it('keeps the hero over the plan page and the payment', async () => {
    open(END, <EndScreen />);
    await free();
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    await pass(100);
    expect(
      screen.getByText('With Legend you can take Marek into a new adventure.'),
    ).toBeInTheDocument();

    await paid();
    const [first] = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href') !== '/contact');
    expect(first).toHaveTextContent('Take Marek into a new adventure');
    fireEvent.click(first);
    expect(where()).toBe('/explore?hero=hero-1');
  });

  it('shows the wish and the hero of one player to nobody else in the same tab', async () => {
    open(END, <EndScreen name="Marta" />);
    await free();
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    await pass(100);
    expect(screen.getByText(/you can take Marta/)).toBeInTheDocument();

    // He signs out, and another player signs in to the same tab.
    cleanup();
    player.current = { id: 'u2', email: 'other@example.test' };
    open('/app/account');
    await pass(100);
    expect(screen.getByRole('button', { name: /Upgrade to Legend/ })).toBeInTheDocument();
    expect(screen.queryByText(/Marta/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to your adventures' })).toBeInTheDocument();
    // "Upgrade" in the menu keeps his page, and not the wish of the first player.
    keepLegendGoal({ userId: 'u2', back: '/app/characters' });
    await paid();
    expect(screen.getByRole('link', { name: 'Choose an adventure' })).toBeInTheDocument();
    expect(screen.queryByText(/Marta/)).toBeNull();
  });

  it('goes back to the end screen when he does not pay, and starts no new story', async () => {
    open(END, <EndScreen />);
    await free();
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    cleanup();
    open('/app/account?canceled=true');
    await pass(100);
    expect(screen.getByText('You did not pay, and nothing has changed.')).toBeInTheDocument();
    // Once, beside the button to pay, and both above the list.
    const back = screen.getByRole('link', { name: 'Back to your story' });
    const pay = screen.getByRole('button', { name: /Upgrade to Legend/ });
    expect(back.parentElement).toBe(pay.parentElement);
    expect(back.compareDocumentPosition(screen.getByText('Higher daily limits'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.click(back);
    expect(where()).toBe('/app/game/garden?character=hero-1&session=s1');
  });

  it('has a way back beside the button to pay also without a kept page', async () => {
    net.legendAt = Number.POSITIVE_INFINITY;
    open('/app/account');
    await pass(100);
    expect(screen.getByRole('link', { name: 'Back to your adventures' })).toHaveAttribute(
      'href',
      '/app',
    );
  });

  it('the menu keeps the last wish, and the page that he was on', async () => {
    open(END, <EndScreen />);
    await free();
    fireEvent.click(screen.getByRole('link', { name: 'See the Legend plan' }));
    await pass(100);
    keepLegendGoal({ userId: 'u1', back: '/app/characters' });
    // "Upgrade" pressed on the plan page itself is no way back.
    keepLegendGoal({ userId: 'u1', back: '/app/account?canceled=true' });
    expect(readWayBack('u1')).toEqual({ path: '/app/characters', label: 'Back to where you were' });
    await paid();
    expect(
      screen.getByRole('link', { name: 'Take Marek into a new adventure' }),
    ).toBeInTheDocument();
  });

  it('offers nothing to sell while the paid Legend is on its way', async () => {
    net.legendAt = Number.POSITIVE_INFINITY;
    keepLegendGoal({ userId: 'u1', path: '/explore?hero=hero-1', heroName: 'Marek', back: '/app' });
    open('/app/account?success=true');
    await pass(100);
    expect(screen.getByText(/Payment received\. Legend starts in a minute/)).toBeInTheDocument();
    expect(screen.queryByText('Higher daily limits')).toBeNull();
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull();
  });

  it.each<[string, unknown[], string[], string | null]>([
    ['the last of two', [finished('a', 'Runa', 18), finished('b', 'Marek', 20)], [], 'Marek'],
    ['who lives', [finished('a', 'Runa', 18), finished('b', 'Marek', 20)], ['b'], 'Runa'],
    ['none who lives', [finished('b', 'Marek', 20)], ['b'], null],
    ['none of a story ended by hand', [finished('b', 'Marek', 20, { summary: '' })], [], 'story'],
    [
      'none of a long campaign that goes on',
      [finished('b', 'Marek', 20, { campaign_id: 'mill' })],
      [],
      'story',
    ],
  ])('without a wish: the hero of a finished one-shot, %s', async (_name, sessions, dead, who) => {
    Object.assign(net, { sessions, dead });
    await paid();
    if (who === 'story') {
      expect(screen.getByRole('link', { name: 'Continue the story of Marek' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /into a new adventure/ })).toBeNull();
    } else if (who) {
      expect(
        screen.getByRole('link', { name: `Take ${who} into a new adventure` }),
      ).toHaveAttribute('href', `/explore?hero=hero-${who === 'Marek' ? 'b' : 'a'}`);
    } else {
      expect(screen.getByRole('link', { name: 'Choose an adventure' })).toBeInTheDocument();
    }
  });
});

describe('one load of the account page (#2344)', () => {
  it.each([
    ['of a Free player', '/app/account', Number.POSITIVE_INFINITY],
    ['of a Legend', '/app/account', 0],
    ['back from the payment', '/app/account?success=true', 0],
  ])('reads the quota once: %s', async (_name, page, legendAt) => {
    net.legendAt = legendAt;
    open(page);
    await pass(1_000);
    // The stand-in card says "Loading usage" or "unavailable".
    expect(screen.queryByTestId('account-usage')).toBeNull();
    expect(net.reads).toHaveLength(1);
  });

  it('reads the limits of Legend when Legend comes', async () => {
    net.legendAt = Date.now() + 1_500;
    open('/app/account?success=true');
    await pass(2_500);
    expect(screen.getByText('Legend Tier')).toBeInTheDocument();
    // The page load, the first wait, and the new limits.
    expect(net.reads).toHaveLength(3);
  });
});

describe('checkout_completed (#2344)', () => {
  const capture = vi.fn();
  const counted = (): unknown[][] =>
    capture.mock.calls.filter(([event]) => event === 'checkout_completed');
  const pressUpgrade = async (checkout: string): Promise<void> => {
    cleanup();
    Object.assign(net, { checkout, legendAt: Number.POSITIVE_INFINITY });
    open('/app/account');
    await pass(100);
    fireEvent.click(screen.getByRole('button', { name: /Upgrade to Legend/ }));
    await pass(100);
  };
  /** A page load of the return address: the return, a reload, the back button or a second tab. */
  const comeBack = async (): Promise<void> => {
    cleanup();
    net.legendAt = 0;
    open('/app/account?success=true');
    await pass(100);
  };
  beforeEach(() => {
    capture.mockClear();
    vi.stubGlobal('posthog', { capture });
  });

  it('is counted once for each checkout', async () => {
    await pressUpgrade('cs_1');
    expect(counted()).toHaveLength(0);
    await comeBack();
    expect(counted()).toHaveLength(1);
    await comeBack();
    await comeBack();
    expect(counted()).toHaveLength(1);

    // A second tab gets the same checkout page from the server.
    await pressUpgrade('cs_1');
    await comeBack();
    expect(counted()).toHaveLength(1);

    await pressUpgrade('cs_2');
    await comeBack();
    await comeBack();
    expect(counted()).toHaveLength(2);
  });

  it('is counted once when this browser did not see the start', async () => {
    await comeBack();
    await comeBack();
    expect(counted()).toHaveLength(1);
  });

  it('tells nothing about the player or the payment', async () => {
    await pressUpgrade('cs_1');
    await comeBack();
    expect(Object.keys(counted()[0][1] as object).sort()).toEqual([
      'featureFlags',
      'source',
      'timestamp',
    ]);
  });
});

describe('the upgrade card (#2344)', () => {
  it('says the numbers of the price page and of the server', async () => {
    net.legendAt = Number.POSITIVE_INFINITY;
    open('/app/account');
    await pass(100);
    expect(
      screen.getByText('Up to 40 story turns a day on Legend. Free has 15.'),
    ).toBeInTheDocument();
  });
});
