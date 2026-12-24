import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { arcaneRecoveryUseBody } from '../../../../../../../shared/test-fixtures/feature-use-bodies';
import { SlotRecoveryPanel } from '../SlotRecoveryPanel';

import type { CharacterFeatureRow } from '@/services/class-features-api';
import type { Character } from '@/types/character';

import { spendCharacterFeature } from '@/services/class-features-api';

vi.mock('@/services/class-features-api', () => ({ spendCharacterFeature: vi.fn() }));

const row = (className: string, featureName: string, usesRemaining: number | null) =>
  ({
    featureId: 'recovery-1',
    usesRemaining,
    feature: { className, featureName },
  }) as CharacterFeatureRow;

const wizard = (spellSlots: Character['spellSlots'], extra: Partial<Character> = {}) =>
  ({ id: 'char-1', level: 5, spellSlots, ...extra }) as Character;

const SPENT = { 1: { max: 4, current: 0 }, 2: { max: 3, current: 1 }, 3: { max: 2, current: 1 } };

const show = (character: Character, rows: CharacterFeatureRow[], onRecovered = vi.fn()) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SlotRecoveryPanel character={character} rows={rows} onRecovered={onRecovered} />
    </QueryClientProvider>,
  );
  return onRecovered;
};

const choices = () => screen.queryAllByRole('button').map((button) => button.textContent);

describe('SlotRecoveryPanel (#2261)', () => {
  beforeEach(() => {
    vi.mocked(spendCharacterFeature).mockReset();
  });

  it('offers each set of spent slots, and sends the one the player picks', async () => {
    vi.mocked(spendCharacterFeature).mockResolvedValue({
      success: true,
      usesRemaining: 0,
      effect: '',
      message: 'ok',
    });
    const onRecovered = show(wizard(SPENT), [row('Wizard', 'Arcane Recovery', 1)]);
    expect(choices()).toEqual([
      'one 3rd-level slot',
      'one 2nd-level slot and one 1st-level slot',
      'three 1st-level slots',
    ]);
    await userEvent.click(
      screen.getByRole('button', { name: 'one 2nd-level slot and one 1st-level slot' }),
    );
    expect(spendCharacterFeature).toHaveBeenCalledWith(
      'char-1',
      'recovery-1',
      arcaneRecoveryUseBody,
    );
    await waitFor(() => expect(onRecovered).toHaveBeenCalledTimes(1));
  });

  it('does not reload the sheet when the server refuses', async () => {
    vi.mocked(spendCharacterFeature).mockRejectedValue(new Error('Take a short rest first'));
    const onRecovered = show(wizard(SPENT), [row('Wizard', 'Arcane Recovery', 1)]);
    await userEvent.click(screen.getByRole('button', { name: 'one 3rd-level slot' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'one 3rd-level slot' })).toBeEnabled(),
    );
    expect(onRecovered).not.toHaveBeenCalled();
  });

  it('says when the use is gone, and when no slot is spent', () => {
    show(wizard(SPENT), [row('Wizard', 'Arcane Recovery', 0)]);
    expect(screen.getByText('Used. You can use it again after a long rest.')).toBeInTheDocument();
    expect(choices()).toEqual([]);
    show(wizard({ 1: { max: 4, current: 4 } }), [row('Wizard', 'Arcane Recovery', null)]);
    expect(screen.getByText('You have no spent spell slots to bring back.')).toBeInTheDocument();
  });

  it('counts only the Druid levels of a multiclass hero', () => {
    const levels = [
      { className: 'Druid', level: 2 },
      { className: 'Cleric', level: 5 },
    ] as Character['classLevels'];
    show(wizard(SPENT, { level: 7, classLevels: levels }), [row('Druid', 'Natural Recovery', 1)]);
    expect(choices()).toEqual(['one 1st-level slot']);
  });

  it('shows nothing for a hero without the feature', () => {
    show(wizard(SPENT), [row('Wizard', 'Spell Mastery', 1)]);
    expect(screen.queryByRole('heading')).toBeNull();
  });
});
