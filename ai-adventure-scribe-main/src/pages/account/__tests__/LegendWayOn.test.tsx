import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LegendWayOn } from '../LegendWayOn';

import { keepLegendGoal } from '@/features/own-hero/legend-goal';

const mine = vi.hoisted(() => ({
  story: null as unknown,
  hero: null as { id: string; name: string } | null,
  campaigns: [] as { id: string }[],
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/features/campaign/hooks/use-campaigns-list', () => ({
  useCampaignsList: () => ({ data: mine.campaigns, isPending: false }),
}));
vi.mock('@/features/campaign/running-stories', () => ({
  useLastStory: () => ({ data: mine.story, isPending: false }),
  useFinishedHero: (enabled: boolean) => ({
    data: enabled ? mine.hero : undefined,
    isPending: !enabled,
  }),
  storyTarget: () => '/app/game/camp-1',
  storyHeroName: (story: { character?: { name: string } }) => story.character?.name ?? null,
}));

const ways = (): [string | null, string | null][] =>
  screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);
const show = (): void => void render(<LegendWayOn />, { wrapper: MemoryRouter });

describe('the ways on after the payment (#2344, #2373)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    Object.assign(mine, { story: null, hero: null, campaigns: [] });
  });

  it('offers a hero of his own beside the adventures', () => {
    show();
    expect(ways()).toEqual([
      ['Choose an adventure', '/explore'],
      ['Make your hero', '/app/characters/create'],
    ]);
  });

  it('keeps the running story first', () => {
    Object.assign(mine, { story: { campaign_id: 'camp-1' }, campaigns: [{ id: 'camp-1' }] });
    show();
    expect(ways()).toEqual([
      ['Continue your story', '/app/game/camp-1'],
      ['Make your hero', '/app/characters/create'],
    ]);
  });

  it('names the hero of the running story, and not the one of a finished story (#2393)', () => {
    Object.assign(mine, {
      story: { campaign_id: 'camp-1', character: { name: 'Ilse' } },
      hero: { id: 'h2', name: 'Marek' },
      campaigns: [{ id: 'camp-1' }],
    });
    show();
    expect(ways()[0]).toEqual(['Continue the story of Ilse', '/app/game/camp-1']);
    expect(screen.queryByText(/Marek/)).toBeNull();
  });

  it('takes the hero of the last finished story on, when no story runs (#2393)', () => {
    mine.hero = { id: 'h2', name: 'Marek' };
    show();
    expect(ways()).toEqual([
      ['Take Marek into a new adventure', '/explore?hero=h2'],
      ['Make your hero', '/app/characters/create'],
    ]);
  });

  it('puts the hero that he left the end screen with first (#2393)', () => {
    mine.hero = { id: 'h2', name: 'Marek' };
    keepLegendGoal({
      userId: 'u1',
      path: '/explore?hero=h1',
      heroName: 'Runa',
      back: '/app/game/camp-1',
    });
    show();
    expect(ways()).toEqual([
      ['Take Runa into a new adventure', '/explore?hero=h1'],
      ['Make your hero', '/app/characters/create'],
    ]);
  });

  it('does not offer it twice to a player who came from the wizard', () => {
    keepLegendGoal({
      userId: 'u1',
      path: '/app/characters/create?adventure=twelve-bells',
      back: '/explore/twelve-bells',
    });
    show();
    expect(ways()).toEqual([['Make your hero', '/app/characters/create?adventure=twelve-bells']]);
  });
});
