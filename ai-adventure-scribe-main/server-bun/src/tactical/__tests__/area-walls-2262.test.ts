import { describe, expect, test } from 'bun:test';

import { calculateAoECast } from '../aoe.js';

import type { SpellAreaOfEffect } from '../aoe.js';
import type { Cell, EntitySize, MapEntity, Point, TacticalMap } from '../types.js';

/**
 * #2262: one creature behind a wall refused the whole area cast. SRD 5.1: "If no unblocked straight
 * line extends from the point of origin to a location within the area of effect, that location isn't
 * included in the spell's area." So a wall protects who stands behind it, and nobody else.
 */
const FLOOR: Cell = {
  terrain: 'floor',
  blocksMovement: false,
  blocksSight: false,
  cover: 0,
  elevation: 0,
};
const GLYPHS: Record<string, Cell> = {
  '#': { ...FLOOR, terrain: 'wall', blocksMovement: true, blocksSight: true, cover: 3 },
  // A low table: half cover. It hides nobody.
  t: { ...FLOOR, blocksMovement: true, cover: 1 },
};
const size = (letter: string): EntitySize => (letter === 'O' ? 'large' : 'medium');

/** `@` is the caster; a capital letter is a creature (`O` is two squares wide, from its corner). */
const read = (rows: string[]): { map: TacticalMap; caster: Point } => {
  const entities: MapEntity[] = [];
  const cells = rows.map((row, y) =>
    [...row].map((glyph, x) => {
      if (/[A-Z@]/.test(glyph))
        entities.push({
          id: glyph === '@' ? 'caster' : glyph,
          x,
          y,
          size: size(glyph),
          type: glyph === '@' ? 'pc' : 'monster',
          speedFeet: 30,
          movementRemaining: 30,
        });
      return { ...(GLYPHS[glyph] ?? FLOOR) };
    }),
  );
  const caster = entities.find((entity) => entity.id === 'caster')!;
  return {
    map: {
      id: 'map',
      sessionId: 'session',
      width: rows[0]!.length,
      height: rows.length,
      cells,
      entities,
      round: 1,
      sceneDescription: 'test',
    },
    caster,
  };
};
const CONE: SpellAreaOfEffect = { shape: 'cone', sizeFeet: 15 };
const cast = (rows: string[], area = CONE, direction: Point | null = { x: 1, y: 0 }) => {
  const { map, caster } = read(rows);
  const { geometry, targets, shielded } = calculateAoECast(map, 'caster', area, caster, direction);
  const lit = new Set(geometry.cells.map(({ x, y }) => `${x},${y}`));
  return {
    targets: targets.map((target) => target.id),
    shielded,
    drawn: rows.map((row, y) =>
      [...row].map((_g, x) => (lit.has(`${x},${y}`) ? '*' : '.')).join(''),
    ),
  };
};

describe('an area and the walls in it', () => {
  test('a wall protects who stands behind it, and nobody else', () => {
    expect(cast(['.......', '...#B..', '.@.A...', '....C..', '.......'])).toEqual({
      targets: ['A', 'C'],
      shielded: ['B'],
      drawn: ['.......', '...*...', '..***..', '...**..', '.......'],
    });
  });

  test('a wall right in front of the caster stops it all', () => {
    expect(cast(['.......', '.......', '.@#A...', '....C..', '.......'])).toMatchObject({
      targets: [],
      shielded: ['A', 'C'],
    });
  });

  test('a large creature is hit when one of its squares is open', () => {
    expect(cast(['.......', '...#O..', '.@.....', '.......']).targets).toEqual(['O']);
  });

  test('half cover and creatures in between protect nobody', () => {
    expect(cast(['.......', '.......', '.@tAB..', '.......']).targets).toEqual(['A', 'B']);
  });

  test('a burst is measured from its own origin', () => {
    const burst: SpellAreaOfEffect = { shape: 'sphere', sizeFeet: 10 };
    expect(cast(['.....', 'A#@.B', '.....'], burst, null)).toMatchObject({
      targets: ['B'],
      shielded: ['A'],
    });
  });
});
