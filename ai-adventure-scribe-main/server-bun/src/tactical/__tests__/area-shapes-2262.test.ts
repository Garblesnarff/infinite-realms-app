import { describe, expect, test } from 'bun:test';

import { calculateAoECast } from '../aoe.js';
import { checkLineOfSight, getAoECells, getCover } from '../engine.js';

import type { AoEParams, AoEShape, MapEntity, Point, TacticalMap } from '../types.js';

/**
 * #2262 and #2271: the cube, the line and the line of sight, on drawn boards. `@` is the origin,
 * `#` a square in the area (or a wall), `t` a low table (half cover).
 */
const token = (id: string, { x, y }: Point): MapEntity => ({
  id,
  x,
  y,
  size: 'medium',
  type: id === 'caster' ? 'pc' : 'monster',
  speedFeet: 30,
  movementRemaining: 30,
});

const board = (rows: string[], entities: MapEntity[] = []): TacticalMap => ({
  id: 'map',
  sessionId: 'session',
  width: rows[0]!.length,
  height: rows.length,
  round: 1,
  sceneDescription: 'test',
  cells: rows.map((row) =>
    [...row].map((glyph) => ({
      terrain: glyph === '#' ? ('wall' as const) : ('floor' as const),
      blocksMovement: glyph !== '.',
      blocksSight: glyph === '#',
      cover: glyph === '#' ? (3 as const) : glyph === 't' ? (1 as const) : (0 as const),
      elevation: 0,
    })),
  ),
  entities,
});

const draw = (shape: AoEShape, origin: Point, params: AoEParams, width = 9, height = 7) => {
  const open = board(Array.from({ length: height }, () => '.'.repeat(width)));
  const lit = new Set(getAoECells(open, shape, origin, params).map(({ x, y }) => `${x},${y}`));
  return open.cells.map((row, y) =>
    row
      .map((_cell, x) =>
        lit.has(`${x},${y}`) ? '#' : x === origin.x && y === origin.y ? '@' : '.',
      )
      .join(''),
  );
};

describe('a cube that starts at the caster, 15 ft', () => {
  const cube = (direction: Point) => draw('cube', { x: 4, y: 3 }, { sizeFeet: 15, direction });

  test('east: three squares wide, and the caster is outside', () => {
    expect(cube({ x: 1, y: 0 })).toEqual([
      '.........',
      '.........',
      '.....###.',
      '....@###.',
      '.....###.',
      '.........',
      '.........',
    ]);
  });

  test('at a creature two up and two across: it slides along its face to take it in', () => {
    expect(cube({ x: 2, y: -2 })).toEqual([
      '.........',
      '.....###.',
      '.....###.',
      '....@###.',
      '.........',
      '.........',
      '.........',
    ]);
  });

  test('every direction: nine squares, one side touches the caster, a target in reach is inside', () => {
    for (let y = -3; y <= 3; y += 1)
      for (let x = -3; x <= 3; x += 1) {
        if (!x && !y) continue;
        const open = board(Array.from({ length: 11 }, () => '.'.repeat(11)));
        const origin = { x: 5, y: 5 };
        const cells = getAoECells(open, 'cube', origin, { sizeFeet: 15, direction: { x, y } });
        expect(cells).toHaveLength(9);
        expect(cells).not.toContainEqual(origin);
        expect(cells).toContainEqual({ x: 5 + x, y: 5 + y });
        const near = Math.min(
          ...cells.map((cell) => Math.max(Math.abs(cell.x - 5), Math.abs(cell.y - 5))),
        );
        expect(near).toBe(1);
      }
  });
});

test('a cube at a point is as wide as its size', () => {
  for (const [sizeFeet, squares] of [
    [5, 1],
    [10, 4],
    [15, 9],
    [20, 16],
  ]) {
    const open = board(Array.from({ length: 11 }, () => '.'.repeat(11)));
    const cells = getAoECells(open, 'cube', { x: 5, y: 5 }, { sizeFeet });
    expect(cells).toHaveLength(squares!);
    expect(cells).toContainEqual({ x: 5, y: 5 });
  }
});

describe('a line, 5 ft wide', () => {
  const line = (direction: Point, feet = 20) =>
    draw('line', { x: 1, y: 1 }, { lengthFeet: feet, widthFeet: 5, direction });

  test('a diagonal line is as long as the board counts it', () => {
    expect(line({ x: 1, y: 1 })).toEqual([
      '.........',
      '.@.......',
      '..#......',
      '...#.....',
      '....#....',
      '.....#...',
      '.........',
    ]);
  });

  test('straight, and at an odd angle with no hole in it', () => {
    expect(line({ x: 1, y: 0 })[1]).toBe('.@####...');
    for (const direction of [
      { x: 3, y: 1 },
      { x: 4, y: 3 },
      { x: 2, y: 1 },
      { x: 1, y: 4 },
    ]) {
      const open = board(Array.from({ length: 30 }, () => '.'.repeat(30)));
      const cells = getAoECells(
        open,
        'line',
        { x: 0, y: 0 },
        { lengthFeet: 100, widthFeet: 5, direction },
      );
      const steps = new Set(cells.map(({ x, y }) => Math.max(x, y)));
      expect([...steps].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 20 }, (_, index) => index + 1),
      );
    }
  });
});

test('a burst from far away takes in its caster; a spell from the caster does not', () => {
  const map = board(Array(5).fill('.......'), [
    token('caster', { x: 1, y: 2 }),
    token('A', { x: 3, y: 2 }),
  ]);
  const burst = { shape: 'sphere' as const, sizeFeet: 10 };
  const ids = (hitsCaster: boolean) =>
    calculateAoECast(map, 'caster', burst, { x: 2, y: 2 }, null, hitsCaster).targets.map(
      ({ id }) => id,
    );
  expect(ids(true)).toEqual(['caster', 'A']);
  expect(ids(false)).toEqual(['A']);
});

describe('line of sight and cover do not depend on the direction', () => {
  const ROWS = [
    '.....#....',
    '.#...t....',
    '...#...#..',
    '.t....#...',
    '....#...t.',
    '..#....#..',
    '.....t....',
  ];
  const floor = ROWS.flatMap((row, y) =>
    [...row].flatMap((glyph, x) => (glyph === '.' ? [{ x, y }] : [])),
  );
  const look = (rows: string[], from: Point, to: Point) => {
    const map = board(rows, [token('from', from), token('to', to)]);
    return [checkLineOfSight(map, 'from', 'to'), getCover(map, 'from', 'to')];
  };
  const last = { x: ROWS[0]!.length - 1, y: ROWS.length - 1 };
  const pairs = floor.flatMap((from) =>
    floor.filter((to) => to !== from).map((to) => [from, to] as const),
  );

  test('there and back, for every pair of squares', () => {
    for (const [from, to] of pairs) expect(look(ROWS, from, to)).toEqual(look(ROWS, to, from));
  });

  test('on the board in a mirror, for every pair of squares', () => {
    const leftRight = ROWS.map((row) => [...row].reverse().join(''));
    const upDown = [...ROWS].reverse();
    const wrong: string[] = [];
    for (const [from, to] of pairs) {
      const here = String(look(ROWS, from, to));
      const flipX = (p: Point) => ({ x: last.x - p.x, y: p.y });
      const flipY = (p: Point) => ({ x: p.x, y: last.y - p.y });
      if (String(look(leftRight, flipX(from), flipX(to))) !== here)
        wrong.push(`x ${JSON.stringify([from, to])}`);
      if (String(look(upDown, flipY(from), flipY(to))) !== here)
        wrong.push(`y ${JSON.stringify([from, to])}`);
    }
    expect(wrong).toEqual([]);
  });

  test('an area that spreads has each square that a straight line reaches, from every square', () => {
    const map = board(ROWS);
    const area = { shape: 'sphere' as const, sizeFeet: 20 };
    const cellsFrom = (origin: Point, spreads: boolean) =>
      calculateAoECast(map, 'caster', { ...area, spreads }, origin, null).geometry.cells.map(
        ({ x, y }) => `${x},${y}`,
      );
    let around = 0;
    for (const origin of floor) {
      const spread = new Set(cellsFrom(origin, true));
      const straight = cellsFrom(origin, false);
      expect(straight.filter((cell) => !spread.has(cell))).toEqual([]);
      around += spread.size - straight.length;
    }
    expect(around).toBeGreaterThan(0);
  });
});
