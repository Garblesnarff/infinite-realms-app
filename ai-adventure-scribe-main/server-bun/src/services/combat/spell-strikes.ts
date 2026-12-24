/**
 * Spells that strike more than once (#2271, 2014 SRD 5.1): Eldritch Blast's beams and Magic
 * Missile's darts. How many there are stands in the spell data; these are the rules for sharing
 * them. Pure: the attack service rolls and writes.
 */
import type { Spell } from '../../data/spellData.js';
import type { AttackResult } from '../../types/combat.js';

/** How many beams or darts this cast has: by slot level, or for a cantrip by the caster's level. */
export function spellStrikeCount(
  spell: Pick<Spell, 'level' | 'strikesByLevel'>,
  slotLevel: number | null | undefined,
  casterLevel: number,
): number {
  const reached = spell.level === 0 ? casterLevel : Math.max(spell.level, slotLevel ?? 0);
  return Object.entries(spell.strikesByLevel ?? {}).reduce(
    (most, [level, count]) => (Number(level) <= reached ? Math.max(most, count) : most),
    1,
  );
}

/** An even share for each target. What is left over goes to the targets that were named first. */
export const strikeShares = (count: number, targets: number): number[] =>
  Array.from(
    { length: targets },
    (_, index) => Math.floor(count / targets) + (index < count % targets ? 1 : 0),
  );

const counted = (count: number, name: string): string =>
  `${count} ${name}${count === 1 ? '' : 's'}`;

/** "2 darts", for a spell that splits its strikes between creatures. */
export const strikeShareLabel = (spell: Spell, count: number): string =>
  counted(count, spell.strikeName ?? 'strike');

/** Why this cast cannot have these targets, or null. Asked before anything is spent. */
export function strikeTargetsRefusal(
  spell: Spell,
  count: number,
  targetIds: readonly string[],
): { reason: string; why: string } | null {
  if (!spell.attackType && !spell.strikesByLevel) return null;
  const targets = new Set(targetIds).size;
  if (targets > count) {
    return {
      reason: 'spell_too_many_targets',
      why: spell.strikesByLevel
        ? `it has ${counted(count, spell.strikeName ?? 'strike')}, so name ${count === 1 ? 'one target' : `at most ${count} targets`}`
        : 'it hits one target, so name one',
    };
  }
  // Results stand in the order of the targets, so a name that comes back would shift them.
  return targets > 1 && targets < targetIds.length
    ? { reason: 'spell_target_named_twice', why: 'name each target one time' }
    : null;
}

export const isDown = (result: AttackResult | undefined): boolean =>
  result?.targetIsDead === true || result?.targetIsConscious === false;

/**
 * One target's result from its strikes, in order. The totals and the target's last state are on the
 * result itself, so a reader that knows nothing of strikes is still right about hit points.
 */
export function joinStrikes(strikes: AttackResult[]): AttackResult {
  if (strikes.length === 1) return strikes[0];
  // The card shows each strike's own dice.
  const {
    damageRolls: _dice,
    damageRollsNote: _note,
    ...last
  } = Object.assign({}, ...strikes) as AttackResult;
  return {
    ...last,
    hit: strikes.some((strike) => strike.hit),
    isCritical: strikes.some((strike) => strike.isCritical),
    damage: strikes.reduce((total, strike) => total + (strike.damage ?? 0), 0),
    finalDamage: strikes.reduce((total, strike) => total + strike.finalDamage, 0),
    strikes,
  };
}
