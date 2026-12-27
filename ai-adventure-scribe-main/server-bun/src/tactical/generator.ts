import ROT from 'rot-js';

import { checkLineOfSight, entityFootprint, getDistance, placeEntity } from './engine';
import { assignEntitySlugs } from './identity';

import type { Cell, MapEntity, Point, SceneSpec, TacticalMap } from './types';

const dims = { small: [10, 10], medium: [14, 12], large: [20, 16] } as const;
const floor = (): Cell => ({
  terrain: 'floor',
  blocksMovement: false,
  blocksSight: false,
  cover: 0,
  elevation: 0,
});
const wall = (): Cell => ({
  terrain: 'wall',
  blocksMovement: true,
  blocksSight: true,
  cover: 3,
  elevation: 0,
});
const feature = (terrain: Cell['terrain'], decoration?: string): Cell => ({
  terrain,
  blocksMovement: terrain === 'wall' || terrain === 'pit' || terrain === 'water',
  blocksSight: terrain === 'wall',
  cover: terrain === 'wall' ? 3 : terrain === 'obscured' ? 0 : 1,
  elevation: 0,
  decoration,
});
const table = (): Cell => ({
  terrain: 'difficult',
  blocksMovement: true,
  blocksSight: false,
  cover: 1,
  elevation: 0,
  decoration: 'table',
});
const tree = (): Cell => ({
  terrain: 'obscured',
  blocksMovement: true,
  blocksSight: true,
  cover: 1,
  elevation: 0,
  decoration: 'tree',
});
class Random {
  private state: number;
  constructor(seed: number) {
    this.state = seed || 1;
  }
  next() {
    this.state = (this.state * 1664525 + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }
  int(n: number) {
    return Math.floor(this.next() * n);
  }
}
const pointKey = (p: Point) => `${p.x},${p.y}`;

function reachable(map: TacticalMap, start: Point): Set<string> {
  const seen = new Set<string>(),
    queue = [start];
  while (queue.length) {
    const p = queue.shift()!;
    if (
      seen.has(pointKey(p)) ||
      p.x < 0 ||
      p.y < 0 ||
      p.x >= map.width ||
      p.y >= map.height ||
      map.cells[p.y][p.x].blocksMovement
    )
      continue;
    seen.add(pointKey(p));
    for (const dy of [-1, 0, 1])
      for (const dx of [-1, 0, 1]) if (dx || dy) queue.push({ x: p.x + dx, y: p.y + dy });
  }
  return seen;
}
function carveTo(map: TacticalMap, from: Point, to: Point) {
  let { x, y } = from;
  while (x !== to.x || y !== to.y) {
    map.cells[y][x] = floor();
    if (x !== to.x) x += Math.sign(to.x - x);
    if (y !== to.y) y += Math.sign(to.y - y);
  }
  map.cells[y][x] = floor();
}
const MELEE_REACH_FEET = 5;

/**
 * Whether the entity's footprint fits at an origin, counting only what stays put: walls, the
 * map's edge and the PCs. Other enemies move on their own turns, so they are not walls here.
 */
function fitsBoard(
  map: TacticalMap,
  entity: MapEntity,
  pcCells: Set<string>,
  origin: Point,
): boolean {
  return entityFootprint({ ...entity, ...origin }).every(
    (c) =>
      c.x >= 0 &&
      c.y >= 0 &&
      c.x < map.width &&
      c.y < map.height &&
      !map.cells[c.y][c.x].blocksMovement &&
      !pcCells.has(pointKey(c)),
  );
}

/** Every origin the entity's whole footprint can walk to from where it stands. */
function footprintReachable(
  map: TacticalMap,
  entity: MapEntity,
  pcCells: Set<string>,
): Set<string> {
  const seen = new Set<string>([pointKey(entity)]),
    queue: Point[] = [{ x: entity.x, y: entity.y }];
  for (let p = queue.shift(); p; p = queue.shift())
    for (const dy of [-1, 0, 1])
      for (const dx of [-1, 0, 1]) {
        const next = { x: p.x + dx, y: p.y + dy };
        if (seen.has(pointKey(next)) || !fitsBoard(map, entity, pcCells, next)) continue;
        seen.add(pointKey(next));
        queue.push(next);
      }
  return seen;
}

/**
 * #2016: `reachable` above walks single cells, so it passes boards a Large or Huge token
 * cannot use. The hero starts in the corner and most templates put a blocker at (3,3): a
 * 3x3 token then has no square within 5 ft of the hero, closes to 15 ft, and never attacks.
 * When an enemy's footprint cannot reach any square in melee with a PC, clear a
 * footprint-wide lane to the nearest interior one, preferring the square that needs the
 * fewest cells cleared. Boards where it already can are left exactly as they were.
 */
function ensureMeleeSquare(map: TacticalMap, enemy: MapEntity): void {
  const pcs = map.entities.filter((e) => e.type === 'pc');
  if (!pcs.length) return;
  const pcCells = new Set(pcs.flatMap(entityFootprint).map(pointKey));
  const reach = footprintReachable(map, enemy, pcCells);
  const inMelee = (origin: Point): boolean =>
    pcs.some((pc) => getDistance({ ...enemy, ...origin }, pc) <= MELEE_REACH_FEET);
  for (const key of reach) {
    const [x, y] = key.split(',').map(Number);
    if (inMelee({ x, y })) return;
  }
  const n = Math.sqrt(entityFootprint(enemy).length);
  const blocked = (origin: Point): number =>
    entityFootprint({ ...enemy, ...origin }).filter((c) => map.cells[c.y][c.x].blocksMovement)
      .length;
  const steps = (p: Point): number => Math.max(Math.abs(p.x - enemy.x), Math.abs(p.y - enemy.y));
  let target: Point | null = null;
  for (let y = 1; y + n <= map.height - 1; y++)
    for (let x = 1; x + n <= map.width - 1; x++) {
      const origin = { x, y };
      const footprint = entityFootprint({ ...enemy, ...origin });
      if (footprint.some((c) => pcCells.has(pointKey(c))) || !inMelee(origin)) continue;
      if (
        !target ||
        steps(origin) < steps(target) ||
        (steps(origin) === steps(target) && blocked(origin) < blocked(target))
      )
        target = origin;
    }
  if (!target) return;
  let { x, y } = enemy;
  while (true) {
    for (const c of entityFootprint({ ...enemy, x, y }))
      if (map.cells[c.y][c.x].blocksMovement) map.cells[c.y][c.x] = floor();
    if (x === target.x && y === target.y) break;
    x += Math.sign(target.x - x);
    y += Math.sign(target.y - y);
  }
}

/**
 * #2396: the first "I attack" of a fight was refused, "you have no line of sight", because the
 * template's one tree stood on the line between the hero's corner and the foe. A thing that stands
 * alone and hides a foe from the first hero moves up to two squares aside; it goes when no such
 * square is free. The walls of a cave and a corridor stay: there the foe is behind a corner.
 */
function openFirstSight(map: TacticalMap, loneBlockers: Point[]): void {
  const hero = map.entities.find((e) => e.type === 'pc');
  const foes = map.entities.filter((e) => e.type !== 'pc');
  if (!hero) return;
  const hidden = () => foes.filter((foe) => !checkLineOfSight(map, hero.id, foe.id)).length;
  const allReached = () => {
    const reach = reachable(map, hero);
    return foes.every((foe) => reach.has(pointKey(foe)));
  };
  if (hidden() === 0) return;
  // All out first, then each one back: on its own square when that hides nobody, else beside it.
  const blockers = loneBlockers.map((at) => ({ at, cell: map.cells[at.y][at.x] }));
  for (const { at } of blockers) map.cells[at.y][at.x] = floor();
  const least = hidden();
  const taken = new Set(map.entities.flatMap(entityFootprint).map(pointKey));
  for (const { at, cell } of blockers) {
    const steps = (p: Point): number => Math.max(Math.abs(p.x - at.x), Math.abs(p.y - at.y));
    const spots: Point[] = [];
    for (let y = Math.max(1, at.y - 2); y <= Math.min(map.height - 2, at.y + 2); y++)
      for (let x = Math.max(1, at.x - 2); x <= Math.min(map.width - 2, at.x + 2); x++)
        if (map.cells[y][x].terrain === 'floor' && !taken.has(`${x},${y}`)) spots.push({ x, y });
    for (const p of spots.sort((one, two) => steps(one) - steps(two))) {
      map.cells[p.y][p.x] = cell;
      if (hidden() === least && allReached()) break;
      map.cells[p.y][p.x] = floor();
    }
  }
}

function tacticalElements(map: TacticalMap) {
  return map.cells.flat().filter((c) => c.decoration || c.terrain !== 'floor').length;
}
function candidates(map: TacticalMap, entity: MapEntity, desired: Point, rng: Random): Point[] {
  const cells: Point[] = [];
  for (let y = 1; y < map.height - 1; y++)
    for (let x = 1; x < map.width - 1; x++) {
      const copy = { ...entity, x, y };
      if (
        entityFootprint(copy).every(
          (p) => map.cells[p.y]?.[p.x] && !map.cells[p.y][p.x].blocksMovement,
        )
      )
        cells.push({ x, y });
    }
  return cells.sort(
    (a, b) =>
      Math.max(Math.abs(a.x - desired.x), Math.abs(a.y - desired.y)) -
        Math.max(Math.abs(b.x - desired.x), Math.abs(b.y - desired.y)) || rng.next() - 0.5,
  );
}

/**
 * #2016: a template can leave no open space wide enough for a big token (corridor is two rows
 * tall, so a 3x3 or 4x4 creature had no candidate and was silently left off the board). Clear
 * a footprint-sized space instead: the interior origin with the fewest walls to clear, then
 * nearest the wanted spot, and never on top of a token already placed. Undefined only when
 * every interior origin overlaps another token.
 */
function clearSpaceFor(map: TacticalMap, entity: MapEntity, desired: Point): Point | undefined {
  const n = Math.sqrt(entityFootprint(entity).length);
  const taken = new Set(map.entities.flatMap(entityFootprint).map(pointKey));
  let best: { origin: Point; blocked: number; distance: number } | undefined;
  for (let y = 1; y + n <= map.height - 1; y++)
    for (let x = 1; x + n <= map.width - 1; x++) {
      const footprint = entityFootprint({ ...entity, x, y });
      if (footprint.some((c) => taken.has(pointKey(c)))) continue;
      const blocked = footprint.filter((c) => map.cells[c.y][c.x].blocksMovement).length;
      const distance = Math.max(Math.abs(x - desired.x), Math.abs(y - desired.y));
      if (!best || blocked < best.blocked || (blocked === best.blocked && distance < best.distance))
        best = { origin: { x, y }, blocked, distance };
    }
  if (!best) return undefined;
  for (const c of entityFootprint({ ...entity, ...best.origin }))
    if (map.cells[c.y][c.x].blocksMovement) map.cells[c.y][c.x] = floor();
  return best.origin;
}

/** Hybrid deterministic builder. The spec selects intent; all coordinates remain deterministic code. */
export function generateMap(spec: SceneSpec): TacticalMap {
  const [width, height] = dims[spec.size ?? 'medium'];
  const rng = new Random(spec.seed ?? 1);
  ROT.RNG.setSeed(spec.seed ?? 1);
  const map: TacticalMap = {
    id: spec.id ?? `tactical-${spec.seed ?? 1}`,
    sessionId: spec.sessionId ?? '',
    width,
    height,
    cells: Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) =>
        x === 0 || y === 0 || x === width - 1 || y === height - 1 ? wall() : floor(),
      ),
    ),
    entities: [],
    round: 1,
    sceneDescription: spec.sceneDescription ?? spec.environment,
  };
  if (spec.environment === 'cave') {
    const cave = new ROT.Map.Cellular(width, height);
    cave.randomize(0.46);
    for (let i = 0; i < 5; i++) cave.create();
    cave.create((x, y, value) => {
      map.cells[y][x] = value ? wall() : floor();
    });
    map.cells[1][1] = floor();
  }
  const loneBlockers: Point[] = [];
  const add = (x: number, y: number, c: Cell) => {
    if (!(x > 0 && y > 0 && x < width - 1 && y < height - 1)) return;
    map.cells[y][x] = c;
    if (c.blocksSight && spec.environment !== 'corridor') loneBlockers.push({ x, y });
  };
  const templates: Record<string, () => void> = {
    dungeon_room: () => {
      add(Math.floor(width / 2), Math.floor(height / 2), feature('wall', 'pillar'));
      add(2, 2, feature('difficult', 'rubble'));
    },
    tavern: () => {
      add(3, 3, table());
      add(4, 3, table());
      add(width - 4, height - 4, feature('difficult', 'barrel'));
    },
    forest_clearing: () => {
      add(3, 3, tree());
      add(width - 4, 3, tree());
      add(3, height - 4, feature('difficult', 'brush'));
    },
    road: () => {
      add(3, 3, tree());
      add(width - 4, height - 4, tree());
    },
    ruins: () => {
      add(3, 3, wall());
      add(width - 4, 3, wall());
      add(Math.floor(width / 2), height - 4, feature('difficult', 'rubble'));
    },
    ship_deck: () => {
      add(Math.floor(width / 2), 3, wall());
      add(3, height - 3, feature('difficult', 'crate'));
    },
    open_field: () => {
      add(3, 3, feature('difficult', 'boulder'));
      add(width - 4, height - 4, feature('difficult', 'boulder'));
    },
    corridor: () => {
      for (let y = 1; y < height - 1; y++)
        for (let x = 1; x < width - 1; x++)
          if (y !== Math.floor(height / 2) && y !== Math.floor(height / 2) - 1) add(x, y, wall());
      add(Math.floor(width / 2), Math.floor(height / 2), {
        ...floor(),
        terrain: 'door_closed',
        blocksMovement: true,
        blocksSight: true,
        cover: 3,
        decoration: 'door',
      });
    },
  };
  (templates[spec.environment] ?? templates.open_field)();
  const pcs = spec.pcEntities?.length
    ? spec.pcEntities
    : [
        {
          id: 'pc-1',
          x: 1,
          y: 1,
          size: 'medium',
          type: 'pc',
          speedFeet: 30,
          movementRemaining: 30,
        } as MapEntity,
      ];
  const enemies = spec.enemyEntities?.length
    ? spec.enemyEntities
    : [
        {
          id: 'monster-1',
          x: width - 2,
          y: height - 2,
          size: 'medium',
          type: 'monster',
          speedFeet: 30,
          movementRemaining: 30,
        } as MapEntity,
      ];
  // Slugs are minted over the whole roster at once: only here are duplicate names visible,
  // so three roaches become shadow-roach-1..3 rather than shadow-roach plus two suffixes.
  assignEntitySlugs([...pcs, ...enemies]);
  // Skipping occupied cells matters as much here as for enemies: every PC after the first
  // used to lose its placement silently and then be missing from the roster the DM addresses.
  const unseated: string[] = [];
  for (const pc of pcs) {
    const positions = candidates(map, pc, { x: 1, y: 1 }, rng);
    const p = positions.find(
      (p) => !map.entities.some((e) => entityFootprint(e).some((c) => c.x === p.x && c.y === p.y)),
    );
    const at = p ?? clearSpaceFor(map, pc, { x: 1, y: 1 });
    if (!at || !placeEntity(map, { ...pc, ...at })) unseated.push(pc.id);
  }
  const entry = map.entities[0] ? { x: map.entities[0].x, y: map.entities[0].y } : { x: 1, y: 1 };
  // #2514: 2-3 hostiles are placed at sensible, non-stacked distances from
  // each other. Previously 'guarding' stacked them in a tight line one cell
  // apart at the centre and 'formation' walked straight back along a row, so
  // pack encounters read as a conga line. Spread them around their
  // placement anchor and prefer candidate cells at least two cells away from
  // every already-placed hostile, falling back to any footprint-free cell
  // (small maps, large footprints) when no spread candidate exists.
  const placedHostiles: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < enemies.length; i++) {
    const desired =
      spec.enemyPlacement === 'formation'
        ? { x: width - 2 - i * 2, y: Math.floor(height / 2) }
        : spec.enemyPlacement === 'guarding'
          ? {
              x: Math.floor(width / 2) + (i - (enemies.length - 1) / 2) * 2,
              y: Math.floor(height / 2),
            }
          : { x: width - 2 - i * 2, y: height - 2 - i };
    const positions = candidates(map, enemies[i], desired, rng);
    const footprintFree = (p: { x: number; y: number }) =>
      !map.entities.some((e) =>
        entityFootprint(e).some((c) => {
          const candidate = entityFootprint({ ...enemies[i], x: p.x, y: p.y });
          return candidate.some((cc) => cc.x === c.x && cc.y === c.y);
        }),
      );
    const spread = positions.find(
      (p) =>
        footprintFree(p) &&
        placedHostiles.every(
          (other) => Math.max(Math.abs(p.x - other.x), Math.abs(p.y - other.y)) >= 2,
        ),
    );
    // #2016: the old last resort was any origin outside another token. Its footprint could
    // still overlap one, which placeEntity refuses, so the creature was dropped in silence.
    const p = spread ?? positions.find(footprintFree) ?? clearSpaceFor(map, enemies[i], desired);
    if (p && placeEntity(map, { ...enemies[i], ...p })) placedHostiles.push({ x: p.x, y: p.y });
    else unseated.push(enemies[i].id);
  }
  if (unseated.length) map.unseatedEntityIds = unseated;
  // Guarantee each enemy can be reached from entry, including cellular cave islands.
  for (const enemy of map.entities.filter((e) => e.type !== 'pc'))
    if (!reachable(map, entry).has(pointKey({ x: enemy.x, y: enemy.y })))
      carveTo(map, entry, { x: enemy.x, y: enemy.y });
  openFirstSight(map, loneBlockers);
  for (const enemy of map.entities.filter((e) => e.type !== 'pc')) ensureMeleeSquare(map, enemy);
  if (tacticalElements(map) < 2) {
    add(2, 2, feature('difficult', 'cover'));
    add(width - 3, height - 3, feature('difficult', 'cover'));
  }
  return map;
}

export function validateGeneratedMap(map: TacticalMap): {
  connected: boolean;
  tacticalElements: number;
  entitiesValid: boolean;
} {
  const entry = map.entities.find((e) => e.type === 'pc');
  const reach = entry ? reachable(map, { x: entry.x, y: entry.y }) : new Set<string>();
  return {
    connected: map.entities
      .filter((e) => e.type !== 'pc')
      .every((e) => reach.has(pointKey({ x: e.x, y: e.y }))),
    tacticalElements: tacticalElements(map),
    entitiesValid: map.entities.every((e) =>
      entityFootprint(e).every((p) => map.cells[p.y]?.[p.x] && !map.cells[p.y][p.x].blocksMovement),
    ),
  };
}
