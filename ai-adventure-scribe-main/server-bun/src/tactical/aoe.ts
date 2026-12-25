import {
  checkLineOfSight,
  entityFootprint,
  getAoECells,
  getAoETargets,
  getCover,
  getDistance,
  getSpreadCells,
} from './engine.js';

import type { AoEParams, AoEShape, MapEntity, Point, TacticalMap } from './types.js';

export type SpellAreaOfEffect = {
  shape: AoEShape;
  sizeFeet: number;
  /** Fireball: the effect spreads around corners. Any other area needs a straight line. */
  spreads?: boolean;
};

export type SpellForcedMove = {
  distanceFeet: number;
  direction: 'away' | 'toward';
};

export type AoECastGeometry = {
  shape: AoEShape;
  sizeFeet: number;
  origin: Point;
  direction: Point | null;
  cells: Point[];
};

function parametersForArea(
  area: SpellAreaOfEffect,
  direction: Point | null,
  sourceEntityId?: string,
): AoEParams {
  if (area.shape === 'sphere') return { radiusFeet: area.sizeFeet, sourceEntityId };
  if (area.shape === 'cube')
    return { sizeFeet: area.sizeFeet, direction: direction ?? undefined, sourceEntityId };
  return {
    lengthFeet: area.sizeFeet,
    widthFeet: area.shape === 'line' ? 5 : undefined,
    direction: direction ?? undefined,
    sourceEntityId,
  };
}

/** One square, as `checkLineOfSight` reads an end of a line. */
const probe = (id: string, { x, y }: Point): MapEntity => ({
  id,
  x,
  y,
  size: 'medium',
  type: 'object',
  speedFeet: 0,
  movementRemaining: 0,
});

/** Whether a straight line between two squares is unblocked. */
export const isOpenLine = (map: TacticalMap, from: Point, to: Point): boolean =>
  checkLineOfSight({ ...map, entities: [probe('from', from), probe('to', to)] }, 'from', 'to');

/**
 * How a creature stands to the origin of an area: its cover counts from there, not from the caster.
 * An area that spreads comes round the wall to a creature with no straight line, so that wall is no cover.
 */
export function seenFromPoint(map: TacticalMap, origin: Point, target: MapEntity, spreads = false) {
  const from = probe('area-origin', origin);
  const seen = { ...map, entities: [...map.entities, from] };
  const distanceFeet = getDistance(from, target);
  const hasLineOfSight = checkLineOfSight(seen, from.id, target.id);
  if (spreads && !hasLineOfSight) return { distanceFeet, hasLineOfSight: true, cover: 0 as const };
  return { distanceFeet, hasLineOfSight, cover: getCover(seen, from.id, target.id) };
}

/**
 * Produce target IDs and display geometry from one engine calculation contract.
 *
 * SRD 5.1: a square with no unblocked straight line from the origin is not in the area, so a wall
 * protects who stands behind it (#2262). An area that spreads needs only a free path as long as its
 * radius (#2271). `shielded` names the creatures that the wall protects.
 */
export function calculateAoECast(
  map: TacticalMap,
  sourceEntityId: string,
  area: SpellAreaOfEffect,
  origin: Point,
  direction: Point | null,
  /** A burst at a distance hits its caster too, when the caster stands in it. */
  hitsCaster = false,
) {
  const params = parametersForArea(area, direction, sourceEntityId);
  const cells = area.spreads
    ? getSpreadCells(map, origin, area.sizeFeet)
    : getAoECells(map, area.shape, origin, params).filter((cell) => isOpenLine(map, origin, cell));
  const inArea = getAoETargets(map, area.shape, origin, params).filter((target) => {
    const entity = map.entities.find((candidate) => candidate.id === target.id);
    return (hitsCaster || target.id !== sourceEntityId) && entity?.type !== 'object';
  });
  const isReached = (id: string): boolean =>
    entityFootprint(map.entities.find((entity) => entity.id === id)!).some((square) =>
      cells.some((cell) => cell.x === square.x && cell.y === square.y),
    );
  return {
    geometry: {
      shape: area.shape,
      sizeFeet: area.sizeFeet,
      origin,
      direction,
      cells,
    } satisfies AoECastGeometry,
    targets: inArea.filter((target) => isReached(target.id)),
    shielded: inArea.filter((target) => !isReached(target.id)).map((target) => target.id),
  };
}
