/**
 * #2271: a spell that a fight can use has a mark in each place where a player chooses, prepares or
 * reads it: the hero wizard, the level-up picker, the character page and the sheet in the game. One
 * line above each list says what the mark means.
 */
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import SpellCard from '../SpellCard';
import SpellCategorySection from '../SpellCategorySection';

import type {
  CharacterSheetVM,
  SpellVM,
} from '@/features/game-session/components/game/overhaul/types';
import type { Spell } from '@/types/character';

import { PactMagicTab } from '@/components/character-creation/steps/advanced-spellcasting/PactMagicTab';
import { PreparationTab } from '@/components/character-creation/steps/advanced-spellcasting/PreparationTab';
import { RitualTab } from '@/components/character-creation/steps/advanced-spellcasting/RitualTab';
import { SpellCard as AdvancedSpellCard } from '@/components/character-creation/steps/advanced-spellcasting/SpellCard';
import { Tabs } from '@/components/ui/tabs';
import SpellListItem from '@/features/character/components/sheet/tabs/components/SpellListItem';
import { ClassSpellSection } from '@/features/character/components/sheet/tabs/spells/ClassSpellSection';
import { SpellPicker, SpellSummary } from '@/features/character/components/SpellPicker';
import { RightSheet } from '@/features/game-session/components/game/overhaul/RightSheet';
import { getSpellById } from '@/utils/spell-lookup';

vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));

const MARK = 'Works in a fight';
const LINE =
  /^For now, only spells with this mark can be cast in a fight\. The others work in the story\.$/;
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
    spells: { cantrips: [], known: [row], prepared: [] },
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

const tab = (value: string, content: React.ReactElement): React.ReactElement => (
  <Tabs value={value}>{content}</Tabs>
);
const rituals = (spells: Spell[]): React.ReactElement =>
  tab('ritual', <RitualTab characterClassId="wizard" availableRitualSpells={spells} />);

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
  ['the ritual step of the wizard', (id) => rituals([getSpellById(id)!])],
  ['the character page', (id) => <SpellListItem spell={getSpellById(id)!} />],
  ['the character page, a cantrip', (id) => <SpellListItem spell={getSpellById(id)!} isCantrip />],
  ['the sheet in the game', (id) => <RightSheet c={gameSheet(id)} />],
];

describe('a spell that a fight can use has a mark (#2271)', () => {
  it.each(places)('%s', (_name, show) => {
    render(show('fireball'));
    expect(screen.getByText(MARK)).toBeInTheDocument();
    cleanup();

    for (const id of ['hold-person', 'alarm']) {
      render(show(id));
      expect(screen.getAllByText(getSpellById(id)!.name).length).toBeGreaterThan(0);
      expect(screen.queryByText(MARK)).toBeNull();
      expect(screen.queryByText(/cannot cast it|too long for a fight/)).toBeNull();
      cleanup();
    }
  });
});

const both = ['fireball', 'hold-person'].map((id) => getSpellById(id)!);
const preparation = (prepared: string[]): React.ReactElement =>
  tab(
    'preparation',
    <PreparationTab
      preparedSpells={prepared}
      maxPreparedSpells={4}
      availableSpells={both}
      alwaysPreparedSpells={[]}
      handleSpellPreparation={nothing}
    />,
  );

const lists: Array<[string, () => React.ReactElement]> = [
  [
    'the first spell step of the wizard',
    () => (
      <SpellCategorySection
        title="Spells"
        description=""
        spells={both}
        selectedSpells={[]}
        maxSpells={2}
        onToggleSpell={nothing}
      />
    ),
  ],
  ['the preparation step of the wizard', () => preparation([])],
  ['the ritual step of the wizard', () => rituals(both)],
  [
    'the pact step of the wizard',
    () =>
      tab(
        'pact',
        <PactMagicTab
          pactMagicSpells={[]}
          maxPactSpells={2}
          availableSpells={both}
          pactProgression={{ pactSlots: 2, pactSlotLevel: 3 }}
          handlePactSpellSelection={nothing}
        />,
      ),
  ],
  [
    'the level-up picker',
    () => (
      <SpellPicker
        characterId="hero"
        level={5}
        onDone={nothing}
        onLater={nothing}
        onRefused={nothing}
        kind="spells"
        count={2}
        offer={both.map(({ id, name, level }) => ({ id, name, level }))}
      />
    ),
  ],
  [
    'the class list on the character page',
    () => (
      <ClassSpellSection
        characterId="hero"
        classList={{ className: 'Cleric', limit: 4, spells: both }}
        held={[]}
        alwaysPrepared={[]}
      />
    ),
  ],
  ['the sheet in the game', () => <RightSheet c={gameSheet('fireball')} />],
];

describe('one line says what the mark means (#2271)', () => {
  it.each(lists)('%s', (_name, show) => {
    render(show());
    expect(screen.getAllByText(LINE)).toHaveLength(1);
  });
});

describe('the bar of prepared spells (#2271)', () => {
  it.each([
    [[], '0%'],
    [['a', 'b'], '50%'],
  ])('%j of 4 is %s, on a track that is not gold', (prepared, width) => {
    const { container } = render(preparation(prepared));
    const fill = container.querySelector<HTMLElement>('[style*="width"]')!;
    expect(fill.style.width).toBe(width);
    expect(fill.parentElement).toHaveClass('bg-muted');
    expect(fill.parentElement).not.toHaveClass('bg-secondary');
  });
});
