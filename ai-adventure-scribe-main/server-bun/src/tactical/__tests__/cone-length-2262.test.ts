import { describe, expect, test } from 'bun:test';

import { calculateAoECast } from '../aoe.js';
import { getAoECells, isAoECell } from '../engine.js';

import type { EntitySize, MapEntity, Point, TacticalMap } from '../types.js';

/**
 * #2262: a cone took in every square beyond its length. SRD 5.1: "A cone's width at a given point
 * along its length is equal to that point's distance from the point of origin", and the origin is
 * not in the area. Length is counted as the engine counts every distance: a diagonal step is 5 ft.
 */
const at = (id: string, x: number, y: number, size: EntitySize = 'medium'): MapEntity => ({
  id,
  x,
  y,
  size,
  type: id === 'caster' ? 'pc' : 'monster',
  speedFeet: 30,
  movementRemaining: 30,
});
const board = (width: number, height: number, entities: MapEntity[] = []): TacticalMap => ({
  id: 'map',
  sessionId: 'session',
  width,
  height,
  round: 1,
  sceneDescription: 'test',
  cells: Array.from({ length: height }, () =>
    Array.from({ length: width }, () => ({
      terrain: 'floor' as const,
      blocksMovement: false,
      blocksSight: false,
      cover: 0 as const,
      elevation: 0,
    })),
  ),
  entities,
});

/** `@` is the caster's square, `#` a square in the cone. */
const draw = (width: number, height: number, origin: Point, feet: number, direction: Point) => {
  const cells = getAoECells(board(width, height), 'cone', origin, { lengthFeet: feet, direction });
  const inside = new Set(cells.map(({ x, y }) => `${x},${y}`));
  return Array.from({ length: height }, (_row, y) =>
    Array.from({ length: width }, (_cell, x) =>
      inside.has(`${x},${y}`) ? '#' : x === origin.x && y === origin.y ? '@' : '.',
    ).join(''),
  );
};

describe('a cone, drawn', () => {
  test('15 ft east', () => {
    expect(draw(9, 7, { x: 3, y: 3 }, 15, { x: 1, y: 0 })).toEqual([
      '.........',
      '.........',
      '.....##..',
      '...@###..',
      '.....##..',
      '.........',
      '.........',
    ]);
  });

  test('15 ft south-east', () => {
    expect(draw(9, 7, { x: 2, y: 1 }, 15, { x: 1, y: 1 })).toEqual([
      '.........',
      '..@......',
      '...###...',
      '...###...',
      '...###...',
      '.........',
      '.........',
    ]);
  });

  test('15 ft at an odd angle, two east for one south', () => {
    expect(draw(9, 7, { x: 2, y: 1 }, 15, { x: 2, y: 1 })).toEqual([
      '.........',
      '..@###...',
      '...###...',
      '....##...',
      '.....#...',
      '.........',
      '.........',
    ]);
  });

  test('30 ft west', () => {
    expect(draw(9, 9, { x: 7, y: 4 }, 30, { x: -1, y: 0 })).toEqual([
      '.........',
      '.#.......',
      '.###.....',
      '.#####...',
      '.######@.',
      '.#####...',
      '.###.....',
      '.#.......',
      '.........',
    ]);
  });
});

const DIRECTIONS: Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
];

describe.each([15, 30, 60])('a %i ft cone in all eight directions', (feet) => {
  const steps = feet / 5;
  const origin = { x: 15, y: 15 };
  const cone = (direction: Point) =>
    getAoECells(board(31, 31), 'cone', origin, { lengthFeet: feet, direction });

  test('no square is beyond the length, behind the caster, or the origin', () => {
    for (const d of DIRECTIONS)
      for (const { x, y } of cone(d)) {
        const [vx, vy] = [x - origin.x, y - origin.y];
        expect(Math.max(Math.abs(vx), Math.abs(vy))).toBeLessThanOrEqual(steps);
        expect(vx * d.x + vy * d.y).toBeGreaterThan(0);
      }
  });

  test('it reaches its full length, and a straight one is as wide as it is far', () => {
    for (const d of DIRECTIONS) {
      const cells = cone(d);
      expect(cells).toContainEqual({ x: origin.x + d.x * steps, y: origin.y + d.y * steps });
      if (d.x && d.y) continue;
      for (let far = 1; far <= steps; far += 1) {
        const row = cells.filter((c) => (c.x - origin.x) * d.x + (c.y - origin.y) * d.y === far);
        // Half the width on each side of the middle square; a square counts from its centre.
        expect(row).toHaveLength(2 * Math.floor(far / 2) + 1);
      }
    }
  });
});

test('a direction given as a unit vector is the same cone', () => {
  const cone = (direction: Point) =>
    getAoECells(board(9, 9), 'cone', { x: 4, y: 4 }, { lengthFeet: 15, direction });
  expect(cone({ x: Math.SQRT1_2, y: Math.SQRT1_2 })).toEqual(cone({ x: 1, y: 1 }));
});

test('the targets are who stands on the drawn squares, never the caster', () => {
  const map = board(12, 9, [
    at('caster', 3, 4),
    at('ahead', 5, 4),
    at('edge', 5, 5),
    at('beyond', 7, 4),
    at('behind', 1, 4),
    at('corner-behind', 0, 1),
    // Two squares wide: its near column is at 15 ft, the rest is out of the cone.
    at('ogre', 6, 2, 'large'),
    at('ogre-beyond', 7, 5, 'large'),
  ]);
  const { geometry, targets } = calculateAoECast(
    map,
    'caster',
    { shape: 'cone', sizeFeet: 15 },
    { x: 3, y: 4 },
    { x: 1, y: 0 },
  );
  expect(targets.map((target) => target.id)).toEqual(['ahead', 'edge', 'ogre']);
  expect(geometry.cells).toHaveLength(7);
});

test('a line has no square beyond its length, behind the caster, or at the origin', () => {
  const params = { lengthFeet: 15, widthFeet: 5, direction: { x: 1, y: 0 } };
  const line = [-2, -1, 0, 1, 2, 3, 4].filter((x) =>
    isAoECell({ x, y: 0 }, 'line', { x: 0, y: 0 }, params),
  );
  expect(line).toEqual([1, 2, 3]);
});
