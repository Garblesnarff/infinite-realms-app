/**
 * The strikes behind one target's spell result (#2271): each beam of Eldritch Blast, in order, or
 * the result itself. The Metamagic line belongs to the cast, so the first strike carries it.
 */
export function strikesOf<T extends { strikes?: T[]; metamagicLine?: string }>(result: T): T[] {
  if (!result.strikes?.length) return [result];
  return result.strikes.map((strike, index) =>
    index === 0 && result.metamagicLine
      ? { ...strike, metamagicLine: result.metamagicLine }
      : strike,
  );
}

/** What a cast with no roll took from the turn. */
export const castCost = (result: { bonusActionCast?: boolean }): string =>
  `The ${result.bonusActionCast ? 'bonus action' : 'action'} is spent.`;
