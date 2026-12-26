/**
 * SRD 5.1 (2014) rules for the four mid-combat checks that had no engine owner (#2420).
 *
 * Pure: no database, no session, no narration. Given two participants' ability scores it
 * answers "what was rolled, against what, and who won" — the caller turns that into engine
 * state. That split is what lets the rules be tested against the rulebook rather than against
 * a fixture, and it keeps the narration wording in one place (the caller) instead of two.
 *
 * The four checks, as the SRD states them:
 *  - Shove (PB 192): the attacker makes an Athletics check against the target's Athletics or
 *    Acrobatics — the TARGET chooses which, so the engine uses whichever is higher. Success
 *    knocks the target prone or pushes it 5 feet (the attacker chooses which).
 *  - Grapple (PB 195): the same Athletics-vs-Athletics-or-Acrobatics contest. Success grapples
 *    the target, whose speed becomes 0.
 *  - Escape a grapple (PB 195): the grappled creature uses its action for an Athletics or
 *    Acrobatics check against the grappler's Athletics. Success ends the Grappled condition.
 *  - Hide is an untrained check (PB 183): Stealth against a Dexterity (WIS) check the searchers
 *    make, so the engine compares it to the highest passive Perception among the hostiles.
 *  - Persuasion/Intimidation are Charisma checks (PB 205-206) against a DC the creature's
 *    disposition sets, defaulting to 15.
 */
import { abilityModifier } from './combat-rules.js';
import {
  combatCheckModifierDetail,
  combatCheckModifierFor,
  type CombatCheckModifier,
} from '../../../../shared/combat-check-modifier.js';
import { LUCKY_WORDS } from '../../../../shared/lucky';

/** The four checks the engine now owns, plus the two Charisma flavours of the fourth. */
export type CombatCheckKind =
  | 'shove'
  | 'grapple'
  | 'escape'
  | 'hide'
  | 'search'
  | 'persuade'
  | 'intimidate';

export type CheckAbilityKey = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';

/** What a check needs from one participant: their scores and their level. */
export interface CheckActorProfile {
  scores: Partial<Record<CheckAbilityKey, number>>;
  level: number;
  strengthAdvantage?: boolean;
  /** Exhaustion, any level: disadvantage on every ability check (SRD 5.1, #2261). */
  exhausted?: boolean;
  /** A Halfling: a natural 1 that the engine rolled is rolled again once (#2327). */
  lucky?: boolean;
  /**
   * The sheet's `skill_proficiencies`, when the sheet grants the check's skill (#2420). Absent or
   * empty for an NPC, whose stat block prints no skill proficiencies.
   */
  skillProficiencies?: readonly string[];
  /** The sheet's `expertise_proficiencies`, and the hero's Bard level (#2261). */
  expertiseProficiencies?: readonly string[];
  bardLevel?: number;
  passWithoutTrace?: boolean;
}

export interface CheckDefinition {
  kind: CombatCheckKind;
  /** The ability the SRD names for this check. */
  ability: CheckAbilityKey;
  /** The skill the engine line names, and the proficiency column it is tested against. */
  skill: string;
  /** How the popup and the engine line name this check. */
  label: string;
  /** True when the target rolls a contest die; false when the check meets a fixed DC. */
  contested: boolean;
}

/** The DC a creature's disposition sets for a social check when the stat block names none. */
export const DEFAULT_PARLEY_DC = 15;

/**
 * Which ability and skill each check uses. A shove and a grapple are the same Athletics check;
 * they differ only in what the engine does with the win.
 */
export const CHECK_DEFINITIONS: Record<CombatCheckKind, CheckDefinition> = {
  shove: { kind: 'shove', ability: 'str', skill: 'Athletics', label: 'Shove', contested: true },
  grapple: {
    kind: 'grapple',
    ability: 'str',
    skill: 'Athletics',
    label: 'Grapple',
    contested: true,
  },
  escape: { kind: 'escape', ability: 'str', skill: 'Athletics', label: 'Escape', contested: true },
  hide: { kind: 'hide', ability: 'dex', skill: 'Stealth', label: 'Hide', contested: false },
  search: {
    kind: 'search',
    ability: 'wis',
    skill: 'Perception',
    label: 'Search (Wisdom / Perception)',
    contested: false,
  },
  persuade: {
    kind: 'persuade',
    ability: 'cha',
    skill: 'Persuasion',
    label: 'Persuasion',
    contested: false,
  },
  intimidate: {
    kind: 'intimidate',
    ability: 'cha',
    skill: 'Intimidation',
    label: 'Intimidation',
    contested: false,
  },
};

/** What a shove's success does, which the player picks in the confirm (SRD: "either ... or"). */
export type ShoveOutcome = 'prone' | 'push';

/** The number of feet a successful shove pushes a creature (SRD: "up to 5 feet"). */
export const SHOVE_PUSH_FEET = 5;

const scoreOf = (profile: CheckActorProfile, ability: CheckAbilityKey): number => {
  const score = profile.scores[ability];
  return typeof score === 'number' && Number.isFinite(score) ? score : 10;
};

function checkModifierDetail(
  profile: CheckActorProfile,
  definition: CheckDefinition,
  skillProficient = false,
): CombatCheckModifier {
  return combatCheckModifierDetail(
    { ...profile, skillProficiencies: skillProficient ? [definition.skill] : [] },
    definition.kind,
  );
}

/** d20 plus the ability modifier, plus proficiency when the character has the skill. */
export function checkModifier(
  profile: CheckActorProfile,
  definition: CheckDefinition,
  skillProficient = false,
): number {
  return checkModifierDetail(profile, definition, skillProficient).modifier;
}

/**
 * The die that counts: advantage takes the higher of two, exhaustion the lower, both cancel out.
 * `given` is the number that the player sent: Lucky leaves it, his own dice did that already.
 */
function rollCheckDie(
  given: number | undefined,
  profile: CheckActorProfile,
  strengthCheck: boolean,
  roll: DieRoller,
): { d20: number; again: boolean } {
  let again = false;
  const engineDie = (): number => {
    const face = roll();
    if (face !== 1 || again || !profile.lucky) return face;
    again = true;
    return roll();
  };
  const first = given ?? engineDie();
  const advantage = strengthCheck && profile.strengthAdvantage === true;
  if (advantage === (profile.exhausted === true)) return { d20: first, again };
  const second = engineDie();
  return { d20: advantage ? Math.max(first, second) : Math.min(first, second), again };
}

const whyWords = (profile: CheckActorProfile, feature?: string, again = false): string =>
  `${feature ? ` with ${feature}` : ''}${profile.exhausted ? ' (disadvantage: exhaustion)' : ''}${again ? ` (${LUCKY_WORDS})` : ''}`;

/** "Hide: 17 (nat 8+9) with Expertise": the roll, and what changed it (#2261). */
function rollWords(
  label: string,
  roll: CheckRoll,
  profile: CheckActorProfile,
  feature?: string,
  again = false,
): string {
  const sign = roll.modifier >= 0 ? '+' : '';
  return `${label}: ${roll.total} (nat ${roll.d20}${sign}${roll.modifier})${whyWords(profile, feature, again)}`;
}

/** A d20 face. Passed in so a caller (or a test) can supply a fixed die. */
export type DieRoller = () => number;

/**
 * Passive Perception (SRD: 10 + WIS modifier). An authored stat block may state one outright,
 * which wins — a monster whose block says "passive Perception 14" is not recomputed from a
 * Wisdom score the block may never have printed.
 */
export function passivePerception(profile: CheckActorProfile, authored?: number | null): number {
  if (typeof authored === 'number' && Number.isFinite(authored)) return authored;
  return 10 + abilityModifier(scoreOf(profile, 'wis'));
}

/**
 * The DC a creature sets against a social check.
 *
 * Bible-driven where the stat block says: an authored `parleyDc` on the creature's stats is
 * the author's number and is used verbatim. Otherwise the disposition decides — a creature
 * already friendly to the player is easier to talk down than one that has to be fought, and an
 * ally is easier still. Anything the author did not classify falls back to
 * {@link DEFAULT_PARLEY_DC}, the same number the SRD's own example use (Intimidation, PB 206).
 */
export function parleyDcFor(
  disposition: string | null | undefined,
  authored?: number | null,
): { dc: number; source: 'authored' | 'disposition' | 'default' } {
  if (typeof authored === 'number' && Number.isFinite(authored)) {
    return { dc: authored, source: 'authored' };
  }
  const normalized = (disposition ?? '').trim().toLowerCase();
  if (!normalized) return { dc: DEFAULT_PARLEY_DC, source: 'default' };
  if (/ally|friend|devoted|loyal|helpful/.test(normalized))
    return { dc: 10, source: 'disposition' };
  if (/neutral|peaceful|willing|indifferent/.test(normalized))
    return { dc: 12, source: 'disposition' };
  if (/hostile|enemy|aggressive|unfriendly|antagonistic|defiant/.test(normalized)) {
    return { dc: 18, source: 'disposition' };
  }
  return { dc: DEFAULT_PARLEY_DC, source: 'default' };
}

/** One side of a resolved check: the die, the modifier, and the total the engine prints. */
export interface CheckRoll {
  d20: number;
  modifier: number;
  total: number;
}

/**
 * A resolved check. `target` is present when the target rolled a contest die (shove, grapple);
 * a check against a fixed DC reports that DC instead.
 */
export interface ResolvedCombatCheck {
  kind: CombatCheckKind;
  definition: CheckDefinition;
  actor: CheckRoll;
  target: CheckRoll | null;
  /** What the actor rolled against: the target's contest total, or a fixed DC. */
  opposedBy: number | null;
  success: boolean;
  /** The engine line, before the caller's names and the target's reaction are folded in. */
  line: string;
}

/**
 * Resolve a check that the target answers with a contest die (shove, grapple).
 *
 * The player's own d20 may be supplied — the popup rolled it — or the engine rolls it, which is
 * the headless and timeout path. The target's die is always the engine's: the player never
 * rolls the goblin's defence.
 */
export function resolveContestedCheck(params: {
  kind: 'shove' | 'grapple';
  actorProfile: CheckActorProfile;
  actorSkillProficient?: boolean;
  /** The die the player's popup kept; absent = the engine rolls the player's check too. */
  actorD20?: number;
  targetProfile: CheckActorProfile;
  roll: DieRoller;
}): ResolvedCombatCheck {
  const definition = CHECK_DEFINITIONS[params.kind];
  const { modifier: actorModifier, feature } = checkModifierDetail(
    params.actorProfile,
    definition,
    params.actorSkillProficient,
  );
  const actorDie = rollCheckDie(params.actorD20, params.actorProfile, true, params.roll);
  const actorD20 = actorDie.d20;
  const targetProfile = params.targetProfile;
  // The target picks the higher of Athletics and Acrobatics (SRD). A hero who defends has his
  // proficiency, as when he escapes; a creature's stat block prints none (#2281).
  const defence = combatCheckModifierDetail(targetProfile, 'escape');
  const targetModifier = defence.modifier;
  const targetUsesStrength = combatCheckModifierFor(targetProfile, 'grapple') === targetModifier;
  const targetDie = rollCheckDie(undefined, targetProfile, targetUsesStrength, params.roll);
  const targetD20 = targetDie.d20;
  const actor: CheckRoll = {
    d20: actorD20,
    modifier: actorModifier,
    total: actorD20 + actorModifier,
  };
  const target: CheckRoll = {
    d20: targetD20,
    modifier: targetModifier,
    total: targetD20 + targetModifier,
  };
  const success = actor.total > target.total;
  return {
    kind: params.kind,
    definition,
    actor,
    target,
    opposedBy: target.total,
    success,
    line: `${rollWords(definition.label, actor, params.actorProfile, feature, actorDie.again)} vs ${targetUsesStrength ? 'Athletics' : 'Acrobatics'} ${target.total}${whyWords(targetProfile, defence.feature, targetDie.again)} — ${success ? 'success' : 'failure'}`,
  };
}

/**
 * Resolve a grappled creature's escape (SRD 5.1, PB 195): its Athletics or Acrobatics, whichever
 * is better, against the grappler's Athletics. The grappler does not get to choose a skill, so
 * only its Strength counts. A tie leaves the grapple in place, as for the other contests.
 */
export function resolveEscapeCheck(params: {
  actorProfile: CheckActorProfile;
  athleticsProficient?: boolean;
  acrobaticsProficient?: boolean;
  /** The die the player's popup kept; absent = the engine rolls it. */
  actorD20?: number;
  grapplerProfile: CheckActorProfile;
  roll: DieRoller;
}): ResolvedCombatCheck {
  const definition = CHECK_DEFINITIONS.escape;
  const { modifier: actorModifier, feature } = combatCheckModifierDetail(
    {
      ...params.actorProfile,
      skillProficiencies: [
        ...(params.athleticsProficient ? ['Athletics'] : []),
        ...(params.acrobaticsProficient ? ['Acrobatics'] : []),
      ],
    },
    'escape',
  );
  const athletics = checkModifier(
    params.actorProfile,
    CHECK_DEFINITIONS.grapple,
    params.athleticsProficient,
  );
  const actorDie = rollCheckDie(
    params.actorD20,
    params.actorProfile,
    athletics === actorModifier,
    params.roll,
  );
  const actorD20 = actorDie.d20;
  const grapplerModifier = combatCheckModifierFor(params.grapplerProfile, 'grapple');
  const grapplerDie = rollCheckDie(undefined, params.grapplerProfile, true, params.roll);
  const grapplerD20 = grapplerDie.d20;
  const actor: CheckRoll = {
    d20: actorD20,
    modifier: actorModifier,
    total: actorD20 + actorModifier,
  };
  const target: CheckRoll = {
    d20: grapplerD20,
    modifier: grapplerModifier,
    total: grapplerD20 + grapplerModifier,
  };
  const success = actor.total > target.total;
  return {
    kind: 'escape',
    definition,
    actor,
    target,
    opposedBy: target.total,
    success,
    line: `${rollWords(definition.label, actor, params.actorProfile, feature, actorDie.again)} vs Athletics ${target.total}${grapplerDie.again ? ` (${LUCKY_WORDS})` : ''} — ${success ? 'success' : 'failure'}`,
  };
}

/**
 * Resolve a check against a fixed DC (hide, persuasion, intimidation).
 *
 * The DC is the highest passive Perception among the searchers for a hide, and the
 * disposition's parley DC for the social checks. No target die is rolled: SRD passive
 * Perception is 10 + WIS modifier, not a d20, and a social check is a straight DC test.
 */
export function resolveDcCheck(params: {
  kind: 'hide' | 'search' | 'persuade' | 'intimidate';
  actorProfile: CheckActorProfile;
  actorSkillProficient?: boolean;
  actorD20?: number;
  dc: number | null;
  /** What the DC is, for the engine line: "passive Perception 13" or "DC 15". */
  opposedByLabel?: string;
  roll: DieRoller;
}): ResolvedCombatCheck {
  const definition = CHECK_DEFINITIONS[params.kind];
  const { modifier: actorModifier, feature } = checkModifierDetail(
    params.actorProfile,
    definition,
    params.actorSkillProficient,
  );
  const actorDie = rollCheckDie(params.actorD20, params.actorProfile, false, params.roll);
  const actorD20 = actorDie.d20;
  const actor: CheckRoll = {
    d20: actorD20,
    modifier: actorModifier,
    total: actorD20 + actorModifier,
  };
  const success = params.dc === null || actor.total >= params.dc;
  const rollLine = rollWords(definition.label, actor, params.actorProfile, feature, actorDie.again);
  return {
    kind: params.kind,
    definition,
    actor,
    target: null,
    opposedBy: params.dc,
    success,
    line:
      params.dc === null
        ? rollLine
        : `${rollLine} vs ${params.opposedByLabel ?? `DC ${params.dc}`} — ${success ? 'success' : 'failure'}`,
  };
}
