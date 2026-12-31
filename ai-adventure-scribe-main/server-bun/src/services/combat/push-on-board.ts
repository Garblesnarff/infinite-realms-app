import { applyTacticalMapAction } from './tactical-action-service.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import { CELL_FEET, entityFootprint } from '../../tactical/engine.js';

/**
 * A push moves the token (#2236), so the board and the outcome line say the same. Returns how far the
 * creature went: 0 when a wall, a creature or the edge of the board is behind it. With no board, or a
 * creature that is not on it, there is nothing to contradict and the push stands in words.
 */
export async function pushOnBoard(
  sessionId: string,
  actorId: string,
  targetId: string,
  distanceFeet: number,
): Promise<number> {
  const map = await loadActiveTacticalMap(sessionId);
  const actor = map?.entities.find((entity) => entity.id === actorId);
  const target = map?.entities.find((entity) => entity.id === targetId);
  if (!actor || !target) return distanceFeet;
  const cells = entityFootprint(target);
  // The forced move compares one corner with the origin. For a large target the origin is taken
  // from its nearest side: a hero due east of an ogre pushes it due west, not to the north-west.
  const from = (axis: 'x' | 'y'): number =>
    cells.some((cell) => cell[axis] === actor[axis]) ? target[axis] : actor[axis];
  const result = await applyTacticalMapAction(sessionId, {
    action: 'forced_move',
    target: targetId,
    mode: 'shove',
    origin: { x: from('x'), y: from('y') },
    distance: distanceFeet,
    destination: null,
  });
  return result.applied ? ((result.path?.length ?? 1) - 1) * CELL_FEET : 0;
}
