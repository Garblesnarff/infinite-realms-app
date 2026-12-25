/**
 * #2326: when Legend ended, or on day 8 on Free, a running story read "Expired" and its only button
 * closed it. The real Sessions tab and the real Overview, on both plans; only the API is fake.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CampaignOverview from '../CampaignOverview';
import CampaignSessions from '../CampaignSessions';

import { userDataApi } from '@/services/user-data-api';

const { auth } = vi.hoisted(() => ({ auth: { user: { id: 'u1' }, userPlan: 'free' } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/infrastructure/api', () => ({
  trpc: { chronicles: { generate: { useMutation: () => ({ mutate: vi.fn() }) } } },
}));
vi.mock('@/features/game-session/components/game/chronicle/ChronicleDialog', () => ({
  default: () => null,
}));
vi.mock('@/components/gallery/CampaignGallery', () => ({ default: () => null }));

const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const story = {
  id: 's-old',
  campaign_id: 'camp',
  character_id: 'hero',
  character: { id: 'hero', name: 'Torven' },
  session_number: 1,
  status: 'active',
  start_time: ago(200 * DAY),
  created_at: ago(200 * DAY),
  updated_at: ago(60 * 60 * 1000),
  turn_count: 60,
};

const Where = (): React.ReactElement => {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
};
const open = (page: React.ReactElement): void => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/app/campaigns/camp/sessions']}>
        <Routes>
          <Route path="/app/campaigns/:id/sessions" element={page} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe.each(['free', 'pro'])('an old running story on the %s plan (#2326)', (plan) => {
  const create = vi.spyOn(userDataApi, 'createSession');

  beforeEach(() => {
    auth.userPlan = plan;
    create.mockReset();
    vi.spyOn(userDataApi, 'listSessions').mockResolvedValue([story] as never);
    vi.spyOn(userDataApi, 'listResumableSessions').mockResolvedValue([]);
    vi.spyOn(userDataApi, 'getCampaign').mockResolvedValue({ id: 'camp' } as never);
  });

  it.each([
    ['Sessions tab', <CampaignSessions key="s" />],
    ['Overview', <CampaignOverview key="o" campaign={{ id: 'camp' }} />],
  ])('%s: "Resume Session" opens it and makes nothing', async (_name, page) => {
    open(page);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume Session' }));

    expect(await screen.findByText('/app/game/camp?character=hero&session=s-old')).toBeVisible();
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByText(/expired/i)).toBeNull();
  });
});
