/**
 * #913: one in-flight seating for a pending entry.
 *
 * The generate handler and the open tab's poll can both see the same proposal.
 * Each used to confirm, roll initiative, and POST /enter on its own. The second
 * confirmation declined the first card, and the second POST was refused because
 * the encounter already existed. The first caller runs the prompts. A later
 * caller for the same actors waits for that result.
 */
import type { AIResponse } from '@/services/ai/shared/types';
import type { CombatEntryOutcome } from '@/services/combat/combat-entry-confirmation-bridge';

import { confirmCombatEntry } from '@/hooks/ai/combat-entry-hold';
import { toast } from '@/hooks/use-toast';
import { SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import {
  dropEntryInitiative,
  requestPlayerInitiativeRoll,
  type PlayerRollOutcome,
} from '@/services/combat/player-roll-bridge';
import { reportDismissedInitiative } from '@/services/combat/seated-player-initiative';
import {
  type CombatEntryPayload,
  type CombatEntryPlayerPayload,
} from '@/services/combat/structured-combat-payload';
import { userDataApi } from '@/services/user-data-api';

export type DeliverableCombatEntry = NonNullable<AIResponse['combat_entry_pending']> & {
  seatingHint?: CombatEntryPayload['seatingHint'];
};

export type CombatEntryDeliveryResult =
  /** `lineShown`: the server posted the declined line, so the tab says nothing more (#2179). */
  | { kind: 'declined'; lineShown?: boolean }
  /** #1678: a newer entry card replaced this one. Not a decline; the newer card owns the entry. */
  | { kind: 'replaced' }
  | { kind: 'seated'; entryPayload: unknown; encounterId: string }
  | { kind: 'already-seated'; encounterId: string };

const COMBAT_ENTRY_FAILURE_NOTICE = 'Combat entry failed. No encounter was seated.';

type DeliveryArgs = {
  sessionId: string;
  pending: DeliverableCombatEntry;
  player: CombatEntryPlayerPayload;
  playerMessage?: string;
  /** The player already chose Strike before the DM was called. */
  entryConfirmed?: boolean;
  signal?: AbortSignal;
  confirm?: () => Promise<CombatEntryOutcome>;
  rollInitiative?: () => Promise<PlayerRollOutcome>;
};

let inflight: { key: string; promise: Promise<CombatEntryDeliveryResult> } | null = null;
/**
 * The hold already asked, and this turn will pass `entryConfirmed`. The poll
 * must not open a second Strike card while generate is still in flight.
 */
const confirmedTurns = new Set<string>();
/**
 * Bumped when a turn confirms, so a poll result from the previous fight is not
 * handed to the next one. The same actors inside the remember window used to
 * reuse the old decline or the old encounter (#913).
 */
const turnEpoch = new Map<string, number>();

export function markCombatEntryTurnConfirmed(sessionId: string): void {
  confirmedTurns.add(sessionId);
  turnEpoch.set(sessionId, (turnEpoch.get(sessionId) ?? 0) + 1);
}

export function combatEntryTurnConfirmed(sessionId: string): boolean {
  return confirmedTurns.has(sessionId);
}

/**
 * The poll can finish confirm, initiative, and `/enter` while generate is still
 * hung. A later handler call for this same turn must see that seated result and
 * resolve the opening attack. A fresh call would get 409 and skip it. A later
 * turn, even against the same names, does not receive it.
 */
const remembered = new Map<
  string,
  { at: number; epoch: number; promise: Promise<CombatEntryDeliveryResult> }
>();
const REMEMBERED_DELIVERY_MS = 130_000;

export function clearCombatEntryTurnConfirmed(sessionId: string): void {
  confirmedTurns.delete(sessionId);
  for (const key of remembered.keys()) {
    if (key.startsWith(`${sessionId}:`)) remembered.delete(key);
  }
}

function rememberedDelivery(
  key: string,
  sessionId: string,
): Promise<CombatEntryDeliveryResult> | null {
  const row = remembered.get(key);
  if (!row) return null;
  const epoch = turnEpoch.get(sessionId) ?? 0;
  if (Date.now() - row.at > REMEMBERED_DELIVERY_MS || row.epoch !== epoch) {
    remembered.delete(key);
    return null;
  }
  return row.promise;
}

type PlayerSource = () => CombatEntryPlayerPayload | null;
let playerSource: PlayerSource | null = null;
const playerSourceListeners = new Set<() => void>();

/** The playing session registers the character the poll seats with. */
export function registerCombatEntryPlayerSource(source: PlayerSource): () => void {
  playerSource = source;
  for (const listener of playerSourceListeners) listener();
  return () => {
    if (playerSource !== source) return;
    playerSource = null;
    for (const listener of playerSourceListeners) listener();
  };
}

export function currentCombatEntryPlayer(): CombatEntryPlayerPayload | null {
  return playerSource?.() ?? null;
}

export function onCombatEntryPlayerSourceChange(listener: () => void): () => void {
  playerSourceListeners.add(listener);
  return () => {
    playerSourceListeners.delete(listener);
  };
}

export function combatEntryActorKey(pending: DeliverableCombatEntry): string {
  return pending.combatants
    .map((combatant) => combatant.name.trim().toLocaleLowerCase())
    .filter(Boolean)
    .sort()
    .join('|');
}

function enterBody(args: DeliveryArgs, d20: number | null): CombatEntryPayload {
  return {
    combatants: args.pending.combatants,
    sceneSpec: args.pending.sceneSpec,
    player: args.player,
    ...(args.pending.declaredAttack ? { declaredAttack: args.pending.declaredAttack } : {}),
    ...(args.pending.seatingHint ? { seatingHint: args.pending.seatingHint } : {}),
    ...(d20 === null ? {} : { playerInitiativeRoll: d20 }),
  };
}

async function encounterIdFromActive(sessionId: string): Promise<string | null> {
  if (typeof userDataApi.getActiveCombat !== 'function') return null;
  const active = await userDataApi.getActiveCombat(sessionId);
  if (!active.ok) return null;
  const body = (await active.json().catch(() => null)) as {
    combat?: { id?: unknown; encounter?: { id?: unknown } } | null;
  } | null;
  // GET /active returns CombatState: the id lives on combat.encounter, not combat.
  const nested = body?.combat?.encounter?.id;
  if (typeof nested === 'string') return nested;
  return typeof body?.combat?.id === 'string' ? body.combat.id : null;
}

/** The refusals whose sentence is written for the player. Any other text of the server is not shown. */
const REFUSALS_FOR_THE_PLAYER = new Set(['hero_dead']);

/**
 * #2359: the server starts no fight for a dead hero. He reads why, and the story shows that he has
 * fallen: `MessageHandler` hears the event, and `isTerminalDefeatError` knows the error, as when the
 * server refuses a dead hero's message. Any other refusal gives null.
 */
async function deadHeroRefusal(sessionId: string, response: Response): Promise<Error | null> {
  if (response.status !== 422) return null;
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    details?: { reason?: unknown } | null;
  } | null;
  if (!REFUSALS_FOR_THE_PLAYER.has(body?.details?.reason as string)) return null;
  if (typeof body?.error !== 'string') return null;
  toast({ title: 'No fight', description: body.error });
  // STORY_ENDED_EVENT of `use-held-entry-recovery.ts`; no summary means that the hero fell.
  window.dispatchEvent(
    new CustomEvent('session-story-ended', { detail: { sessionId, summary: null } }),
  );
  return Object.assign(new Error(body.error), {
    name: 'CombatEntryFailedError',
    status: 409,
    payload: { ...body, terminalState: 'party_defeated' },
  });
}

async function runDelivery(args: DeliveryArgs): Promise<CombatEntryDeliveryResult> {
  // A fight already on the board does not get another Strike card. The poll
  // reaches this after the handler has seated; the handler's own late call
  // joins the remembered poll result above and never gets here.
  const alreadySeated = await encounterIdFromActive(args.sessionId);
  if (alreadySeated) {
    dropEntryInitiative();
    return { kind: 'already-seated', encounterId: alreadySeated };
  }
  const outcome: CombatEntryOutcome =
    args.entryConfirmed === true
      ? 'confirmed'
      : await (
          args.confirm ?? (() => confirmCombatEntry(args.pending, args.player, args.playerMessage))
        )();
  // #1678: a replaced card is not a decline. Declining here would clear the server's pending
  // entry, which is now the newer card's, and record a decline for its actor.
  if (outcome === 'replaced') return { kind: 'replaced' };
  if (outcome === 'declined') {
    const response = await userDataApi.declinePendingCombatEntry?.(args.sessionId);
    const body = (await response?.json?.().catch(() => null)) as { declinedLine?: unknown } | null;
    return { kind: 'declined', ...(body?.declinedLine === true ? { lineShown: true } : {}) };
  }
  const initiative = await (
    args.rollInitiative ??
    (() =>
      requestPlayerInitiativeRoll({
        actorLabel: args.player.name,
        initiativeModifier: args.player.initiativeModifier,
      }))
  )();
  const payload = enterBody(args, initiative.d20);
  const enterResponse = args.signal
    ? await userDataApi.enterCombat(args.sessionId, payload, args.signal)
    : await userDataApi.enterCombat(args.sessionId, payload);
  if (!enterResponse.ok) {
    if (enterResponse.status === 401) throw new SessionExpiredError();
    if (enterResponse.status === 409) {
      const encounterId = await encounterIdFromActive(args.sessionId);
      if (encounterId) {
        await userDataApi.declinePendingCombatEntry?.(args.sessionId);
        return { kind: 'already-seated', encounterId };
      }
    }
    logger.warn('[CombatEntry] server refused explicit entry', { status: enterResponse.status });
    const heroIsDead = await deadHeroRefusal(args.sessionId, enterResponse);
    if (heroIsDead) throw heroIsDead;
    throw Object.assign(new Error(COMBAT_ENTRY_FAILURE_NOTICE), {
      name: 'CombatEntryFailedError',
      status: enterResponse.status,
    });
  }
  const entryPayload = await enterResponse.json().catch(() => null);
  const encounterId =
    typeof (entryPayload as { encounter?: { id?: unknown } } | null)?.encounter?.id === 'string'
      ? (entryPayload as { encounter: { id: string } }).encounter.id
      : args.sessionId;
  reportDismissedInitiative(initiative, entryPayload, args.player);
  return { kind: 'seated', entryPayload, encounterId };
}

/**
 * Seat this proposal once. A second call for the same actors shares the first
 * call. A poll that already finished is remembered so the generate handler,
 * which passes its own `confirm`, still receives that seated result.
 */
export function startCombatEntryDelivery(args: DeliveryArgs): Promise<CombatEntryDeliveryResult> {
  const key = `${args.sessionId}:${combatEntryActorKey(args.pending)}`;
  if (inflight?.key === key) return inflight.promise;
  if (args.confirm) {
    const prior = rememberedDelivery(key, args.sessionId);
    if (prior) {
      // The handler for this turn takes the poll result. The next call confirms again.
      remembered.delete(key);
      return prior;
    }
  }
  const promise = runDelivery(args).finally(() => {
    if (inflight?.promise === promise) inflight = null;
  });
  inflight = { key, promise };
  // Only the poll (no handler closures) is remembered. The handler's own call
  // must stay uncached so unit tests can enter twice in one process.
  if (!args.confirm) {
    remembered.set(key, {
      at: Date.now(),
      epoch: turnEpoch.get(args.sessionId) ?? 0,
      promise,
    });
  }
  return promise;
}
