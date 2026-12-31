import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { EndSessionButton } from './EndSessionButton';
import { StoryEndedContext } from './story-ended-context';

import {
  DEFAULT_TABLE_SETTINGS,
  tableSettingsKey,
  writeTableSettings,
} from '@/features/settings/table-settings';

const mocks = vi.hoisted(() => ({ complete: vi.fn(), navigate: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@/services/user-data-api', () => ({ userDataApi: { completeSession: mocks.complete } }));
vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: 'user-a' } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

async function confirmEnd(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  fireEvent.click(await screen.findByRole('button', { name: 'End this session' }));
}

it('ends the session and navigates to the hero game URL with no continue flag (#1703)', async () => {
  mocks.complete.mockResolvedValueOnce({});
  render(
    <EndSessionButton
      sessionId="session"
      campaignId="campaign"
      characterId="hero"
      starterCampaignId="starter"
    />,
  );
  await confirmEnd();
  await waitFor(() => expect(mocks.complete).toHaveBeenCalledWith('session'));
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith(
      '/app/game/campaign?character=hero&starterCampaign=starter',
      { state: { sessionEnded: true } },
    ),
  );
});

it('asks before ending when Confirm before leaving is on, and Cancel stays in the game', async () => {
  render(
    <EndSessionButton
      sessionId="session"
      campaignId="campaign"
      characterId="hero"
      starterCampaignId="starter"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  expect(await screen.findByText('End this session? Your game is saved.')).toBeInTheDocument();
  // #2383: it says where the story is.
  expect(screen.getByText(/“Continue your story” in your adventures/)).toBeInTheDocument();
  expect(mocks.complete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it('promises no next day on the last page of a finished one-shot (#2383)', async () => {
  render(
    <StoryEndedContext.Provider value={true}>
      <EndSessionButton
        sessionId="session"
        campaignId="campaign"
        characterId="hero"
        starterCampaignId="starter"
      />
    </StoryEndedContext.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  expect(await screen.findByText('Cancel keeps you in this session.')).toBeInTheDocument();
  expect(screen.queryByText(/Continue your story/)).toBeNull();
});

it('ends immediately when Confirm before leaving is off', async () => {
  writeTableSettings('user-a', { ...DEFAULT_TABLE_SETTINGS, confirmBeforeLeaving: false });
  expect(window.localStorage.getItem(tableSettingsKey('user-a'))).toContain(
    '"confirmBeforeLeaving":false',
  );
  mocks.complete.mockResolvedValueOnce({});
  render(
    <EndSessionButton
      sessionId="session"
      campaignId="campaign"
      characterId="hero"
      starterCampaignId={null}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  await waitFor(() => expect(mocks.complete).toHaveBeenCalledWith('session'));
  expect(screen.queryByText('End this session? Your game is saved.')).not.toBeInTheDocument();
});

it('omits starterCampaign on custom campaigns and still uses no continue flag (#1703)', async () => {
  mocks.complete.mockResolvedValueOnce({});
  render(
    <EndSessionButton
      sessionId="session"
      campaignId="campaign"
      characterId="hero"
      starterCampaignId={null}
    />,
  );
  await confirmEnd();
  await waitFor(() => expect(mocks.complete).toHaveBeenCalledWith('session'));
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith('/app/game/campaign?character=hero', {
      state: { sessionEnded: true },
    }),
  );
});

it('sends one end request when End this session is clicked twice', async () => {
  let release: (value: unknown) => void = () => undefined;
  mocks.complete.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  render(
    <EndSessionButton
      sessionId="session"
      campaignId="campaign"
      characterId="hero"
      starterCampaignId="starter"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  const confirm = await screen.findByRole('button', { name: 'End this session' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(mocks.complete).toHaveBeenCalledTimes(1);
  release({});
  await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
});

it('reports an error and stays in the game if ending fails', async () => {
  mocks.complete.mockRejectedValueOnce(new Error('failed'));
  render(
    <EndSessionButton
      sessionId="session"
      campaignId="campaign"
      characterId="hero"
      starterCampaignId="starter"
    />,
  );
  await confirmEnd();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not end session');
  expect(mocks.navigate).not.toHaveBeenCalled();
});
