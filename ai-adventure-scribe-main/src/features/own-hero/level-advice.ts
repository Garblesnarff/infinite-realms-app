/**
 * One sentence when a hero's level is outside the levels that the adventure is made for, or null
 * (#2326). `level_range` is the bible's start and finish: "1", "1-8", "7-10-11" (a glued "10–11").
 */
export function levelAdvice(
  heroName: string,
  heroLevel: number,
  levelRange: string | null | undefined,
): string | null {
  const levels = (levelRange?.match(/\d+/g) ?? []).map(Number);
  if (levels.length === 0) return null;
  const from = levels[0];
  const to = levels[levels.length - 1];
  if (heroLevel >= from && heroLevel <= to) return null;
  const made = from === to ? `level ${from}` : `levels ${from} to ${to}`;
  const fights = heroLevel < from ? 'too hard' : 'too easy';
  return `${heroName} is level ${heroLevel} and this adventure is made for ${made}, so fights can be ${fights}.`;
}
