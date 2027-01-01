import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';

import { DiceRollRequest } from '@/components/game/DiceRollRequest';
import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { useOptionalCombat } from '@/contexts/CombatContext';

vi.mock('@/contexts/CombatContext', () => ({ useOptionalCombat: vi.fn() }));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: { name: 'The Scholar', level: 1 } } }),
  useOptionalCharacter: () => ({ state: { character: { name: 'The Scholar', level: 1 } } }),
}));

const tray = (type: 'death_save' | 'check') => {
  vi.mocked(useOptionalCombat).mockReturnValue({
    state: {
      isInCombat: true,
      activeEncounter: mapAuthoritativeCombat({
        encounter: DYING_SCHOLAR_ENCOUNTER,
        participants: [DYING_SCHOLAR_PARTICIPANT],
      } as never),
    },
  } as never);
  render(
    <DiceRollRequest
      request={{ type, formula: '1d20', purpose: 'Death saving throw — roll a d20', dc: 10 }}
      onResult={vi.fn()}
    />,
  );
};

describe('the roll tray of a death save (#2402)', () => {
  it('shows Saved and Failed, for the tray lies over the dying panel on a phone', () => {
    tray('death_save');
    expect(screen.getByRole('img', { name: '0 of 3 successes, 2 of 3 failures' })).toBeVisible();
    expect(screen.getByText('Saved')).toBeVisible();
    expect(screen.getByText('Failed')).toBeVisible();
    expect(screen.getByText(/10 or higher saves\./)).toBeVisible();
    // The rule is the same for everybody, so nothing is hidden and nothing can be switched.
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(/DC hidden/)).toBeNull();
  });

  it('keeps every other roll as it was', () => {
    tray('check');
    expect(screen.queryByTestId('death-save-standing')).toBeNull();
    expect(screen.getByRole('switch')).toBeVisible();
  });
});
