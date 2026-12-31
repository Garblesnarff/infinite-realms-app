/**
 * #2373: each class starts with what the SRD 5.1 gives. The table is written by hand from the class
 * pages of the SRD, one row for each line of "Equipment"; one of the packages in a row is enough.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withStartingPackageEquipped } from '../../../../shared/creation-armor-class';

import type { Character } from '@/types/character';

import EquipmentSelection from '@/components/character-creation/steps/EquipmentSelection';
import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { cleric } from '@/data/classes/cleric';
import { getStartingEquipment } from '@/data/equipment/api';
import { resolveEquipmentByName } from '@/data/equipment/resolver';
import { races } from '@/data/raceOptions';
import { WeightCard } from '@/features/character/components/sheet/tabs/inventory/WeightCard';
import { calculateInventoryWeight } from '@/utils/character-calculations';

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-auto-scroll', () => ({
  useAutoScroll: () => ({ scrollToNavigation: vi.fn() }),
}));

const FOCUS = [['component-pouch'], ['crystal'], ['orb'], ['rod'], ['staff'], ['wand']];
const HOLY = [['holy-symbol-amulet']];
const EXPLORER = ['explorers-pack'];
const DUNGEONEER = ['dungeoneers-pack'];
const CROSSBOW = [['crossbow-light', 'bolts-20'], ['a simple weapon']];
const AND_SHIELD = [['a martial weapon', 'shield'], ['two martial weapons']];
const SRD: Record<string, string[][][]> = {
  barbarian: [
    [['greataxe'], ['a martial weapon']],
    [['handaxe', 'handaxe'], ['a simple weapon']],
    [['explorers-pack', 'javelin', 'javelin', 'javelin', 'javelin']],
  ],
  bard: [
    [['rapier'], ['longsword'], ['a simple weapon']],
    [['diplomats-pack'], ['entertainers-pack']],
    [['lute']],
    [['leather-armor', 'dagger']],
  ],
  cleric: [
    [['mace'], ['warhammer']],
    [['scale-mail'], ['leather-armor']],
    CROSSBOW,
    [['priests-pack'], EXPLORER],
    [['shield']],
    HOLY,
  ],
  druid: [
    [['shield'], ['a simple weapon']],
    [['scimitar'], ['a simple weapon']],
    [['leather-armor', 'explorers-pack', 'druidic-focus-mistletoe']],
  ],
  fighter: [
    [['chain-mail'], ['leather-armor', 'longbow', 'arrows-20']],
    AND_SHIELD,
    [
      ['crossbow-light', 'bolts-20'],
      ['handaxe', 'handaxe'],
    ],
    [DUNGEONEER, EXPLORER],
  ],
  monk: [
    [['shortsword'], ['a simple weapon']],
    [DUNGEONEER, EXPLORER],
    [Array<string>(10).fill('dart')],
  ],
  paladin: [
    AND_SHIELD,
    [Array<string>(5).fill('javelin'), ['a simple weapon']],
    [['priests-pack'], EXPLORER],
    [['chain-mail']],
    HOLY,
  ],
  ranger: [
    [['scale-mail'], ['leather-armor']],
    [['shortsword', 'shortsword']],
    [DUNGEONEER, EXPLORER],
    [['longbow', 'arrows-20']],
  ],
  rogue: [
    [['rapier'], ['shortsword']],
    [['shortbow', 'arrows-20'], ['shortsword']],
    [['burglars-pack'], DUNGEONEER, EXPLORER],
    [['leather-armor', 'dagger', 'dagger', 'thieves-tools']],
  ],
  sorcerer: [CROSSBOW, FOCUS, [DUNGEONEER, EXPLORER], [['dagger', 'dagger']]],
  warlock: [
    CROSSBOW,
    FOCUS,
    [['scholars-pack'], DUNGEONEER],
    [['leather-armor', 'dagger', 'dagger', 'a simple weapon']],
  ],
  wizard: [[['quarterstaff'], ['dagger']], FOCUS, [['scholars-pack'], EXPLORER], [['spellbook']]],
};
/** Not of the SRD list, and kept on purpose: the second of two choices that the hero had before. */
const EXTRA: Record<string, string[]> = { fighter: ['handaxe', 'handaxe'], wizard: ['dagger'] };

const oneOf = (row: string[][], left: string[]): string[] | null => {
  for (const choice of row) {
    const rest = [...left];
    const taken = choice.every((wanted) => {
      const index = rest.findIndex((id) => {
        const kind = resolveEquipmentByName(id)?.weaponType;
        if (wanted === 'a simple weapon') return kind === 'simple';
        if (wanted === 'a martial weapon') return kind === 'martial';
        return id === wanted;
      });
      if (index >= 0) rest.splice(index, 1);
      return index >= 0;
    });
    if (taken) return rest;
  }
  return null;
};

describe('the starting gear of each class (#2373)', () => {
  it.each(Object.entries(SRD))('%s: every line of the SRD, and nothing else', (name, rows) => {
    let left = getStartingEquipment(name).map((item) => item.id);
    for (const row of rows) {
      const rest = oneOf(row, left);
      expect(rest, `${name} has none of ${JSON.stringify(row)}`).not.toBeNull();
      left = rest ?? left;
    }
    expect(left).toEqual(EXTRA[name] ?? []);
  });

  // The weapon in hand is the attack of the first fight. A Wizard with Dexterity 16 and Strength 10
  // hits with the dagger (+5), not with the staff (+2).
  it.each([
    ['barbarian', 'Greataxe'],
    ['bard', 'Rapier'],
    ['cleric', 'Mace'],
    ['druid', 'Scimitar'],
    ['fighter', 'Longsword'],
    ['monk', 'Shortsword'],
    ['paladin', 'Longsword'],
    ['ranger', 'Shortsword'],
    ['rogue', 'Rapier'],
    ['sorcerer', 'Dagger'],
    ['warlock', 'Dagger'],
    ['wizard', 'Dagger'],
  ])('%s: has the %s in hand', (name, weapon) => {
    const worn = withStartingPackageEquipped(
      getStartingEquipment(name).map((item) => ({ item_name: item.name, equipped: false })),
    ).filter((item) => item.equipped && resolveEquipmentByName(String(item.item_name))?.weaponType);
    expect(worn.map((item) => item.item_name)).toEqual([weapon]);
  });

  it('gives each thing its weight and a description', () => {
    for (const name of Object.keys(SRD)) {
      for (const item of getStartingEquipment(name)) {
        expect(resolveEquipmentByName(item.name)?.id, item.name).toBe(item.id);
        if (item.id !== 'druidic-focus-mistletoe')
          expect(item.weight, item.name).toBeGreaterThan(0);
        expect(item.description).not.toMatch(/^Standard SRD equipment|^Starting /);
      }
    }
  });
});

describe('the weight on the sheet (#2373)', () => {
  /** As the sheet loads them: rows with a name and no weight. */
  const rows = (...names: string[]): Character =>
    ({
      name: 'Bruna',
      abilityScores: { strength: { score: 14 } },
      inventory: names.map((itemName, index) => ({
        itemId: `row-${index}`,
        itemName,
        quantity: 1,
        equipped: false,
      })),
    }) as unknown as Character;

  it('weighs what the things weigh, and a keepsake nothing', () => {
    expect(
      calculateInventoryWeight(rows('Chain Shirt', 'Shield', 'Mace', 'Insignia of rank')),
    ).toBe(30);
    const gear = getStartingEquipment('cleric').map((item) => item.name);
    // Scale mail 45, shield 6, mace 4, crossbow 5, bolts 1.5, amulet 1, priest's pack 18.
    expect(calculateInventoryWeight(rows(...gear))).toBe(80.5);
  });

  it('does not slow a hero who can carry it, and says when he cannot', () => {
    const coins = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
    const { rerender } = render(
      <WeightCard character={rows('Plate Armor', "Explorer's Pack")} currency={coins} />,
    );
    expect(screen.getByText('124 lbs')).toBeInTheDocument();
    expect(screen.queryByText(/Encumbered|Speed|more than/i)).not.toBeInTheDocument();
    rerender(
      <WeightCard
        character={rows('Plate Armor', 'Plate Armor', 'Plate Armor', 'Plate Armor')}
        currency={coins}
      />,
    );
    expect(screen.getByText('This is more than Bruna can carry.')).toBeInTheDocument();
  });
});

describe('the armor of a Life Cleric (#2373)', () => {
  let hero: Character;
  let update: (payload: Partial<Character>) => void;
  const Spy = (): null => {
    const { state, dispatch } = useCharacter();
    hero = state.character as Character;
    update = (payload) => dispatch({ type: 'UPDATE_CHARACTER', payload });
    return null;
  };
  const score = (value: number) => ({ score: value, modifier: 0, savingThrow: false });
  const domain = (name: string): Character['classFeatures'] =>
    ({ 'divine-domain': { name: 'Divine Domain', description: '', choice: name } }) as never;
  const show = (domainName: string, strength: number, raceId = 'human'): void => {
    render(
      <CharacterProvider
        initialCharacter={{
          class: cleric,
          race: races.find((race) => race.id === raceId),
          classFeatures: domain(domainName),
          equipment: [],
          abilityScores: Object.fromEntries(
            ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'].map(
              (ability) => [ability, score(ability === 'strength' ? strength : 10)],
            ),
          ) as unknown as Character['abilityScores'],
        }}
      >
        <Spy />
        <EquipmentSelection />
      </CharacterProvider>,
    );
  };
  const takePackage = (): void => {
    fireEvent.click(screen.getByRole('button', { name: /Cleric Equipment Package/ }));
  };
  beforeEach(() => vi.clearAllMocks());

  it('is chain mail when he is strong enough, and he can take another', () => {
    show('Life Domain: Focuses on healing and protection', 15);
    takePackage();
    expect(hero.equipment).toContain('Chain Mail');
    expect(screen.queryByText(/needs Strength 13/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cleric armor'), { target: { value: 'scale-mail' } });
    expect(hero.equipment).toContain('Scale Mail');
    expect(hero.equipment).not.toContain('Chain Mail');
    expect(hero.equipment).toContain('Mace');
  });

  it('is scale mail for a weak one, who is told why; a dwarf is not slowed', () => {
    show('Life Domain: Focuses on healing and protection', 8);
    takePackage();
    expect(hero.equipment).toContain('Scale Mail');
    expect(screen.getByText(/Chain mail needs Strength 13/)).toBeInTheDocument();
  });

  it('is chain mail for a weak dwarf', () => {
    show('Life Domain: Focuses on healing and protection', 8, 'dwarf');
    takePackage();
    expect(hero.equipment).toContain('Chain Mail');
  });

  it('another domain has no choice, and a change of domain takes the chain mail off', () => {
    show('Life Domain: Focuses on healing and protection', 15);
    takePackage();
    expect(hero.equipment).toContain('Chain Mail');
    fireEvent.click(screen.getByRole('button', { name: /Cleric Equipment Package/ }));
    const light = domain('Light Domain: Harnesses the power of flame and radiance');
    act(() => update({ classFeatures: light }));
    expect(screen.queryByLabelText('Cleric armor')).not.toBeInTheDocument();
    expect(hero.equipment).toContain('Scale Mail');
    expect(hero.equipment).not.toContain('Chain Mail');
  });
});
