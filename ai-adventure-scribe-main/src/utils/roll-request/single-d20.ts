/**
 * Advantage and disadvantage (2014 5e) apply to one d20 roll only. A d10, a d100 or a
 * damage dice pool takes neither.
 */
export function isSingleD20Formula(formula: string): boolean {
  return /^\s*1?d20(?!\d)/i.test(formula);
}
