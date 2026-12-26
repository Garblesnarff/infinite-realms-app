/**
 * #2344: "Play" on a campaign card shows the stories that go on, and then the heroes. The real
 * dialog and hook; only the requests are answered here.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CharacterSelectionModal from '../character-selection-modal';

import { userDataApi } from '@/services/user-data-api';

const auth = vi.hoisted(() => ({ user: { id: 'u1' }, userPlan: 'free' as string }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));

const scores = {
  strength: 16,
  dexterity: 12,
  constitution: 14,
  intelligence: 10,
  wisdom: 10,
  charisma: 10,
};
const veteran = { id: 't1', name: 'The Veteran', race: 'Human', class: 'Fighter', level: 3 };
const HOUR = 60 * 60 * 1000;
const session = (id: string, hero: string, hoursAgo: number, more = {}): never =>
  ({
    id,
    campaign_id: 'garden',
    character_id: hero.toLowerCase(),
    session_number: 1,
    status: 'active',
    starter_campaign_id: 'heir',
    updated_at: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
    character: { id: hero.toLowerCase(), name: hero, starter_template_id: 't1' },
    ...more,
  }) as never;

const api = {
  sessions: vi.spyOn(userDataApi, 'listSessions'),
  fallen: vi.spyOn(userDataApi, 'fetchSessionFallenState'),
  templates: vi.spyOn(userDataApi, 'listStarterCharacterTemplates'),
  characters: vi.spyOn(userDataApi, 'listCharacters'),
  campaigns: vi.spyOn(userDataApi, 'listCampaigns'),
  create: vi.spyOn(userDataApi, 'createCharacter'),
};
const Where = (): React.ReactElement => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const onClose = vi.fn();
const open = (): void => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/app/campaigns/garden']}>
        <CharacterSelectionModal
          isOpen
          onClose={onClose}
          campaignId="garden"
          campaignName="The Gardener's Heir"
        />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const heroCard = (): Promise<HTMLElement> =>
  screen.findByRole('button', { name: /^Select character: The Veteran/ });
const storyButtons = (): (string | null)[] =>
  screen.queryAllByRole('button', { name: /^Continue as/ }).map((button) => button.textContent);

/** The server's own filter: `status=active` gives the running ones. */
const serve = (rows: Array<{ status: string }>): void => {
  api.sessions.mockImplementation((async (filter: { status?: string }) =>
    rows.filter((row) => !filter.status || row.status === filter.status)) as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.userPlan = 'free';
  api.fallen.mockResolvedValue(null);
  api.templates.mockResolvedValue([{ ...veteran, ability_scores: scores }] as never);
  api.characters.mockResolvedValue([]);
  api.campaigns.mockResolvedValue([{ id: 'garden', campaign_length: 'one-shot' }]);
});

describe('the running stories behind Play (#2344)', () => {
  it.each(['free', 'pro'])(
    'come first, the last played on top, and one opens it (%s)',
    async (plan) => {
      auth.userPlan = plan;
      serve([session('s-ilse', 'Ilse', 30), session('s-marek', 'Marek', 2)]);
      open();

      const hero = await heroCard();
      expect(storyButtons()).toEqual([
        'Continue as MarekSession 1, last played 2 hours ago',
        'Continue as IlseSession 1, last played 1 day ago',
      ]);
      const first = screen.getByRole('button', { name: /^Continue as Marek/ });
      expect(first.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(first);
      expect(onClose).toHaveBeenCalled();
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/app/game/garden?character=marek&session=s-marek',
      );
      expect(api.create).not.toHaveBeenCalled();
    },
  );

  it('gives one row for a hero with two running sessions, and none for a dead hero', async () => {
    serve([
      session('s-old', 'Ilse', 50),
      session('s-new', 'Ilse', 1),
      session('s-dead', 'Marek', 2),
      session('s-done', 'Edda', 3, { status: 'completed', summary: 'The bells rest.' }),
      session('s-nobody', 'X', 1, { character_id: null }),
    ]);
    api.fallen.mockImplementation(async (id) => (id === 's-dead' ? ({} as never) : null));
    open();
    await heroCard();
    expect(storyButtons()).toEqual(['Continue as IlseSession 1, last played 1 hour ago']);
  });

  it('shows the heroes as before with no running story', async () => {
    serve([session('s-done', 'Edda', 3, { status: 'completed', summary: 'The bells rest.' })]);
    open();
    await heroCard();
    expect(screen.queryByText('Continue your story')).toBeNull();
    expect(screen.queryByText('Start a new story')).toBeNull();
  });

  // #2383: "End session" hid the story, and Play showed only ready-made heroes.
  it('shows a story that was ended by hand, and opens the choice how to continue', async () => {
    serve([
      session('s-one', 'Ilse', 30, { status: 'completed' }),
      session('s-two', 'Ilse', 5, { status: 'completed', session_number: 2 }),
      session('s-marek', 'Marek', 9),
      session('s-dead', 'Tam', 1, { status: 'completed' }),
    ]);
    api.fallen.mockImplementation(async (id) => (id === 's-dead' ? ({} as never) : null));
    open();
    await heroCard();
    expect(storyButtons()).toEqual([
      'Continue as IlseSession 2, last played 5 hours ago',
      'Continue as MarekSession 1, last played 9 hours ago',
    ]);

    fireEvent.click(screen.getByRole('button', { name: /^Continue as Ilse/ }));
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/app/game/garden?character=ilse&starterCampaign=heir',
    );
    expect(api.create).not.toHaveBeenCalled();
  });

  it('shows no finished one-shot, also when a later session of it was ended by hand', async () => {
    serve([
      session('s-1', 'Edda', 9, { status: 'completed', summary: 'The bells rest.' }),
      session('s-2', 'Edda', 1, { status: 'completed', session_number: 2 }),
      session('s-ilse', 'Ilse', 5),
      session('s-bad', 'Marek', 2, { status: 'completed' }),
    ]);
    // One story that cannot be read does not hide the others.
    api.fallen.mockImplementation(async (id) => {
      if (id === 's-bad') throw new Error('502');
      return null;
    });
    open();
    await heroCard();
    expect(storyButtons()).toEqual(['Continue as IlseSession 1, last played 5 hours ago']);
  });

  it('a running session of the hero comes before one that was ended later', async () => {
    serve([
      session('s-run', 'Ilse', 9),
      session('s-end', 'Ilse', 1, { status: 'completed', session_number: 2 }),
    ]);
    open();
    await heroCard();
    fireEvent.click(screen.getByRole('button', { name: /^Continue as Ilse/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('&session=s-run');
  });

  it('shows the heroes as before when the stories cannot be read', async () => {
    serve([session('s-ilse', 'Ilse', 1)]);
    api.fallen.mockRejectedValue(new Error('502'));
    open();
    await heroCard();
    expect(storyButtons()).toEqual([]);
  });
});
