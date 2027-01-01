/** #2327: the sheet lists what the hero resists by race, and says when a Dragonborn has no ancestor. */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import CombatVitals from '../CombatVitals';

import type { Character } from '@/types/character';

import { resolveRace, resolveSubrace } from '@/utils/character/data-transformers';

vi.mock('../../../sections/class-feature-tracker/SheetRestControls', () => ({
  SheetRestControls: () => null,
}));

const sheet = (race: string, subrace: string | null, own: Partial<Character> = {}): void => {
  const found = resolveRace(race);
  const nothing = (): void => undefined;
  render(
    <CombatVitals
      character={
        {
          race: found,
          subrace: resolveSubrace(found, subrace),
          obscurement: 'clear',
          ...own,
        } as Character
      }
      maxHp={10}
      hasStoredHp
      combatState={{ currentHp: 10, tempHp: 0, deathSaves: { successes: 0, failures: 0 } } as never}
      damageInput=""
      setDamageInput={nothing}
      healingInput=""
      setHealingInput={nothing}
      tempHpInput=""
      setTempHpInput={nothing}
      applyDamage={nothing}
      applyHealing={nothing}
      applyTempHp={nothing}
      resetDeathSaves={nothing}
      updateDeathSave={nothing}
      damageId="d"
      healingId="h"
      tempHpId="t"
    />,
  );
};
const NO_ANCESTOR = /No dragon ancestor is saved for this hero/;

describe('resistances on the sheet (#2327)', () => {
  it.each([
    ['Tiefling', null, 'Resistances:', 'Fire'],
    ['Hill Dwarf', null, 'Resistances:', 'Poison'],
    ['Dragonborn', 'Blue Dragonborn', 'Resistances:', 'Lightning'],
    ['Serpentfolk', null, 'Immunities:', 'Poison'],
  ])('%s %s: %s %s', (race, subrace, heading, type) => {
    sheet(race, subrace);
    expect(screen.getByText(heading).parentElement).toHaveTextContent(`${heading}${type}`);
    expect(screen.queryByText(NO_ANCESTOR)).not.toBeInTheDocument();
  });

  it('lists a type once when the sheet has it too', () => {
    sheet('Tiefling', null, { damageResistances: ['fire', 'cold'] } as Partial<Character>);
    expect(screen.getAllByText('Fire')).toHaveLength(1);
    expect(screen.getByText('Cold')).toBeInTheDocument();
  });

  it('says that a Dragonborn has no ancestor', () => {
    sheet('Dragonborn', null);
    expect(screen.getByText(NO_ANCESTOR)).toBeInTheDocument();
    expect(screen.queryByText('Resistances:')).not.toBeInTheDocument();
  });

  it('shows nothing for a Human', () => {
    sheet('Human', 'Standard Human');
    expect(screen.queryByText('Damage Characteristics')).not.toBeInTheDocument();
  });
});
