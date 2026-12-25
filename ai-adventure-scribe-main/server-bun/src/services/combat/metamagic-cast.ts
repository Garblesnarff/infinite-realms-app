/**
 * What an armed Metamagic option does to one cast (#2261, 2014 SRD 5.1). Pure rules: the attack
 * service reads the hero's list and points, asks here, and pays only for an option that acts.
 */
import {
  METAMAGIC_COSTS,
  METAMAGIC_OPTION_LABELS,
} from '../../../../shared/limited-feature-counts';

import type { EngineMetamagicId } from '../../../../shared/metamagic-options';

/** Distant Spell: twice the range, or 30 feet for a touch spell. A Self spell keeps its reach. */
export function distantReachFeet(range: string, reachFeet: number): number {
  if (/^self\b/i.test(range.trim())) return reachFeet;
  return /^touch\b/i.test(range.trim()) ? 30 : reachFeet * 2;
}

/** Why this cast cannot use the option, or null. Asked before the claim, so a refusal costs nothing. */
export function metamagicRefusal(input: {
  option: EngineMetamagicId;
  spell: { name: string; castingTime: string; range: string; saveAbility?: string };
  rollsDamage: boolean;
  reachFeet: number;
  /** The distance to each target. Empty when there is no battle map. */
  distancesFeet: number[];
}): { reason: string; why: string } | null {
  const { option, spell } = input;
  const label = METAMAGIC_OPTION_LABELS[option];
  switch (option) {
    case 'quickened':
      return /^1 action\b/i.test(spell.castingTime.trim())
        ? null
        : {
            reason: 'metamagic_quickened_casting_time',
            why: `${label} needs a spell with a 1-action casting time, and ${spell.name} does not have one`,
          };
    case 'heightened':
      return spell.saveAbility
        ? null
        : {
            reason: 'metamagic_heightened_no_save',
            why: `${label} needs a spell that makes its target roll a save, and ${spell.name} does not`,
          };
    case 'empowered':
      return input.rollsDamage
        ? null
        : {
            reason: 'metamagic_empowered_no_damage',
            why: `${label} needs a spell that rolls damage, and ${spell.name} does not`,
          };
    case 'distant':
      if (/^self\b/i.test(spell.range.trim())) {
        return {
          reason: 'metamagic_distant_self',
          why: `${label} needs a spell with a range, and ${spell.name} starts at you`,
        };
      }
      return input.distancesFeet.some((feet) => feet > input.reachFeet)
        ? null
        : {
            reason: 'metamagic_distant_not_needed',
            why: `${spell.name} reaches its target without ${label}`,
          };
  }
}

/**
 * Empowered Spell: the lowest damage dice are rolled again, and the new faces stand. The player
 * chooses the dice in the book; here the engine takes the dice that show half of their sides or
 * less, lowest first. `dice.left` is the limit of the whole cast, however many targets it has.
 */
export function empoweredReroll(
  dice: { left: number; rerolled: number },
  rollDie: (sides: number) => number,
): (faces: number[], sides: number) => number[] {
  return (faces, sides) => {
    const lowest = faces
      .map((face, index) => ({ face, index }))
      .filter(({ face }) => face <= sides / 2)
      .sort((left, right) => left.face - right.face)
      .slice(0, dice.left);
    dice.left -= lowest.length;
    dice.rerolled += lowest.length;
    const result = [...faces];
    for (const { index } of lowest) result[index] = rollDie(sides);
    return result;
  };
}

/** What the player and the DM read beside the cast. */
export function metamagicLine(
  option: EngineMetamagicId,
  facts: { reachFeet: number; heightenedTarget: string; rerolledDice: number },
): string {
  const label = METAMAGIC_OPTION_LABELS[option];
  if (option === 'empowered' && facts.rerolledDice === 0) {
    return `${label}: no low damage die to roll again, so no sorcery point was spent.`;
  }
  const cost = METAMAGIC_COSTS[option];
  const paid = `${label} (${cost} sorcery point${cost === 1 ? '' : 's'})`;
  switch (option) {
    case 'quickened':
      return `${paid}: cast as a bonus action.`;
    case 'distant':
      return `${paid}: the spell reaches ${facts.reachFeet} feet.`;
    case 'heightened':
      return `${paid}: ${facts.heightenedTarget} rolled the save with disadvantage.`;
    case 'empowered':
      return `${paid}: ${facts.rerolledDice} low damage ${facts.rerolledDice === 1 ? 'die' : 'dice'} rolled again.`;
  }
}
