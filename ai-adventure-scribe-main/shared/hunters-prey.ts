/**
 * Hunter's Prey (2014 SRD 5.1, Ranger 3, Hunter): the three options, which of them the game has, and
 * when Colossus Slayer adds its die (#2261). The picker, the server check and the engine read this.
 */
export const HUNTERS_PREY = "Hunter's Prey";
export const HUNTERS_PREY_LEVEL = 3;

export const HUNTERS_PREY_OPTIONS = [
  {
    id: 'colossus-slayer',
    name: 'Colossus Slayer',
    line: 'Once each turn, a weapon hit does 1d8 more damage to a creature that is already hurt.',
    inGame: true,
  },
  {
    id: 'giant-killer',
    name: 'Giant Killer',
    line: 'When a Large or larger creature next to you attacks you, you can attack it back.',
    inGame: false,
  },
  {
    id: 'horde-breaker',
    name: 'Horde Breaker',
    line: 'Once on each of your turns, you can attack a second creature that stands next to the first.',
    inGame: false,
  },
] as const;

export type HuntersPreyId = (typeof HUNTERS_PREY_OPTIONS)[number]['id'];

export const huntersPreyOption = (id: unknown): (typeof HUNTERS_PREY_OPTIONS)[number] | undefined =>
  HUNTERS_PREY_OPTIONS.find((option) => option.id === id);

/**
 * True while a Hunter has to pick. A pick that the game does not have counts as open, so the hero
 * can change it one time: a pick that the game has is final.
 */
export function owesHuntersPrey(hunterLevel: number, held: HuntersPreyId | null): boolean {
  return hunterLevel >= HUNTERS_PREY_LEVEL && !huntersPreyOption(held)?.inGame;
}

/** Colossus Slayer's dice for one weapon hit, or null. A critical hit doubles them. */
export function colossusSlayerDice(input: {
  hunterLevel: number;
  held: HuntersPreyId | null;
  /** The target's hit points before this hit. */
  targetHitPoints: number;
  targetMaxHitPoints: number;
  isCritical: boolean;
}): string | null {
  if (input.hunterLevel < HUNTERS_PREY_LEVEL || input.held !== 'colossus-slayer') return null;
  if (input.targetHitPoints >= input.targetMaxHitPoints) return null;
  return input.isCritical ? '2d8' : '1d8';
}
