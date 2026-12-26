import type { Character } from '@/types/character';
import type { RollRequest } from '@/types/roll-request';

import logger from '@/lib/logger';
import {
  calculateRollWithBreakdown,
  SKILL_ABILITIES,
  type AbilityName,
  type RollCalculation,
} from '@/utils/characterModifiers';
import { findDeclaredAbility, preferredDeclaredCheck } from '@/utils/roll-request/declared-roll';

/** Shown instead of rolling a d20+0 when the character that owns the modifier is not loaded. */
export const MODIFIER_UNKNOWN_LABEL = 'modifier unknown';

/** Returns true when the formula is safe to pass to the dice engine (no unresolved symbolic modifiers). */
export function isNumericFormula(formula: string): boolean {
  return !/\b(cha|int|wis|str|dex|con|mod|modifier)\b/i.test(formula);
}

/** The highest bonus on a d20 roll: ability +5 and a doubled proficiency bonus of +12 (2014 5e). */
const HIGHEST_D20_BONUS = 17;

/**
 * The lowest and the highest total that a player can type for a formula of dice and numbers
 * (`1d20+4`: 5 to 24). When the dialog does not know the bonus of the roll (`bonusUnknown`), the
 * player's own bonus has room. Null when the formula has no dice or a part that is not read here.
 * The dialog takes no total below 1, so the lowest is at least 1.
 */
export function rollTotalRange(
  formula: string,
  bonusUnknown = false,
): { min: number; max: number } | null {
  let min = 0;
  let max = 0;
  let hasDice = false;
  for (const part of formula.replace(/\s+/g, '').replace(/-/g, '+-').split('+')) {
    if (part === '') continue;
    const die = /^(-?)(\d*)d(\d+)(?:k[hl]?(\d*))?$/i.exec(part);
    if (die) {
      const rolled = Number(die[2] || 1);
      const count = die[4] === undefined ? rolled : Math.min(rolled, Number(die[4] || 1));
      const most = count * Number(die[3]);
      hasDice = true;
      min += die[1] ? -most : count;
      max += die[1] ? -count : most;
    } else if (/^-?\d+$/.test(part)) {
      min += Number(part);
      max += Number(part);
    } else {
      return null;
    }
  }
  if (!hasDice || max < 1) return null;
  if (bonusUnknown) max += HIGHEST_D20_BONUS;
  return { min: Math.max(1, min), max };
}

export interface DialogRollFormula extends RollCalculation {
  modifierUnknown: boolean;
  /** The request names no ability or skill ("Luck check"), so the formula has no bonus in it. */
  bonusUnknown?: boolean;
}

const CHARACTER_MODIFIER_TYPES = new Set<RollRequest['type']>([
  'save',
  'check',
  'skill_check',
  'attack',
  'initiative',
]);

/**
 * The one place a DM roll request becomes the formula the dialog rolls.
 *
 * Saves, ability checks, skill checks and attacks use the loaded character's
 * modifier (ability, plus proficiency when the character has it). Damage keeps
 * the DM's formula. A modifier-bearing roll with no character is labelled
 * instead of rolled as +0.
 */
export function resolveDialogRollFormula(
  request: RollRequest,
  character: Character | null,
): DialogRollFormula {
  // An engine prompt carries the bonus the engine itself proposed (a DEX crossbow is +3, not the
  // STR +5 recomputed here) and the engine adds it to the natural die (#2641).
  if (request.engineOwned || !CHARACTER_MODIFIER_TYPES.has(request.type)) {
    return rawFormula(request.formula);
  }

  if (!character) {
    // A symbolic formula is still waiting on the character. A non-zero number is the
    // no-character fallback. Anything else would roll as +0.
    if (!isNumericFormula(request.formula) || explicitNonZeroModifier(request.formula)) {
      return rawFormula(request.formula);
    }
    return unknownFormula();
  }

  try {
    const { rollType, ability, skillName } = identifyRoll(request, character);
    // A save with no named ability is a flat d20 (a death save). Rolling it as
    // "modifier unknown" leaves the prompt with no roll and no cancel.
    if (rollType === 'save' && !ability) {
      return rawFormula(request.formula);
    }
    const calculation = calculateRollWithBreakdown(character, rollType, ability, skillName);
    return { ...calculation, modifierUnknown: false };
  } catch (error) {
    logger.warn('Error calculating roll with character modifiers:', error);
    // No named ability or skill: the calculator refuses, and on main the dialog
    // rolled the bare formula. "modifier unknown" would hide Roll and manual entry.
    if (isUnnamedRoll(error)) {
      const bonusUnknown = !explicitNonZeroModifier(request.formula);
      return { ...rawFormula(request.formula), bonusUnknown };
    }
    return explicitNonZeroModifier(request.formula)
      ? rawFormula(request.formula)
      : unknownFormula();
  }
}

function rawFormula(formula: string): DialogRollFormula {
  return {
    formula,
    breakdown: [formula],
    baseModifier: 0,
    abilityModifier: 0,
    proficiencyBonus: 0,
    totalModifier: 0,
    isProficient: false,
    modifierUnknown: false,
  };
}

function unknownFormula(): DialogRollFormula {
  return {
    formula: MODIFIER_UNKNOWN_LABEL,
    breakdown: [MODIFIER_UNKNOWN_LABEL],
    baseModifier: 0,
    abilityModifier: 0,
    proficiencyBonus: 0,
    totalModifier: 0,
    isProficient: false,
    modifierUnknown: true,
  };
}

function isUnnamedRoll(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return message.startsWith('Ability required') || message.startsWith('Skill name required');
}

/** A formula such as 1d20+5. 1d20+0 is not a modifier; it is a bare d20. */
function explicitNonZeroModifier(formula: string): boolean {
  const match = formula.match(/\d+d\d+([+-]\d+)/);
  if (!match) return false;
  return Number.parseInt(match[1], 10) !== 0;
}

function identifyRoll(
  request: RollRequest,
  character: Character,
): {
  rollType: 'attack' | 'save' | 'check' | 'skill' | 'initiative';
  ability: AbilityName | undefined;
  skillName: string | undefined;
} {
  // Same word-boundary parser the queue uses. A substring match treats "strong"
  // as Strength and then overwrites the modifier the queue already got right.
  if (request.type === 'attack') {
    return {
      rollType: 'attack',
      ability: findDeclaredAbility(request) || 'strength',
      skillName: undefined,
    };
  }
  if (request.type === 'initiative') {
    return { rollType: 'initiative', ability: 'dexterity', skillName: undefined };
  }
  if (request.type === 'save') {
    return { rollType: 'save', ability: findDeclaredAbility(request), skillName: undefined };
  }

  const { toolName, skillName } = preferredDeclaredCheck(request, character);
  if (skillName) {
    return { rollType: 'skill', ability: SKILL_ABILITIES[skillName], skillName };
  }
  // A tool check (e.g. "Thieves' Tools check") has no skill and often no named
  // ability; pass the tool so the calculator uses its ability and proficiency.
  return {
    rollType: 'check',
    ability: findDeclaredAbility(request),
    skillName: toolName,
  };
}
