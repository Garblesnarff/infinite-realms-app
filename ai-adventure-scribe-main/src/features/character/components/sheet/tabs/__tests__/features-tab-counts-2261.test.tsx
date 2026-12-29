import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import FeaturesTab from '../FeaturesTab';

import type { Character } from '@/types/character';

import { RightSheet } from '@/features/game-session/components/game/overhaul/RightSheet';
import { buildCharacterSheet } from '@/features/game-session/components/game/overhaul/useOverhaulViewModel';
import { getCharacterClassFeatures } from '@/services/class-features-api';

vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));
vi.mock('@/services/class-features-api', () => ({
  getCharacterClassFeatures: vi.fn(),
}));

const hero = (className: string, level: number, extra: Partial<Character> = {}): Character =>
  ({
    id: 'char-1',
    name: 'Hero',
    level,
    race: { id: 'human', name: 'Human', speed: 30, traits: [], languages: [] },
    abilityScores: Object.fromEntries(
      ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'].map(
        (ability) => [ability, { score: 12, modifier: 1, savingThrow: false }],
      ),
    ),
    class: { id: className.toLowerCase(), name: className },
    ...extra,
  }) as unknown as Character;

const answer = (
  counts: Record<string, { currentUses: number; maxUses: number }>,
  names: Array<[name: string, subclass: string | null]> = [],
): void => {
  vi.mocked(getCharacterClassFeatures).mockResolvedValue({
    features: names.map(([featureName, subclassName], index) => ({
      id: `row-${index}`,
      feature: {
        className: 'Bard',
        featureName,
        subclassName,
        levelAcquired: 1,
        description: 'Text.',
      },
    })),
    usesRemaining: {},
    counts,
  } as unknown as Awaited<ReturnType<typeof getCharacterClassFeatures>>);
};

const open = (character: Character) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <FeaturesTab character={character} onUpdate={async () => true} />
    </QueryClientProvider>,
  );

/** The Class Features row under this heading. */
const row = (name: string): HTMLElement =>
  screen.getByRole('heading', { name }).closest('div.border-l-4') as HTMLElement;

describe('the sheet shows what the server counts (#2261)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the Rage that is left, not the level table', async () => {
    answer({ rage: { currentUses: 2, maxUses: 3 } });
    open(hero('Barbarian', 5));
    expect((await screen.findAllByText('2 / 3')).length).toBeGreaterThan(0);
    expect(screen.queryByText('3 / 3')).toBeNull();
    expect(screen.getByLabelText('Rages remaining')).toBeInTheDocument();
  });

  it('shows no count for a hero the server counts nothing for', async () => {
    answer({});
    open(hero('Barbarian', 5));
    expect(await screen.findByRole('heading', { name: 'Reckless Attack' })).toBeInTheDocument();
    // Hit dice are the one count left: they are not a class feature's.
    for (const count of screen.queryAllByText(/^\d+ \/ \d+$/)) {
      expect(count.closest('div.border-l-4')).toHaveTextContent('Hit Dice');
    }
    expect(screen.queryByLabelText('Rages remaining')).toBeNull();
  });

  it.each([
    ['Barbarian', ['Reckless Attack', 'Danger Sense', 'Extra Attack']],
    ['Rogue', ['Cunning Action']],
    ['Ranger', ['Favored Enemy', 'Natural Explorer', 'Extra Attack']],
    ['Warlock', ['Pact Magic']],
    ['Monk', ['Extra Attack']],
    ['Fighter', ['Extra Attack']],
    ['Paladin', ['Extra Attack']],
  ])('%s 5 lists %s', async (className, names) => {
    answer({});
    open(hero(className, 5));
    for (const name of names) {
      expect(await screen.findByRole('heading', { name })).toBeInTheDocument();
    }
  });

  it('gives a level-1 hero none of the later ones', () => {
    answer({});
    open(hero('Barbarian', 1));
    expect(screen.queryByRole('heading', { name: 'Reckless Attack' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Extra Attack' })).toBeNull();
  });

  it('lists a Bard Expertise only when the two skills were picked', () => {
    answer({});
    const view = open(hero('Bard', 5));
    expect(screen.getByRole('heading', { name: 'Jack of All Trades' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Expertise' })).toBeNull();
    view.unmount();
    open(hero('Bard', 5, { expertiseProficiencies: ['Persuasion', 'Stealth'] }));
    expect(screen.getByRole('heading', { name: 'Expertise' })).toBeInTheDocument();
  });

  it('says on a feature without a fight rule that there is none', async () => {
    answer({}, [['Cutting Words', 'College of Lore']]);
    open(hero('Rogue', 5));
    expect(row('Uncanny Dodge')).toHaveTextContent('A fight has no rule for it yet.');
    expect(
      await screen.findByText('Text. A fight has no rule for it yet.', {
        normalizer: (text) => text.trim(),
      }),
    ).toBeInTheDocument();
    expect(row('Cunning Action')).not.toHaveTextContent('no rule');
  });

  it('says the same in the game sheet, and shows its counts from the server rows', () => {
    const sheet = buildCharacterSheet(
      hero('Monk', 3, {
        grantedFeatureNames: ['Martial Arts', 'Deflect Missiles', 'Ki'],
        classFeatures: { server_counts: { currentUses: 0 }, ki: { currentUses: 1, maxUses: 3 } },
      } as unknown as Partial<Character>),
    );
    render(<RightSheet c={sheet} />);
    const features = screen.getByText('Deflect Missiles').parentElement as HTMLElement;
    expect(within(features).getByText('A fight has no rule for it yet.')).toBeInTheDocument();
    expect(sheet.resources?.kiPoints).toEqual({ current: 1, max: 3 });
  });

  it('shows no count in the game sheet for a hero with no server rows', () => {
    const sheet = buildCharacterSheet(
      hero('Barbarian', 5, {
        classFeatures: { server_counts: { currentUses: 0 } },
      } as unknown as Partial<Character>),
    );
    expect(sheet.resources?.rages).toBeUndefined();
  });
});
