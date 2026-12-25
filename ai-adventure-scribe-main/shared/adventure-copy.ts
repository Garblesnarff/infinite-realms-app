/**
 * A player's copy of a shipped adventure carries its premise as its story (#2326). With the same title
 * this tells a copy from a campaign that the player only gave the same name.
 */
export function isStoryOfAdventure(
  story: string | null | undefined,
  premise: string | null | undefined,
): boolean {
  const told = story?.trim();
  return Boolean(told) && told === premise?.trim();
}
