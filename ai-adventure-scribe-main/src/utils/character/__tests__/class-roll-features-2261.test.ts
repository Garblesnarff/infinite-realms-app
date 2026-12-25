/** #2261: a story roll, the sheet and the fight's roll tray show the same modifier. */
import { describe, expect, it } from 'vitest';

import type { Character } from '@/types/character';

import { resolveDialogRollFormula } from '@/hooks/game/resolve-dialog-roll';
import { combatCheckProfile, skillCheckModifierFor } from '@/services/combat/combat-check-client';
import { buildCombatEntryPlayer } from '@/services/combat/structured-combat-payload';
import { getCharacterPassiveScores } from '@/services/passive-skills-service';
import { transformCharacterData } from '@/utils/character/data-transformers';
import { calculateRollWithBreakdown } from '@/utils/character/roll-breakdown';
import { calculateAllCharacterStats } from '@/utils/character-calculations';
import { convertCharacterDetailsToCharacter } from '@/utils/character-converter';
import { calculateSaveModifier, calculateSkillModifier } from '@/utils/characterModifiers';

const ability = (score: number) => ({
  score,
  modifier: Math.floor((score - 10) / 2),
  savingThrow: false,
});

const hero = (className: string, level: number, extra: Partial<Character> = {}): Character =>
  ({
    id: 'hero-1',
    name: 'Bram',
    class: { name: className },
    level,
    abilityScores: {
      strength: ability(10),
      dexterity: ability(14),
      constitution: ability(10),
      intelligence: ability(10),
      wisdom: ability(10),
      charisma: ability(16),
    },
    skillProficiencies: ['Athletics'],
    savingThrowProficiencies: ['wisdom'],
    ...extra,
  }) as unknown as Character;

const levels = (...entries: Array<[string, number]>): Partial<Character> =>
  ({
    classLevels: entries.map(([className, level]) => ({ className, level })),
  }) as unknown as Partial<Character>;

describe('Jack of All Trades', () => {
  it.each<[string, Character, number]>([
    ['Bard 1', hero('Bard', 1), 2],
    ['Bard 2', hero('Bard', 2), 3],
    ['Bard 9', hero('Bard', 9), 4],
    ['Rogue 9', hero('Rogue', 9), 2],
    ['Rogue 8 / Bard 1', hero('Rogue', 9, levels(['Rogue', 8], ['Bard', 1])), 2],
    ['Rogue 7 / Bard 2', hero('Rogue', 9, levels(['Rogue', 7], ['Bard', 2])), 4],
  ])('%s: story roll, sheet, initiative and fight tray agree', (_name, character, modifier) => {
    const story = calculateRollWithBreakdown(character, 'skill', undefined, 'stealth');
    const stats = calculateAllCharacterStats(character);
    const record = character as unknown as Record<string, unknown>;
    expect(story.totalModifier).toBe(modifier);
    expect(story.breakdown.join(' ')).toBe(
      modifier > 2 ? `1d20 DEX +2 Jack of All Trades +${modifier - 2}` : '1d20 DEX +2',
    );
    expect(calculateSkillModifier(character, 'stealth')).toBe(modifier);
    expect(stats.skillModifiers.Stealth.modifier).toBe(modifier);
    expect(skillCheckModifierFor(combatCheckProfile(null, record), 'hide')).toBe(modifier);
    expect(calculateRollWithBreakdown(character, 'initiative').totalModifier).toBe(modifier);
    expect(stats.initiative).toBe(modifier);
    expect(buildCombatEntryPlayer(record)?.initiativeModifier).toBe(modifier);
    expect(calculateRollWithBreakdown(character, 'check', 'dexterity').totalModifier).toBe(
      modifier,
    );
  });

  it('adds nothing to a proficient skill, a save or an attack', () => {
    const bard = hero('Bard', 9);
    expect(calculateRollWithBreakdown(bard, 'skill', undefined, 'athletics').totalModifier).toBe(4);
    expect(calculateRollWithBreakdown(bard, 'save', 'dexterity').totalModifier).toBe(2);
    expect(calculateRollWithBreakdown(bard, 'attack', 'dexterity').breakdown.join(' ')).toBe(
      '1d20 DEX +2 Prof +4',
    );
  });

  it('reads the raw session character too', () => {
    const raw = {
      id: 'hero-1',
      name: 'Bram',
      class: 'Rogue',
      level: 9,
      class_levels: [
        { className: 'Rogue', level: 7 },
        { className: 'Bard', level: 2 },
      ],
      character_stats: [{ dexterity: 14 }],
    };
    expect(skillCheckModifierFor(combatCheckProfile(null, null, raw), 'hide')).toBe(4);
    expect(buildCombatEntryPlayer(raw)?.initiativeModifier).toBe(4);
  });
});

describe('Expertise in the fight tray', () => {
  it.each<[string, Record<string, unknown>]>([
    ['the loaded sheet', { ...hero('Rogue', 5), expertiseProficiencies: ['Athletics'] }],
    [
      'the raw session character',
      {
        id: 'hero-1',
        class: 'Rogue',
        level: 5,
        skill_proficiencies: 'stealth, athletics',
        expertise_proficiencies: 'athletics',
        character_stats: [{ strength: 10 }],
      },
    ],
  ])('doubles the bonus from %s', (_name, source) => {
    expect(skillCheckModifierFor(combatCheckProfile(null, source), 'grapple')).toBe(6);
  });
});

describe('Aura of Protection and Danger Sense in a story save', () => {
  it.each<[string, Character, number]>([
    ['Paladin 5', hero('Paladin', 5), 0],
    ['Paladin 6', hero('Paladin', 6), 3],
    ['Paladin 5 / Bard 5', hero('Paladin', 10, levels(['Paladin', 5], ['Bard', 5])), 0],
  ])('%s', (_name, character, bonus) => {
    const story = calculateRollWithBreakdown(character, 'save', 'dexterity');
    expect(story.totalModifier).toBe(2 + bonus);
    expect(story.breakdown.includes('Aura of Protection +3')).toBe(bonus > 0);
    expect(calculateSaveModifier(character, 'dexterity')).toBe(2 + bonus);
    expect(calculateAllCharacterStats(character).savingThrowModifiers.dexterity.modifier).toBe(
      2 + bonus,
    );
  });

  const dexSave = { type: 'save', formula: '1d20', purpose: 'Dexterity saving throw' } as const;

  it.each<[string, Character, boolean]>([
    ['Barbarian 1', hero('Barbarian', 1), false],
    ['Barbarian 2', hero('Barbarian', 2), true],
    [
      'Fighter 5 / Barbarian 1',
      hero('Fighter', 6, levels(['Fighter', 5], ['Barbarian', 1])),
      false,
    ],
    [
      'a blinded Barbarian 2',
      hero('Barbarian', 2, { conditions: [{ name: 'Blinded' }] } as unknown as Partial<Character>),
      false,
    ],
  ])('Danger Sense, %s: %s', (_name, character, applies) => {
    const roll = resolveDialogRollFormula(dexSave as never, character);
    expect(roll.advantageBy).toBe(applies ? 'Danger Sense' : undefined);
    expect(roll.breakdown.includes('Danger Sense: advantage')).toBe(applies);
    expect(
      resolveDialogRollFormula(
        { ...dexSave, purpose: 'Constitution saving throw' } as never,
        character,
      ).advantageBy,
    ).toBeUndefined();
  });
});

describe('the sheet and the DM read one passive score', () => {
  it.each<[string, Record<string, unknown>, number]>([
    ['neither feature', { class: 'Fighter', level: 5 }, 12],
    ['proficiency', { class: 'Fighter', level: 5, skill_proficiencies: 'perception' }, 15],
    [
      'Expertise',
      {
        class: 'Rogue',
        level: 5,
        skill_proficiencies: 'stealth, perception',
        expertise_proficiencies: 'Perception',
      },
      18,
    ],
    ['Bard 1', { class: 'Bard', level: 1 }, 12],
    ['Bard 2', { class: 'Bard', level: 2 }, 13],
    ['Bard 9', { class: 'Bard', level: 9 }, 14],
    [
      'Rogue 8 / Bard 1',
      {
        class: 'Rogue',
        level: 9,
        class_levels: [
          { className: 'Rogue', level: 8 },
          { className: 'Bard', level: 1 },
        ],
      },
      12,
    ],
  ])('%s', async (_name, columns, passive) => {
    const stats = {
      strength: 10,
      dexterity: 10,
      constitution: 10,
      intelligence: 14,
      wisdom: 14,
      charisma: 10,
    };
    const row = {
      id: 'hero-1',
      name: 'Bram',
      race: 'Human',
      skill_proficiencies: 'athletics',
      ...columns,
    };
    const sheet = calculateAllCharacterStats(
      transformCharacterData(row as never, stats as never, []),
    );
    expect(sheet.passivePerception).toBe(passive);
    const dm = getCharacterPassiveScores(
      convertCharacterDetailsToCharacter({ ...row, character_stats: [stats] } as never),
    );
    expect(dm).toEqual({
      perception: sheet.passivePerception,
      insight: sheet.passiveInsight,
      investigation: sheet.passiveInvestigation,
    });
  });
});

describe('save proficiency of a hero with no stored list (#2281)', () => {
  it.each<[string, Partial<Character>, 'dexterity' | 'wisdom', number]>([
    ['his class gives it', { savingThrowProficiencies: undefined }, 'dexterity', 5],
    ['his class does not', { savingThrowProficiencies: undefined }, 'wisdom', 0],
    ['an empty list is no list', { savingThrowProficiencies: [] }, 'dexterity', 5],
    ['a stored list is the whole list', { savingThrowProficiencies: ['wisdom'] }, 'dexterity', 2],
  ])('%s', (_name, extra, ability, modifier) => {
    const rogue = hero('Rogue', 5, extra);
    expect(calculateRollWithBreakdown(rogue, 'save', ability).totalModifier).toBe(modifier);
    expect(calculateAllCharacterStats(rogue).savingThrowModifiers[ability].modifier).toBe(modifier);
  });
});
