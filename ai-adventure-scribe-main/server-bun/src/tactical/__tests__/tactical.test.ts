import { describe, expect, it } from 'vitest';

import { planApproach } from '../approach';
import {
  checkLineOfSight,
  findPath,
  getAoETargets,
  getCover,
  getDistance,
  getValidMoves,
  moveEntity,
  resetMovement,
} from '../engine';
import { generateMap, validateGeneratedMap } from '../generator';
import { mapToAscii } from '../serialize';
import { buildTacticalDigest } from '../tactical-context';

import type { Cell, EntitySize, SceneSpec, TacticalMap } from '../types';

const floor = (): Cell => ({
  terrain: 'floor',
  blocksMovement: false,
  blocksSight: false,
  cover: 0,
  elevation: 0,
});
const map = (): TacticalMap => ({
  id: 'm',
  sessionId: 's',
  width: 8,
  height: 8,
  cells: Array.from({ length: 8 }, () => Array.from({ length: 8 }, floor)),
  entities: [
    { id: 'pc', x: 1, y: 1, size: 'medium', type: 'pc', speedFeet: 30, movementRemaining: 30 },
    {
      id: 'monster',
      x: 6,
      y: 1,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
  round: 1,
  sceneDescription: '',
});
const seeded = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;

describe('tactical engine', () => {
  it('uses Chebyshev distance and nearest occupied cells', () => {
    const m = map();
    m.entities[1] = { ...m.entities[1], x: 4, y: 4, size: 'large' };
    expect(getDistance(m.entities[0], m.entities[1])).toBe(15);
  });
  it('handles walls, diagonal gaps, and lines around corners', () => {
    const m = map();
    m.cells[1][3] = {
      ...floor(),
      blocksSight: true,
      blocksMovement: true,
      terrain: 'wall',
      cover: 3,
    };
    expect(checkLineOfSight(m, 'pc', 'monster')).toBe(false);
    m.entities[1].y = 3;
    expect(checkLineOfSight(m, 'pc', 'monster')).toBe(true);
    m.cells[2][3] = {
      ...floor(),
      blocksSight: true,
      blocksMovement: true,
      terrain: 'wall',
      cover: 3,
    };
    expect(checkLineOfSight(m, 'pc', 'monster')).toBe(false);
  });
  it('makes LoS and cover symmetric, including Bresenham staircase ties', () => {
    const m = map();
    m.width = 3;
    m.height = 3;
    m.cells = Array.from({ length: 3 }, () => Array.from({ length: 3 }, floor));
    m.entities[0] = { ...m.entities[0], id: 'a', x: 0, y: 0 };
    m.entities[1] = { ...m.entities[1], id: 'b', x: 1, y: 2 };
    m.cells[1][1] = {
      ...floor(),
      terrain: 'wall',
      blocksMovement: true,
      blocksSight: true,
      cover: 3,
    };
    expect(checkLineOfSight(m, 'a', 'b')).toBe(false);
    expect(checkLineOfSight(m, 'b', 'a')).toBe(false);
    expect(getCover(m, 'a', 'b')).toBe(getCover(m, 'b', 'a'));
    const rand = seeded(917);
    for (let seed = 0; seed < 300; seed++) {
      const random = map();
      random.entities[0] = {
        ...random.entities[0],
        id: 'a',
        x: Math.floor(rand() * 8),
        y: Math.floor(rand() * 8),
      };
      random.entities[1] = {
        ...random.entities[1],
        id: 'b',
        x: Math.floor(rand() * 8),
        y: Math.floor(rand() * 8),
      };
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 8; x++)
          if (
            rand() < 0.28 &&
            !(x === random.entities[0].x && y === random.entities[0].y) &&
            !(x === random.entities[1].x && y === random.entities[1].y)
          )
            random.cells[y][x] = {
              ...floor(),
              terrain: 'wall',
              blocksMovement: true,
              blocksSight: true,
              cover: 3,
            };
      expect(checkLineOfSight(random, 'a', 'b')).toBe(checkLineOfSight(random, 'b', 'a'));
      expect(getCover(random, 'a', 'b')).toBe(getCover(random, 'b', 'a'));
    }
  });
  it('computes cover from cells and creatures', () => {
    const m = map();
    m.cells[1][3] = { ...floor(), cover: 2 };
    expect(getCover(m, 'pc', 'monster')).toBe(2);
    m.cells[1][3] = floor();
    m.entities.push({
      id: 'ally',
      x: 3,
      y: 1,
      size: 'medium',
      type: 'pc',
      speedFeet: 30,
      movementRemaining: 30,
    });
    expect(getCover(m, 'pc', 'monster')).toBe(1);
  });
  it('intersects sphere, cone, line and cube against multi-cell targets', () => {
    const m = map();
    m.entities[1] = { ...m.entities[1], x: 3, y: 1, size: 'large' };
    expect(
      getAoETargets(m, 'sphere', { x: 2, y: 1 }, { radiusFeet: 5 }).map((x) => x.id),
    ).toContain('monster');
    expect(
      getAoETargets(m, 'cone', { x: 1, y: 1 }, { lengthFeet: 20, direction: { x: 1, y: 1 } }).map(
        (x) => x.id,
      ),
    ).toContain('monster');
    expect(
      getAoETargets(
        m,
        'line',
        { x: 1, y: 1 },
        { lengthFeet: 20, widthFeet: 5, direction: { x: 1, y: 0 } },
      ).map((x) => x.id),
    ).toContain('monster');
    expect(getAoETargets(m, 'cube', { x: 2, y: 1 }, { sizeFeet: 10 }).map((x) => x.id)).toContain(
      'monster',
    );
  });
  it('uses Chebyshev boundaries consistently for spheres and cubes', () => {
    const m = map();
    m.entities[0] = { ...m.entities[0], x: 4, y: 4 };
    m.entities[1] = { ...m.entities[1], x: 5, y: 5 };
    m.entities.push({
      id: 'outside',
      x: 6,
      y: 6,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    });
    const sphere = getAoETargets(m, 'sphere', { x: 4, y: 4 }, { radiusFeet: 5 })
      .map((t) => t.id)
      .sort();
    const cube = getAoETargets(m, 'cube', { x: 4, y: 4 }, { sizeFeet: 10 })
      .map((t) => t.id)
      .sort();
    expect(sphere).toEqual(cube);
    expect(sphere).toContain('monster');
    expect(sphere).not.toContain('outside');
  });
  it('charges difficult terrain, refuses insufficient movement, and flood-fill agrees', () => {
    const m = map();
    m.cells[1][2] = { ...floor(), terrain: 'difficult' };
    for (const y of [0, 2])
      for (let x = 1; x <= 4; x++)
        m.cells[y][x] = {
          ...floor(),
          terrain: 'wall',
          blocksMovement: true,
          blocksSight: true,
          cover: 3,
        };
    const path = findPath(m, 'pc', 4, 1)!;
    expect(path.costFeet).toBe(20);
    m.entities[0].movementRemaining = 15;
    expect(moveEntity(m, 'pc', 4, 1)).toMatchObject({
      success: false,
      reason: 'insufficient_movement',
      needsFeet: 20,
      hasFeet: 15,
    });
    expect(getValidMoves(m, 'pc').some((p) => p.x === 4 && p.y === 1)).toBe(false);
  });
  it('does not let a large creature cross a one-cell corridor', () => {
    const m = map();
    m.entities[0] = { ...m.entities[0], size: 'large', x: 1, y: 3 };
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++)
        if (y !== 3)
          m.cells[y][x] = {
            ...floor(),
            terrain: 'wall',
            blocksMovement: true,
            blocksSight: true,
            cover: 3,
          };
    expect(findPath(m, 'pc', 5, 3)).toBeNull();
  });
  it('refuses a path and move onto an occupied destination', () => {
    const m = map();
    m.entities[1] = { ...m.entities[1], x: 4, y: 1 };
    expect(findPath(m, 'pc', 4, 1)).toBeNull();
    expect(moveEntity(m, 'pc', 4, 1)).toMatchObject({ success: false, reason: 'blocked' });
  });
  it('keeps flood-fill and weighted path reachability identical on mixed terrain', () => {
    const rand = seeded(72);
    for (let seed = 0; seed < 40; seed++) {
      const m = map();
      m.entities = [{ ...m.entities[0], x: 3, y: 3, movementRemaining: 20 }];
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 8; x++) {
          if (x === 3 && y === 3) continue;
          const roll = rand();
          if (roll < 0.18)
            m.cells[y][x] = {
              ...floor(),
              terrain: 'wall',
              blocksMovement: true,
              blocksSight: true,
              cover: 3,
            };
          else if (roll < 0.42) m.cells[y][x] = { ...floor(), terrain: 'difficult' };
        }
      const valid = new Set(getValidMoves(m, 'pc').map((p) => `${p.x},${p.y}`));
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 8; x++) {
          const path = findPath(m, 'pc', x, y);
          const pathReachable = !!path && path.costFeet <= m.entities[0].movementRemaining;
          expect(valid.has(`${x},${y}`)).toBe(pathReachable);
        }
    }
  });
});

describe('serialization and generator', () => {
  // #2016: the hero starts in the corner at (1,1) and these templates put a blocker at (3,3).
  // A Huge (3x3) token had no square within 5 ft of the hero, closed to 15 ft, and never
  // attacked. Every placed enemy must be able to walk to a square from which it can strike.
  it('a Huge enemy can always walk into melee with the hero (#2016)', () => {
    for (const environment of [
      'dungeon_room',
      'tavern',
      'forest_clearing',
      'road',
      'ruins',
      'ship_deck',
      'open_field',
      'cave',
    ] as const)
      for (const size of ['small', 'medium', 'large'] as const)
        for (const seed of [1, 2, 3, 7, 19]) {
          const map = generateMap({
            environment,
            size,
            seed,
            pcEntities: [
              {
                id: 'hero',
                x: 0,
                y: 0,
                size: 'medium',
                type: 'pc',
                speedFeet: 30,
                movementRemaining: 30,
              },
            ],
            enemyEntities: [
              {
                id: 'devil',
                x: 0,
                y: 0,
                size: 'huge',
                type: 'monster',
                speedFeet: 40,
                movementRemaining: 40,
              },
            ],
          });
          const devil = map.entities.find((entity) => entity.id === 'devil')!;
          const hero = map.entities.find((entity) => entity.id === 'hero')!;
          let inReach = getDistance(devil, hero) <= 5;
          for (let round = 1; round <= 5 && !inReach; round += 1) {
            resetMovement(map, 'devil');
            const plan = planApproach(map, 'devil', 'hero', 5)!;
            expect(plan.pathCostFeet, `${environment}/${size}/${seed}`).not.toBeNull();
            expect(moveEntity(map, 'devil', plan.destination.x, plan.destination.y).success).toBe(
              true,
            );
            inReach = plan.inReach;
          }
          expect(inReach, `${environment}/${size}/${seed}`).toBe(true);
          expect(validateGeneratedMap(map).entitiesValid).toBe(true);
        }
  });
  // #2016 follow-up: the same walk for every token size the board knows. Returns whether the
  // creature was seated, and checks it reaches melee within five rounds when it was.
  const walksIntoMelee = (
    environment: SceneSpec['environment'],
    size: 'small' | 'medium' | 'large',
    seed: number,
    creatureSize: EntitySize,
  ): void => {
    const label = `${creatureSize} ${environment}/${size}/${seed}`;
    const map = generateMap({
      environment,
      size,
      seed,
      pcEntities: [
        {
          id: 'hero',
          x: 0,
          y: 0,
          size: 'medium',
          type: 'pc',
          speedFeet: 30,
          movementRemaining: 30,
        },
      ],
      enemyEntities: [
        {
          id: 'beast',
          x: 0,
          y: 0,
          size: creatureSize,
          type: 'monster',
          speedFeet: 40,
          movementRemaining: 40,
        },
      ],
    });
    const beast = map.entities.find((entity) => entity.id === 'beast');
    const hero = map.entities.find((entity) => entity.id === 'hero');
    if (!beast || !hero) throw new Error(`${label}: not seated`);
    let inReach = getDistance(beast, hero) <= 5;
    for (let round = 1; round <= 5 && !inReach; round += 1) {
      resetMovement(map, 'beast');
      const plan = planApproach(map, 'beast', 'hero', 5);
      if (!plan) throw new Error(`${label}: no approach plan`);
      expect(plan.pathCostFeet, label).not.toBeNull();
      expect(moveEntity(map, 'beast', plan.destination.x, plan.destination.y).success).toBe(true);
      inReach = plan.inReach;
    }
    expect(inReach, label).toBe(true);
    expect(validateGeneratedMap(map).entitiesValid, label).toBe(true);
  };
  it('Large and Gargantuan enemies can always walk into melee with the hero (#2016)', () => {
    for (const creatureSize of ['large', 'gargantuan'] as const)
      for (const environment of [
        'dungeon_room',
        'tavern',
        'forest_clearing',
        'road',
        'ruins',
        'ship_deck',
        'open_field',
        'cave',
      ] as const)
        for (const size of ['small', 'medium', 'large'] as const)
          for (const seed of [1, 2, 3, 7, 19])
            walksIntoMelee(environment, size, seed, creatureSize);
  });
  it('a corridor seats every creature size and each one reaches the hero (#2016)', () => {
    // The corridor is two rows tall: a 3x3 or 4x4 token used to have no square and was dropped.
    for (const creatureSize of ['medium', 'large', 'huge', 'gargantuan'] as const)
      for (const size of ['small', 'medium', 'large'] as const)
        for (const seed of [1, 2, 3, 7, 19]) walksIntoMelee('corridor', size, seed, creatureSize);
  });
  it('names every creature it cannot fit instead of dropping it in silence (#2016)', () => {
    // A 10x10 board has an 8x8 interior: at most four 4x4 tokens, and the hero takes a corner.
    const enemies = ['g1', 'g2', 'g3', 'g4', 'g5'].map((id) => ({
      id,
      x: 0,
      y: 0,
      size: 'gargantuan' as const,
      type: 'monster' as const,
      speedFeet: 40,
      movementRemaining: 40,
    }));
    const map = generateMap({
      environment: 'open_field',
      size: 'small',
      seed: 1,
      pcEntities: [
        {
          id: 'hero',
          x: 0,
          y: 0,
          size: 'medium',
          type: 'pc',
          speedFeet: 30,
          movementRemaining: 30,
        },
      ],
      enemyEntities: enemies,
    });
    const placed = map.entities.map((entity) => entity.id);
    expect(placed).toContain('hero');
    expect(map.unseatedEntityIds?.length).toBeGreaterThan(0);
    expect([...placed, ...(map.unseatedEntityIds ?? [])].sort()).toEqual(
      ['g1', 'g2', 'g3', 'g4', 'g5', 'hero'].sort(),
    );
    expect(validateGeneratedMap(map).entitiesValid).toBe(true);
  });
  it('records no unseated creature when everyone fits', () => {
    expect(generateMap({ environment: 'tavern', size: 'medium', seed: 1 }).unseatedEntityIds).toBe(
      undefined,
    );
  });
  it('does not dig walls for an enemy that is only waiting behind another enemy (#2016)', () => {
    // Three Medium guards in a corridor: the rear two stand behind the first, which moves on its
    // own turn. The footprint check must not read the front guard as a wall and dig a lane.
    const enemies = ['a', 'b', 'c'].map((id) => ({
      id,
      x: 0,
      y: 0,
      size: 'medium' as const,
      type: 'monster' as const,
      speedFeet: 30,
      movementRemaining: 30,
    }));
    const map = generateMap({
      environment: 'corridor',
      size: 'small',
      seed: 1,
      enemyPlacement: 'guarding',
      pcEntities: [
        {
          id: 'hero',
          x: 0,
          y: 0,
          size: 'medium',
          type: 'pc',
          speedFeet: 30,
          movementRemaining: 30,
        },
      ],
      enemyEntities: enemies,
    });
    const wallsOffTheCorridor = map.cells.flatMap((row, y) =>
      row.filter((cell, x) => y > 0 && y < 3 && x > 0 && x < map.width - 1 && cell.blocksMovement),
    );
    expect(wallsOffTheCorridor).toHaveLength((map.width - 2) * 2);
    expect(map.cells[3]![4]!.blocksMovement).toBe(true);
    expect(map.cells[3]![5]!.blocksMovement).toBe(true);
  });
  it('is seeded, connected, and keeps ASCII/digest compact', () => {
    const spec = { environment: 'cave' as const, size: 'medium' as const, seed: 42 };
    const a = generateMap(spec),
      b = generateMap(spec);
    expect(a.cells).toEqual(b.cells);
    const v = validateGeneratedMap(a);
    expect(v.connected).toBe(true);
    expect(v.tacticalElements).toBeGreaterThanOrEqual(2);
    expect(v.entitiesValid).toBe(true);
    const ascii = mapToAscii(a);
    expect(ascii.split(/\s+/).length).toBeLessThanOrEqual(300);
    expect(buildTacticalDigest(a)).toContain('vs[');
  });
  it('generates each environment without putting entities on blocking cells', () => {
    for (const environment of [
      'dungeon_room',
      'cave',
      'tavern',
      'forest_clearing',
      'road',
      'ruins',
      'ship_deck',
      'open_field',
      'corridor',
    ] as const) {
      const result = validateGeneratedMap(generateMap({ environment, seed: 3 }));
      expect(result.entitiesValid).toBe(true);
      expect(result.connected).toBe(true);
    }
  });
  it('validates 50 seeds across every environment and size', () => {
    for (const environment of [
      'dungeon_room',
      'cave',
      'tavern',
      'forest_clearing',
      'road',
      'ruins',
      'ship_deck',
      'open_field',
      'corridor',
    ] as const)
      for (const size of ['small', 'medium', 'large'] as const)
        for (let seed = 1; seed <= 50; seed++) {
          const result = validateGeneratedMap(generateMap({ environment, size, seed }));
          expect(result.connected).toBe(true);
          expect(result.tacticalElements).toBeGreaterThanOrEqual(2);
          expect(result.entitiesValid).toBe(true);
        }
  });

  // #2396: the first "I attack" of The Twelve Bells was refused, "you have no line of sight": the one
  // tree of the board stood on the line.
  it('no lone tree, pillar or piece of a wall hides a foe from the hero at the start', () => {
    const creature = (id: string, type: 'pc' | 'monster', size: EntitySize) => ({
      ...{ id, type, size, x: 0, y: 0, speedFeet: 30, movementRemaining: 30 },
    });
    const sizes = ['medium', 'large', 'huge'] as const;
    for (const environment of [
      ...(['dungeon_room', 'tavern', 'forest_clearing', 'road', 'ruins', 'ship_deck'] as const),
      'open_field' as const,
    ])
      for (const size of ['small', 'medium', 'large'] as const)
        for (const enemyPlacement of [undefined, 'ambush', 'guarding', 'formation'] as const)
          for (const foes of [1, 2, 3])
            for (const foeSize of sizes) {
              const board = generateMap({
                ...{ environment, size, enemyPlacement, seed: 3 },
                pcEntities: [creature('pc', 'pc', 'medium')],
                enemyEntities: Array.from({ length: foes }, (_, i) =>
                  creature(`foe-${i}`, 'monster', i === 0 ? foeSize : 'medium'),
                ),
              });
              const where = `${environment} ${size} ${enemyPlacement} ${foes} ${foeSize}`;
              for (const foe of board.entities.filter((e) => e.type !== 'pc'))
                expect(checkLineOfSight(board, 'pc', foe.id), `${where} ${foe.id}`).toBe(true);
              const result = validateGeneratedMap(board);
              expect([where, result.connected, result.entitiesValid]).toEqual([where, true, true]);
            }
  });

  it('the tree moves aside and stays on the board', () => {
    const board = generateMap({ environment: 'road', size: 'medium', seed: 3 });
    const trees = board.cells.flat().filter((cell) => cell.decoration === 'tree');
    expect(trees).toHaveLength(2);
  });
});
