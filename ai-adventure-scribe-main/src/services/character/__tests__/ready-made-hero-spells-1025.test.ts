/**
 * #1025: the spells of the 31 shipped ready-made heroes, and of every caster class at levels 1 to 5.
 *
 * The fixture holds each shipped template (names, class, numbers and SRD gear only) and, for the 12
 * whose spells the seeder picks, the body that it sends. The server suite
 * `ready-hero-spells-1025.real-db.test.ts` posts those bodies through the real create route.
 */
import { describe, expect, it } from 'vitest';

import { racialTraitsOf } from '../../../../shared/racial-traits';
import fixture from '../../../../shared/test-fixtures/ready-made-heroes-1025.json';
import { buildStarterCharacterSeed, buildStarterSpellSeed } from '../starter-character-seeding';
import { STARTER_SPELL_ORDER } from '../starter-spell-order';

import type { StarterCharacterTemplateLike, StarterSpellSeed } from '../starter-character-seeding';

import srdSpells from '@/data/srd/spells.json';
import { mapTemplateRow } from '@/hooks/use-starter-character-templates';

type Hero = { template: Record<string, unknown>; payload?: Record<string, unknown> };
const HEROES = fixture as unknown as Hero[];

/** What the fight engine casts for damage or healing, written out so that no app list is the judge. */
const ATTACK_CANTRIPS = [
  'acid-splash',
  'chill-touch',
  'eldritch-blast',
  'fire-bolt',
  'poison-spray',
  'produce-flame',
  'ray-of-frost',
  'sacred-flame',
  'shocking-grasp',
  'vicious-mockery',
];
const HEALS = ['cure-wounds', 'healing-word'];
/** Per spell level: the damage spells that a fight resolves. */
const DAMAGE: Record<number, string[]> = {
  1: ['burning-hands', 'guiding-bolt', 'inflict-wounds', 'magic-missile', 'thunderwave'],
  2: ['acid-arrow', 'scorching-ray', 'shatter'],
  3: ['fireball', 'lightning-bolt', 'vampiric-touch'],
};

/** SRD 5.1 class tables, levels 1 to 5: cantrips, spells known, highest spell level. */
const FULL = [1, 1, 2, 2, 3];
const HALF = [0, 1, 1, 1, 2];
const NONE = [0, 0, 0, 0, 0];
const RULES: Record<string, { cantrips: number[]; known: number[]; top: number[] }> = {
  Bard: { cantrips: [2, 2, 2, 3, 3], known: [4, 5, 6, 7, 8], top: FULL },
  Cleric: { cantrips: [3, 3, 3, 4, 4], known: NONE, top: FULL },
  Druid: { cantrips: [2, 2, 2, 3, 3], known: NONE, top: FULL },
  Paladin: { cantrips: NONE, known: NONE, top: HALF },
  Ranger: { cantrips: NONE, known: [0, 2, 3, 3, 4], top: HALF },
  Sorcerer: { cantrips: [4, 4, 4, 5, 5], known: [2, 3, 4, 5, 6], top: FULL },
  Warlock: { cantrips: [2, 2, 2, 3, 3], known: [2, 3, 4, 5, 6], top: FULL },
  Wizard: { cantrips: [3, 3, 3, 4, 4], known: [6, 8, 10, 12, 14], top: FULL },
};
const PREPARED_BONUS_LEVEL: Record<string, (level: number) => number> = {
  Cleric: (level) => level,
  Druid: (level) => level,
  Wizard: (level) => level,
  Paladin: (level) => Math.floor(level / 2),
};

const srd = (id: string) => {
  const spell = srdSpells.find((entry) => entry.id === id);
  if (!spell) throw new Error(`${id} is not in the SRD list`);
  return spell;
};
const onList = (className: string, id: string): boolean =>
  srd(id).classes.includes(className.toLowerCase());

/** The rules that hold for every hero whose spells the seeder picks. */
function expectGoodPicks(className: string, seed: StarterSpellSeed): void {
  const leveled = [...new Set([...seed.knownSpells, ...seed.preparedSpells])];
  for (const id of leveled) expect(onList(className, id), id).toBe(true);
  if (seed.cantrips.length > 0) {
    expect(seed.cantrips.some((id) => ATTACK_CANTRIPS.includes(id))).toBe(true);
  }
  if (HEALS.some((id) => onList(className, id))) {
    expect(leveled.some((id) => HEALS.includes(id))).toBe(true);
  }
  // Where the class has a damage spell of a level that a fight resolves, the hero has one.
  const usable = seed.preparedSpells.length > 0 ? seed.preparedSpells : seed.knownSpells;
  for (const level of new Set(leveled.map((id) => srd(id).level))) {
    const damage = DAMAGE[level].filter((id) => onList(className, id));
    if (damage.length > 0)
      expect(
        usable.some((id) => damage.includes(id)),
        `${level}`,
      ).toBe(true);
  }
}

const ids = (value: unknown): string[] => String(value).split(', ').filter(Boolean);

/** Cantrips; then the known or, for a class that prepares, the prepared spells. */
const PICKED: Record<string, [string, string]> = {
  'The Thespian': [
    'vicious-mockery, minor-illusion',
    'healing-word, thunderwave, charm-person, detect-magic',
  ],
  'The Storyteller': [
    'vicious-mockery, minor-illusion',
    'healing-word, thunderwave, charm-person, detect-magic',
  ],
  'The Lovesick': [
    'fire-bolt, shocking-grasp, light, minor-illusion',
    'burning-hands, magic-missile',
  ],
  // A Forest Gnome has Minor Illusion from the race.
  'The Hedgewitch': [
    'produce-flame, guidance, minor-illusion',
    'healing-word, thunderwave, cure-wounds, speak-with-animals',
  ],
  'The Faithful': [
    'sacred-flame, guidance, light',
    'guiding-bolt, cure-wounds, healing-word, bless, detect-magic',
  ],
  Rainmoss: [
    'produce-flame, guidance, poison-spray',
    'healing-word, thunderwave, cure-wounds, speak-with-animals, detect-magic, pass-without-trace',
  ],
  'Tavo Brejo': ['', 'cure-wounds, goodberry, speak-with-animals'],
  'Clarice Faro': [
    'fire-bolt, shocking-grasp, light, minor-illusion',
    'burning-hands, magic-missile, thunderwave, scorching-ray',
  ],
  'Iolanda of the Coil': ['', 'cure-wounds, bless, detect-magic'],
  // A High Elf has one wizard cantrip more.
  'Hedvika Tichá': [
    'fire-bolt, shocking-grasp, light, mage-hand',
    'magic-missile, mage-armor, burning-hands, thunderwave, charm-person, scorching-ray',
  ],
  // Bless and Cure Wounds come with the Life Domain, so they take no place here.
  'Vojtěch Zvonař': [
    'sacred-flame, guidance, light',
    'guiding-bolt, healing-word, detect-magic, inflict-wounds, command, augury',
  ],
  // A Tiefling has Thaumaturgy from the race.
  'Rozálie Černá': [
    'vicious-mockery, minor-illusion, thaumaturgy',
    'healing-word, thunderwave, charm-person, detect-magic, disguise-self, shatter',
  ],
};

describe('the 31 shipped ready-made heroes (#1025)', () => {
  it('covers the six shipped adventures', () => {
    expect(HEROES).toHaveLength(31);
    expect(new Set(HEROES.map(({ template }) => template.starter_campaign_id)).size).toBe(6);
    const picked = HEROES.filter(({ payload }) => payload).map(({ template }) => template.name);
    expect(picked.sort()).toEqual(Object.keys(PICKED).sort());
  });

  it.each(HEROES.map((hero) => ({ ...hero, name: String(hero.template.name) })))(
    '$name',
    ({ name, template, payload }) => {
      const { campaign_id: _, ...seed } = buildStarterCharacterSeed(mapTemplateRow(template), 'x');
      const spells = {
        cantrips: ids(seed.cantrips),
        knownSpells: ids(seed.known_spells),
        preparedSpells: ids(seed.prepared_spells),
      };
      if (!payload) {
        // An authored list wins, and a hero with no spells gets none.
        expect(spells).toEqual(
          template.spells ?? { cantrips: [], knownSpells: [], preparedSpells: [] },
        );
        return;
      }
      expect(seed).toEqual(payload);
      expect([seed.cantrips, seed.prepared_spells || seed.known_spells]).toEqual(PICKED[name]);
      expectGoodPicks(String(template.class), spells);
    },
  );

  it('"two shortswords" gives The Woodsman two', () => {
    const { template } = HEROES.find((hero) => hero.template.name === 'The Woodsman')!;
    const seed = buildStarterCharacterSeed(mapTemplateRow(template), 'x');
    expect(seed.equipment).toContainEqual(
      expect.objectContaining({ item_name: 'Shortsword', item_type: 'weapon', quantity: 2 }),
    );
  });
});

describe('the kit of a hero who is not shipped yet (#1025)', () => {
  const seedOf = (equipment: string[]) =>
    buildStarterCharacterSeed(
      {
        ...HEROES[0].template,
        name: 'Probe',
        race: 'Dragonborn',
        subrace: null,
        class: 'Fighter',
        equipment,
      } as unknown as StarterCharacterTemplateLike,
      'x',
    ) as unknown as Record<'equipment' | 'inventory_items', Array<Record<string, unknown>>> & {
      subrace: string | null;
    };

  it.each([
    ['blue dragonfly brooch', null],
    ['Green Dragonflies in a jar', null],
    ['blue dragon scale', 'Blue Dragonborn'],
    ["bronze dragon's tooth", 'Bronze Dragonborn'],
    ['silver dragonscale cloak pin', 'Silver Dragonborn'],
  ])('%s: ancestor %s', (item, subrace) => {
    expect(seedOf([item]).subrace).toBe(subrace);
  });

  it('counts "two" the same in both lists', () => {
    // The catalog's name has no number, so the row has it.
    expect(seedOf(['two shortswords']).equipment).toEqual([
      expect.objectContaining({ item_name: 'Shortsword', quantity: 2 }),
    ]);
    // These words already say two, so each list has them once.
    const own = seedOf(['two torches']);
    expect(own.equipment).toEqual([
      expect.objectContaining({ item_name: 'two torches', quantity: 1 }),
    ]);
    expect(own.inventory_items).toEqual([
      expect.objectContaining({ name: 'two torches', quantity: 1 }),
    ]);
  });
});

describe('every caster class at levels 1 to 5 (#1025)', () => {
  const cases = Object.keys(RULES).flatMap((className) =>
    [1, 2, 3, 4, 5].map((level) => [className, level] as const),
  );

  it.each(cases)('%s %i has a legal and useful list', (className, level) => {
    const rules = RULES[className];
    const at = level - 1;
    const seed = buildStarterSpellSeed({
      name: 'Probe',
      race: 'Human',
      class: className,
      level,
      // +3 in every casting ability.
      ability_scores: { strength: 10, dexterity: 10, constitution: 10, intelligence: 16, wisdom: 16, charisma: 16 }, // prettier-ignore
    });
    const prepared = rules.top[at] > 0 ? (PREPARED_BONUS_LEVEL[className]?.(level) ?? -3) + 3 : 0;
    expect([seed.cantrips.length, seed.knownSpells.length, seed.preparedSpells.length]).toEqual([
      rules.cantrips[at],
      rules.known[at],
      prepared,
    ]);
    const leveled = [...seed.knownSpells, ...seed.preparedSpells];
    if (rules.top[at] === 0) return;
    // The highest slots have a spell of their own, and nothing is above them.
    expect(Math.max(...leveled.map((id) => srd(id).level))).toBe(rules.top[at]);
    expectGoodPicks(className, seed);
  });

  it('names no spell that is meant for a fight and has no rule there', () => {
    const named = Object.values(STARTER_SPELL_ORDER).flatMap((levels) =>
      Object.values(levels).flat(),
    );
    for (const id of ['shield', 'sleep', 'misty-step']) expect(named).not.toContain(id);
  });

  it('names only SRD spells of the class and the level', () => {
    for (const [classId, levels] of Object.entries(STARTER_SPELL_ORDER)) {
      for (const [level, order] of Object.entries(levels)) {
        expect(new Set(order).size).toBe(order.length);
        for (const id of order) {
          expect(onList(classId, id), `${classId} ${id}`).toBe(true);
          expect(srd(id).level, id).toBe(Number(level));
        }
      }
    }
  });
});

const EVEN_SCORES = {
  strength: 10,
  dexterity: 10,
  constitution: 10,
  intelligence: 10,
  wisdom: 10,
  charisma: 10,
};

describe('templates that a picker can trip over (#1025)', () => {
  const picks = (template: Partial<StarterCharacterTemplateLike>) =>
    buildStarterSpellSeed({
      name: 'Probe',
      race: 'Human',
      class: 'Cleric',
      ability_scores: EVEN_SCORES,
      ...template,
    });

  it('a Cleric with no Wisdom bonus prepares one spell, the first of the order', () => {
    expect(picks({ level: 1 }).preparedSpells).toEqual(['guiding-bolt']);
  });

  it('a class the rules do not have, and an empty one, get nothing', () => {
    for (const name of ['Gunslinger', '']) {
      expect(picks({ class: name })).toEqual({ cantrips: [], knownSpells: [], preparedSpells: [] });
    }
  });

  it('reads the class and the race in any case, and a longer subrace name', () => {
    const drow = picks({ class: 'wizard', race: 'Elf', subrace: 'Drow (Dark Elf)' });
    expect(drow.cantrips).toEqual(['fire-bolt', 'shocking-grasp', 'light', 'dancing-lights']);
  });

  it('a racial cantrip that is also on the class list comes one time', () => {
    const gnome = picks({ class: 'Bard', race: 'Gnome', subrace: 'Forest Gnome' });
    expect(gnome.cantrips).toEqual(['vicious-mockery', 'light', 'minor-illusion']);
  });

  it('an authored list that is too short is filled from the order, without a double', () => {
    const seed = picks({ class: 'Sorcerer', level: 3, spells: { knownSpells: ['shield', 'magic-missile'] } }); // prettier-ignore
    expect(seed.knownSpells).toEqual(['shield', 'magic-missile', 'burning-hands', 'thunderwave']);
  });

  it('an authored cantrip list stays as it is, with nothing from the race', () => {
    const seed = picks({
      race: 'Tiefling',
      spells: { cantrips: ['guidance', 'light', 'mending'] },
    });
    expect(seed.cantrips).toEqual(['guidance', 'light', 'mending']);
  });
});

describe('the ancestor of a ready-made Dragonborn (#2327)', () => {
  const subraceOf = (template: Partial<StarterCharacterTemplateLike>) =>
    buildStarterCharacterSeed(
      {
        name: 'Probe',
        race: 'Dragonborn',
        class: 'Sorcerer',
        ability_scores: EVEN_SCORES,
        ...template,
      },
      'x',
    ).subrace;

  it('comes from the dragon that the kit names', () => {
    expect(subraceOf({ equipment: ['dagger', 'Bronze dragon tooth'] })).toBe('Bronze Dragonborn');
    const { resistances } = racialTraitsOf('Dragonborn', 'Bronze Dragonborn');
    expect(resistances.map(({ damageType }) => damageType)).toEqual(['lightning']);
  });

  it.each([
    ['no kit', {}],
    [
      'a dragon of no color',
      { equipment: ['a small dragon figure', "dragon's gold", 'red cloak'] },
    ],
    ['another race', { race: 'Tiefling', equipment: ['red dragon tooth'] }],
  ])('stays empty for %s', (_label, template) => {
    expect(subraceOf(template)).toBeNull();
  });

  it('is the one of the template when it has one', () => {
    const template = { subrace: 'Silver Dragonborn', equipment: ['red dragon tooth'] };
    expect(subraceOf(template)).toBe('Silver Dragonborn');
  });
});
