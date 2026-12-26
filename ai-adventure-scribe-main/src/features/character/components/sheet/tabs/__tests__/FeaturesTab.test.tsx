import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import FeaturesTab from '../FeaturesTab';

import type { CharacterClassFeaturesResponse } from '@/services/class-features-api';
import type { Character } from '@/types/character';

import { getCharacterClassFeatures } from '@/services/class-features-api';

vi.mock('@/services/class-features-api', () => ({
  getCharacterClassFeatures: vi.fn().mockResolvedValue({ features: [], usesRemaining: {} }),
}));

// #389: subrace traits (Hill Dwarf's Dwarven Toughness) must appear in the
// Racial Traits section, not just the base race's traits. Fixture follows the
// loader's Character shape (data-transformers.ts): race and subrace resolved
// to objects with traits arrays.
const buildCharacter = (overrides: Partial<Character> = {}): Character =>
  ({
    id: 'char-1',
    name: 'Test Cleric',
    level: 1,
    race: {
      id: 'dwarf',
      name: 'Dwarf',
      traits: ['Darkvision', 'Dwarven Resilience'],
    },
    subrace: {
      id: 'hill-dwarf',
      name: 'Hill Dwarf',
      traits: ['Dwarven Toughness'],
    },
    class: { id: 'cleric', name: 'Cleric' },
    ...overrides,
  }) as Character;

const renderTab = (character: Character): ReturnType<typeof render> => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <FeaturesTab character={character} onUpdate={async () => true} />
    </QueryClientProvider>,
  );
};

describe('FeaturesTab racial traits (#389)', () => {
  it('lists the subrace trait alongside the race traits', () => {
    renderTab(buildCharacter());

    // Each trait renders as a title + description pair.
    expect(screen.getAllByText('Darkvision').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Dwarven Resilience').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Dwarven Toughness').length).toBeGreaterThan(0);
  });

  it('dedupes a trait present on both race and subrace', () => {
    renderTab(
      buildCharacter({
        subrace: {
          id: 'hill-dwarf',
          name: 'Hill Dwarf',
          traits: ['Dwarven Toughness', 'Darkvision'],
        } as unknown as Character['subrace'],
      }),
    );

    // One feature card for Darkvision, not two: its name, and one sentence (#2373).
    expect(screen.getAllByText('Darkvision')).toHaveLength(1);
    expect(screen.getAllByText(/^Within 60 feet you see in dim light/)).toHaveLength(1);
  });

  it('renders with no subrace', () => {
    renderTab(buildCharacter({ subrace: null }));

    expect(screen.getAllByText('Darkvision').length).toBeGreaterThan(0);
    expect(screen.queryByText('Dwarven Toughness')).not.toBeInTheDocument();
  });
});

describe('FeaturesTab and Arcane Recovery (#2261)', () => {
  it('opens the slot picks when a short rest in the chat reaches the sheet', async () => {
    const answer = (slotRecoveryBlocked: string | null) =>
      ({
        features: [
          {
            featureId: 'recovery-1',
            usesRemaining: 1,
            feature: { className: 'Wizard', featureName: 'Arcane Recovery', levelAcquired: 1 },
          },
        ],
        usesRemaining: {},
        slotRecoveryBlocked,
      }) as unknown as CharacterClassFeaturesResponse;
    vi.mocked(getCharacterClassFeatures).mockResolvedValue(answer('Take a short rest first.'));
    renderTab(buildCharacter({ spellSlots: { 1: { max: 2, current: 1 } } }));
    expect(await screen.findByText('Take a short rest first.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /1st-level slot/i })).toBeNull();

    vi.mocked(getCharacterClassFeatures).mockResolvedValue(answer(null));
    act(() => void window.dispatchEvent(new CustomEvent('character-state-updated')));
    expect(await screen.findByRole('button', { name: /one 1st-level slot/i })).toBeEnabled();
  });
});
