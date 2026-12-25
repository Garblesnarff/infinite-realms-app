import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EngineResultCardView } from '../EngineResultCardView';

import { formatCombatEngineParts } from '@/services/combat/combat-outcome-transcript';

const action = { action_type: 'attack', actor_id: 'pc-1', target_ids: ['orc-1'] };
const roster = [
  { id: 'pc-1', name: 'Esme Aldgate', participantType: 'player' },
  { id: 'orc-1', name: 'Orc', participantType: 'monster' },
];
// The shape `resolveAttack` returns (combat-attack-service.vitest.ts asserts it on the server).
const hit = {
  actorName: 'Esme Aldgate',
  targetName: 'Orc',
  d20: 14,
  attackBonus: 6,
  totalAttackRoll: 20,
  targetAC: 13,
  hit: true,
  finalDamage: 14,
  damageType: 'slashing',
  damageRolls: [{ dice: '2d6', faces: [6, 5], modifier: 3 }],
};

describe('damage on the fight result card (#2134)', () => {
  it('shows each die and the modifier under the attack roll, and says them to a screen reader', () => {
    const [{ card }] = formatCombatEngineParts(action, hit, roster);
    render(<EngineResultCardView card={card} showTargetNumbers />);

    expect(screen.getByText('d20 14 + 6 = 20 vs AC 13')).toBeInTheDocument();
    expect(screen.getByText('Damage dice: 2d6 (6 + 5) + 3 = 14')).toBeInTheDocument();
    expect(screen.getByText('14 slashing damage')).toBeInTheDocument();
    expect(screen.getByRole('group')).toHaveAccessibleName(
      /Damage dice: 2d6 \(6 \+ 5\) \+ 3 = 14\.$/,
    );
  });

  it('shows no dice line on a miss', () => {
    const [{ card }] = formatCombatEngineParts(
      action,
      { ...hit, hit: false, finalDamage: 0, damageRolls: undefined },
      roster,
    );
    render(<EngineResultCardView card={card} showTargetNumbers />);
    expect(screen.queryByText(/Damage dice/)).not.toBeInTheDocument();
  });
});
