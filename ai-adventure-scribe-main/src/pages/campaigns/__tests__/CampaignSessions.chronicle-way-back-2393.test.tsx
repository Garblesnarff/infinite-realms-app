/**
 * #2393: a Free player who wants the full chronicle goes to the plan page. After the payment the way
 * on opens the same chronicle in the real Sessions tab, with the button that writes it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import CampaignSessions from '../CampaignSessions';

import { readLegendGoal, readWayBack } from '@/features/own-hero/legend-goal';
import { userDataApi } from '@/services/user-data-api';

const auth = vi.hoisted(() => ({ user: { id: 'u1' }, userPlan: 'free' }));
const write = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
vi.mock('@/infrastructure/api/rest-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchWithAuth: async () => Response.json({ subscriptionId: null, status: 'none' }),
}));
vi.mock('@/infrastructure/api', () => ({
  trpc: {
    useUtils: () => ({ chronicles: { getBySessionId: { invalidate: vi.fn() } } }),
    chronicles: {
      generate: { useMutation: () => ({ mutateAsync: write, isPending: false }) },
      getBySessionId: {
        useQuery: ({ sessionId }: { sessionId: string }) => ({
          data:
            sessionId === 's7'
              ? {
                  id: 'c1',
                  sessionId,
                  status: 'ready',
                  chapterTitle: null,
                  chronicleText: 'The bell was quiet.',
                }
              : null,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));

const open = (at: string): void => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/app/campaigns/:id/sessions" element={<CampaignSessions />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const session = (id: string): object => ({
  id,
  status: 'completed',
  session_number: 1,
  session_chronicles: [{ id: 'c1', status: 'ready' }],
});
/** The server's list: ten on a page. */
const list = vi.spyOn(userDataApi, 'listSessions');
const has = (sessions: object[]): void => {
  list.mockImplementation(
    async ({ offset = 0, limit = 10 } = {}) => sessions.slice(offset, offset + limit) as never,
  );
};

beforeEach(() => {
  auth.userPlan = 'free';
  write.mockClear();
  list.mockClear();
  vi.spyOn(userDataApi, 'listResumableSessions').mockResolvedValue([]);
  vi.spyOn(userDataApi, 'getCampaign').mockResolvedValue({ id: 'camp' } as never);
  has([session('s7')]);
});
afterEach(cleanup);

it('asks one time for a page of the list that cannot be read', async () => {
  const first = Array.from({ length: 10 }, (_, i) => session(`s1${i}`));
  list.mockImplementation(async ({ offset = 0 } = {}) => {
    if (offset > 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new Error('no connection');
    }
    return first as never;
  });
  open('/app/campaigns/camp/sessions?chronicle=s7');
  await screen.findAllByRole('button', { name: /Read Chronicle/ });
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(list.mock.calls.filter(([page]) => (page?.offset ?? 0) > 0)).toHaveLength(1);
});

it('opens no dialog for an id that is not in the list, and stops asking', async () => {
  has([session('s1')]);
  open('/app/campaigns/camp/sessions?chronicle=s7');
  expect(await screen.findByRole('button', { name: /Read Chronicle/ })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(list).toHaveBeenCalledTimes(1);
});

it('finds the chronicle of an older session on a later page', async () => {
  const newer = Array.from({ length: 14 }, (_, index) => session(`n${index}`));
  has([...newer, session('s7')]);
  open('/app/campaigns/camp/sessions?chronicle=s7');
  expect(await screen.findByText('The bell was quiet.')).toBeInTheDocument();
  expect(list).toHaveBeenCalledTimes(2);
});

it('comes back to the chronicle that he was reading', async () => {
  open('/app/campaigns/camp/sessions');
  fireEvent.click(await screen.findByRole('button', { name: /Read Chronicle/ }));
  fireEvent.click(await screen.findByRole('link', { name: 'See the Legend plan' }));
  expect(readWayBack('u1').path).toBe('/app/campaigns/camp/sessions');
  const goal = readLegendGoal('u1');
  expect(goal?.label).toBe('Go to your chronicle');
  cleanup();

  auth.userPlan = 'pro';
  open(goal?.path ?? '');
  expect(await screen.findByText('The bell was quiet.')).toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Write the full chronicle' }));
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith({ sessionId: 's7' });
});
