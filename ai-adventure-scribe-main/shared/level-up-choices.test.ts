import { describe, expect, it } from 'vitest';

import {
  abilityScoreIncreaseError,
  abilityScoreLevels,
  levelUpOwesChoice,
  owedLevelChoices,
  owesOtherListSpells,
} from './level-up-choices';
import { SRD_CLASS_TABLE } from './srd-class-data';

describe('levelUpOwesChoice (#2213)', () => {
  it.each([
    ['Fighter', 2, null, false],
    ['Fighter', 3, null, true],
    ['Fighter', 3, 'Champion', false],
    ['Fighter', 4, 'Champion', true],
    ['Fighter', 6, 'Champion', true],
    ['Fighter', 7, 'Eldritch Knight', true],
    ['Rogue', 10, 'Thief', true],
    ['Barbarian', 5, 'Berserker', false],
    ['Wizard', 3, 'Evocation', true],
    ['Sorcerer', 5, 'Wild Magic', true],
    ['Cleric', 5, 'Life Domain', false],
    ['Cleric', 10, 'Life Domain', true],
    ['Paladin', 2, null, true],
    ['Rogue', 6, 'Thief', true],
    ['Rogue', 7, 'Thief', false],
    ['', 5, null, false],
  ])('%s reaching level %i (%s) → %s', (className, level, subclass, owes) => {
    expect(levelUpOwesChoice(className, level, subclass)).toBe(owes);
  });
});

describe('owedLevelChoices (#2232)', () => {
  it('knows the ability score levels of all 12 classes', () => {
    const levels = Object.fromEntries(
      SRD_CLASS_TABLE.map(({ name }) => [name, abilityScoreLevels(name).join(' ')]),
    );
    const usual = '4 8 12 16 19';
    expect(levels).toEqual({
      Barbarian: usual,
      Bard: usual,
      Cleric: usual,
      Druid: usual,
      Fighter: '4 6 8 12 14 16 19',
      Monk: usual,
      Paladin: usual,
      Ranger: usual,
      Rogue: '4 8 10 12 16 19',
      Sorcerer: usual,
      Warlock: usual,
      Wizard: usual,
    });
  });

  const hero = { className: 'Fighter', level: 6, hasSubclass: false, abilityScoreLevelsDone: [4] };

  it('gives a hero that levelled earlier every choice it has not made, lowest level first', () => {
    expect(owedLevelChoices({ ...hero, abilityScoreLevelsDone: [] })).toEqual([
      { kind: 'subclass', level: 3 },
      { kind: 'ability-score', level: 4 },
      { kind: 'ability-score', level: 6 },
    ]);
  });

  it.each([
    ['one level done, subclass chosen', { hasSubclass: true }, ['ability-score 6']],
    ['below the subclass level', { level: 2 }, []],
    ['lower-case class name', { className: 'fighter', level: 3 }, ['subclass 3']],
    ['no class', { className: null }, []],
    ['a class that is not in the SRD', { className: 'Artificer', level: 20 }, []],
  ])('%s', (_name, change, owed) => {
    expect(
      owedLevelChoices({ ...hero, ...change }).map((entry) => `${entry.kind} ${entry.level}`),
    ).toEqual(owed);
  });
});

describe('abilityScoreIncreaseError (#2232)', () => {
  const scores = {
    strength: 19,
    dexterity: 20,
    constitution: 15,
    intelligence: 10,
    wisdom: 10,
    charisma: 8,
  };
  it.each([
    [{ constitution: 2 }, true],
    [{ constitution: 1, strength: 1 }, true],
    [{ strength: 2 }, false],
    [{ dexterity: 1, wisdom: 1 }, false],
    [{ constitution: 1 }, false],
    [{ constitution: 3 }, false],
    [{ constitution: 3, charisma: -1 }, false],
    [{ constitution: 2, wisdom: 0 }, false],
    [{ constitution: 1, wisdom: 1, charisma: 1 }, false],
    [{}, false],
  ])('%j → allowed: %s', (increases, allowed) => {
    expect(abilityScoreIncreaseError(scores, increases) === null).toBe(allowed);
  });
});

describe('owesOtherListSpells (#2232)', () => {
  const owed = (level: number) => [{ kind: 'spells' as const, level, count: 2 }];

  it('only a bard whose owed spells include level 10, 14 or 18', () => {
    expect(owesOtherListSpells('Bard', 10, owed(10))).toBe(true);
    expect(owesOtherListSpells('Bard', 12, owed(2))).toBe(true);
    expect(owesOtherListSpells('Bard', 9, owed(2))).toBe(false);
    expect(owesOtherListSpells('Bard', 13, owed(11))).toBe(false);
    expect(owesOtherListSpells('Sorcerer', 10, owed(10))).toBe(false);
    expect(owesOtherListSpells('Bard', 10, [{ kind: 'ability-score', level: 8 }])).toBe(false);
    expect(owesOtherListSpells('Bard', 10, [])).toBe(false);
  });
});
