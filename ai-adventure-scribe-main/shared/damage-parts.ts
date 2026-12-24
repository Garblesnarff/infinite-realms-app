/**
 * One damage type inside a hit's total (#1522): the weapon's, and a rider's (Divine Smite's radiant).
 *
 * Kept free of imports so the server's attack narration can use the same sentence the engine line
 * and the card use, without pulling in the transcript module's graph.
 */
export interface DamagePart {
  damageType: string;
  amount: number;
  /** The rider that added this part, e.g. "Divine Smite". Absent on the weapon's part. */
  source?: string;
  /** The rider's dice, e.g. "2d8". */
  dice?: string;
}

/** One set of damage dice as they fell, for the player to check the total against (#2134). */
export interface DamageRoll {
  /** The rider that rolled them, e.g. "Sneak Attack". Absent on the weapon's or the spell's dice. */
  source?: string;
  /** The dice rolled. A critical hit's extra dice are in it: "2d8" for a longsword. */
  dice: string;
  /** Empty for flat damage, such as an unarmed strike's: `modifier` is then all of it. */
  faces: number[];
  modifier: number;
  /** What was done to the sum after the roll: "halved", "doubled", "halved by the save". */
  changes?: string[];
}

/** The dice fields a card copies from an engine result, only when there are dice. */
export function damageRollCardFields(from: {
  damageRolls?: DamageRoll[];
  damageRollsNote?: string;
}): { damageRolls?: DamageRoll[]; damageRollsNote?: string } {
  return {
    ...(from.damageRolls ? { damageRolls: from.damageRolls } : {}),
    ...(from.damageRollsNote ? { damageRollsNote: from.damageRollsNote } : {}),
  };
}

/**
 * `d8 5 + 3 = 8`, in the shape of the attack roll's `d20 14 + 6 = 20` (#2134). Several dice stand in
 * brackets, so the modifier is not read as one more die: `2d6 (6 + 5) + 3 = 14`. `alone` is false
 * when a rider's dice stand beside these.
 */
export function damageRollText(roll: DamageRoll, alone = true): string {
  const rolled = roll.faces.reduce((total, face) => total + face, roll.modifier);
  // A hit never deals less than 0. Beside a rider the true sum stands, because it lowers the total.
  const sum = alone ? Math.max(0, rolled) : rolled;
  const modifier =
    roll.modifier === 0
      ? ''
      : roll.modifier < 0
        ? ` - ${Math.abs(roll.modifier)}`
        : ` + ${roll.modifier}`;
  const total = roll.faces.length > 1 || modifier ? ` = ${sum}` : '';
  const shown = roll.faces.join(' + ');
  const dice = roll.faces.length > 1 && modifier ? `(${shown})` : shown;
  const text = roll.faces.length
    ? `${roll.dice.replace(/^1d/, 'd')} ${dice}${modifier}${total}`
    : `${rolled}`;
  return [roll.source ? `${roll.source} ${text}` : text, ...(roll.changes ?? [])].join(', ');
}

/**
 * `7 slashing + 11 radiant (Divine Smite 2d8) = 18 damage` for a hit split by type (#1522).
 * Null when there is no split (fewer than two parts, or no finite total), so the caller keeps
 * its single-type wording.
 */
export function damagePartsSentence(
  parts: readonly DamagePart[] | undefined,
  total: unknown,
): string | null {
  if (!parts || parts.length < 2 || typeof total !== 'number' || !Number.isFinite(total)) {
    return null;
  }
  const text = parts
    .map((part) => {
      const rider = part.source ? ` (${part.source}${part.dice ? ` ${part.dice}` : ''})` : '';
      return `${part.amount} ${part.damageType}${rider}`;
    })
    .join(' + ');
  return `${text} = ${total} damage`;
}
