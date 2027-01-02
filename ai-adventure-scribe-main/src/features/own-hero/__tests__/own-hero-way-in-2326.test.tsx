/**
 * #2326: "Play with your own hero" beside the premade heroes. The real hero fan, the real start and the
 * real session hook; only the API is fake.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OWN_HERO_FIRST_SESSION_BODY } from '../../../../shared/test-fixtures/own-hero-first-session';
import { HeroChoice } from '../HeroChoice';
import { readLegendGoal } from '../legend-goal';

import type { StarterCampaign } from '@/hooks/use-starter-campaigns';
import type { StarterCharacterTemplate } from '@/hooks/use-starter-character-templates';

import { HeroFan } from '@/features/campaigns/table/HeroFan';
import { useGameSession } from '@/hooks/use-game-session';
import { issue1784Api } from '@/services/issue-1784-api';
import { userDataApi } from '@/services/user-data-api';

const { auth, starter } = vi.hoisted(() => ({
  auth: { user: { id: 'u1' }, userPlan: 'pro' as string | null },
  starter: {
    id: 'mill',
    slug: 'the-mill-road',
    title: 'The Mill Road',
    premise: 'A mill.',
    genre: ['fantasy'],
    tone: ['grim'],
    difficulty: 'hard',
    levelRange: '1',
    estimatedSessions: '1',
    overview: null,
    coverImageUrl: null,
  },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const hero = (id: string, name: string, more: Record<string, unknown> = {}): unknown => ({
  id,
  name,
  race: 'Human',
  class: 'Fighter',
  level: 1,
  campaign_id: null,
  starter_template_id: null,
  character_stats: [{ vital_state: 'standing' }],
  ...more,
});
const session = (more: Record<string, unknown>): unknown => ({
  id: 's1',
  campaign_id: 'copy',
  character_id: 'torven',
  session_number: 1,
  status: 'active',
  starter_campaign_id: 'mill',
  summary: null,
  ...more,
});
const PREMADE = {
  id: 't1',
  name: 'The Miller',
  race: 'Dwarf',
  class: 'Cleric',
  level: 1,
} as StarterCharacterTemplate;

const Where = (): React.ReactElement => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const where = (): string | null => screen.getByTestId('where').textContent;

const newClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });
const open = (query = '', signedIn = true, client = newClient()): void => {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/explore/the-mill-road${query}`]}>
        <Routes>
          <Route
            path="/explore/:slug"
            element={
              <HeroChoice starter={starter as unknown as StarterCampaign} signedIn={signedIn}>
                <HeroFan
                  templates={[PREMADE]}
                  disabled={false}
                  signedIn={signedIn}
                  vitals={() => ({ hp: 9, ac: 15 })}
                  onPlay={vi.fn()}
                />
              </HeroChoice>
            }
          />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const ownTab = (): HTMLElement => screen.getByRole('button', { name: 'Play with your own hero' });
const button = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name });

describe('an own hero on the page of a shipped adventure (#2326)', () => {
  const characters = vi.spyOn(userDataApi, 'listCharacters');
  const campaigns = vi.spyOn(userDataApi, 'listCampaigns');
  const sessions = vi.spyOn(userDataApi, 'listSessions');
  const gear = vi.spyOn(issue1784Api, 'getCharacterEquipment');
  const createCampaign = vi.spyOn(userDataApi, 'createCampaign');
  const createCharacter = vi.spyOn(userDataApi, 'createCharacter');

  beforeEach(() => {
    auth.userPlan = 'pro';
    starter.levelRange = '1';
    gear.mockReset().mockResolvedValue([] as never);
    characters
      .mockReset()
      .mockResolvedValue([
        hero('torven', 'Torven'),
        hero('mara', 'Mara', { class: 'Wizard', level: 5 }),
        hero('ghost', 'Ghost', { character_stats: [{ vital_state: 'dead' }] }),
        hero('scholar', 'The Scholar', { starter_template_id: 't9', campaign_id: 'feast' }),
      ] as never);
    campaigns.mockReset().mockResolvedValue([] as never);
    sessions.mockReset().mockResolvedValue([] as never);
    createCampaign.mockReset().mockResolvedValue({ id: 'copy' } as never);
    createCharacter.mockReset();
  });

  it('offers his own living heroes with class and level, and starts the first scene in one press', async () => {
    open();
    // The ready-made heroes come first, and the second way stands beside them.
    expect(screen.getByRole('button', { name: 'Play as The Miller' })).toBeVisible();
    fireEvent.click(ownTab());

    const list = await screen.findByRole('group', { name: 'Your heroes' });
    expect(
      within(list)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual([
      'TorvenHuman Fighter · Level 1',
      'MaraHuman Wizard · Level 5',
      // The hero of another adventure, once a premade, is his too. The heroes that he made come first.
      'The ScholarHuman Fighter · Level 1',
    ]);
    expect(screen.getByRole('link', { name: 'Make a new hero' })).toHaveAttribute(
      'href',
      '/app/characters/create?adventure=the-mill-road',
    );

    fireEvent.click(await button('Play as Torven'));
    await waitFor(() =>
      expect(where()).toBe('/app/game/copy?character=torven&starterCampaign=mill&new=true'),
    );
    expect(createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'The Mill Road', campaign_length: 'one-shot' }),
    );
    // The hero himself is not copied.
    expect(createCharacter).not.toHaveBeenCalled();
  });

  it('opens with the hero that the player brings, also a premade of another adventure', async () => {
    open('?hero=scholar');
    expect(await button('Play as The Scholar')).toBeVisible();
  });

  it('says a far level in one sentence and lets him start', async () => {
    open('?hero=mara');
    const play = await button('Play as Mara');
    expect(play).toBeEnabled();
    expect(
      screen.getByText(
        'Mara is level 5 and this adventure is made for level 1, so fights can be too easy.',
      ),
    ).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /^Torven/ }));
    expect(await button('Play as Torven')).toBeVisible();
    expect(screen.queryByText(/is made for/)).toBeNull();
  });

  it('says what a hero brings to a new adventure, and that the start can be easy (#2373)', async () => {
    gear.mockResolvedValue([{ item_name: 'Rope' }, { item_name: 'Watch' }] as never);
    characters.mockResolvedValue([
      hero('mara', 'Mara', { level: 5, gold_pieces: 340 }),
      hero('torven', 'Torven'),
    ] as never);
    starter.levelRange = '1-8';
    open('?hero=mara');
    expect(
      await screen.findByText(
        'What comes with Mara: level 5, 2 items and 340 gold. Mara starts rested. ' +
          'This adventure starts at level 1, so the first fights can be easy.',
      ),
    ).toBeVisible();
    // A failed read of his things says nothing about them, and he can still start.
    gear.mockRejectedValue(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: /^Torven/ }));
    expect(
      await screen.findByText('What comes with Torven: level 1. Torven starts rested.'),
    ).toBeVisible();
    expect(await button('Play as Torven')).toBeEnabled();
  });

  it('a level that does not fit is said once; a story that goes on says nothing of it (#2373)', async () => {
    gear.mockResolvedValue([] as never);
    open('?hero=mara');
    expect(
      await screen.findByText('What comes with Mara: level 5 and no items. Mara starts rested.'),
    ).toBeVisible();
    expect(screen.getAllByText(/easy/)).toHaveLength(1);
    cleanup();

    campaigns.mockResolvedValue([{ id: 'copy', name: 'The Mill Road' }] as never);
    sessions.mockResolvedValue([session({})] as never);
    open('?hero=torven');
    expect(await button('Continue as Torven')).toBeVisible();
    expect(screen.queryByText(/What comes with/)).toBeNull();
  });

  it('warns before starting a second running adventure and does not claim the hero starts rested (#2328)', async () => {
    gear.mockResolvedValue([] as never);
    campaigns.mockResolvedValue([{ id: 'other-camp', name: 'The Sunken Keep' }] as never);
    sessions.mockImplementation(async (params?: { characterId?: string; status?: string }) => {
      if (params?.characterId === 'mara' && params?.status === 'active') {
        return [
          session({
            id: 's-other',
            campaign_id: 'other-camp',
            character_id: 'mara',
            status: 'active',
          }),
        ] as never;
      }
      return [] as never;
    });

    open('?hero=mara');
    expect(await screen.findByTestId('two-adventures-warning')).toHaveTextContent(
      'Mara is already in The Sunken Keep. Wounds, spent spells, and death count in both adventures, and starting this one will not heal Mara.',
    );
    expect(screen.queryByText(/starts rested/i)).toBeNull();
    // Still lets the player start the second adventure.
    expect(await button('Play as Mara')).toBeEnabled();
  });

  it.each([
    ['running', session({}), 'Continue as Torven', '&session=s1'],
    [
      'ended by hand',
      session({ status: 'completed' }),
      'Continue as Torven',
      '&starterCampaign=mill',
    ],
    [
      'finished',
      session({ status: 'completed', summary: 'The mill burned.' }),
      'See how the story of Torven ended',
      '&starterCampaign=mill',
    ],
  ])('a story of his that is %s is opened, not started again', async (_name, row, label, end) => {
    campaigns.mockResolvedValue([{ id: 'copy', name: 'The Mill Road' }] as never);
    sessions.mockResolvedValue([row] as never);
    open('?hero=torven');

    fireEvent.click(await button(label));

    await waitFor(() => expect(where()).toBe(`/app/game/copy?character=torven${end}`));
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it('Free: reads what Legend gives before he chooses; a hero of another adventure stays there', async () => {
    auth.userPlan = 'free';
    campaigns.mockResolvedValue([{ id: 'feast', name: 'The Eternal Feast' }] as never);
    characters.mockResolvedValue([hero('mara', 'Mara', { campaign_id: 'feast' })] as never);
    open();
    fireEvent.click(ownTab());

    expect(await screen.findByTestId('keep-hero-legend-notice')).toBeVisible();
    expect(screen.getByRole('button', { name: /Mara.*Needs Legend/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^(Play|Continue) as/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Make a new hero' })).toBeNull();
  });

  // The walk of a free player who pays: "With Legend you take your heroes into every other
  // adventure", and then "You have no hero of your own yet."
  it.each([
    ['free', 'Bram stands there, and the page says what he needs'],
    ['pro', 'Bram is the hero to play with'],
  ])('%s, with one hero who was a premade: %s', async (plan) => {
    auth.userPlan = plan;
    campaigns.mockResolvedValue([
      { id: 'heir', name: "The Gardener's Heir" },
      { id: 'copy', name: 'The Mill Road' },
    ] as never);
    characters.mockResolvedValue([
      hero('bram', 'Bram', { starter_template_id: 't7', campaign_id: 'heir', level: 3 }),
    ] as never);
    open();
    fireEvent.click(ownTab());

    const list = await screen.findByRole('group', { name: 'Your heroes' });
    const [bram] = within(list).getAllByRole('button');
    expect(bram).toHaveTextContent('Bram');
    expect(bram).toHaveTextContent("From The Gardener's Heir");
    expect(screen.queryByText('You have no hero of your own yet.')).toBeNull();
    if (plan === 'free') {
      expect(bram).toBeDisabled();
      expect(bram).toHaveTextContent('Needs Legend');
    } else {
      expect(await button('Play as Bram')).toBeVisible();
    }
  });

  it('a Legend on the page of the adventure that his hero plays: he goes on with him (#2393)', async () => {
    campaigns.mockResolvedValue([{ id: 'copy', name: 'The Mill Road' }] as never);
    characters.mockResolvedValue([
      hero('bram', 'Bram', { starter_template_id: 't1', campaign_id: 'copy' }),
    ] as never);
    sessions.mockResolvedValue([session({ character_id: 'bram' })] as never);
    open();
    fireEvent.click(ownTab());
    expect(await button('Continue as Bram')).toBeVisible();
    expect(screen.queryByText(/^From /)).toBeNull();
    expect(screen.getByRole('button', { name: /^Bram/ })).toHaveTextContent('Plays here');
  });

  it('of three heroes with one name, the one whose story runs here is first and chosen (#2393)', async () => {
    campaigns.mockResolvedValue([{ id: 'copy', name: 'The Mill Road' }] as never);
    characters.mockResolvedValue([
      hero('one', 'Bram'),
      hero('two', 'Bram', { starter_template_id: 't7' }),
      hero('here', 'Bram', { starter_template_id: 't1', campaign_id: 'copy' }),
    ] as never);
    sessions.mockResolvedValue([session({ character_id: 'here' })] as never);
    open();
    fireEvent.click(ownTab());
    expect(await button('Continue as Bram')).toBeVisible();
    const cards = within(screen.getByRole('group', { name: 'Your heroes' })).getAllByRole('button');
    expect(cards.map((card) => card.textContent?.includes('Plays here'))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('no hero yet: the next step is to make one', async () => {
    characters.mockResolvedValue([] as never);
    open();
    fireEvent.click(ownTab());
    expect(await screen.findByText('You have no hero of your own yet.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Make a new hero' })).toBeVisible();
  });

  it('reads the heroes again: one who has just died is not offered', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60_000 } } });
    client.setQueryData(['characters', 'account', 'u1'], [hero('ghost', 'Ghost')]);
    open('?hero=ghost', true, client);

    expect(await screen.findByText('Ghost has fallen.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(Play|Continue) as/ })).toBeNull();
  });

  it.each([
    ['dead', 'ghost', 'pro', 'Ghost has fallen.'],
    ['locked', 'mara', 'free', 'Mara needs Legend to come here.'],
    ['unknown', 'nobody', 'pro', 'We could not find this hero.'],
  ])('a %s hero in the address: it says so and takes no other', async (_name, id, plan, text) => {
    auth.userPlan = plan;
    campaigns.mockResolvedValue([{ id: 'feast', name: 'The Eternal Feast' }] as never);
    characters.mockResolvedValue([
      hero('torven', 'Torven'),
      hero('mara', 'Mara', { campaign_id: 'feast' }),
      hero('ghost', 'Ghost', { character_stats: [{ vital_state: 'dead' }] }),
    ] as never);
    open(`?hero=${id}`);

    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.getByText('Choose another hero.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(Play|Continue) as/ })).toBeNull();

    // The player chooses himself.
    fireEvent.click(screen.getByRole('button', { name: /^Torven/ }));
    expect(await button('Play as Torven')).toBeVisible();
  });

  it('all his heroes are dead: it says that, and the next step is a new one', async () => {
    characters.mockResolvedValue([
      hero('ghost', 'Ghost', { character_stats: [{ vital_state: 'dead' }] }),
    ] as never);
    open();
    fireEvent.click(ownTab());
    expect(await screen.findByText('All your heroes have fallen.')).toBeVisible();
    expect(screen.queryByText(/no hero of your own yet/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Make a new hero' })).toBeVisible();
  });

  it('a failed start says so, and the next press works', async () => {
    createCampaign.mockRejectedValueOnce(new Error('down'));
    open('?hero=torven');
    fireEvent.click(await button('Play as Torven'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was lost');

    fireEvent.click(await button('Play as Torven'));
    await waitFor(() => expect(where()).toContain('/app/game/copy'));
  });

  it('signed out: the page is as before', () => {
    open('', false);
    expect(screen.queryByRole('button', { name: 'Play with your own hero' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in to play as The Miller' })).toBeVisible();
  });

  it('says before the wizard that a new hero is below the levels of the adventure (#2344)', async () => {
    const line =
      'A new hero is level 1 and this adventure is made for levels 3 to 4, so fights can be too hard.';
    characters.mockResolvedValue([] as never);
    open('?hero=');
    await screen.findByRole('link', { name: 'Make a new hero' });
    expect(screen.queryByText(line)).toBeNull();
    cleanup();

    starter.levelRange = '3-4';
    try {
      open('?hero=');
      expect(await screen.findByText(line)).toBeInTheDocument();
      cleanup();
      // Free makes no hero, so the line would lead nowhere.
      auth.userPlan = 'free';
      open('?hero=');
      await screen.findByText(/no hero of your own|ready-made heroes are free|Legend keeps/);
      expect(screen.queryByText(line)).toBeNull();
    } finally {
      starter.levelRange = '1';
    }
  });

  it('keeps the way to the own hero over the plan page (#2344)', async () => {
    auth.userPlan = 'free';
    open('?hero=torven&campaignId=copy');
    fireEvent.click(await screen.findByRole('link', { name: 'See the Legend plan' }));
    expect(readLegendGoal(auth.user.id)).toEqual({
      path: '/explore/the-mill-road?hero=torven&campaignId=copy#heroes',
      label: 'Play with your own hero',
    });
  });
});

it('the game page posts the shared first-session body for him (#2326)', async () => {
  const create = vi
    .spyOn(userDataApi, 'createSession')
    .mockResolvedValue({ id: 's-new', status: 'active' } as never);
  renderHook(() => useGameSession('copy', 'torven', true, undefined, 'mill'));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledWith({
    ...OWN_HERO_FIRST_SESSION_BODY,
    campaign_id: 'copy',
    character_id: 'torven',
    starter_campaign_id: 'mill',
  });
});
