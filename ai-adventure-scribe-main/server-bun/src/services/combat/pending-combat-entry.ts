/**
 * #913: a combat entry the player has not confirmed yet.
 *
 * The generate gate used to attach `combat_entry_pending` and forget it. The
 * next turn proposed the same fight again, and a generate response that never
 * reached the open tab left nothing for `GET /active` or the session socket
 * to deliver. This module is the memory of that handoff: one pending entry
 * per session, replaced when the actors change, dropped when the same actors
 * are proposed again, seated on confirm or on an initiative result, and
 * expired with one visible engine line. A later gate can throw the handoff
 * away (a refused feature must not start a fight). Only the handoff that
 * remains on the reply is remembered.
 *
 * The value lives in `game_sessions.session_state` under `combatEntryPending`
 * so two server processes (SO_REUSEPORT) share it. A process-local map covers
 * tests whose `DATABASE_URL` is not a real database. Client whole-blob
 * session writes must not delete it; `enginePreservingSessionState` restores
 * the stored value the way the Action Surge mark is restored.
 */
import { randomUUID } from 'node:crypto';

import { eq, sql, type SQL } from 'drizzle-orm';

import { gameSessions } from '../../../../db/schema/index';
import { logger } from '../../lib/logger.js';

import type {
  CombatEntryPending,
  CombatEntryPlayer,
  SeatedCombatEntryOutcome,
} from './combat-entry-gate.js';

export const COMBAT_ENTRY_PENDING_KEY = 'combatEntryPending';

/**
 * #1328: hostiles the player declined to fight, by actor key.
 *
 * A decline must survive the next turn or the gate re-offers the same fight
 * the player just refused. The record lives beside the pending entry so two
 * server processes (SO_REUSEPORT) share it, and it lifts only on a new
 * hostile act by that hostile or the player's own attack (see
 * combat-entry-gate.ts). It is session-scoped: a decline in one session
 * never suppresses an offer in another.
 */
export const COMBAT_ENTRY_DECLINED_KEY = 'combatEntryDeclined';

/** How long a proposal waits for Strike or an initiative result. */
export const PENDING_ENTRY_TTL_MS = 90_000;

export const PENDING_ENTRY_EXPIRED_LINE =
  'The moment to start the fight passed. Say it again if you still mean to strike.';

export interface StoredCombatEntry {
  pending: CombatEntryPending;
  actorKey: string;
  proposedAt: number;
  /**
   * #1390: the fight-opening DM narration, held server-side as `roll_requests`
   * and never saved by the client once the player takes the combat path.
   * Seating persists it before the first combat row; the watchdog backstops
   * it. Never sent to the client: the client already holds this turn.
   */
  heldReply?: { messageId: string; text: string };
}

const memory = new Map<string, StoredCombatEntry>();
const touchedSessions = new Set<string>();

/** #1328: declined actor keys per session (process-local mirror of the row). */
const declinedMemory = new Map<string, StoredDeclined>();

interface StoredDeclined {
  actorKeys: string[];
  /** #2179: a new id each time a key goes on the list, so each "no" has its own chat line. */
  declineIds?: Record<string, string>;
}

let nowMs = (): number => Date.now();

/** Tests advance expiry without waiting. */
export function setPendingEntryClockForTests(clock: () => number): void {
  nowMs = clock;
}

function databaseReachable(): boolean {
  const url = process.env.DATABASE_URL ?? '';
  return url.startsWith('postgres') && !url.includes('test.invalid');
}

/** Sorted creature names, including the declared target. Empty when nothing was named. */
export function actorKeyOf(
  pending: Pick<CombatEntryPending, 'combatants' | 'declaredAttack'>,
): string {
  const names = new Set<string>();
  for (const combatant of pending.combatants) {
    const name = combatant.name.trim().toLocaleLowerCase();
    if (name) names.add(name);
  }
  const declared = pending.declaredAttack?.actorName?.trim().toLocaleLowerCase();
  if (declared) names.add(declared);
  return [...names].sort().join('|');
}

function parseStored(state: unknown): StoredCombatEntry | null {
  if (!state || typeof state !== 'object') return null;
  const raw = (state as Record<string, unknown>)[COMBAT_ENTRY_PENDING_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Partial<StoredCombatEntry>;
  if (typeof record.actorKey !== 'string' || typeof record.proposedAt !== 'number') return null;
  if (!record.pending || typeof record.pending !== 'object') return null;
  if (!Array.isArray(record.pending.combatants)) return null;
  return record as StoredCombatEntry;
}

async function liveDb() {
  const { db } = await import('../../../../db/client');
  return db;
}

async function readStored(sessionId: string): Promise<StoredCombatEntry | null> {
  if (!databaseReachable()) return memory.get(sessionId) ?? null;
  try {
    const db = await liveDb();
    const [row] = await db
      .select({ state: gameSessions.sessionState })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId))
      .limit(1);
    // A reachable database that has no key wins over process memory, so a
    // cleared row cannot be resurrected by a stale map entry.
    return parseStored(row?.state) ?? null;
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_PENDING_READ_FAILED', sessionId, error });
    return memory.get(sessionId) ?? null;
  }
}

async function writeStored(sessionId: string, stored: StoredCombatEntry): Promise<void> {
  memory.set(sessionId, stored);
  touchedSessions.add(sessionId);
  if (!databaseReachable()) return;
  try {
    const db = await liveDb();
    await db
      .update(gameSessions)
      .set({
        sessionState: sql`jsonb_set(COALESCE(${gameSessions.sessionState}, '{}'::jsonb), '{combatEntryPending}', ${JSON.stringify(stored)}::jsonb, true)`,
        updatedAt: new Date(),
      })
      .where(eq(gameSessions.id, sessionId));
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_PENDING_WRITE_FAILED', sessionId, error });
  }
}

async function deleteStored(sessionId: string): Promise<void> {
  memory.delete(sessionId);
  touchedSessions.add(sessionId);
  if (!databaseReachable()) return;
  try {
    const db = await liveDb();
    await db
      .update(gameSessions)
      .set({
        sessionState: sql`COALESCE(${gameSessions.sessionState}, '{}'::jsonb) - ${COMBAT_ENTRY_PENDING_KEY}`,
        updatedAt: new Date(),
      })
      .where(eq(gameSessions.id, sessionId));
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_PENDING_CLEAR_FAILED', sessionId, error });
  }
}

function expired(stored: StoredCombatEntry): boolean {
  return nowMs() - stored.proposedAt > PENDING_ENTRY_TTL_MS;
}

function parseDeclined(state: unknown): StoredDeclined | null {
  if (!state || typeof state !== 'object') return null;
  const raw = (state as Record<string, unknown>)[COMBAT_ENTRY_DECLINED_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const { actorKeys: keys, declineIds } = raw as Partial<StoredDeclined>;
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) return null;
  return { actorKeys: [...keys], declineIds: { ...declineIds } };
}

function declinedFromMemory(sessionId: string): StoredDeclined {
  const stored = declinedMemory.get(sessionId);
  return {
    actorKeys: [...(stored?.actorKeys ?? [])],
    declineIds: { ...stored?.declineIds },
  };
}

async function readDeclined(sessionId: string): Promise<StoredDeclined> {
  if (!databaseReachable()) return declinedFromMemory(sessionId);
  try {
    const db = await liveDb();
    const [row] = await db
      .select({ state: gameSessions.sessionState })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId))
      .limit(1);
    // A reachable database that has no key wins over process memory, so a
    // lifted decline cannot be resurrected by a stale map entry.
    return parseDeclined(row?.state) ?? { actorKeys: [], declineIds: {} };
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_DECLINED_READ_FAILED', sessionId, error });
    return declinedFromMemory(sessionId);
  }
}

/**
 * Change the declined record. The session row is locked from the read to the write, so two "no"s
 * at one time keep both keys (#2179).
 */
async function updateDeclined(
  sessionId: string,
  change: (declined: StoredDeclined) => StoredDeclined,
): Promise<void> {
  touchedSessions.add(sessionId);
  const inMemory = (): void => {
    declinedMemory.set(sessionId, change(declinedFromMemory(sessionId)));
  };
  if (!databaseReachable()) return inMemory();
  try {
    const db = await liveDb();
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ state: gameSessions.sessionState })
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId))
        .for('update');
      const declined = change(parseDeclined(row?.state) ?? { actorKeys: [], declineIds: {} });
      declinedMemory.set(sessionId, declined);
      await tx
        .update(gameSessions)
        .set({
          sessionState: sql`jsonb_set(COALESCE(${gameSessions.sessionState}, '{}'::jsonb), '{combatEntryDeclined}', ${JSON.stringify(declined)}::jsonb, true)`,
          updatedAt: new Date(),
        })
        .where(eq(gameSessions.id, sessionId));
    });
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_DECLINED_WRITE_FAILED', sessionId, error });
    inMemory();
  }
}

/**
 * #1328: remember that the player declined the fight with these actors.
 * An empty key declines nothing: there is nothing to match.
 */
export async function recordCombatEntryDecline(
  sessionId: string,
  actorKey: string,
  heldMessageId?: string,
): Promise<void> {
  const key = actorKey.trim();
  if (!key) return;
  await updateDeclined(sessionId, (declined) =>
    declined.actorKeys.includes(key)
      ? declined
      : {
          actorKeys: [...declined.actorKeys, key],
          declineIds: { ...declined.declineIds, [key]: randomUUID() },
        },
  );
  // #1416: a declined fight's held opening narration is cancelled, so the watchdog never publishes it.
  // A record already ready or persisted is refused by the table, which is the right outcome.
  if (heldMessageId) {
    // Imported here, not at the top: the DM persistence module is loaded only when a decline needs it.
    const { postgresDmReplyRecordStore } = await import('../dm/dm-reply-persistence.js');
    await postgresDmReplyRecordStore.transition(heldMessageId, 'cancelled');
  }
}

/**
 * #1416: whether the pending entry for these actors expired without an answer. Read-only: an
 * expired entry is not cleared here, so the caller decides what expiry means for its reply.
 */
export async function pendingEntryExpiredFor(
  sessionId: string,
  pending: Record<string, unknown>,
): Promise<boolean> {
  if (!Array.isArray(pending.combatants)) return false;
  const stored = await readStored(sessionId);
  if (!stored) return false;
  return (
    stored.actorKey === actorKeyOf(pending as unknown as CombatEntryPending) && expired(stored)
  );
}

/** #1328: the declined actor keys for this session, in record order. */
export async function readDeclinedCombatEntryActorKeys(sessionId: string): Promise<string[]> {
  return (await readDeclined(sessionId)).actorKeys;
}

/**
 * #2383: the actor keys of every "no" of this session, also of one that was lifted. The player has
 * met these creatures, and the line that says how to attack them still stands in the story.
 */
export async function readEverDeclinedActorKeys(sessionId: string): Promise<string[]> {
  const { actorKeys, declineIds } = await readDeclined(sessionId);
  return [...new Set([...actorKeys, ...Object.keys(declineIds ?? {})])];
}

/** #2179: the id of this key's "no"; none for one recorded before the id existed. */
export async function readCombatEntryDeclineId(
  sessionId: string,
  actorKey: string,
): Promise<string | undefined> {
  return (await readDeclined(sessionId)).declineIds?.[actorKey];
}

/** #1328: lift the suppression for one actor key (new hostile act, player attack). */
export async function liftCombatEntryDecline(sessionId: string, actorKey: string): Promise<void> {
  await updateDeclined(sessionId, (declined) => ({
    ...declined,
    actorKeys: declined.actorKeys.filter((key) => key !== actorKey),
  }));
}

async function broadcastPending(sessionId: string, pending: CombatEntryPending): Promise<void> {
  try {
    const { broadcastToRoom } = await import('../collaboration/room-manager.js');
    broadcastToRoom(sessionId, null, {
      type: 'combat_state_updated',
      reason: 'combat_entry_pending',
      sessionId,
      combat: null,
      combatEntryPending: pending,
      initiativeOrder: [],
      tacticalMap: null,
    });
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_PENDING_BROADCAST_FAILED', sessionId, error });
  }
}

async function postExpiredLine(
  sessionId: string,
  userId: string,
  proposedAt: number,
): Promise<void> {
  try {
    const { postEngineChatLine } = await import('../engine-chat-line.js');
    await postEngineChatLine({
      sessionId,
      userId,
      idSeed: `combat-entry-expired:${sessionId}:${proposedAt}`,
      text: PENDING_ENTRY_EXPIRED_LINE,
      context: { kind: 'combat_entry_expired' },
    });
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_PENDING_EXPIRE_LINE_FAILED', sessionId, error });
  }
}

/**
 * #2402: the DM's words that offered the fight get their row before the offer is answered: when the
 * page asks for the offer, so a reload shows them, and when nobody took it in time. The page that
 * holds the reply saves it under the same id, so there is one row. Returns the id of that row.
 */
export async function saveHeldWords(
  sessionId: string,
  userId: string,
  heldReply: StoredCombatEntry['heldReply'],
): Promise<string | null> {
  if (!heldReply) return null;
  try {
    const { publishHeldReplyAtSeating } = await import('../dm/dm-reply-persistence.js');
    const outcome = await publishHeldReplyAtSeating({ sessionId, userId, ...heldReply });
    return outcome === 'persisted' ? heldReply.messageId : null;
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_WORDS_SAVE_FAILED', sessionId, error });
    return null;
  }
}

/** #2402: the stored proposal of any age. The card can stand longer than the proposal lives. */
export const readCombatEntryOfAnyAge = readStored;

/**
 * The unexpired proposal for this session, or null. An expired proposal is
 * cleared and, when the caller knows the owner, announced in chat.
 */
export async function readPendingCombatEntry(
  sessionId: string,
  userId?: string,
): Promise<StoredCombatEntry | null> {
  const stored = await readStored(sessionId);
  if (!stored) return null;
  if (!expired(stored)) return stored;
  await deleteStored(sessionId);
  if (userId) {
    await saveHeldWords(sessionId, userId, stored.heldReply);
    await postExpiredLine(sessionId, userId, stored.proposedAt);
  }
  return null;
}

export async function clearPendingCombatEntry(sessionId: string): Promise<void> {
  await deleteStored(sessionId);
}

/**
 * Whether the same named actors are already waiting. Does not write.
 * An empty actor key is never a duplicate: there is nothing to match.
 */
export async function sameActorsAlreadyPending(
  sessionId: string,
  userId: string,
  pending: CombatEntryPending,
): Promise<boolean> {
  const actorKey = actorKeyOf(pending);
  if (!actorKey) return false;
  const existing = await readPendingCombatEntry(sessionId, userId);
  return Boolean(existing && existing.actorKey === actorKey);
}

/**
 * Remember `pending`, or report that the same actors are already waiting.
 * Prefer `sameActorsAlreadyPending` in the gate and
 * `rememberDeliveredCombatEntry` after later gates: a refusal strips the
 * handoff, and that turn must not occupy the session's one pending slot.
 */
export async function holdOrDropPending(
  sessionId: string,
  userId: string,
  pending: CombatEntryPending,
): Promise<'keep' | 'drop'> {
  if (await sameActorsAlreadyPending(sessionId, userId, pending)) return 'drop';
  const stored: StoredCombatEntry = {
    pending,
    actorKey: actorKeyOf(pending),
    proposedAt: nowMs(),
  };
  await writeStored(sessionId, stored);
  await broadcastPending(sessionId, pending);
  return 'keep';
}

/**
 * Store the handoff only when `text` still carries it. A duplicate of the
 * actors already waiting is left as it is.
 */
export async function rememberDeliveredCombatEntry(
  sessionId: string,
  userId: string,
  text: string,
): Promise<void> {
  let pending: CombatEntryPending | undefined;
  try {
    const parsed = JSON.parse(text) as { combat_entry_pending?: CombatEntryPending };
    if (
      parsed?.combat_entry_pending &&
      typeof parsed.combat_entry_pending === 'object' &&
      Array.isArray(parsed.combat_entry_pending.combatants)
    ) {
      pending = parsed.combat_entry_pending;
    }
  } catch {
    return;
  }
  if (!pending) return;
  if (await sameActorsAlreadyPending(sessionId, userId, pending)) return;
  const stored: StoredCombatEntry = {
    pending,
    actorKey: actorKeyOf(pending),
    proposedAt: nowMs(),
  };
  await writeStored(sessionId, stored);
  await broadcastPending(sessionId, pending);
}

/**
 * #1390: carry the held fight-opening narration on the stored entry, so
 * seating can persist it before the first combat row. The pending object
 * comes from a parsed envelope (model output), so a malformed one attaches
 * nothing. Attaches only to the entry for the same actors: a concurrent turn
 * for different actors must not inherit this turn's narration. Returns
 * false when nothing was waiting for these actors.
 */
export type HeldReplyAttachResult =
  | { attached: true }
  | {
      attached: false;
      reason: 'invalid_pending' | 'no_pending_entry' | 'entry_expired' | 'actor_mismatch';
    };

/**
 * #1416: says why nothing was attached, so the log line can name the cause. `no_pending_entry`
 * (nothing stored) and `actor_mismatch` (a different turn's fight) are normal; `entry_expired`
 * means the player took too long to answer the offer.
 */
export async function attachHeldReplyToPendingEntry(
  sessionId: string,
  pending: CombatEntryPending,
  heldReply: { messageId: string; text: string },
): Promise<HeldReplyAttachResult> {
  if (!pending || !Array.isArray(pending.combatants))
    return { attached: false, reason: 'invalid_pending' };
  // readStored, not readPendingCombatEntry: an expired entry attaches nothing,
  // and this must not fire the expired line in the middle of a generate turn.
  const stored = await readStored(sessionId);
  if (!stored) return { attached: false, reason: 'no_pending_entry' };
  if (expired(stored)) return { attached: false, reason: 'entry_expired' };
  if (stored.actorKey !== actorKeyOf(pending)) return { attached: false, reason: 'actor_mismatch' };
  await writeStored(sessionId, { ...stored, heldReply });
  return { attached: true };
}

/**
 * The d20 in an initiative result the player sent as their turn.
 * "Initiative: 16 (nat 14+2)" yields 14. A sentence that merely contains the
 * word does not seat a fight.
 */
export function initiativeRollFromPlayerInput(input: string | null | undefined): number | null {
  if (!input || !/initiative\s*:/i.test(input)) return null;
  const natural = input.match(/\bnat(?:ural)?\s+(\d{1,2})\b/i);
  const direct = input.match(/initiative\s*:\s*(\d{1,2})\b/i);
  const digits = natural?.[1] ?? direct?.[1];
  if (!digits) return null;
  const roll = Number(digits);
  return roll >= 1 && roll <= 20 ? roll : null;
}

/** Remove the handoff from a generate body after this turn seated it. */
export function withoutCombatEntryPending(text: string): string {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return text;
    delete parsed.combat_entry_pending;
    parsed.combat_transition = 'none';
    return JSON.stringify(parsed);
  } catch {
    return text;
  }
}

/**
 * Seat the stored proposal with the player's initiative die. Returns null when
 * nothing is waiting or an encounter is already active.
 */
export async function seatStoredPendingEntry(params: {
  sessionId: string;
  userId: string;
  player: CombatEntryPlayer;
  playerInitiativeRoll: number;
}): Promise<SeatedCombatEntryOutcome | null> {
  const stored = await readPendingCombatEntry(params.sessionId, params.userId);
  if (!stored) return null;
  const { seatCombatEntry } = await import('./combat-entry-gate.js');
  const { combatEntryGateDeps } = await import('./combat-entry-gate-deps.js');
  const outcome = await seatCombatEntry(
    {
      sessionId: params.sessionId,
      userId: params.userId,
      player: params.player,
      combatants: stored.pending.combatants,
      sceneSpec: stored.pending.sceneSpec,
      sceneSpecSynthesized: stored.pending.sceneSpecSynthesized,
      trigger: stored.pending.trigger,
      detail: stored.pending.detail,
      playerInitiativeRoll: params.playerInitiativeRoll,
      declaredAttack: stored.pending.declaredAttack,
      seatingHint: stored.pending.seatingHint,
      // #1390: the held fight-opening narration rides the stored entry.
      ...(stored.heldReply ? { heldReply: stored.heldReply } : {}),
    },
    combatEntryGateDeps,
  );
  if (outcome) await clearPendingCombatEntry(params.sessionId);
  return outcome;
}

/** Drop every in-process proposal and decline, and the rows this process wrote. Route tests share a session id. */
export async function resetPendingCombatEntries(): Promise<void> {
  const sessions = [...touchedSessions];
  memory.clear();
  declinedMemory.clear();
  touchedSessions.clear();
  if (!databaseReachable()) return;
  const db = await liveDb();
  for (const sessionId of sessions) {
    try {
      await db
        .update(gameSessions)
        .set({
          sessionState: sql`COALESCE(${gameSessions.sessionState}, '{}'::jsonb) - ${COMBAT_ENTRY_PENDING_KEY} - ${COMBAT_ENTRY_DECLINED_KEY}`,
          updatedAt: new Date(),
        })
        .where(eq(gameSessions.id, sessionId));
    } catch {
      // The suite is tearing down; a vanished row is already clear.
    }
  }
}

/**
 * Client `session_state` writes replace the blob. The pending combat entry
 * and the #1328 decline record are engine-owned, so the live row's values
 * win. `merged` is the Action Surge preservation expression; this wraps it
 * and does not rewrite that SQL.
 */
export function enginePreservingSessionState(merged: SQL): SQL {
  const stored = sql`${gameSessions.sessionState} -> ${COMBAT_ENTRY_PENDING_KEY}`;
  const validStored = sql`jsonb_typeof(${stored}) = 'object'
    AND jsonb_typeof(${stored} -> 'actorKey') = 'string'
    AND jsonb_typeof(${stored} -> 'proposedAt') = 'number'`;
  const pendingPreserved = sql`CASE WHEN ${validStored}
    THEN (${merged} - ${COMBAT_ENTRY_PENDING_KEY}) || jsonb_build_object(${COMBAT_ENTRY_PENDING_KEY}::text, ${stored})
    ELSE ${merged} - ${COMBAT_ENTRY_PENDING_KEY} END`;
  const declinedStored = sql`${gameSessions.sessionState} -> ${COMBAT_ENTRY_DECLINED_KEY}`;
  const validDeclined = sql`jsonb_typeof(${declinedStored}) = 'object'
    AND jsonb_typeof(${declinedStored} -> 'actorKeys') = 'array'`;
  return sql`CASE WHEN ${validDeclined}
    THEN (${pendingPreserved} - ${COMBAT_ENTRY_DECLINED_KEY}) || jsonb_build_object(${COMBAT_ENTRY_DECLINED_KEY}::text, ${declinedStored})
    ELSE ${pendingPreserved} - ${COMBAT_ENTRY_DECLINED_KEY} END`;
}
