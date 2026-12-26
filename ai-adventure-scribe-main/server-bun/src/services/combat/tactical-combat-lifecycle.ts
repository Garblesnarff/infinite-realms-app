import {
  deactivateTacticalMap,
  loadActiveTacticalMap,
  loadLatestTacticalMapRow,
  saveTacticalMap,
} from './tactical-map-store.js';
import { displayNameOf } from '../../../../shared/engine-display-name';
import { combatLogger } from '../../lib/logger.js';
import { resetMovement } from '../../tactical/engine.js';
import { generateMap } from '../../tactical/generator.js';
import { tacticalSizeForParticipant } from '../../tactical/participant-size.js';
import { seatEntityWithinReach, type CombatSeatingHint } from '../../tactical/seating.js';
import { broadcastToRoom } from '../collaboration/room-manager.js';

import type { EntitySize, SceneSpec, TacticalMap } from '../../tactical/types.js';

type Participant = {
  id: string;
  name: string;
  participantType: string;
  speed: number;
  /** Player-facing name when it differs from `name` (bestiary heading, #2398). */
  displayName?: string | null;
  /** Stored attack profile; carries the bestiary `displayName` when the row has no column value. */
  monsterAttack?: unknown;
};

const broadcast = (sessionId: string, payload: Record<string, unknown>): void => {
  broadcastToRoom(sessionId, null as never, { ...payload, timestamp: Date.now() });
};

/** Converts initiative records into tactical entities without inventing new IDs. */
export async function createTacticalCombatMap(
  sessionId: string,
  participants: Participant[],
  sceneSpec: SceneSpec,
  participantSizes: Record<string, EntitySize> = {},
  seatingHint?: CombatSeatingHint,
): Promise<TacticalMap> {
  const existing = await loadActiveTacticalMap(sessionId);
  if (existing) return existing;
  const entities = participants.map((participant) => ({
    id: participant.id,
    name: participant.name,
    // The board is what every later name resolution reads (session entity index, AoE,
    // dispatch): carry the name the cards show, or a target named by it cannot resolve (#876).
    displayName: displayNameOf(participant) ?? undefined,
    x: 0,
    y: 0,
    size: tacticalSizeForParticipant(participant, participantSizes[participant.id]),
    type: participant.participantType === 'player' ? ('pc' as const) : ('monster' as const),
    speedFeet: participant.speed || 30,
    movementRemaining: participant.speed || 30,
  }));
  const map = generateMap({
    ...sceneSpec,
    id: crypto.randomUUID(),
    sessionId,
    pcEntities: entities.filter((entity) => entity.type === 'pc'),
    enemyEntities: entities.filter((entity) => entity.type !== 'pc'),
  });
  if (map.unseatedEntityIds?.length)
    combatLogger.warn({
      event: 'COMBAT_ENTITY_UNSEATED',
      msg: 'COMBAT_ENTITY_UNSEATED',
      sessionId,
      environment: sceneSpec.environment,
      entityIds: map.unseatedEntityIds,
    });
  const sceneOverridesConversationalSeating =
    sceneSpec.enemyPlacement === 'ambush' || sceneSpec.enemyPlacement === 'formation';
  if (seatingHint && !sceneOverridesConversationalSeating) {
    const player = map.entities.find((entity) => entity.type === 'pc');
    const seated = player ? seatEntityWithinReach(map, seatingHint.targetId, player.id, 5) : null;
    combatLogger.info({
      event: 'COMBAT_SEATING_DISTANCE',
      msg: 'COMBAT_SEATING_DISTANCE',
      targetId: seatingHint.targetId,
      target: seatingHint.targetLabel,
      playerId: player?.id,
      distanceFeet: seated?.distanceFeet ?? null,
      reason: seated ? seatingHint.reason : 'no_cell',
    });
  }
  // Facts are session-scoped and live on the latest map row, so a new board would otherwise
  // strand the previous fight's ending on a row nothing reads again. The most common shape of
  // that is precisely the one this wave exists to fix: last hostile falls, combat ends, the DM
  // starts the next encounter before it has narrated the last one's final blow.
  const previous = await loadLatestTacticalMapRow(sessionId);
  if (previous?.state.pendingDmFacts?.length)
    map.pendingDmFacts = [...previous.state.pendingDmFacts];
  if (previous?.state.pendingDmFactActions?.length)
    map.pendingDmFactActions = [...previous.state.pendingDmFactActions];
  if (previous?.state.pendingDmCorrection)
    map.pendingDmCorrection = previous.state.pendingDmCorrection;
  await saveTacticalMap(map);
  broadcast(sessionId, { type: 'map_created', map });
  return map;
}

export async function resetTacticalMovementForTurn(
  sessionId: string,
  entityId: string,
): Promise<TacticalMap | null> {
  const map = await loadActiveTacticalMap(sessionId);
  if (!map) return map;
  // #1802: a new turn for this actor also clears its already-resolved unreachable
  // approaches. The marker is the turn-scoped key, and this is the turn boundary:
  // the actor's next proposal after this call takes the normal path. The clear runs
  // even when the entity is not on the map, so a re-placed actor starts fresh; the
  // save rides the same call as the movement reset.
  const markersCleared =
    !!map.resolvedUnreachableApproaches?.length &&
    map.resolvedUnreachableApproaches.some((marker) => marker.actorId === entityId);
  if (markersCleared)
    map.resolvedUnreachableApproaches = map.resolvedUnreachableApproaches!.filter(
      (marker) => marker.actorId !== entityId,
    );
  const movementReset = resetMovement(map, entityId);
  const mover = map.entities.find((entity) => entity.id === entityId);
  if (mover) {
    // Lazy: this file loads in suites with no database. A held or netted creature has speed 0 (#2271).
    const { movementAtTurnStart } = await import('./spell-effects.js');
    mover.movementRemaining = await movementAtTurnStart(entityId, mover.speedFeet);
  }
  if (!movementReset && !markersCleared) return map;
  await saveTacticalMap(map);
  broadcast(sessionId, { type: 'entity_moved', entityId, path: [], movementReset });
  return map;
}

export async function grantTacticalDash(
  sessionId: string,
  entityId: string,
): Promise<TacticalMap | null> {
  const map = await loadActiveTacticalMap(sessionId);
  const entity = map?.entities.find((candidate) => candidate.id === entityId);
  if (!map || !entity) return map;
  const { speedIsZero } = await import('./spell-effects.js');
  const gained = (await speedIsZero(entityId)) ? 0 : entity.speedFeet;
  entity.movementRemaining += gained;
  // #1802: fresh movement is a fresh approach — the marker's premise (the movement budget
  // is spent) no longer holds, so the actor's already-resolved unreachable approaches clear
  // here too. Without this, a bonus-action Dash after a failed approach (proposals spend
  // no action) would re-propose into a movement-only answer despite the new movement.
  if (map.resolvedUnreachableApproaches?.length)
    map.resolvedUnreachableApproaches = map.resolvedUnreachableApproaches.filter(
      (marker) => marker.actorId !== entityId,
    );
  await saveTacticalMap(map);
  broadcast(sessionId, {
    type: 'movement_updated',
    entityId,
    movementRemaining: entity.movementRemaining,
  });
  // Keep the distance on the authoritative result (after the persisted map write) so the
  // action-bar transcript can show what Dash actually added without inventing a value.
  const dashResult = map as TacticalMap & {
    movementGainedFeet: number;
    engineRows: Array<{ kind: 'dash'; movementGainedFeet: number }>;
  };
  dashResult.movementGainedFeet = gained;
  dashResult.engineRows = [{ kind: 'dash', movementGainedFeet: gained }];
  return dashResult;
}

export async function destroyTacticalCombatMap(sessionId: string): Promise<void> {
  if (!(await loadActiveTacticalMap(sessionId))) return;
  await deactivateTacticalMap(sessionId);
  broadcast(sessionId, { type: 'map_destroyed' });
}
