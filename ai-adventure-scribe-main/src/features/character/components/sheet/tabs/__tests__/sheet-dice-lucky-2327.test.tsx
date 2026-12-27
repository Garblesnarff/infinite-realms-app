/** #2327: a Halfling rolls a 1 again on the sheet's own dice: a check, a save and a skill. */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LUCKY_WORDS } from '../../../../../../../shared/lucky';
import AbilitiesTab from '../AbilitiesTab';

import type { Character } from '@/types/character';

import { resolveRace } from '@/utils/character/data-transformers';

const score = { score: 10, modifier: 0, savingThrow: false };
const hero = (race: string): Character =>
  ({
    name: 'Pip',
    level: 1,
    race: resolveRace(race),
    abilityScores: {
      strength: score,
      dexterity: score,
      constitution: score,
      intelligence: score,
      wisdom: score,
      charisma: score,
    },
  }) as unknown as Character;

describe('the dice of the sheet (#2327)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const press = async (race: string, name: string, faces: number[]): Promise<string> => {
    render(<AbilitiesTab character={hero(race)} onUpdate={() => undefined} />);
    vi.spyOn(Math, 'random').mockImplementation(() => (faces.shift()! - 1) / 20);
    fireEvent.click(screen.getByRole('button', { name }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    return screen.getByLabelText(/^Last roll total/).getAttribute('aria-label')!;
  };

  it.each(['Roll STR +0', 'Roll WIS Save +0', 'Roll Stealth +0'])('%s', async (name) => {
    expect(await press('Halfling', name, [1, 14])).toBe(
      `Last roll total: 14. Formula: 1d20+0. Individual rolls: 14. ${LUCKY_WORDS}.`,
    );
  });

  it('a 1 after a 1 stands', async () => {
    expect(await press('Halfling', 'Roll STR +0', [1, 1])).toContain('Last roll total: 1.');
  });

  it('a Human has no second try', async () => {
    const label = await press('Human', 'Roll STR +0', [1, 14]);
    expect(label).toContain('Last roll total: 1.');
    expect(label).not.toContain('Lucky');
  });
});
