import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LegendWayOn } from '../LegendWayOn';

import { keepLegendGoal } from '@/features/own-hero/legend-goal';

const mine = vi.hoisted(() => ({ story: null as unknown, campaigns: [] as { id: string }[] }));
vi.mock('@/features/campaign/hooks/use-campaigns-list', () => ({
  useCampaignsList: () => ({ data: mine.campaigns, isPending: false }),
}));
vi.mock('@/features/campaign/running-stories', () => ({
  useLastStory: () => ({ data: mine.story, isPending: false }),
  storyTarget: () => '/app/game/camp-1',
}));

const ways = (): [string | null, string | null][] =>
  screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);
const show = (): void => void render(<LegendWayOn />, { wrapper: MemoryRouter });

describe('the ways on after the payment (#2344, #2373)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    Object.assign(mine, { story: null, campaigns: [] });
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

  it('does not offer it twice to a player who came from the wizard', () => {
    keepLegendGoal('/app/characters/create?adventure=twelve-bells');
    show();
    expect(ways()).toEqual([['Make your hero', '/app/characters/create?adventure=twelve-bells']]);
  });
});
