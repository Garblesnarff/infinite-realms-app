/**
 * Spells that put an effect on a creature in a fight: a condition after a failed save, or a simple
 * help (#2271, groups D and E; SRD 5.1, 2014). One row per spell. The cast, the turn steps, the
 * action bar, a typed cast and the marks on the board read this table, and nothing else.
 *
 * Range, casting time, save ability and area stand in the spell data, as for every other spell.
 */

/** Conditions of `conditions_library` that a spell here can give. */
export type FightEffectCondition = 'Paralyzed' | 'Blinded' | 'Restrained' | 'Unconscious' | 'Prone';

export interface FightEffectOption {
  id: string;
  name: string;
}

export interface FightEffectSpell {
  id: string;
  name: string;
  /** Who it is for: foes the player names, friends, or everybody in an area. */
  aim: 'foe' | 'friend' | 'area';
  saveAbility?: 'STR' | 'DEX' | 'CON' | 'WIS' | 'CHA';
  /** Creatures at the spell's own level. 0 for an area: the board counts them. One more for each slot level above it, where `grows`. */
  targets: number;
  grows?: true;
  /** The named creatures must stand this near to each other. */
  withinFeet?: number;
  /** Rounds that it lasts at most. One minute is ten rounds. */
  rounds: number;
  condition?: FightEffectCondition;
  /** A new save at the end of each of the creature's turns. */
  repeatsSave?: true;
  /** Damage ends it on this creature (Sleep). */
  endsOnDamage?: true;
  /** A Strength check against the DC, with the action, ends it on this creature (Entangle). */
  breaksFree?: true;
  /** A d4 off each attack roll and save. */
  minusDie?: true;
  armorBonus?: number;
  /** Attack rolls against the creature have advantage when the attacker can see it. */
  outlines?: true;
  /** The ground of the area is difficult terrain while the spell lasts. */
  difficultGround?: true;
  /** Hit points that it can reach, lowest first, with no save (Sleep). */
  hitPointDice?: { count: number; perSlot: number; sides: number };
  /** Creature types it works on. Absent: all. */
  onlyTypes?: readonly string[];
  notTypes?: readonly string[];
  /** Immunity to one of these conditions is immunity to the spell. */
  immunities?: readonly string[];
  needsLanguage?: true;
  /** What the caster must choose (the word of Command). */
  options?: readonly FightEffectOption[];
  /** The word on the token and in the turn order. */
  mark: string;
  /** After the creature's name, when it starts and when it ends. */
  starts: string;
  /** After a failed new save. */
  stays?: string;
  ends: string;
}

export const COMMAND_WORDS = [
  { id: 'halt', name: 'Halt' },
  { id: 'grovel', name: 'Grovel' },
  { id: 'flee', name: 'Flee' },
] as const satisfies readonly FightEffectOption[];

export type CommandWord = (typeof COMMAND_WORDS)[number]['id'];

const FIGHT_EFFECT_TABLE = [
  {
    id: 'hold-person',
    name: 'Hold Person',
    aim: 'foe',
    saveAbility: 'WIS',
    targets: 1,
    grows: true,
    withinFeet: 30,
    rounds: 10,
    condition: 'Paralyzed',
    repeatsSave: true,
    onlyTypes: ['humanoid'],
    immunities: ['paralyzed'],
    mark: 'Held',
    starts: 'is held. It cannot move or act.',
    stays: 'is still held.',
    ends: 'is no longer held.',
  },
  {
    id: 'blindness-deafness',
    name: 'Blindness/Deafness',
    aim: 'foe',
    saveAbility: 'CON',
    targets: 1,
    grows: true,
    rounds: 10,
    condition: 'Blinded',
    repeatsSave: true,
    immunities: ['blinded'],
    mark: 'Blinded',
    starts: 'is blinded. It attacks with disadvantage, and attacks against it have advantage.',
    stays: 'is still blinded.',
    ends: 'can see again.',
  },
  {
    id: 'bane',
    name: 'Bane',
    aim: 'foe',
    saveAbility: 'CHA',
    targets: 3,
    grows: true,
    rounds: 10,
    minusDie: true,
    mark: 'Bane',
    starts: 'is under Bane. It takes 1d4 off each attack roll and saving throw.',
    ends: 'is free of Bane.',
  },
  {
    id: 'shield-of-faith',
    name: 'Shield of Faith',
    aim: 'friend',
    targets: 1,
    rounds: 100,
    armorBonus: 2,
    mark: 'Shield of Faith',
    starts: 'has +2 AC from Shield of Faith.',
    ends: 'loses the +2 AC of Shield of Faith.',
  },
  {
    id: 'command',
    name: 'Command',
    aim: 'foe',
    saveAbility: 'WIS',
    targets: 1,
    grows: true,
    withinFeet: 30,
    rounds: 1,
    notTypes: ['undead'],
    needsLanguage: true,
    options: COMMAND_WORDS,
    mark: 'Command',
    starts: 'must obey on its next turn.',
    ends: 'is free of the command.',
  },
  {
    id: 'faerie-fire',
    name: 'Faerie Fire',
    aim: 'area',
    saveAbility: 'DEX',
    targets: 0,
    rounds: 10,
    outlines: true,
    mark: 'Outlined',
    starts: 'glows. Attacks against it have advantage.',
    ends: 'glows no more.',
  },
  {
    id: 'sleep',
    name: 'Sleep',
    aim: 'area',
    targets: 0,
    rounds: 10,
    condition: 'Unconscious',
    endsOnDamage: true,
    hitPointDice: { count: 5, perSlot: 2, sides: 8 },
    notTypes: ['undead'],
    immunities: ['charmed', 'unconscious'],
    mark: 'Asleep',
    starts: 'falls asleep. It cannot act, and damage wakes it.',
    ends: 'wakes up.',
  },
  {
    id: 'entangle',
    name: 'Entangle',
    aim: 'area',
    saveAbility: 'STR',
    targets: 0,
    rounds: 10,
    condition: 'Restrained',
    breaksFree: true,
    difficultGround: true,
    immunities: ['restrained'],
    mark: 'Entangled',
    starts: 'is caught in vines. It cannot move, and attacks against it have advantage.',
    ends: 'is free of the vines.',
  },
] as const satisfies readonly FightEffectSpell[];

export const FIGHT_EFFECT_SPELLS: readonly FightEffectSpell[] = FIGHT_EFFECT_TABLE;

const BY_ID = new Map(FIGHT_EFFECT_SPELLS.map((spell) => [spell.id, spell]));

export const fightEffectSpell = (
  spellId: string | null | undefined,
): FightEffectSpell | undefined => BY_ID.get(spellId ?? '');

/** How many creatures one cast may name with this slot. */
export const fightEffectTargets = (
  effect: FightEffectSpell,
  spellLevel: number,
  slotLevel: number | null | undefined,
): number =>
  effect.targets + (effect.grows ? Math.max(0, (slotLevel ?? spellLevel) - spellLevel) : 0);

/** A mark of a spell as the page gets it on a participant. */
export interface SpellMark {
  spellId: string;
  label: string;
  /** What it does, in one sentence. */
  text: string;
}
