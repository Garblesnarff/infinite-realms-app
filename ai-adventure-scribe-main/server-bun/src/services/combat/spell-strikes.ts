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

/** The target of each beam, in order: "goblin, goblin, wolf" for three beams at two creatures. */
export const plannedStrikeTargets = (count: number, targetIds: readonly string[]): string[] =>
  strikeShares(count, targetIds.length).flatMap((share, index) =>
    Array.from({ length: share }, () => targetIds[index]),
  );

const counted = (count: number, name: string): string =>
  `${count} ${name}${count === 1 ? '' : 's'}`;

/** "2 darts", for a spell that splits its strikes between creatures. */
export const strikeShareLabel = (spell: Spell, count: number): string =>
  counted(count, spell.strikeName ?? 'strike');

export const strikeLabel = (spell: Spell, number: number, count: number): string =>
  `${spell.strikeName ?? 'strike'} ${number} of ${count}`;

export const unusedStrikesNote = (spell: Spell, count: number): string =>
  `${counted(count, spell.strikeName ?? 'strike')} not used: no named target is left.`;

/**
 * Why this cast cannot have these targets, or null. Asked before anything is spent, for every spell
 * that does damage and has no area. How many creatures it hits comes from the spell data.
 */
export function strikeTargetsRefusal(
  spell: Spell,
  count: number,
  targetIds: readonly string[],
  casterId: string,
  /** The farthest distance between two of the targets, or null with no board. */
  spreadFeet: number | null,
): { reason: string; why: string } | null {
  if (!spell.damage || spell.areaOfEffect) return null;
  // A save spell at its own caster is legal: Sacred Flame hits any creature its caster sees.
  if ((spell.attackType || spell.strikesByLevel) && targetIds.includes(casterId)) {
    return {
      reason: 'spell_targets_caster',
      why: 'it does not aim at its caster, so name a target',
    };
  }
  const targets = new Set(targetIds).size;
  const most = spell.strikesByLevel ? count : (spell.maxTargets ?? 1);
  if (targets > most) {
    const name = most === 1 ? 'one target' : `at most ${most} targets`;
    return {
      reason: 'spell_too_many_targets',
      why: spell.strikesByLevel
        ? `it has ${counted(count, spell.strikeName ?? 'strike')}, so name ${name}`
        : `it hits ${most === 1 ? 'one target' : `${most} targets`}, so name ${name}`,
    };
  }
  if (spell.targetsWithinFeet && spreadFeet !== null && spreadFeet > spell.targetsWithinFeet) {
    return {
      reason: 'spell_targets_apart',
      why: `its targets must stand within ${spell.targetsWithinFeet} feet of each other`,
    };
  }
  // Results stand in the order of the targets, so a name that comes back would shift them.
  return targets > 1 && targets < targetIds.length
    ? { reason: 'spell_target_named_twice', why: 'name each target one time' }
    : null;
}

export const isDown = (result: AttackResult | undefined): boolean =>
  result?.targetIsDead === true || result?.targetIsConscious === false;

/** The fields that the attack service adds to an attack roll's result. */
type RolledStrike = AttackResult & { blessDie?: number; damageParts?: unknown };

/**
 * One target's result from its strikes, in order. The totals and the target's last state are on the
 * result itself, so a reader that knows nothing of strikes is still right about hit points. The die
 * on it is the first strike's, which is the player's own (the roll tray shows it).
 */
export function joinStrikes(strikes: AttackResult[]): AttackResult {
  if (strikes.length === 1) return strikes[0];
  // The card shows each strike's own dice, parts and label.
  const {
    damageRolls: _dice,
    damageRollsNote: _diceNote,
    damageParts: _parts,
    strikeLabel: _label,
    strikeIndex: _index,
    spellNote: _note,
    ...last
  } = Object.assign({}, ...strikes) as RolledStrike;
  const { d20, d20Rolls, advantage, disadvantage, blessDie, totalAttackRoll } =
    strikes[0] as RolledStrike;
  return {
    ...last,
    ...{ d20, d20Rolls, advantage, disadvantage, blessDie, totalAttackRoll },
    hit: strikes.some((strike) => strike.hit),
    isCritical: strikes.some((strike) => strike.isCritical),
    damage: strikes.reduce((total, strike) => total + (strike.damage ?? 0), 0),
    finalDamage: strikes.reduce((total, strike) => total + strike.finalDamage, 0),
    strikes,
  };
}
