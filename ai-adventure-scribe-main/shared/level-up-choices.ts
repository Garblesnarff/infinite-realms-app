import {
  levelGivesClassPick,
  owedClassPicks,
  type ClassPick,
  type ClassPickHero,
  type OwedClassPick,
} from './class-picks';
import { owedInvocations, type InvocationHero } from './eldritch-invocations';
import { HUNTERS_PREY_LEVEL, owesHuntersPrey, type HuntersPreyId } from './hunters-prey';
import { racialSpellsOf } from './racial-spells';
import {
  findSrdClass,
  getSrdCantripsKnown,
  getSrdSpellQuotas,
  type SrdAbilityName,
} from './srd-class-data';

/**
 * Subclass choice level mapping
 * Most classes choose subclass at level 3, but some differ
 */
export const SUBCLASS_CHOICE_LEVELS: Record<string, number> = {
  Barbarian: 3,
  Bard: 3,
  Cleric: 1, // Chooses Divine Domain at 1st level
  Druid: 2, // Chooses Druid Circle at 2nd level
  Fighter: 3,
  Monk: 3,
  Paladin: 3,
  Ranger: 3,
  Rogue: 3,
  Sorcerer: 1, // Chooses Sorcerous Origin at 1st level
  Warlock: 1, // Chooses Otherworldly Patron at 1st level
  Wizard: 2, // Chooses Arcane Tradition at 2nd level
};

/** The one subclass the 2014 SRD has for each class: what a level-up offers (#2232). */
export const SRD_SUBCLASSES: Record<string, string> = {
  Barbarian: 'Path of the Berserker',
  Bard: 'College of Lore',
  Cleric: 'Life Domain',
  Druid: 'Circle of the Land',
  Fighter: 'Champion',
  Monk: 'Way of the Open Hand',
  Paladin: 'Oath of Devotion',
  Ranger: 'Hunter',
  Rogue: 'Thief',
  Sorcerer: 'Draconic Bloodline',
  Warlock: 'The Fiend',
  Wizard: 'School of Evocation',
};

const ASI_LEVELS = [4, 8, 12, 16, 19];
const EXTRA_ASI_LEVELS: Record<string, number[]> = { Fighter: [6, 14], Rogue: [10] };

/** The class levels that give an ability score improvement (2014 rules), in order. */
export function abilityScoreLevels(className: string | null | undefined): number[] {
  const name = findSrdClass(className)?.name;
  if (!name) return [];
  return [...ASI_LEVELS, ...(EXTRA_ASI_LEVELS[name] ?? [])].sort((a, b) => a - b);
}

/** One choice that a hero's levels give and that the player has not made (#2232). */
export type OwedLevelChoice =
  /** #2413. `held` is a subclass that gives nothing, which the hero can change one time. */
  | { kind: 'subclass'; level: number; held?: string }
  | { kind: 'ability-score'; level: number }
  /** #2261. `held` is a pick that the game does not have, which the hero can change one time. */
  | { kind: 'hunters-prey'; level: number; held?: HuntersPreyId }
  /** #2261. `waiting` more picks stay open until the game has more invocations. */
  | { kind: 'invocations'; level: number; count: number; waiting: number }
  | OwedClassPick
  /** `count` more to learn at the hero's level; `level` is the first level that gave one of them. */
  | { kind: 'cantrips' | 'spells'; level: number; count: number };

/**
 * #2232: what a hero of one class owes at its level, in the order the player is asked. The subclass is read from
 * the sheet, so a hero that levelled before the choices existed owes it too. An ability score
 * improvement leaves no trace on the sheet, so the caller passes the levels already done. Cantrips
 * and spells (for a wizard, spells in the book) are the class table less what the sheet holds.
 */
export function owedLevelChoices(hero: {
  className: string | null | undefined;
  level: number;
  hasSubclass: boolean;
  abilityScoreLevelsDone: readonly number[];
  subclassName?: string | null;
  /** #2413: the subclass the hero holds, when it gives nothing. */
  emptySubclass?: string;
  /** Class spells the hero has. Absent for a hero whose spells this cannot count. */
  spellsHeld?: { cantrips: number; spells: number };
  /** Absent for a caller that does not count the picks inside class features. */
  featurePicks?: FeaturePickHero;
}): OwedLevelChoice[] {
  const name = findSrdClass(hero.className)?.name;
  if (!name) return [];
  const owed: OwedLevelChoice[] = [];
  const subclassLevel = SUBCLASS_CHOICE_LEVELS[name];
  const held = hero.emptySubclass;
  if ((!hero.hasSubclass || held) && hero.level >= subclassLevel) {
    owed.push({ kind: 'subclass', level: subclassLevel, ...(held ? { held } : {}) });
  }
  for (const level of abilityScoreLevels(name)) {
    if (level <= hero.level && !hero.abilityScoreLevelsDone.includes(level)) {
      owed.push({ kind: 'ability-score', level });
    }
  }
  if (hero.spellsHeld) {
    const { cantrips, spells } = hero.spellsHeld;
    const cantripsAt = (level: number): number =>
      getSrdCantripsKnown(name, level, hero.subclassName);
    const spellsAt = (level: number): number => getSrdSpellQuotas(name, level, 0).known;
    owed.push(...owedSpells('cantrips', hero.level, cantrips, cantripsAt));
    owed.push(...owedSpells('spells', hero.level, spells, spellsAt));
  }
  // Last, so that a pick the player is not sure of does not stand before the usual ones.
  if (hero.featurePicks) owed.push(...owedFeaturePicks(hero.featurePicks));
  return owed;
}

/** What the picks inside a class feature are counted from. Each reads the levels of its own class. */
export interface FeaturePickHero {
  /** The hero's level as a Hunter and the pick it made. Absent for a hero with no Ranger level. */
  hunter?: { hunterLevel: number; held: HuntersPreyId | null };
  /** What the invocations need. Absent for a hero with no Warlock level. */
  warlock?: InvocationHero;
  classPicks: ClassPickHero;
}

/** #2261: the picks inside a class feature. The only choices that a hero with two classes owes here. */
export function owedFeaturePicks(hero: FeaturePickHero): OwedLevelChoice[] {
  const owed: OwedLevelChoice[] = [];
  if (hero.hunter && owesHuntersPrey(hero.hunter.hunterLevel, hero.hunter.held)) {
    const { held } = hero.hunter;
    owed.push({ kind: 'hunters-prey', level: HUNTERS_PREY_LEVEL, ...(held ? { held } : {}) });
  }
  const invocations = hero.warlock && owedInvocations(hero.warlock);
  if (invocations) owed.push({ kind: 'invocations', ...invocations });
  return [...owed, ...owedClassPicks(hero.classPicks)];
}

/** The levels where the class table of a bard counts two Magical Secrets as spells known. */
const MAGICAL_SECRETS_LEVELS = [10, 14, 18];

/** Whether the rules let some of these owed spells come from the list of another class. */
export function owesOtherListSpells(
  className: string,
  heroLevel: number,
  owed: readonly OwedLevelChoice[],
): boolean {
  return (
    className === 'Bard' &&
    owed.some(
      (entry) =>
        entry.kind === 'spells' &&
        MAGICAL_SECRETS_LEVELS.some((level) => entry.level <= level && level <= heroLevel),
    )
  );
}

function owedSpells(
  kind: 'cantrips' | 'spells',
  heroLevel: number,
  held: number,
  quotaAt: (level: number) => number,
): OwedLevelChoice[] {
  // #2327: a gap at level 1 counts too. The wizard once saved heroes without their first spells.
  const count = quotaAt(heroLevel) - held;
  if (count <= 0) return [];
  let level = 1;
  while (quotaAt(level) <= held) level += 1;
  return [{ kind, level, count }];
}

/**
 * How many of a hero's spells fill the class table. Racial spells do not. The one cantrip that a
 * High Elf picks from the wizard list does not either; creation does not finish without it.
 */
export function classSpellsHeld(
  hero: { class?: string | null; race?: string | null; subrace?: string | null },
  held: readonly { slug: string; level: number }[],
): { cantrips: number; spells: number } {
  const racial = racialSpellsOf(hero.race, hero.subrace);
  // The spells that a race gives at 3 and 5 count: nothing in the app gives them, so a hero that
  // holds one took it as a class spell.
  const racialSlugs = new Set([...(racial?.cantrips ?? []), ...(racial?.spells ?? [])]);
  const own = held.filter((spell) => !racialSlugs.has(spell.slug));
  const cantrips = own.filter((spell) => spell.level === 0).length;
  return {
    // #2327: an older High Elf can lack the pick of his race. The class owes him nothing for that,
    // so the first cantrips count for the class.
    cantrips: Math.max(
      Math.min(cantrips, getSrdCantripsKnown(hero.class, 1)),
      cantrips - (racial?.bonusCantrips ?? 0),
      0,
    ),
    spells: own.length - cantrips,
  };
}

export type AbilityScoreIncreases = Partial<Record<SrdAbilityName, number>>;

export interface SpellOffer {
  id: string;
  name: string;
  level: number;
}

/** What GET /v1/characters/:id/level-choices answers. */
export interface LevelChoices {
  owed: OwedLevelChoice[];
  /** True while the hero is in a fight: the server takes no choice until it ends. */
  inCombat?: true;
  /** True when the hero's campaign gives levels at milestones: the server refuses Level Up. */
  milestone?: true;
  /** Present when an ability score improvement is owed. */
  abilityScores?: {
    className: string;
    scores: Record<SrdAbilityName, number>;
    /** Hit points that +1 and +2 Constitution give at the hero's level. */
    constitutionHitPoints: [number, number];
  };
  /** Present when a subclass is owed: the one on offer and what it gives at the hero's level. */
  subclass?: {
    name: string;
    features: { name: string; level: number; description: string }[];
  };
  /** Present when cantrips or spells are owed: what the hero may learn, lowest level first. */
  cantrips?: SpellOffer[];
  spells?: SpellOffer[];
  /** True when the rules let some of the owed spells come from other class lists. */
  otherLists?: true;
}

/** What POST /v1/characters/:id/level-choices takes. */
export type LevelChoice =
  | { kind: 'subclass'; level: number; subclassName: string }
  | { kind: 'ability-score'; level: number; increases: AbilityScoreIncreases }
  | { kind: 'hunters-prey'; level: number; option: HuntersPreyId }
  | { kind: 'invocations'; level: number; options: string[] }
  | ClassPick
  /** Some or all of the owed ones. The rest stay owed. */
  | { kind: 'cantrips' | 'spells'; level: number; spellIds: string[] };

/** What POST /v1/characters/:id/level-choices answers. */
export interface LevelChoiceResult {
  /** The new value of each score that went up. */
  raised: AbilityScoreIncreases;
  hitPointsGained: number;
  owed: OwedLevelChoice[];
}

/** The 2014 limit an ability score improvement cannot pass. */
export const ABILITY_SCORE_CAP = 20;

/** Why an ability score improvement is not allowed, or null: +2 to one score or +1 to two, cap 20. */
export function abilityScoreIncreaseError(
  scores: Record<SrdAbilityName, number>,
  increases: AbilityScoreIncreases,
): string | null {
  const entries = Object.entries(increases) as [SrdAbilityName, number][];
  const amounts = entries.map(([, amount]) => amount);
  const allowed =
    (amounts.length === 1 && amounts[0] === 2) ||
    (amounts.length === 2 && amounts.every((amount) => amount === 1));
  if (!allowed) return 'Raise one ability score by 2, or two ability scores by 1 each';
  const over = entries.find(([ability, amount]) => scores[ability] + amount > ABILITY_SCORE_CAP);
  if (over) return `This would raise ${over[0]} above ${ABILITY_SCORE_CAP}`;
  return null;
}

/** 2014 Eldritch Knight and Arcane Trickster: the levels where spells known rise. */
const THIRD_CASTER_SPELL_LEVELS = [3, 4, 7, 8, 10, 11, 13, 14, 16, 19, 20];

/**
 * #2213: true when reaching `newLevel` in one class gives the player an ability score, feat,
 * subclass, new spell, fighting style or Expertise to choose. The Level Up button does not make those choices (#2232).
 */
export function levelUpOwesChoice(
  className: string,
  newLevel: number,
  subclassName?: string | null,
): boolean {
  if (abilityScoreLevels(className).includes(newLevel)) return true;
  if (levelGivesClassPick(className, newLevel)) return true;
  if (!subclassName && SUBCLASS_CHOICE_LEVELS[className] === newLevel) return true;
  if (subclassName === 'Eldritch Knight' || subclassName === 'Arcane Trickster') {
    return THIRD_CASTER_SPELL_LEVELS.includes(newLevel);
  }
  // Cleric and druid prepare from the whole list; their one other choice is a cantrip at 10.
  if ((className === 'Cleric' || className === 'Druid') && newLevel === 10) return true;
  return (
    getSrdSpellQuotas(className, newLevel, 0).known >
    getSrdSpellQuotas(className, newLevel - 1, 0).known
  );
}
