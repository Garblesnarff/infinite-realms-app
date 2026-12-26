/**
 * #2373: "Generate Chronicle" that failed said nothing. The real Sessions tab; only the API is fake.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CampaignSessions from '../CampaignSessions';

import { userDataApi } from '@/services/user-data-api';

const mutation = vi.hoisted(() => ({ mutate: vi.fn(), mutateAsync: vi.fn() }));
const auth = vi.hoisted(() => ({ user: { id: 'u1' }, userPlan: 'pro' }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
vi.mock('@/infrastructure/api', () => ({
  trpc: { chronicles: { generate: { useMutation: () => mutation } } },
}));
vi.mock('@/features/game-session/components/game/chronicle/ChronicleDialog', () => ({
  default: () => null,
}));

const session = (status?: string): Record<string, unknown> => ({
  id: 's-1',
  campaign_id: 'camp',
  character: { id: 'hero', name: 'Ilse' },
  session_number: 1,
  status: 'completed',
  summary: 'The bell fell silent.',
  created_at: new Date().toISOString(),
  session_chronicles: status ? [{ id: 'c-1', status, chapter_title: null, share_token: null }] : [],
});

const open = (): void => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/app/campaigns/camp/sessions']}>
        <Routes>
          <Route path="/app/campaigns/:id/sessions" element={<CampaignSessions />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const list = vi.spyOn(userDataApi, 'listSessions');

describe('a chronicle that could not be written, on the Sessions tab (#2373)', () => {
  beforeEach(() => {
    mutation.mutate.mockReset();
    mutation.mutateAsync.mockReset();
    list.mockReset().mockResolvedValue([session()] as never);
    vi.spyOn(userDataApi, 'listResumableSessions').mockResolvedValue([]);
    vi.spyOn(userDataApi, 'getCampaign').mockResolvedValue({
      id: 'camp',
      campaign_length: 'one-shot',
    } as never);
  });

  it('says so beside the button when the request fails, and the next press works', async () => {
    mutation.mutateAsync.mockRejectedValueOnce(new Error('404'));
    open();
    const button = await screen.findByRole('button', { name: /Generate Chronicle/ });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The chronicle could not be written. Your story is safe. Try again.',
    );

    mutation.mutateAsync.mockResolvedValueOnce({ chronicleId: 'c-1', generating: true });
    list.mockResolvedValue([session('generating')] as never);
    fireEvent.click(button);
    // The card says at once that it is written, not at the next poll.
    expect(await screen.findByText('Writing chronicle…')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mutation.mutateAsync).toHaveBeenCalledWith({ sessionId: 's-1' });
  });

  it('says so when the writing itself failed later', async () => {
    list.mockResolvedValue([session('failed')] as never);
    open();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('could not be written'),
    );
    expect(screen.getByRole('button', { name: /Generate Chronicle/ })).toBeEnabled();
  });
});
