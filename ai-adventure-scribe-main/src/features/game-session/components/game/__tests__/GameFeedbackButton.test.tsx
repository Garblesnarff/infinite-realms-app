import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { GamePanelControls } from '../game-content/GamePanelControls';

import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('../chronicle/GameChronicleButton', () => ({ GameChronicleButton: () => null }));

const fetchWithAuth = vi.fn(async (path: string) =>
  path === '/version'
    ? new Response(JSON.stringify({ short: 'abc12345' }), { status: 200 })
    : new Response('{}', { status: 201 }),
);
vi.mock('@/infrastructure/api/rest-client', () => ({
  fetchWithAuth: (...args: [string]) => fetchWithAuth(...args),
}));

describe('GameFeedbackButton', () => {
  // #2354: the game address holds the player's own copy of the campaign and no session, so the
  // report had a campaign id in the slug field and an empty session.
  it('sends the session and the adventure of the game, not what the address says', async () => {
    render(
      <MemoryRouter initialEntries={['/app/game/camp-7?character=c-1']}>
        <TooltipProvider>
          <GamePanelControls
            isLeftCollapsed
            isRightCollapsed
            showSceneBlurb={false}
            onLeftToggle={vi.fn()}
            onRightToggle={vi.fn()}
            onSceneBlurbToggle={vi.fn()}
            sessionId="s-1"
            endSession={{
              campaignId: 'camp-7',
              characterId: 'c-1',
              starterCampaignId: 'abyssal-descent',
            }}
          />
        </TooltipProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
    fireEvent.change(screen.getByLabelText('Your feedback'), { target: { value: 'bug' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());

    const post = (fetchWithAuth.mock.calls as unknown as Array<[string, RequestInit]>).find(
      ([path]) => path === '/v1/feedback',
    )!;
    expect(JSON.parse(post[1].body as string)).toMatchObject({
      campaignSlug: 'abyssal-descent',
      sessionId: 's-1',
      page: '/app/game/camp-7',
      build: 'abc12345',
    });
  });
});
