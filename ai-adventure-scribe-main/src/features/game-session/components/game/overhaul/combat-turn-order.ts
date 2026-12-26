import {
  facingName,
  rosterEntryForParticipant,
} from '../../../../../../shared/engine-display-name';
import { entityFootprint } from '../../tactical/tactical-map-state';

import type { TacticalEntity } from '../../tactical/tactical-map-state';
import type { CombatEncounter } from '@/types/combat-encounter';
import type { CombatParticipant } from '@/types/combat-participants';

import { isHostileParticipantType } from '@/services/combat/engine-result-card';
import { participantMarks } from '@/services/combat/participant-marks';
import { participantVital } from '@/services/combat/participant-vital';

export type TurnActorState = 'acted' | 'now' | 'waiting' | 'down';

export interface TurnActor {
  id: string;
  name: string;
  initials: string;
  initiative: number | null;
  isPlayer: boolean;
  isEnemy: boolean;
  /** A player on the floor with death saves owed: their turn is the save, nothing else (#2518). */
  isDying: boolean;
  /**
   * Authoritative vital state for this actor; stable/dead are never treated as dying. Optional
   * so hand-built summaries from before #1431 keep compiling; the live summary always sets it.
   */
  vitalState?: 'standing' | 'dying' | 'stable' | 'dead';
  /** Current HP carried for the transient HP-only fallback, bound to this actor only. */
  currentHitPoints?: number;
  /** Whether this actor already spent their action this turn (#85 copy: "action used"). */
  actionTaken: boolean;
  attackSwingsRemaining?: number;
  /** What lies on this actor: "Held", "Bane", "Prone" (#2271). */
  marks?: string[];
  state: TurnActorState;
}

export interface CombatTurnSummary {
  round: number;
  actors: TurnActor[];
  /** One-based: `Turn 1 of 2`. */
  turn: number;
  active: TurnActor;
  /** `Next: Captain Sarah Reeves.` or `Next: The Scholar starts round 3.` */
  nextLine: string;
}

const ARTICLES = new Set(['the', 'a', 'an']);

/** First letters of the first two significant words (#85): a leading article doesn't count. */
const initialsOf = (name: string): string => {
  const words = name.split(/\s+/).filter(Boolean);
  while (words.length > 1 && ARTICLES.has(words[0].toLowerCase())) words.shift();
  return words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('');
};

/**
 * One pass through the initiative order is a round. Who has acted is read off the order: everyone
 * ahead of the turn holder has, everyone behind has not (#2417).
 *
 * TODO (#2249): read getCurrentTurnInfo() here once it lands, instead of the raw encounter
 * state. Until then the encounter's turn pointer is the one turn source (#85).
 */
export function summarizeCombatTurn(
  encounter: Pick<
    CombatEncounter,
    'currentRound' | 'currentTurnParticipantId' | 'participants'
  > | null,
): CombatTurnSummary | null {
  if (!encounter?.participants.length || !encounter.currentTurnParticipantId) return null;
  // `currentTurnParticipantId` indexes the participants still in the order, so only they count.
  const inOrder = encounter.participants.filter((participant) => participant.isActive !== false);
  const roster = inOrder.map(rosterEntryForParticipant);
  // Both the authoritative mapper and the local reducer keep participants in turn order.
  // Sorting their displayed initiative again can disagree with the server's persisted pointer.
  const ordered = inOrder;
  const activeIndex = ordered.findIndex(
    (participant) => participant.id === encounter.currentTurnParticipantId,
  );
  if (activeIndex < 0) return null;
  const actors = ordered.map<TurnActor>((participant, index) => {
    const name = facingName(undefined, participant.id, roster);
    // A dead creature shows as down, not as "acted": the inline tracker read its state off the
    // initiative position alone, so a kill kept showing "Acted" and the "N of M have acted"
    // count stayed wrong (#223 CB-007). Players go through participantVital; monsters die at
    // 0 HP with no death saves (2014 5e), so `isDead` or 0 HP is the marker.
    const isDown =
      participant.isDead === true ||
      (participant.participantType !== 'player' && participant.currentHitPoints <= 0);
    return {
      id: participant.id,
      name,
      initials: initialsOf(name),
      initiative: participant.initiative ?? null,
      isPlayer: participant.participantType === 'player',
      isEnemy: isHostileParticipantType(participant.participantType),
      isDying: participantVital(participant) === 'dying',
      vitalState: participantVital(participant),
      currentHitPoints: participant.currentHitPoints,
      actionTaken: participant.actionTaken === true,
      attackSwingsRemaining: participant.attackSwingsRemaining,
      marks: participantMarks(participant).map(({ label }) => label),
      state: isDown
        ? 'down'
        : index < activeIndex
          ? 'acted'
          : index === activeIndex
            ? 'now'
            : 'waiting',
    };
  });
  // Token labels are unique (#85): a second actor with the same initials gets a number, so two
  // "TH" tokens never sit side by side.
  const usedInitials = new Map<string, number>();
  for (const actor of actors) {
    const count = (usedInitials.get(actor.initials) ?? 0) + 1;
    usedInitials.set(actor.initials, count);
    if (count > 1) actor.initials = `${actor.initials}${count}`;
  }
  const round = encounter.currentRound;
  const last = activeIndex === actors.length - 1;
  return {
    round,
    actors,
    turn: activeIndex + 1,
    active: actors[activeIndex],
    nextLine: last
      ? `Next: ${actors[0].name} starts round ${round + 1}.`
      : `Next: ${actors[activeIndex + 1].name}.`,
  };
}

export type CombatTurnBusy = 'casting' | 'acting' | null;

/**
 * How many combatants have acted this round. Read off the actor states, not the turn position:
 * a dead creature shows as down, not acted, so it must not count (#223 CB-007).
 */
export function actedCount(summary: CombatTurnSummary): number {
  return summary.actors.filter((actor) => actor.state === 'acted').length;
}

export interface NearestEnemy {
  name: string;
  feet: number;
}

/**
 * The nearest live enemy to the player, in feet (#85, #153). It follows the engine's rule
 * (player-move-line.ts and getDistance in tactical/engine.ts): the distance is the nearest cell
 * of one footprint to the nearest cell of the other, Chebyshev x 5 ft. Only live hostiles count:
 * not the player, not an ally or friend, above 0 HP, conscious, not dead and still in the fight.
 * Positions and sizes come from the map when it is given (`entities`), else from the
 * participant's own position as a medium creature. No position, no distance.
 */
export function nearestEnemyDistanceFeet(
  encounter: Pick<CombatEncounter, 'participants'> | null,
  entities: ReadonlyArray<{
    id: string;
    x: number;
    y: number;
    size: TacticalEntity['size'];
  }> = [],
): NearestEnemy | null {
  if (!encounter) return null;
  const roster = encounter.participants
    .filter((participant) => participant.isActive !== false)
    .map(rosterEntryForParticipant);
  const player = encounter.participants.find(
    (participant) => participant.participantType === 'player' && participant.isActive !== false,
  );
  const placeOf = (
    participant: CombatParticipant,
  ): { x: number; y: number; size: TacticalEntity['size'] } | null => {
    const onMap = entities.find((entity) => entity.id === participant.id);
    if (onMap) return { x: onMap.x, y: onMap.y, size: onMap.size };
    // With a map, only what stands on it counts, as the engine's distance does.
    if (entities.length > 0) return null;
    return participant.position
      ? { x: participant.position.x, y: participant.position.y, size: 'medium' }
      : null;
  };
  const here = player ? placeOf(player) : null;
  if (!player || !here) return null;
  let best: NearestEnemy | null = null;
  for (const enemy of encounter.participants) {
    if (
      enemy.participantType === 'player' ||
      enemy.isActive === false ||
      enemy.isDead === true ||
      enemy.currentHitPoints <= 0 ||
      enemy.isUnconscious === true ||
      isAllyDisposition(enemy.disposition)
    ) {
      continue;
    }
    const there = placeOf(enemy);
    if (!there) continue;
    const feet = footprintDistanceFeet(here, there);
    if (best === null || feet < best.feet) {
      best = { name: facingName(undefined, enemy.id, roster), feet };
    }
  }
  return best;
}

/** Allies and friends never count as the nearest enemy (engine: isLiveHostile, #153). */
function isAllyDisposition(disposition: string | undefined): boolean {
  const text = (disposition ?? '').toLowerCase();
  return text.includes('ally') || text.includes('friend');
}

/** Nearest cell of one footprint to the nearest cell of the other, in feet (5 ft a square). */
function footprintDistanceFeet(
  a: { x: number; y: number; size: TacticalEntity['size'] },
  b: { x: number; y: number; size: TacticalEntity['size'] },
): number {
  const fa = entityFootprint(a.size);
  const fb = entityFootprint(b.size);
  let nearest = Number.POSITIVE_INFINITY;
  for (let ax = a.x; ax < a.x + fa; ax++)
    for (let ay = a.y; ay < a.y + fa; ay++)
      for (let bx = b.x; bx < b.x + fb; bx++)
        for (let by = b.y; by < b.y + fb; by++)
          nearest = Math.min(nearest, Math.max(Math.abs(ax - bx), Math.abs(ay - by)));
  return nearest * 5;
}

/**
 * Whether this actor is down, read from its own authoritative state (#1431). Stable and dead
 * actors are never dying, and a standing actor with positive HP is never dying even when the
 * global `playerDown` flag belongs to a different player. `playerDown` is only the legacy
 * fallback for a hand-built actor that carries no authoritative state.
 */
export function actorIsDying(actor: TurnActor, playerDown = false): boolean {
  if (!actor.isPlayer) return false;
  if (actor.vitalState === 'stable' || actor.vitalState === 'dead') return false;
  if (actor.isDying || actor.vitalState === 'dying') return true;
  if (actor.vitalState === 'standing') {
    return actor.currentHitPoints !== undefined ? actor.currentHitPoints <= 0 : playerDown;
  }
  return playerDown;
}

/**
 * The bar's title line (#85 copy table), with the in-flight overrides kept: a sheet cast
 * still reads `Casting…`, an enemy holding a turn being answered still reads as acting.
 */
export function turnBarTitle(
  summary: CombatTurnSummary,
  busy: CombatTurnBusy,
  playerDown = false,
): string {
  const { active } = summary;
  if (actorIsDying(active, playerDown)) return 'You are down';
  if (busy === 'casting' && active.isPlayer) return 'Casting…';
  if (busy && !active.isPlayer) return `${active.name} is acting…`;
  return active.isPlayer ? 'Your turn' : `${active.name}'s turn`;
}

/** The bar's sub line (#85 copy table): the round plus what the turn means. */
export function turnBarSub(
  summary: CombatTurnSummary,
  enemyDistance: NearestEnemy | null,
  playerDown = false,
): string {
  const { active, round } = summary;
  if (actorIsDying(active, playerDown)) return '0 HP · roll a death saving throw';
  if (active.isPlayer && (active.attackSwingsRemaining ?? 0) > 0) {
    const remaining = active.attackSwingsRemaining!;
    return `Round ${round} · ${remaining} ${remaining === 1 ? 'attack' : 'attacks'} remaining`;
  }
  if (active.isPlayer && active.actionTaken) {
    return `Round ${round} · action used · bonus action and movement left`;
  }
  if (active.isPlayer) {
    return enemyDistance
      ? `Round ${round} · ${enemyDistance.name} is ${enemyDistance.feet} ft away`
      : `Round ${round}`;
  }
  return `Round ${round} · waiting for ${active.name}`;
}
