import type { MapEntity } from './types';

/**
 * A creature that is dead on the board (#2253). His token stays as a body, but he is no foe and no
 * obstacle. An object is not a creature: a statue with `isLiving: false` still blocks its square.
 */
export const isDeadCreature = (entity: Pick<MapEntity, 'type' | 'isLiving'>): boolean =>
  entity.isLiving === false && entity.type !== 'object';
