/**
 * Advantage and disadvantage (2014 5e) apply to one d20 roll only. A d10, a d100, a damage
 * dice pool or a formula that already keeps a die (`2d20kh1`) takes neither. A formula with
 * no dice term is a modifier the dialog adds to its own d20, so it counts as a d20 roll.
 * A missing or blank formula names no die at all, so it is not a d20 roll.
 */
export function isSingleD20Formula(formula: string | undefined): boolean {
  if (typeof formula !== 'string' || formula.trim() === '') return false;
  const die = /(\d*)d(\d+|%)(k[hl]?\d*)?/i.exec(formula);
  if (!die) return true;
  return (die[1] === '' || die[1] === '1') && die[2] === '20' && die[3] === undefined;
}
