/**
 * The one rule for how far a creature moves on the tactical board in a turn (#2016).
 *
 * The board is flat: it has no altitude and no swim or climb terrain, so a creature
 * moves on its walking speed. A creature with no walking speed (SRD 5.1 writes it as
 * `0 ft.` — the Ghost, the Will-o'-Wisp — and bibles write `fly 60 ft.` alone) moves on
 * its fly speed instead; read as walk 0, it would stand still for the whole fight.
 *
 * Both the authored stat-block parser and the SRD catalog resolve speed through here.
 * Returns undefined when neither speed is known, so each caller keeps its own fallback.
 */
export function boardSpeedFeet(speeds: { walk?: number; fly?: number }): number | undefined {
  const { walk, fly } = speeds;
  if (walk !== undefined && walk > 0) return walk;
  if (fly !== undefined && fly > 0) return fly;
  return walk;
}
