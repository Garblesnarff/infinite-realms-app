/**
 * What a live spell effect or a condition changes in a roll, and whom a spell of
 * `shared/fight-effects.ts` can touch (#2271, SRD 5.1). No database.
 */
import { isOfType } from './healing-spell.js';
import { findSrdMonster } from './srd-monster-resolution.js';
import {
  COMMAND_WORDS,
  fightEffectSpell,
  fightEffectTargets,
  type FightEffectSpell,
  type SpellMark,
} from '../../../../shared/fight-effects.js';
import { racialTraitsOf } from '../../../../shared/racial-traits.js';
import { saveBonusOf, type SaveProfile } from '../../../../shared/save-bonus.js';

import type { LiveSpellEffect } from './spell-effect-store.js';

/** SRD 5.1: with one of these a creature takes no action and no reaction. */
export const INCAPACITATING = [
  'incapacitated',
  'paralyzed',
  'petrified',
  'stunned',
  'unconscious',
] as const;

/** Speed 0. A grapple is not here: the grapple rule of #2420 owns it. */
const NO_SPEED = ['paralyzed', 'petrified', 'restrained', 'stunned', 'unconscious'] as const;

const hasOne = (conditions: readonly string[], names: readonly string[]): string | undefined =>
  names.find((name) => conditions.some((condition) => condition.toLowerCase() === name));

export const incapacitatedBy = (conditions: readonly string[]): string | undefined =>
  hasOne(conditions, INCAPACITATING);

export const hasNoSpeed = (conditions: readonly string[]): boolean =>
  !!hasOne(conditions, NO_SPEED);

/** What the creature's conditions do to one saving throw. */
export function saveUnderConditions(
  conditions: readonly string[],
  ability: string,
): { autoFail?: string; disadvantage?: string } {
  const key = ability.trim().toLowerCase().slice(0, 3);
  const helpless =
    key === 'str' || key === 'dex'
      ? hasOne(conditions, ['paralyzed', 'petrified', 'stunned', 'unconscious'])
      : undefined;
  if (helpless) return { autoFail: helpless };
  const restrained = key === 'dex' ? hasOne(conditions, ['restrained']) : undefined;
  return restrained ? { disadvantage: restrained } : {};
}

/** "fails: paralyzed", "disadvantage: restrained, -2 Bane", or nothing. */
export const saveConditionWords = (
  under: ReturnType<typeof saveUnderConditions>,
  baneDie: number,
): string =>
  [
    under.autoFail ? `fails: ${under.autoFail}` : null,
    under.disadvantage ? `disadvantage: ${under.disadvantage}` : null,
    baneDie ? `-${baneDie} Bane` : null,
  ]
    .filter(Boolean)
    .join(', ');

const liveOn = (
  effects: readonly LiveSpellEffect[],
  participantId: string,
): Array<{ live: LiveSpellEffect; effect: FightEffectSpell }> =>
  effects.flatMap((live) => {
    const effect = fightEffectSpell(live.spellId);
    return effect && live.targets.some(({ id }) => id === participantId) ? [{ live, effect }] : [];
  });

/** The same spell from two casters does not add up, so the best one counts. */
export const armorBonusOf = (effects: readonly LiveSpellEffect[], participantId: string): number =>
  Math.max(0, ...liveOn(effects, participantId).map(({ effect }) => effect.armorBonus ?? 0));

export const isUnderMinusDie = (
  effects: readonly LiveSpellEffect[],
  participantId: string,
): boolean => liveOn(effects, participantId).some(({ effect }) => effect.minusDie);

export const isOutlined = (effects: readonly LiveSpellEffect[], participantId: string): boolean =>
  liveOn(effects, participantId).some(({ effect }) => effect.outlines);

/** The marks of one creature for the board and the turn order. */
export function spellMarksOf(
  effects: readonly LiveSpellEffect[],
  participantId: string,
): SpellMark[] {
  const marks = liveOn(effects, participantId).map(({ live, effect }) => {
    const word = COMMAND_WORDS.find(({ id }) => id === live.option)?.name;
    return {
      spellId: effect.id,
      // The word is what matters, and a card in the turn order has room for some twelve letters.
      label: word ? `Must ${word.toLowerCase()}` : effect.mark,
      text: effect.starts,
    };
  });
  return marks.filter(
    (mark, index) => marks.findIndex((other) => other.label === mark.label) === index,
  );
}

/** The parts of a participant that decide whether a spell touches it. */
export interface EffectCreature {
  id: string;
  name?: string | null;
  characterId?: string | null;
  npcId?: string | null;
  creatureType?: string | null;
  monsterRef?: string | null;
  monsterAttack?: unknown;
}

type StatBlock = {
  abilities?: Record<string, number>;
  conditionImmunities?: string[];
  languages?: string;
  savingThrows?: Record<string, number>;
  specialAbilities?: Array<{ name?: string }>;
};

const statBlockOf = (creature: EffectCreature): StatBlock | null =>
  creature.monsterRef ? (findSrdMonster(creature.monsterRef) as StatBlock | null) : null;

const hasTrait = (creature: EffectCreature, trait: string): boolean =>
  (statBlockOf(creature)?.specialAbilities ?? []).some(({ name }) => name?.startsWith(trait));

/** Magic Resistance: advantage on a save against a spell. */
export const resistsMagic = (creature: EffectCreature): boolean =>
  hasTrait(creature, 'Magic Resistance');

/**
 * A creature's own bonus on a save. A catalog creature has its printed number or its ability score; a
 * bible creature has the scores that were stored when it took its seat.
 */
export function creatureSaveBonus(
  creature: EffectCreature,
  ability: string,
  profile: SaveProfile,
): number {
  const printed = Object.entries(statBlockOf(creature)?.savingThrows ?? {}).find(
    ([name]) => name.slice(0, 3).toLowerCase() === ability.slice(0, 3).toLowerCase(),
  );
  if (printed) return printed[1];
  if (creature.npcId || Object.keys(profile.scores).length) return saveBonusOf(profile, ability);
  const stored = (creature.monsterAttack as { abilityScores?: Record<string, number> } | null)
    ?.abilityScores;
  const scores = Object.fromEntries(
    Object.entries(statBlockOf(creature)?.abilities ?? stored ?? {}).map(([name, score]) => [
      name.slice(0, 3).toLowerCase(),
      score,
    ]),
  );
  return saveBonusOf({ ...profile, scores }, ability);
}

/** Creatures of these kinds speak nothing, unless their stat block says that they do. */
const SPEECHLESS = ['beast', 'ooze', 'plant'];

/** Whether a creature understands one of the caster's languages. Nobody knows: it does. */
export function understandsCaster(
  creature: EffectCreature,
  casterLanguages: readonly string[],
): boolean {
  if (creature.characterId) return true;
  const block = statBlockOf(creature);
  if (!block) return !isOfType(creature.creatureType, SPEECHLESS);
  const spoken = (block.languages ?? '').toLowerCase();
  if (/\b(?:any|all|its creator|knew in life|spoke in life)\b/.test(spoken)) return true;
  const own = casterLanguages.length ? casterLanguages : ['Common'];
  return own.some((language) => {
    const name = language.trim().toLowerCase();
    return name.length > 0 && new RegExp(`\\b${name.replace(/[^a-z' -]/g, '')}\\b`).test(spoken);
  });
}

/** Why a spell does nothing to this creature, or null. `known` are immunities from its own row. */
export function unaffectedBecause(
  effect: FightEffectSpell,
  creature: EffectCreature,
  known: {
    conditionImmunities?: readonly string[] | null;
    race?: string | null;
    subrace?: string | null;
  },
  casterLanguages: readonly string[],
): string | null {
  if (
    effect.onlyTypes &&
    creature.creatureType &&
    !isOfType(creature.creatureType, effect.onlyTypes)
  ) {
    return `it works only on a ${effect.onlyTypes[0]}`;
  }
  if (isOfType(creature.creatureType, effect.notTypes)) {
    return `it does nothing to ${effect.notTypes!.join(' or ')}`;
  }
  const immune = [
    ...(statBlockOf(creature)?.conditionImmunities ?? []),
    ...(known.conditionImmunities ?? []),
  ].map((name) => name.trim().toLowerCase());
  const met = (effect.immunities ?? []).find((name) => immune.includes(name));
  if (met) return `the creature is immune to being ${met}`;
  if (
    effect.hitPointDice &&
    (racialTraitsOf(known.race, known.subrace).noMagicSleep || hasTrait(creature, 'Fey Ancestry'))
  ) {
    return 'magic does not put an elf to sleep';
  }
  if (effect.needsLanguage && !understandsCaster(creature, casterLanguages)) {
    return 'the creature does not understand your language';
  }
  return null;
}

/** Why the cast is refused before anything is spent, or null. */
export function effectTargetsRefusal(input: {
  effect: FightEffectSpell;
  spellLevel: number;
  slotLevel: number | null | undefined;
  casterId: string;
  targets: ReadonlyArray<{
    id: string;
    name: string;
    isFriend: boolean;
    unaffected: string | null;
  }>;
  /** The largest distance between two of them, or null with no board. */
  spreadFeet: number | null;
  option?: string;
}): { reason: string; why: string } | null {
  const { effect, targets, casterId } = input;
  if (effect.options && !effect.options.some(({ id }) => id === input.option)) {
    const words = effect.options.map(({ name }) => name);
    return {
      reason: 'effect_option_missing',
      why: `say the word: ${words.slice(0, -1).join(', ')} or ${words.at(-1)}`,
    };
  }
  if (!targets.length) {
    return { reason: 'effect_no_target', why: 'name a creature and cast it again' };
  }
  if (new Set(targets.map(({ id }) => id)).size !== targets.length) {
    return { reason: 'effect_same_target', why: 'name each creature once' };
  }
  if (effect.aim !== 'area') {
    const most = fightEffectTargets(effect, input.spellLevel, input.slotLevel);
    if (targets.length > most) {
      return {
        reason: 'effect_too_many_targets',
        why: `it takes at most ${most === 1 ? 'one creature' : `${most} creatures`} with this slot — name fewer and cast it again`,
      };
    }
    if (effect.aim === 'foe' && targets.some(({ id }) => id === casterId)) {
      return { reason: 'effect_on_self', why: 'you cannot cast it on yourself' };
    }
    const stranger = effect.aim === 'friend' && targets.find(({ isFriend }) => !isFriend);
    if (stranger) {
      return { reason: 'effect_not_a_friend', why: `it helps, and ${stranger.name} is a foe` };
    }
    if (effect.withinFeet && (input.spreadFeet ?? 0) > effect.withinFeet) {
      return {
        reason: 'effect_targets_too_far_apart',
        why: `its targets must stand within ${effect.withinFeet} feet of each other`,
      };
    }
    if (targets.every(({ unaffected }) => unaffected)) {
      return {
        reason: 'spell_no_effect',
        why: `it does nothing to ${targets[0].name}: ${targets[0].unaffected}`,
      };
    }
  }
  return null;
}
