import { markDeadOnBoard } from './board-vitals.js';
import { mapActionTarget } from './combat-entry-gate.js';
import { trackCombatEvent } from './combat-events.js';
import {
  loadActiveTacticalMap,
  loadLatestTacticalMapRow,
  saveTacticalMap,
  saveTacticalMapRow,
} from './tactical-map-store.js';
import { tacticalMaps } from '../../../../db/schema/index.js';
import { and, desc, eq } from '../../../../node_modules/drizzle-orm/index.js';
import { alert } from '../../lib/alerting.js';
import { combatLogger } from '../../lib/logger.js';
import { dispatchMapAction, dispatchWithOneCorrectiveRetry } from '../../tactical/dispatch.js';
import { assignEntitySlugs } from '../../tactical/identity.js';
import { broadcastToRoom } from '../collaboration/room-manager.js';

import type { MapAction } from '../../tactical/dispatch.js';
import type { DmFactAction, MapEntity, TacticalMap } from '../../tactical/types.js';

export type { DmFactAction };

const broadcast = (sessionId: string, payload: Record<string, unknown>): void =>
  broadcastToRoom(sessionId, null as never, { ...payload, timestamp: Date.now() });

export type TacticalDelta =
  | {
      type: 'entity_moved';
      entityId: string;
      path: { x: number; y: number }[];
      movementRemaining?: number;
      forced?: boolean;
      mode?: 'shove' | 'pull' | 'teleport';
    }
  | { type: 'entity_placed'; entity: MapEntity }
  | { type: 'entity_removed'; entityId: string }
  | { type: 'cell_updated'; x: number; y: number; changes: Record<string, unknown> };

const deltaFor = (
  action: MapAction,
  result: { path?: { x: number; y: number }[] },
  entities?: MapEntity[],
): TacticalDelta => {
  if (action.action === 'move')
    return {
      type: 'entity_moved',
      entityId: action.entityId!,
      path: result.path ?? [],
      movementRemaining: entities?.find((entity) => entity.id === action.entityId)
        ?.movementRemaining,
    };
  if (action.action === 'forced_move')
    return {
      type: 'entity_moved',
      entityId: action.target,
      path: result.path ?? [],
      forced: true,
      mode: action.mode,
    };
  if (action.action === 'update_cell')
    return {
      type: 'cell_updated',
      x: action.x!,
      y: action.y!,
      changes: (action.changes ?? {}) as Record<string, unknown>,
    };
  if (action.action === 'place')
    return { type: 'entity_placed', entity: action.changes as MapEntity };
  return { type: 'entity_removed', entityId: action.entityId! };
};

/** A creature's movement changed with no step: a spell took its speed, or gave it back (#2271). */
export const broadcastMovementLeft = (
  sessionId: string,
  entityId: string,
  movementRemaining: number,
): void => broadcast(sessionId, { type: 'movement_updated', entityId, movementRemaining });

/** Common DM/player mutation path: validate with engine, persist, then publish a delta. */
export async function applyTacticalMapAction(
  sessionId: string,
  action: MapAction,
  options: { broadcast?: boolean } = {},
) {
  const map = await loadActiveTacticalMap(sessionId);
  if (!map) return { applied: false as const, action, refusal: { reason: 'no_active_map' } };
  const result = dispatchMapAction(map, action);
  if (!result.applied) return result;
  await saveTacticalMap(map);
  if (options.broadcast !== false) broadcast(sessionId, deltaFor(action, result, map.entities));
  return result;
}

export type CorrectiveMapReprompt = (refusal: Record<string, unknown>) => Promise<MapAction | null>;

/**
 * DM actions are still ordinary engine actions. One refusal may be sent back to the
 * model with its valid-move summary; a second refusal is logged/dropped, never looped.
 */
export async function applyDmTacticalActions(
  sessionId: string,
  actions: MapAction[],
  correctiveReprompt?: CorrectiveMapReprompt,
) {
  const results = [];
  const appliedDeltas: TacticalDelta[] = [];
  const degraded: Record<string, unknown>[] = [];
  let retried = false;
  for (const action of actions) {
    const retry =
      !retried && correctiveReprompt
        ? async (refusal: Record<string, unknown>) => {
            retried = true;
            return correctiveReprompt({ action, refusal });
          }
        : undefined;
    const result = await dispatchWithOneCorrectiveRetry(
      action,
      (candidate) => applyTacticalMapAction(sessionId, candidate, { broadcast: false }),
      retry,
    );
    if (result.applied) {
      const current = await loadActiveTacticalMap(sessionId);
      appliedDeltas.push(deltaFor(result.action, result, current?.entities));
    } else {
      // An unresolvable entity means the DM and the board disagree about who exists; that is
      // the failure that silently froze an entire encounter, so it is logged at error level
      // with the roster attached rather than warned about and forgotten.
      const refusalReason = (result.refusal as { reason?: string }).reason;
      const unknownEntity = refusalReason === 'unknown_entity';
      // #1779 §3: `no_active_map` is never again a silent null. The engine refusing a DM shove
      // because there is no board IS the engine watching the model fight outside an encounter —
      // the 03:25:10 signal that went unreported for a whole session. The deterministic entry
      // gate should have seated an encounter before this batch ran, so arriving here means the
      // gate did not fire, and that deserves a combat_integrity event rather than a routine
      // "dropped invalid DM map action" warning nobody reads.
      const noActiveMap = refusalReason === 'no_active_map';
      if (noActiveMap) {
        trackCombatEvent('tactical_action_without_encounter', {
          sessionId,
          action: action.action,
          entityId: mapActionTarget(action),
        });
      }
      const loud = unknownEntity || noActiveMap;
      combatLogger[loud ? 'error' : 'warn'](
        { sessionId, action, refusal: result.refusal, alert: loud },
        unknownEntity
          ? '[tactical] DM map action named an entity that is not on the board'
          : noActiveMap
            ? '[tactical] DM map action with no active encounter — combat entry gate did not fire'
            : '[tactical] dropped invalid DM map action',
      );
      if (unknownEntity) {
        // Loud, not just logged (#1680): this was previously an `alert: unknownEntity`
        // marker nobody consumed. A DM/board mismatch is exactly the kind of continuity
        // failure that otherwise looks like a normal degraded turn in prod.
        alert('tactical_unknown_entity', {
          sessionId,
          error: JSON.stringify(result.refusal),
        });
      }
      degraded.push(result.refusal);
    }
    results.push(result);
  }
  if (appliedDeltas.length)
    broadcast(sessionId, { type: 'tactical_action_queue', actions: appliedDeltas });
  if (degraded.length) {
    const line = 'A tactical effect glances off; the DM will correct the scene on its next turn.';
    const map = await loadActiveTacticalMap(sessionId);
    if (map) {
      map.pendingDmCorrection = `The prior tactical action was rejected: ${JSON.stringify(degraded)}. Acknowledge the failed effect in the fiction and do not repeat an illegal map action.`;
      await saveTacticalMap(map);
    }
    broadcast(sessionId, { type: 'tactical_degraded', text: line, reasons: degraded });
  }
  return { results, appliedDeltas, degraded };
}

/**
 * Record something the engine resolved that the DM has not been told about yet. These are
 * facts, not corrections: the DM did nothing wrong, the board simply had the final say.
 *
 * Written to the session's LATEST map row rather than its active one. A fact recorded on the
 * killing blow is written microseconds before `endCombatIfResolved` tears the board down, and
 * a channel that closes with the board is a channel that can never carry an ending. See
 * `loadLatestTacticalMapRow`.
 *
 * `approachMarker` records a melee approach that already resolved as unreachable this turn
 * (#1802): a second proposal for the same actor and target reuses that resolution instead
 * of moving again and appending a second fact. The stamp upserts by (actor, target), so a
 * re-attempt replaces the spent amount rather than duplicating the marker. Markers carry
 * no round — the map's own `round` field never advances — so they are cleared when the
 * actor's next turn starts (`resetTacticalMovementForTurn`) and when they gain fresh
 * movement (`grantTacticalDash`), which is the turn boundary.
 *
 * The fact lands on the LATEST row (the killing-blow channel), but the marker is board
 * state and belongs on the row the repeat check reads: the ACTIVE one. The two are the
 * same row in the normal flow, and the marker lands in the same save as the fact there.
 * When the latest row is a torn-down board (`row.active` false — the latest row can lag
 * the active one: both rows are re-stamped by `consumeTacticalMapContext`, and
 * `updatedAt` ties are decided by no secondary sort), the marker goes on the active
 * row instead, so a repeat proposal cannot miss it and move again. That write is
 * state-only (no `updatedAt` bump): stamping it would tie the active row with the
 * fact row saved below, and a tie makes "latest" a coin flip that can strand the
 * fact on the torn-down row forever.
 */
export async function recordDmTacticalFact(
  sessionId: string,
  fact: string,
  action?: Omit<DmFactAction, 'timestamp'>,
  resolvedPlayerSpell?: NonNullable<TacticalMap['resolvedPlayerSpells']>[number],
  approachMarker?: { actorId: string; targetId: string; movedFeet: number },
): Promise<void> {
  // A concluded fight has no active board to receive a new engine fact. This mirrors
  // `destroyTacticalCombatMap`: post-conclusion retries must not append another victory
  // instruction to the latest, already-consumed map row.
  if (!(await loadActiveTacticalMap(sessionId))) return;
  const row = await loadLatestTacticalMapRow(sessionId);
  if (!row) return;
  row.state.pendingDmFacts = [...(row.state.pendingDmFacts ?? []), fact];
  if (approachMarker) {
    const marker = approachMarker;
    const upsertMarker = (
      markers: Array<{ actorId: string; targetId: string; movedFeet: number }>,
    ) => [
      ...markers.filter(
        (entry) => !(entry.actorId === marker.actorId && entry.targetId === marker.targetId),
      ),
      marker,
    ];
    if (row.active) {
      row.state.resolvedUnreachableApproaches = upsertMarker(
        row.state.resolvedUnreachableApproaches ?? [],
      );
    } else {
      const activeMap = await loadActiveTacticalMap(sessionId);
      if (activeMap) {
        activeMap.resolvedUnreachableApproaches = upsertMarker(
          activeMap.resolvedUnreachableApproaches ?? [],
        );
        // State-only write: do NOT bump updatedAt. saveTacticalMap always stamps it,
        // and stamping it here would tie the active row with the fact row saved below
        // (both stamped in the same millisecond); a tie makes "latest" a coin flip
        // that can strand the fact on the torn-down row forever. The fact row's save
        // below is the only updatedAt bump, so it stays strictly newest.
        const { db } = await import('../../../../db/client.js');
        await db
          .update(tacticalMaps)
          .set({ state: activeMap })
          .where(and(eq(tacticalMaps.sessionId, sessionId), eq(tacticalMaps.active, true)));
      }
    }
  }
  if (resolvedPlayerSpell) {
    row.state.resolvedPlayerSpells = [
      ...(row.state.resolvedPlayerSpells ?? []).filter(
        (entry) =>
          entry.round === resolvedPlayerSpell.round &&
          entry.turnOrder === resolvedPlayerSpell.turnOrder,
      ),
      resolvedPlayerSpell,
    ];
  }
  if (action) {
    row.state.pendingDmFactActions = [
      ...(row.state.pendingDmFactActions ?? []),
      { ...action, timestamp: Date.now() },
    ];
  }
  await saveTacticalMapRow(row.rowId, row.state);
}

/**
 * How long a context batch marked out for delivery stays retrievable before it is
 * dropped as stale (#849). The context GET and the generate that confirms it are
 * seconds apart in the live turn loop; ten minutes leaves room for a lost response,
 * a browser retry and a player who stepped away mid-turn, without letting a fact
 * from an earlier round leak into a later one's narration.
 */
export const TACTICAL_DELIVERY_TTL_MS = 10 * 60 * 1000;

export async function consumeTacticalMapContext(sessionId: string): Promise<{
  map: TacticalMap | null;
  facts: string[];
  actions: DmFactAction[];
  correction: string | null;
  silentTurns: number;
  /** #849: the token the client's next generate echoes to confirm delivery. */
  deliveryToken: string | null;
}> {
  const { db } = await import('../../../../db/client.js');
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, sessionId))
      .orderBy(desc(tacticalMaps.updatedAt))
      .limit(1)
      .for('update');
    if (!row)
      return {
        map: null,
        facts: [],
        actions: [],
        correction: null,
        silentTurns: 0,
        deliveryToken: null,
      };
    const [activeRow] = row.active
      ? [row]
      : await tx
          .select()
          .from(tacticalMaps)
          .where(and(eq(tacticalMaps.sessionId, sessionId), eq(tacticalMaps.active, true)))
          .orderBy(desc(tacticalMaps.updatedAt))
          .limit(1)
          .for('update');
    const state = row.state as TacticalMap;
    const now = Date.now();
    // #849 (audit F19): this read used to delete the one-shot facts inside the
    // transaction, so a context response lost on the wire destroyed them before
    // the DM ever saw them. The batch now moves into `pendingDmDelivery` under a
    // token instead: a retry inside the TTL returns this same batch and token,
    // and the batch is deleted only by `confirmTacticalContextDelivery` — the
    // generate call echoing the token — or when the TTL lapses. New facts the
    // engine records while a batch is out stay in the pending slots and go out
    // as the next batch, so nothing waits behind a delivery it never saw.
    let delivery = state.pendingDmDelivery ?? null;
    if (delivery && delivery.expiresAt <= now) {
      delete state.pendingDmDelivery;
      delivery = null;
    }
    let facts: string[];
    let actions: DmFactAction[];
    let correction: string | null;
    let deliveryToken: string | null;
    if (delivery) {
      facts = delivery.facts;
      actions = delivery.actions;
      correction = delivery.correction;
      deliveryToken = delivery.token;
    } else {
      facts = state.pendingDmFacts ?? [];
      actions = state.pendingDmFactActions ?? [];
      correction = state.pendingDmCorrection ?? null;
      delete state.pendingDmFacts;
      delete state.pendingDmFactActions;
      delete state.pendingDmCorrection;
      if (facts.length || actions.length || correction) {
        deliveryToken = crypto.randomUUID();
        state.pendingDmDelivery = {
          token: deliveryToken,
          facts,
          actions,
          correction,
          issuedAt: now,
          expiresAt: now + TACTICAL_DELIVERY_TTL_MS,
        };
      } else {
        deliveryToken = null;
      }
    }
    const map = activeRow ? (activeRow.state as TacticalMap) : null;
    const silentTurns = map ? (facts.length ? 0 : (map.dmSilentTurns ?? 0) + 1) : 0;
    if (map) map.dmSilentTurns = silentTurns;
    assignEntitySlugs(state.entities);
    if (map) {
      assignEntitySlugs(map.entities);
      await markDeadOnBoard(map, tx);
    }
    for (const target of activeRow && activeRow.id !== row.id ? [row, activeRow] : [row]) {
      if (target.active || facts.length || actions.length || correction) {
        await tx
          .update(tacticalMaps)
          .set({ state: target.state, updatedAt: new Date() })
          .where(eq(tacticalMaps.id, target.id));
      }
    }
    return { map, facts, actions, correction, silentTurns, deliveryToken };
  });
}

/**
 * The board for the telling of a turn that the engine has just resolved (#2236): the declaration
 * was asked on the board of before, this is the board after the last action. It only reads. The
 * turn's own new facts stay pending for the next turn, because the telling carries those results
 * itself. A batch that is out and not confirmed goes along with its token: no request of this turn
 * has told it (a death save, a held fight entry and a second telling have no declaration request).
 */
export async function readTacticalMapForTelling(
  sessionId: string,
): Promise<Awaited<ReturnType<typeof consumeTacticalMapContext>>> {
  const latest = await loadLatestTacticalMapRow(sessionId);
  const map = latest?.active ? latest.state : await loadActiveTacticalMap(sessionId);
  if (map) assignEntitySlugs(map.entities);
  // The kill that is being told is as new as this board (#2253).
  if (map && latest?.active) await markDeadOnBoard(map);
  const out = latest?.state.pendingDmDelivery;
  const untold = out && out.expiresAt > Date.now() ? out : null;
  const facts = untold?.facts ?? [];
  return {
    map,
    facts,
    actions: [...(untold?.actions ?? []), ...(latest?.state.pendingDmFactActions ?? [])],
    correction: untold?.correction ?? null,
    silentTurns:
      facts.length || latest?.state.pendingDmFacts?.length ? 0 : (map?.dmSilentTurns ?? 0),
    deliveryToken: untold?.token ?? null,
  };
}

/**
 * #849: the generate call carrying a delivery token confirms the client received
 * the batch, which is what finally deletes it. A token that matches nothing (stale,
 * already confirmed, or minted by another session's read) is a no-op, so a late or
 * duplicated confirm can never clear a batch it did not carry. The confirm runs in
 * the same transaction shape as consume (row locked FOR UPDATE): a GET retried
 * while a confirm is in flight cannot resurrect the batch, and a fact the engine
 * records during the confirm lands after the lock instead of being overwritten.
 */
export async function confirmTacticalContextDelivery(
  sessionId: string,
  token: string,
): Promise<boolean> {
  const { db } = await import('../../../../db/client.js');
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(tacticalMaps)
      .where(eq(tacticalMaps.sessionId, sessionId))
      .orderBy(desc(tacticalMaps.updatedAt))
      .limit(1)
      .for('update');
    if (!row) return false;
    const state = row.state as TacticalMap;
    const delivery = state.pendingDmDelivery;
    if (!delivery || delivery.token !== token) return false;
    delete state.pendingDmDelivery;
    await tx
      .update(tacticalMaps)
      .set({ state, updatedAt: new Date() })
      .where(eq(tacticalMaps.id, row.id));
    return true;
  });
}

export async function consumeDmTacticalFacts(sessionId: string): Promise<string[]> {
  const row = await loadLatestTacticalMapRow(sessionId);
  if (!row?.state.pendingDmFacts?.length) return [];
  const facts = row.state.pendingDmFacts;
  delete row.state.pendingDmFacts;
  await saveTacticalMapRow(row.rowId, row.state);
  return facts;
}
