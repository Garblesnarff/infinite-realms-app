/**
 * #2271: a player reads that a fight cannot use a spell in each place where he chooses, prepares or
 * reads it: the hero wizard, the level-up picker, the character page and the sheet in the game.
 */
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import SpellCard from '../SpellCard';

import type {
  CharacterSheetVM,
  SpellVM,
} from '@/features/game-session/components/game/overhaul/types';

import { SpellCard as AdvancedSpellCard } from '@/components/character-creation/steps/advanced-spellcasting/SpellCard';
import SpellListItem from '@/features/character/components/sheet/tabs/components/SpellListItem';
import { SpellSummary } from '@/features/character/components/SpellPicker';
import { RightSheet } from '@/features/game-session/components/game/overhaul/RightSheet';
import { getSpellById } from '@/utils/spell-lookup';

vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));

const YET = 'You cannot cast it in a fight yet.';
const nothing = vi.fn();

const gameSheet = (id: string): CharacterSheetVM => {
  const spell = getSpellById(id)!;
  const row: SpellVM = {
    id,
    name: spell.name,
    level: spell.level,
    castingTime: spell.casting_time,
    description: spell.description,
    isPrepared: true,
    canPrepare: true,
  };
  return {
    name: 'Mira',
    subtitle: 'Human · Wizard',
    level: 5,
    xpCurrent: 6500,
    xpMax: 14000,
    hpCurrent: 20,
    hpMax: 20,
    ac: 12,
    initiative: '+2',
    speed: 30,
    abilityScores: [],
    savingThrows: [],
    skills: [],
    attacks: [],
    conditions: [],
    equipment: [],
    inventory: [],
    spells: { cantrips: [], known: [], prepared: [row] },
    spellcasting: {
      ability: 'INT',
      spellAttackBonus: 5,
      spellSaveDC: 13,
      canPrepare: true,
      hasSpellbook: true,
      slots: [],
    },
  };
};

const places: Array<[string, (id: string) => React.ReactElement]> = [
  [
    'the first spell step of the wizard',
    (id) => (
      <SpellCard
        spell={getSpellById(id)!}
        isSelected={false}
        isDisabled={false}
        onToggle={nothing}
      />
    ),
  ],
  [
    'the preparation step of the wizard',
    (id) => (
      <AdvancedSpellCard spell={getSpellById(id)!} isSelected={false} onSelectionChange={nothing} />
    ),
  ],
  [
    'the level-up picker and the class list',
    (id) => <SpellSummary name={getSpellById(id)!.name} />,
  ],
  ['the character page', (id) => <SpellListItem spell={getSpellById(id)!} />],
  ['the character page, a cantrip', (id) => <SpellListItem spell={getSpellById(id)!} isCantrip />],
  ['the sheet in the game', (id) => <RightSheet c={gameSheet(id)} />],
];

describe('a spell that a fight cannot use says so (#2271)', () => {
  it.each(places)('%s', (_name, show) => {
    render(show('hold-person'));
    expect(screen.getByText(YET)).toBeInTheDocument();
    cleanup();

    render(show('alarm'));
    expect(
      screen.getByText('It takes 1 minute to cast, too long for a fight.'),
    ).toBeInTheDocument();
    cleanup();

    render(show('fireball'));
    expect(screen.getAllByText('Fireball').length).toBeGreaterThan(0);
    expect(screen.queryByText(/a fight/)).toBeNull();
  });
});
