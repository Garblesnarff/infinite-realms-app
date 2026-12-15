/**
 * The one rule for how far a creature moves on the tactical board in a turn (#2016).
 *
 * The board is flat: it has no altitude, water or earth to move through, so a creature
 * moves on its walking speed. A creature with no walking speed (SRD 5.1 writes it as
 * `0 ft.` or leaves it out: the Ghost, the Hunter Shark; bibles write `fly 60 ft.` or
 * `swim 40 ft.` alone) moves on the speed it does list, in the order fly, swim, burrow.
 * Read as walk 0, it would stand still for the whole fight.
 *
 * Both the authored stat-block parser and the SRD catalog resolve speed through here.
 * Returns undefined when no speed is known, so each caller keeps its own fallback.
 */
export const BOARD_SPEED_MODES = ['fly', 'swim', 'burrow'] as const;
export type BoardSpeedMode = (typeof BOARD_SPEED_MODES)[number];

export function boardSpeedFeet(
  speeds: { walk?: number } & Partial<Record<BoardSpeedMode, number>>,
): number | undefined {
  const { walk } = speeds;
  if (walk !== undefined && walk > 0) return walk;
  for (const mode of BOARD_SPEED_MODES) {
    const feet = speeds[mode];
    if (feet !== undefined && feet > 0) return feet;
  }
  return walk;
}
