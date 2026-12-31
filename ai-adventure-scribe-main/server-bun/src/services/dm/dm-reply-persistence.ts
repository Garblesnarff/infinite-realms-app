/* eslint-disable max-lines -- the boundary, the written text, the fallback and the watchdog. */
/**
 * Server-owned persistence of the DM reply that /v1/llm/generate just produced (#2218).
 *
 * On 2026-08-26 a stranger's first DM reply was generated (731 output tokens in `ai_usage`) and
 * never reached `dialogue_history`: the browser was the only writer of DM narration, so anything
 * that stopped it between generation and `sendMessage` — a closed tab, a failed save rolled back
 * off the screen, a reply withheld behind a roll prompt — lost the reply with no trace.
 *
 * The engine now writes the reply it generated before the response leaves the server, as a
 * provisional row under an id the client reserved for this turn. The client renders and saves
 * under that same id, and `SessionMessageService.addMessages` replaces a provisional row in place,
 * so a live tab still ends with exactly one row carrying the client's final text, while a dead
 * tab leaves the server's copy instead of nothing.
 *
 * Only turns the client would render early are persisted here — the same boundary
 * `use-ai-response` draws for `suppressRender`. A roll-request, combat-entry or in-combat turn can
 * still be resolved by the engine after generation, and its declaration prose may describe an
 * outcome the dice have not decided (#2139), so those stay client-persisted. They are the turns
 * the watchdog below reports on when no DM row follows.
 */

import { dedupeDmOptions, stripOptionsRepeatedInText } from './dm-response-schema.js';
import { suspectsFabricatedOutcome } from '../../../../shared/narration-harm.js';
import { logger } from '../../lib/logger.js';

import type { CombatEntryPending } from '../combat/combat-entry-gate.js';
import type { SQL } from 'drizzle-orm';

// Database imports stay inside the functions, as in combat-intent-roster.ts: /v1/llm/generate
// imports this module, and its route contract tests load without an application database.

/** How long after a non-persisted generation a DM row must exist before it is reported. */
export const DM_REPLY_WATCHDOG_MS = 120_000;

/** Marks a server-written row the client may replace with its final text. */
export const PROVISIONAL_DM_CONTEXT_KEY = 'provisional';

export type DmReplySkipReason =
  | 'unparsed_envelope'
  | 'empty_text'
  | 'roll_requests'
  | 'combat_start'
  | 'combat_entry_pending'
  | 'combat_actions'
  | 'unverified_harm_claim'
  | 'client_in_combat'
  | 'client_cancellable';

const nonEmptyArray = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/**
 * Whether this envelope is a turn the client renders as soon as it is parsed. Returns the reason
 * it is not, so the log line can say which boundary held the reply back.
 */
export function dmReplySkipReason(
  envelope: Record<string, unknown> | null,
  { narrationGated = true }: { narrationGated?: boolean } = {},
): DmReplySkipReason | null {
  if (!envelope) return 'unparsed_envelope';
  if (typeof envelope.text !== 'string' || !envelope.text.trim()) return 'empty_text';
  if (nonEmptyArray(envelope.roll_requests)) return 'roll_requests';
  if (envelope.combat_transition === 'start') return 'combat_start';
  if (envelope.combat_entry_pending) return 'combat_entry_pending';
  if (nonEmptyArray(envelope.combat_actions) || nonEmptyArray(envelope.combatants)) {
    return 'combat_actions';
  }
  // The client withholds a reply like this until its narration gate has ruled on it (#2373), so
  // the provisional copy is not written either; the client saves the reply it keeps. The gate
  // does not run on a roll-result turn (the engine's lines are the account of it), so the
  // client says when it will not, and the detector is skipped here too.
  // #2320: nor does it run on a turn with a campaign ending or story damage, and /generate clears
  // each of them before the save when the engine did not apply it. One that is still here is the
  // engine's fact, and withholding its page would lose the story's last page to a reload.
  const engineApplied = Boolean(envelope.campaign_ending || envelope.damage);
  if (
    narrationGated &&
    !engineApplied &&
    suspectsFabricatedOutcome(envelope.text, { playerMayHaveActed: true })
  ) {
    return 'unverified_harm_claim';
  }
  return null;
}

/**
 * The text the client would show for this envelope before its own post-processing: narration
 * followed by the lettered options, exactly as `use-ai-response` builds the early message.
 */
export function provisionalDmText(envelope: Record<string, unknown>): string {
  // #864: same dedupe parseDmResponse applies to the returned envelope, so a
  // provisional row that outlives its tab shows each offered choice once.
  const options = Array.isArray(envelope.options)
    ? dedupeDmOptions(
        envelope.options.filter((option): option is string => typeof option === 'string'),
      )
    : [];
  // #864 reopened: same text reconciliation as parseDmResponse — the choices
  // can also sit inside the narration text this function appends them to.
  const text = stripOptionsRepeatedInText(String(envelope.text ?? ''), options).trim();
  return options.length > 0 ? `${text}\n\n${options.join('\n')}` : text;
}

export interface PersistDmReplyParams {
  userId: string;
  sessionId: string;
  messageId: string;
  envelope: Record<string, unknown> | null;
  /** The client saw no active encounter when it sent the turn. */
  clientInCombat?: boolean;
  /** The client will run its narration gate on this turn. Absent means it will. */
  narrationGated?: boolean;
  /** The client may cancel this sheet-cast turn after generation, so do not keep provisional prose. */
  holdProse?: boolean;
}

export interface PersistDmReplyResult {
  persisted: boolean;
  reason?: DmReplySkipReason | 'write_failed';
}

/**
 * #2402: the DM's words that offer a fight, with no roll asked for. The client shows them, and drops
 * them once the fight is seated, so without this they are in no row and leave the player's page.
 * They wait on the stored offer: seating writes them before the first combat row, a decline cancels
 * them. The generate route does the same for a reply that also asks for a roll (#1390).
 */
async function holdFightOpening(params: PersistDmReplyParams): Promise<void> {
  if (!params.envelope) return;
  const text = provisionalDmText(params.envelope);
  try {
    const { attachHeldReplyToPendingEntry } = await import('../combat/pending-combat-entry.js');
    await postgresDmReplyRecordStore.insertHeld({
      id: params.messageId,
      sessionId: params.sessionId,
      userId: params.userId,
      text,
      envelope: params.envelope,
    });
    const attach = await attachHeldReplyToPendingEntry(
      params.sessionId,
      params.envelope.combat_entry_pending as CombatEntryPending,
      { messageId: params.messageId, text },
    );
    if (!attach.attached) {
      logger.info({
        msg: 'DM_REPLY_HELD_NOT_ATTACHED',
        sessionId: params.sessionId,
        messageId: params.messageId,
        reason: attach.reason,
      });
    }
  } catch (error) {
    logger.warn({
      msg: 'DM_REPLY_HELD_ATTACH_FAILED',
      sessionId: params.sessionId,
      messageId: params.messageId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Write the provisional DM row for a turn, or say why not. Never throws: a failed write must not
 * cost the player the reply the route is about to return.
 */
export async function persistGeneratedDmReply(
  params: PersistDmReplyParams,
): Promise<PersistDmReplyResult> {
  const reason = params.holdProse
    ? 'client_cancellable'
    : params.clientInCombat
      ? 'client_in_combat'
      : dmReplySkipReason(params.envelope, { narrationGated: params.narrationGated });
  if (reason === 'combat_entry_pending') await holdFightOpening(params);
  if (reason || !params.envelope)
    return { persisted: false, reason: reason ?? 'unparsed_envelope' };

  try {
    const { SessionMessageService } = await import('../session/session-message-service.js');
    await SessionMessageService.addMessage(
      {
        id: params.messageId,
        sessionId: params.sessionId,
        speakerType: 'dm',
        message: provisionalDmText(params.envelope),
        context: {
          emotion: 'neutral',
          intent: 'response',
          combat_transition: 'none',
          [PROVISIONAL_DM_CONTEXT_KEY]: true,
        },
      },
      params.userId,
    );
    return { persisted: true };
  } catch (error) {
    logger.error({
      msg: 'DM_REPLY_SERVER_PERSIST_FAILED',
      sessionId: params.sessionId,
      messageId: params.messageId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { persisted: false, reason: 'write_failed' };
  }
}

export interface DmReplyWatchdogParams {
  sessionId: string;
  messageId: string;
  reason: string;
  generatedAt: Date;
  /** The envelope the turn generated, for the server-side fallback write (#783). */
  envelope?: Record<string, unknown> | null;
  /** Owner of the session, for the fallback write's ownership check (#783). */
  userId?: string;
  delayMs?: number;
  /** Test seam: whether this turn's DM row was written (by id). */
  hasDmRow?: (messageId: string) => Promise<boolean>;
  /** #1390: test seam for whether the fight this reply opened is live. */
  hasActiveEncounter?: (sessionId: string, userId: string, generatedAt?: Date) => Promise<boolean>;
  /** #1390: test seam for the session's declined actor keys. */
  declinedActorKeys?: (sessionId: string) => Promise<string[]>;
  /**
   * #1416: the durable record for a held combat-entry reply. When given, the record decides
   * whether the reply is published, so the watchdog no longer depends on a live encounter.
   * Absent (non-combat turns, unit tests), the legacy fallback below runs unchanged.
   */
  replyRecords?: DmReplyRecordStore;
  /** #1416: test seam for the row write a `ready` record publishes through. */
  writeReplyRow?: (record: DmReplyRecord) => Promise<void>;
  /** #1416: test seam for what a held reply's fight and entry facts read as. */
  heldReplyDeps?: HeldReplyDeps;
}

/**
 * #1390: whether the fight this reply opened is live — an active encounter
 * that began after this turn was generated. An already-live fight from
 * before the turn is not the fight this reply opened, and without a
 * generation time there is nothing to compare against, so both read as no
 * fight. A lookup failure also reads as no fight, so the fallback keeps
 * today's skip rather than resurrecting prose for a fight nobody confirmed.
 */
async function defaultHasActiveEncounter(
  sessionId: string,
  userId: string,
  generatedAt?: Date,
): Promise<boolean> {
  if (!generatedAt) return false;
  // #1416: three outcomes read as "no fight" but mean different things, so each logs its own line.
  let encounter: { startedAt: Date } | null | undefined;
  try {
    const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
    encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
  } catch (error) {
    logger.warn({
      msg: 'DM_REPLY_ENCOUNTER_LOOKUP_FAILED',
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
  if (!encounter) {
    logger.info({ msg: 'DM_REPLY_ENCOUNTER_ENDED', sessionId, reason: 'no_active_encounter' });
    return false;
  }
  if (encounter.startedAt.getTime() <= generatedAt.getTime()) {
    logger.info({ msg: 'DM_REPLY_ENCOUNTER_ENDED', sessionId, reason: 'predates_turn' });
    return false;
  }
  return true;
}

/**
 * #1390: the session's declined actor keys, for the bypass's decline guard.
 * No catch here by design: a failed read propagates to the bypass branch,
 * which keeps the skip — uncertainty must not resurrect a refused fight.
 */
async function defaultDeclinedActorKeys(sessionId: string): Promise<string[]> {
  const { readDeclinedCombatEntryActorKeys } = await import('../combat/pending-combat-entry.js');
  return await readDeclinedCombatEntryActorKeys(sessionId);
}

/**
 * #1390: normalized combatant names from a held envelope, for the decline
 * guard. The pending entry's combatants win; a combat_start envelope has
 * only its own combatants. Broader than the actor key on purpose: a name
 * shared with a declined fight blocks the bypass (safe direction — the
 * narration stays missing, as today, rather than contradicting a refusal).
 */
function combatantNames(envelope: Record<string, unknown>): string[] {
  const pending = envelope.combat_entry_pending;
  const fromPending =
    pending && typeof pending === 'object'
      ? (pending as Record<string, unknown>).combatants
      : undefined;
  const raw = Array.isArray(fromPending)
    ? fromPending
    : Array.isArray(envelope.combatants)
      ? envelope.combatants
      : [];
  const names = new Set<string>();
  for (const combatant of raw) {
    if (combatant && typeof combatant === 'object') {
      const name = (combatant as Record<string, unknown>).name;
      if (typeof name === 'string') {
        const normalized = name.trim().toLocaleLowerCase();
        if (normalized) names.add(normalized);
      }
    }
  }
  return [...names];
}

/** Reasons the server may not fallback-persist a reply the client never saved. */
const FALLBACK_SKIP_REASONS: ReadonlySet<string> = new Set([
  // The narration gate rejected this prose; resurrecting it would persist the
  // exact fabrication the guard exists to prevent (#2373).
  'unverified_harm_claim',
  // Combat turns: declaration prose may describe outcomes the dice have not
  // decided (#2139), and there is no reload-time withholding for it — the
  // player would read undecided outcomes as fact. Roll requests on these
  // turns belong to the engine, not the popup (#2190).
  'combat_start',
  'combat_entry_pending',
  'combat_actions',
  'client_in_combat',
  // A cancellable sheet cast the player gave up: resurrecting its prose would narrate a cast
  // that never happened, and its roll popup with it (#1021).
  'client_cancellable',
]);

/**
 * The skip reason for a fallback, derived from the envelope itself. The
 * watchdog's reason comes from `dmReplySkipReason`, which returns
 * 'roll_requests' before the combat and gate checks — so a combat envelope
 * carrying roll requests arrives with reason 'roll_requests' and the
 * combat/gate skips would never run. Check the envelope conditions directly.
 */
function fallbackSkipReason(envelope: Record<string, unknown>, reason: string): string | null {
  if (envelope.combat_transition === 'start') return 'combat_start';
  if (envelope.combat_entry_pending) return 'combat_entry_pending';
  if (nonEmptyArray(envelope.combat_actions) || nonEmptyArray(envelope.combatants)) {
    return 'combat_actions';
  }
  if (suspectsFabricatedOutcome(String(envelope.text ?? ''), { playerMayHaveActed: true })) {
    return 'unverified_harm_claim';
  }
  return FALLBACK_SKIP_REASONS.has(reason) ? reason : null;
}

/**
 * The server-side fallback for a DM reply the client never saved (#783). The
 * server already holds the envelope; write it as a provisional row under the
 * turn's reserved id so the player gets the reply after a reload. Carries the
 * roll requests in context so a reload can restore the popup from the same
 * row. After the write succeeds, the row is also pushed over the session
 * socket so a live tab sees it without a reload (#800 item 3). Scoped to the
 * roll-request case: combat turns and gate-rejected prose are log-only, with
 * one exception (#1390): a held `roll_requests` reply whose fight is live
 * is written — and otherwise the fight-opening narration is lost. The
 * bypass is tied to this fight, not any fight: the encounter must have
 * begun after this turn was generated, the prose must not assert an
 * undecided outcome (#2139 — confirming a fight does not validate the dice
 * outcomes inside its prose), and the fight must not be one the player
 * declined. That write omits the roll requests (combat initiative
 * superseded them) and forces `combat_transition: 'none'`, so no reload
 * re-opens the fight. When generatedAt is given, a player row newer than it means
 * the player already moved past this turn, so the row is not written (#800):
 * persisting it would surface a roll popup for a passed turn, and answering
 * it hits the superseded-roll 409. Never throws: a failed write must not
 * break the watchdog.
 */
export async function persistFallbackDmReply(params: {
  userId: string;
  sessionId: string;
  messageId: string;
  reason: string;
  envelope: Record<string, unknown> | null;
  /**
   * Server clock at generation (#800). When given, a player row with a later
   * server-clock createdAt means the player moved past this turn. Absent, the
   * check is skipped (the watchdog always passes it).
   */
  generatedAt?: Date;
  /**
   * #1390: whether the fight this reply opened is live. Defaults to the
   * encounter service; a lookup failure reads as no fight.
   */
  hasActiveEncounter?: (sessionId: string, userId: string, generatedAt?: Date) => Promise<boolean>;
  /**
   * #1390: the session's declined actor keys, for the bypass's decline
   * guard. Defaults to the pending-entry record; a failed read keeps the
   * skip (uncertainty must not resurrect a refused fight).
   */
  declinedActorKeys?: (sessionId: string) => Promise<string[]>;
}): Promise<{ persisted: boolean; skipped?: string }> {
  try {
    if (!params.envelope) return { persisted: false };
    const rollRequests = Array.isArray(params.envelope.roll_requests)
      ? params.envelope.roll_requests
      : [];
    const skipped = fallbackSkipReason(params.envelope, params.reason);
    // #1390: a held `roll_requests` reply that opened a fight is not dropped
    // when that fight is live. Three guards, all required: the encounter
    // began after this turn (not an older live fight), the prose asserts no
    // undecided outcome, and the fight was not declined. A declined,
    // never-entered, or fabricated fight still skips.
    let bypassedCombatSkip = false;
    if (
      (skipped === 'combat_entry_pending' || skipped === 'combat_start') &&
      rollRequests.length > 0
    ) {
      const checkEncounter = params.hasActiveEncounter ?? defaultHasActiveEncounter;
      const checkDeclined = params.declinedActorKeys ?? defaultDeclinedActorKeys;
      try {
        const live = await checkEncounter(params.sessionId, params.userId, params.generatedAt);
        const fabricated = suspectsFabricatedOutcome(String(params.envelope.text ?? ''), {
          playerMayHaveActed: true,
        });
        let declined = false;
        if (live && !fabricated) {
          const names = combatantNames(params.envelope);
          if (names.length > 0) {
            const keys = await checkDeclined(params.sessionId);
            declined = keys.some((key) => names.some((name) => key.split('|').includes(name)));
          }
        }
        bypassedCombatSkip = live && !fabricated && !declined;
      } catch {
        bypassedCombatSkip = false;
      }
    }
    if (skipped && !bypassedCombatSkip) return { persisted: false, skipped };
    // Roll-request turns are the only ones that reach the fallback.
    if (rollRequests.length === 0) return { persisted: false };
    const purposes = rollRequests
      .map((request) =>
        request && typeof request === 'object'
          ? String((request as Record<string, unknown>).purpose ?? '').trim()
          : '',
      )
      .filter(Boolean);
    const prose = String(params.envelope.text ?? '').trim();
    const text = prose
      ? provisionalDmText(params.envelope).trim()
      : purposes.length > 0
        ? `The DM asks for a roll: ${purposes.join('; ')}.`
        : '';
    if (!text) return { persisted: false };
    // #1390: a bypass with no narration to save writes nothing — the
    // purposes line would narrate a roll ask with no popup attached.
    if (bypassedCombatSkip && !prose && skipped) return { persisted: false, skipped };
    // #800: the turn is stale when the player has written since generation.
    // createdAt is the server clock (the guard's own ordering in withRollTurn
    // loads the latest player row by createdAt), and generatedAt is the
    // server clock at generation completion (captured after the provider call
    // returns), so the comparison is clock-consistent. A
    // player row written during generation (an overlapping submit) still
    // reads as current here; the guard's 409 remains the backstop for it.
    // When the check itself cannot run (no database: the unit tests mock the
    // service layer and never import one), the fallback keeps today's
    // behavior and persists: dropping the reply would be worse than risking
    // a stale popup, and in production the watchdog's own row check has just
    // proved the database reachable. Debug-logged, not warned: a DB-less
    // caller is a normal case here, and the watchdog's DM_REPLY_UNPERSISTED
    // line already records the outcome.
    if (params.generatedAt) {
      try {
        const [{ db }, { dialogueHistory }, { and, eq, gt }] = await Promise.all([
          import('../../../../db/client.js'),
          import('../../../../db/schema/index.js'),
          import('drizzle-orm'),
        ]);
        const [newer] = await db
          .select({ id: dialogueHistory.id })
          .from(dialogueHistory)
          .where(
            and(
              eq(dialogueHistory.sessionId, params.sessionId),
              eq(dialogueHistory.speakerType, 'player'),
              gt(dialogueHistory.createdAt, params.generatedAt),
            ),
          )
          .limit(1);
        if (newer) return { persisted: false, skipped: 'superseded_turn' };
      } catch (error) {
        logger.debug({
          msg: 'DM_REPLY_FALLBACK_SUPERSEDE_CHECK_FAILED',
          sessionId: params.sessionId,
          messageId: params.messageId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const { SessionMessageService } = await import('../session/session-message-service.js');
    await SessionMessageService.addMessage(
      {
        id: params.messageId,
        sessionId: params.sessionId,
        speakerType: 'dm',
        message: text,
        context: {
          emotion: 'neutral',
          intent: 'response',
          // #1390: a bypassed write is narration, not a transition trigger.
          combat_transition: bypassedCombatSkip
            ? 'none'
            : typeof params.envelope.combat_transition === 'string'
              ? params.envelope.combat_transition
              : 'none',
          [PROVISIONAL_DM_CONTEXT_KEY]: true,
          // #1390: combat initiative superseded the roll; no popup restores.
          ...(bypassedCombatSkip ? {} : { rollRequests }),
        },
      },
      params.userId,
    );
    // #800 item 3: the row is written; tell live tabs over the session socket
    // so a tab that is already open sees it without a reload. A failed push
    // must not flip the outcome — the row is persisted — so it is logged, not
    // thrown. The frame carries ids + requests only, never the row prose.
    // #1390: no push on a bypassed write — a live tab mid-fight must not
    // gain the opening narration out of order; the row is there on reload.
    if (!bypassedCombatSkip) {
      try {
        const { publishDmFallbackRow } = await import('./dm-fallback-broadcast.js');
        publishDmFallbackRow({
          sessionId: params.sessionId,
          messageId: params.messageId,
          rollRequests,
        });
      } catch (error) {
        logger.warn({
          msg: 'DM_REPLY_FALLBACK_PUSH_FAILED',
          sessionId: params.sessionId,
          messageId: params.messageId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { persisted: true };
  } catch (error) {
    logger.error({
      msg: 'DM_REPLY_FALLBACK_PERSIST_FAILED',
      sessionId: params.sessionId,
      messageId: params.messageId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { persisted: false };
  }
}

/** Whether this turn's DM row was written, by its reserved id. */
export async function dmReplyRowExists(messageId: string): Promise<boolean> {
  const [{ db }, { dialogueHistory }, { eq }] = await Promise.all([
    import('../../../../db/client.js'),
    import('../../../../db/schema/index.js'),
    import('drizzle-orm'),
  ]);
  const rows = await db
    .select({ id: dialogueHistory.id })
    .from(dialogueHistory)
    .where(eq(dialogueHistory.id, messageId))
    .limit(1);
  return rows.length > 0;
}

/* ------------------------------------------------------------------------------------------------
 * #1416: the durable record of a held combat-entry reply.
 *
 * One row per reserved reply id in `dm_reply_records`, apart from `dialogue_history` until the
 * reply is safe to publish. This module is the only writer of its `state`. Seating, the watchdog
 * and the decline path all call the guarded transitions below.
 *
 *   held → ready → persisted      (ready → ready is a publish retry that did not finish)
 *   held → cancelled              (the player declined the fight, or the prose asserts an
 *                                  outcome the dice have not decided)
 *
 * A held reply is published (held → ready → persisted) when, at the watchdog's check, either:
 *   - the fight it opened is confirmed: an encounter for the session, active or concluded, began
 *     after the reply was generated; or
 *   - its pending entry expired (the offer lapsed).
 * The decline gate and the harm gate run before either. Neither depends on the encounter being
 * live at the check, so a fight that ended before the watchdog still publishes its narration.
 * A `held` reply with neither condition yet stays held; the watchdog does not run the legacy
 * fallback for it.
 * ---------------------------------------------------------------------------------------------- */

export type DmReplyRecordState = 'held' | 'ready' | 'persisted' | 'cancelled';

/** Legal moves. Anything else is refused and the refusal names the state it found. */
const DM_REPLY_TRANSITIONS: Readonly<Record<DmReplyRecordState, readonly DmReplyRecordState[]>> = {
  held: ['ready', 'cancelled'],
  ready: ['ready', 'persisted'],
  persisted: [],
  cancelled: [],
};

export function canTransitionDmReply(from: DmReplyRecordState, to: DmReplyRecordState): boolean {
  return DM_REPLY_TRANSITIONS[from].includes(to);
}

export interface DmReplyRecord {
  id: string;
  sessionId: string;
  userId: string;
  state: DmReplyRecordState;
  text: string;
  envelope: Record<string, unknown> | null;
  /** Server clock at generation. Published rows carry it as their timestamp, the time of the story. */
  createdAt: Date;
}

export type DmReplyTransitionResult =
  | { ok: true; state: DmReplyRecordState }
  | { ok: false; reason: 'no_record' | 'illegal_from'; state?: DmReplyRecordState };

/** Storage for the record. The Postgres store is the default; tests inject an in-memory one. */
export interface DmReplyRecordStore {
  read(id: string): Promise<DmReplyRecord | null>;
  /** Inserts a `held` record, or does nothing when one already exists for this id. */
  insertHeld(record: Omit<DmReplyRecord, 'state' | 'createdAt'>): Promise<void>;
  /** Moves the record only from a state the table allows, in one guarded write. */
  transition(id: string, to: DmReplyRecordState): Promise<DmReplyTransitionResult>;
}

export const postgresDmReplyRecordStore: DmReplyRecordStore = {
  async read(id) {
    const [{ db }, { dmReplyRecords }, { eq }] = await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
    ]);
    const [row] = await db.select().from(dmReplyRecords).where(eq(dmReplyRecords.id, id)).limit(1);
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.sessionId,
      userId: row.userId,
      state: row.state as DmReplyRecordState,
      text: row.text,
      envelope: (row.envelope as Record<string, unknown> | null) ?? null,
      createdAt: row.createdAt,
    };
  },
  async insertHeld(record) {
    const [{ db }, { dmReplyRecords }] = await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
    ]);
    await db
      .insert(dmReplyRecords)
      .values({ ...record, state: 'held' })
      .onConflictDoNothing({ target: dmReplyRecords.id });
  },
  async transition(id, to) {
    const froms = (Object.keys(DM_REPLY_TRANSITIONS) as DmReplyRecordState[]).filter((from) =>
      canTransitionDmReply(from, to),
    );
    const [{ db }, { dmReplyRecords }, { and, eq, inArray }] = await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
    ]);
    const [moved] = await db
      .update(dmReplyRecords)
      .set({ state: to, updatedAt: new Date() })
      .where(and(eq(dmReplyRecords.id, id), inArray(dmReplyRecords.state, froms)))
      .returning({ state: dmReplyRecords.state });
    if (moved) return { ok: true, state: to };
    const current = await postgresDmReplyRecordStore.read(id);
    return current
      ? { ok: false, reason: 'illegal_from', state: current.state }
      : { ok: false, reason: 'no_record' };
  },
};

/**
 * Writes the provisional row for a published reply; the same id replaces in place. The reply waited
 * (#2234): other rows, such as the fight's seating rows, can be in the session since. It stands
 * after the last row that was there when the reply was made.
 */
async function writeReplyRow(record: DmReplyRecord): Promise<void> {
  const [{ db }, { dialogueHistory }, { and, desc, eq, lte }, { SessionMessageService }] =
    await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
      import('../session/session-message-service.js'),
    ]);
  const [last] = await db
    .select({ id: dialogueHistory.id })
    .from(dialogueHistory)
    .where(
      and(
        eq(dialogueHistory.sessionId, record.sessionId),
        lte(dialogueHistory.createdAt, record.createdAt),
      ),
    )
    .orderBy(desc(dialogueHistory.createdAt), desc(dialogueHistory.sequenceNumber))
    .limit(1);
  await SessionMessageService.addMessage(
    {
      id: record.id,
      sessionId: record.sessionId,
      speakerType: 'dm',
      message: record.text,
      timestamp: record.createdAt,
      context: {
        emotion: 'neutral',
        intent: 'response',
        combat_transition: 'none',
        [PROVISIONAL_DM_CONTEXT_KEY]: true,
        ...(last ? { tellsThroughRowId: last.id } : {}),
      },
    },
    record.userId,
  );
}

/**
 * Publish a `ready` record to `dialogue_history`, then mark it persisted. Restart-safe: the row is
 * keyed by the reserved id, so a retry replaces the same row rather than adding one. A failed write
 * leaves the record `ready` (the `ready → ready` retry) and reports `retry`. A refused final
 * transition reports `refused`, unless the record is already persisted (an earlier publish won).
 */
export async function publishReadyDmReply(
  record: DmReplyRecord,
  store: DmReplyRecordStore = postgresDmReplyRecordStore,
  writeRow: (record: DmReplyRecord) => Promise<void> = writeReplyRow,
): Promise<'persisted' | 'retry' | 'refused'> {
  try {
    await writeRow(record);
  } catch (error) {
    logger.error({
      msg: 'DM_REPLY_RECORD_PUBLISH_FAILED',
      sessionId: record.sessionId,
      messageId: record.id,
      error: error instanceof Error ? error.message : String(error),
    });
    await store.transition(record.id, 'ready');
    return 'retry';
  }
  const moved = await store.transition(record.id, 'persisted');
  if (moved.ok) return 'persisted';
  if (moved.reason === 'illegal_from' && moved.state === 'persisted') return 'persisted';
  logger.warn({
    msg: 'DM_REPLY_RECORD_TRANSITION_REFUSED',
    sessionId: record.sessionId,
    messageId: record.id,
    to: 'persisted',
    state: moved.state,
    reason: moved.reason,
  });
  return 'refused';
}

/**
 * Seating confirmed the fight, so the held reply becomes publishable. Applies the harm gate here
 * (a fabricated outcome cancels the record instead of publishing), then publishes. Seating calls
 * this instead of writing `dialogue_history` itself.
 */
export async function publishHeldReplyAtSeating(
  params: { sessionId: string; userId: string; messageId: string; text: string },
  store: DmReplyRecordStore = postgresDmReplyRecordStore,
  writeRow: (record: DmReplyRecord) => Promise<void> = writeReplyRow,
): Promise<'persisted' | 'cancelled' | 'retry' | 'refused'> {
  let record = await store.read(params.messageId);
  if (!record) {
    await store.insertHeld({
      id: params.messageId,
      sessionId: params.sessionId,
      userId: params.userId,
      text: params.text,
      envelope: null,
    });
    record = await store.read(params.messageId);
  }
  if (!record) return 'refused';
  if (record.state === 'persisted') return 'persisted';
  if (record.state === 'cancelled') return 'cancelled';
  if (record.state === 'held') {
    if (suspectsFabricatedOutcome(record.text, { playerMayHaveActed: true })) {
      await store.transition(record.id, 'cancelled');
      logger.warn({
        msg: 'DM_REPLY_RECORD_CANCELLED',
        sessionId: params.sessionId,
        messageId: params.messageId,
        reason: 'unverified_harm_claim',
      });
      return 'cancelled';
    }
    const moved = await store.transition(record.id, 'ready');
    if (!moved.ok) return 'refused';
  }
  return publishReadyDmReply({ ...record, state: 'ready' }, store, writeRow);
}

/**
 * The client saved this reply under its reserved id (or the row exists for another reason). A
 * `ready` record is then settled as persisted, so the watchdog stops considering it.
 */
export async function settleRecordWhenRowExists(
  messageId: string,
  store: DmReplyRecordStore = postgresDmReplyRecordStore,
): Promise<void> {
  const record = await store.read(messageId);
  if (record?.state === 'ready') await store.transition(messageId, 'persisted');
}

/** What the watchdog decides for a `held` record. */
export type HeldReplyVerdict =
  | { action: 'publish'; reason: 'fight_confirmed' | 'entry_expired' }
  | { action: 'cancel'; reason: 'declined' | 'unverified_harm_claim' }
  | { action: 'wait' };

/** Facts the watchdog needs about a held reply. Defaults read the database; tests inject them. */
export interface HeldReplyDeps {
  /** An encounter for the session, active or concluded, began after `since`. */
  confirmedSince: (sessionId: string, userId: string, since: Date) => Promise<boolean>;
  /** The pending entry for these actors expired without an answer. */
  pendingEntryExpired: (sessionId: string, pending: Record<string, unknown>) => Promise<boolean>;
  /** The actor keys the player declined in this session. */
  declinedActorKeys: (sessionId: string) => Promise<string[]>;
}

const defaultHeldReplyDeps: HeldReplyDeps = {
  async confirmedSince(sessionId, userId, since) {
    const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
    const encounter =
      (await CombatEncounterService.getActiveEncounter(sessionId, userId)) ??
      (await CombatEncounterService.getLatestConcludedEncounter(sessionId, userId));
    return Boolean(encounter && encounter.startedAt.getTime() > since.getTime());
  },
  async pendingEntryExpired(sessionId, pending) {
    const { pendingEntryExpiredFor } = await import('../combat/pending-combat-entry.js');
    return pendingEntryExpiredFor(sessionId, pending);
  },
  declinedActorKeys: (sessionId) => defaultDeclinedActorKeys(sessionId),
};

/**
 * Decide a `held` record. Order: the decline gate and the harm gate cancel first; a confirmed
 * fight or an expired entry publishes; anything else waits. A record without a user cannot be
 * checked for a confirmed fight, so it waits.
 */
export async function resolveHeldReply(
  record: DmReplyRecord,
  userId: string | undefined,
  deps: HeldReplyDeps = defaultHeldReplyDeps,
): Promise<HeldReplyVerdict> {
  const names = combatantNames(record.envelope ?? {});
  if (names.length > 0) {
    const keys = await deps.declinedActorKeys(record.sessionId);
    if (keys.some((key) => names.some((name) => key.split('|').includes(name)))) {
      return { action: 'cancel', reason: 'declined' };
    }
  }
  if (suspectsFabricatedOutcome(record.text, { playerMayHaveActed: true })) {
    return { action: 'cancel', reason: 'unverified_harm_claim' };
  }
  if (userId && (await deps.confirmedSince(record.sessionId, userId, record.createdAt))) {
    return { action: 'publish', reason: 'fight_confirmed' };
  }
  const pending = record.envelope?.combat_entry_pending;
  if (
    pending &&
    typeof pending === 'object' &&
    (await deps.pendingEntryExpired(record.sessionId, pending as Record<string, unknown>))
  ) {
    return { action: 'publish', reason: 'entry_expired' };
  }
  return { action: 'wait' };
}

/**
 * Check once, after `delayMs`, that this turn's DM row was saved after a
 * generation the server did not persist. When it was not, write the envelope
 * as a server-side fallback row (#783) and log `DM_REPLY_UNPERSISTED` — the
 * line Hetzner needed on #2184 to answer "did the DM reply?" without matching
 * `ai_usage` rows to sessions by timestamp.
 */
export function scheduleDmReplyWatchdog(params: DmReplyWatchdogParams): Promise<void> {
  const hasDmRow = params.hasDmRow ?? dmReplyRowExists;
  const delayMs = params.delayMs ?? DM_REPLY_WATCHDOG_MS;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      void Promise.resolve()
        .then(() => hasDmRow(params.messageId))
        .then(async (found) => {
          const store = params.replyRecords;
          if (found) {
            if (store) await settleRecordWhenRowExists(params.messageId, store);
            return;
          }
          // #1416: a held combat-entry reply has a durable record, and the record decides it.
          // A failed lookup fails open to the legacy fallback below; it does not drop the reply.
          if (store) {
            let record: DmReplyRecord | null = null;
            try {
              record = await store.read(params.messageId);
            } catch (error) {
              logger.warn({
                msg: 'DM_REPLY_RECORD_LOOKUP_FAILED',
                sessionId: params.sessionId,
                messageId: params.messageId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
            if (record) {
              const logOutcome = (fields: Record<string, unknown>) =>
                logger.warn({
                  msg: 'DM_REPLY_UNPERSISTED',
                  sessionId: params.sessionId,
                  messageId: params.messageId,
                  reason: params.reason,
                  waitedMs: delayMs,
                  ...fields,
                });
              if (record.state === 'held') {
                const verdict = await resolveHeldReply(record, params.userId, params.heldReplyDeps);
                if (verdict.action === 'cancel') {
                  await store.transition(record.id, 'cancelled');
                  logger.warn({
                    msg: 'DM_REPLY_RECORD_CANCELLED',
                    sessionId: params.sessionId,
                    messageId: params.messageId,
                    reason: verdict.reason,
                  });
                  logOutcome({
                    fallbackPersisted: false,
                    fallbackSkipped: `held_${verdict.reason}`,
                  });
                  return;
                }
                if (verdict.action === 'publish') {
                  const moved = await store.transition(record.id, 'ready');
                  if (moved.ok) {
                    const outcome = await publishReadyDmReply(
                      { ...record, state: 'ready' },
                      store,
                      params.writeReplyRow,
                    );
                    logOutcome({
                      fallbackPersisted: outcome === 'persisted',
                      fallbackSkipped: outcome === 'persisted' ? undefined : `publish_${outcome}`,
                      publishReason: verdict.reason,
                      recordState: 'ready',
                    });
                    return;
                  }
                }
                // Neither the fight nor the expiry has happened yet: the reply stays held, and
                // the legacy fallback does not run for it.
                logOutcome({
                  fallbackPersisted: false,
                  fallbackSkipped: 'record_held',
                  recordState: 'held',
                });
                return;
              }
              if (record.state === 'ready') {
                const outcome = await publishReadyDmReply(record, store, params.writeReplyRow);
                logOutcome({
                  fallbackPersisted: outcome === 'persisted',
                  fallbackSkipped: outcome === 'persisted' ? undefined : `publish_${outcome}`,
                  recordState: 'ready',
                });
                return;
              }
              // persisted or cancelled: already settled. A cancelled reply is not resurrected by
              // the legacy fallback.
              logOutcome({
                fallbackPersisted: false,
                fallbackSkipped: `record_${record.state}`,
                recordState: record.state,
              });
              return;
            }
          }
          // #783: the client never saved this reply. The server generated it,
          // so persist the fallback row before reporting — the player gets
          // the reply (and its roll popup) after a reload instead of nothing.
          let fallbackPersisted = false;
          let fallbackSkipped: string | undefined;
          if (params.envelope && params.userId) {
            const fallback = await persistFallbackDmReply({
              userId: params.userId,
              sessionId: params.sessionId,
              messageId: params.messageId,
              reason: params.reason,
              envelope: params.envelope,
              generatedAt: params.generatedAt,
              hasActiveEncounter: params.hasActiveEncounter,
              declinedActorKeys: params.declinedActorKeys,
            });
            fallbackPersisted = fallback.persisted;
            fallbackSkipped = fallback.skipped;
          }
          logger.warn({
            msg: 'DM_REPLY_UNPERSISTED',
            sessionId: params.sessionId,
            messageId: params.messageId,
            reason: params.reason,
            waitedMs: delayMs,
            fallbackPersisted,
            // #1390: the combat_entry_pending vs superseded distinction stays
            // diagnosable on the line Hetzner reads for a lost reply.
            ...(fallbackSkipped ? { fallbackSkipped } : {}),
          });
        })
        .catch((error) => {
          logger.warn({
            msg: 'DM_REPLY_WATCHDOG_FAILED',
            sessionId: params.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(resolve);
    }, delayMs);
    if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
  });
}

/* ------------------------------------------------------------------------------------------------
 * #1444: a `held` record that nothing ever decides.
 *
 * The watchdog decides a held record once, 120 s after generation. A record it leaves held (no
 * fight, no expired entry, no decline, no harm claim) would stay held forever. The session load
 * decides those instead. There is no timer or background loop here.
 * ---------------------------------------------------------------------------------------------- */

/**
 * #1444: a `held` record older than this is decided when its session loads. Starting value:
 * the pending-entry TTL (PENDING_ENTRY_TTL_MS) plus the encounter window, rounded to 30 minutes.
 */
export const DM_REPLY_RECORD_EXPIRY_MS = 30 * 60_000;

/**
 * #1502: a `ready` record whose transcript write failed was never retried, so its reply stayed off
 * `dialogue_history` for good. The session-load sweep retries it once it has sat `ready` this long,
 * measured from its last change (`updatedAt`).
 */
export const DM_REPLY_PUBLISH_RETRY_GRACE_MS = 2 * 60_000;

/** The owner scope of one session's stale records. `before` is the cutoff: older records are stale. */
export interface StaleHeldScope {
  sessionId: string;
  userId: string;
  before: Date;
}

export interface StaleHeldReplyDeps {
  store?: DmReplyRecordStore;
  heldReplyDeps?: HeldReplyDeps;
  writeRow?: (record: DmReplyRecord) => Promise<void>;
  /** Held records older than `scope.before`, and ready records not changed since `readyBefore` (#1502). */
  listStale?: (scope: StaleHeldScope, readyBefore: Date) => Promise<DmReplyRecord[]>;
  /** One conditional UPDATE on `state = 'held'`. Resolves true only when this call moved the row. */
  moveHeld?: (id: string, to: 'ready' | 'cancelled', scope: StaleHeldScope) => Promise<boolean>;
  /** One conditional UPDATE on `state = 'ready'` and a stale `updated_at`. Resolves true only when this call claimed the row. */
  claimReady?: (id: string, scope: StaleHeldScope, readyBefore: Date) => Promise<boolean>;
}

/**
 * A retry never rewrites a row already stored under the reserved id: the turn is in the transcript
 * (the client saved it, or an earlier write landed), so the record only needs to settle. The shared
 * `addMessages` path throws on a duplicate non-provisional id, so the check has to come first here.
 */
async function writeRetriedReplyRow(record: DmReplyRecord): Promise<void> {
  if (await dmReplyRowExists(record.id)) return;
  await writeReplyRow(record);
}

/**
 * Re-publishes one stale `ready` record (#1502). The claim is a conditional UPDATE that also bumps
 * `updated_at`, so two concurrent loads publish it once, and a retry that fails again waits another
 * grace before the next attempt. The write is keyed by the reserved id, so an existing row is never
 * duplicated. Never throws: a failed retry is logged once for its record.
 */
async function retryReadyRecord(
  record: DmReplyRecord,
  scope: StaleHeldScope,
  readyBefore: Date,
  deps: {
    store: DmReplyRecordStore;
    claimReady: (id: string, scope: StaleHeldScope, readyBefore: Date) => Promise<boolean>;
    writeRow?: (record: DmReplyRecord) => Promise<void>;
  },
): Promise<void> {
  try {
    if (!(await deps.claimReady(record.id, scope, readyBefore))) return;
    const outcome = await publishReadyDmReply(
      { ...record, state: 'ready' },
      deps.store,
      deps.writeRow ?? writeRetriedReplyRow,
    );
    if (outcome === 'retry') {
      logger.warn({ msg: 'DM_REPLY_PUBLISH_RETRY_FAILED', recordId: record.id });
    }
  } catch {
    logger.warn({ msg: 'DM_REPLY_PUBLISH_RETRY_FAILED', recordId: record.id });
  }
}

/**
 * Settles this session's held records older than DM_REPLY_RECORD_EXPIRY_MS, and retries the publish
 * of its ready records older than DM_REPLY_PUBLISH_RETRY_GRACE_MS (#1502). One query lists both, so
 * the sweep stays a single read. Each held record goes through resolveHeldReply once more: a decline
 * or harm claim cancels it, a confirmed fight or an expired entry publishes it, and anything still
 * undecided is cancelled as expired.
 *
 * Idempotent: each move is a conditional UPDATE (`held` to a new state, or a `ready` claim), so two
 * concurrent loads settle a record once and only the call that moved it logs. Never throws: a
 * failure is logged and the session load carries on. Returns how many held records this call moved
 * out of `held`; retried ready records are not counted here.
 */
export async function expireStaleHeldReplies(
  params: { sessionId: string; userId: string; now?: Date },
  deps: StaleHeldReplyDeps = {},
): Promise<number> {
  const store = deps.store ?? postgresDmReplyRecordStore;
  const listStale = deps.listStale ?? listStaleRecords;
  const moveHeld = deps.moveHeld ?? moveHeldRecordForOwner;
  const claimReady = deps.claimReady ?? claimReadyRecordForOwner;
  const now = params.now ?? new Date();
  const scope: StaleHeldScope = {
    sessionId: params.sessionId,
    userId: params.userId,
    before: new Date(now.getTime() - DM_REPLY_RECORD_EXPIRY_MS),
  };
  const readyBefore = new Date(now.getTime() - DM_REPLY_PUBLISH_RETRY_GRACE_MS);
  let moved = 0;
  try {
    for (const record of await listStale(scope, readyBefore)) {
      if (record.state === 'ready') {
        await retryReadyRecord(record, scope, readyBefore, {
          store,
          claimReady,
          writeRow: deps.writeRow,
        });
        continue;
      }
      const verdict = await resolveHeldReply(record, params.userId, deps.heldReplyDeps);
      if (verdict.action === 'publish') {
        if (!(await moveHeld(record.id, 'ready', scope))) continue;
        moved += 1;
        await publishReadyDmReply(
          { ...record, state: 'ready' },
          store,
          deps.writeRow ?? writeReplyRow,
        );
        continue;
      }
      if (!(await moveHeld(record.id, 'cancelled', scope))) continue;
      moved += 1;
      if (verdict.action === 'cancel') {
        logger.warn({
          msg: 'DM_REPLY_RECORD_CANCELLED',
          recordId: record.id,
          reason: verdict.reason,
          source: 'session_load',
        });
      } else {
        logger.warn({ msg: 'DM_REPLY_RECORD_EXPIRED', recordId: record.id });
      }
    }
  } catch (error) {
    logger.warn({
      msg: 'DM_REPLY_EXPIRY_FAILED',
      sessionId: params.sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return moved;
}

/**
 * Whether this one session belongs to the user, through its campaign or its character. game_sessions
 * has no user_id, so the session must reach a campaign or character the user owns. EXISTS is scoped to
 * `sessionId`: it checks a single session and never lists the user's sessions. Both the listing and
 * the conditional move use it.
 */
async function sessionOwnedBy(sessionId: string, userId: string): Promise<SQL> {
  const [{ gameSessions, campaigns, characters }, { sql }] = await Promise.all([
    import('../../../../db/schema/index.js'),
    import('drizzle-orm'),
  ]);
  return sql`exists (select 1 from ${gameSessions} left join ${campaigns} on ${campaigns.id} = ${gameSessions.campaignId} left join ${characters} on ${characters.id} = ${gameSessions.characterId} where ${gameSessions.id} = ${sessionId} and (${campaigns.userId} = ${userId} or ${characters.userId} = ${userId}))`;
}

/**
 * The session's held records older than their cutoff, and its ready records not changed since the
 * retry cutoff (#1502). One owner-scoped query, so the session-load sweep stays a single read.
 */
async function listStaleRecords(
  scope: StaleHeldScope,
  readyBefore: Date,
): Promise<DmReplyRecord[]> {
  const [{ db }, { dmReplyRecords }, { and, eq, lt, or }] = await Promise.all([
    import('../../../../db/client.js'),
    import('../../../../db/schema/index.js'),
    import('drizzle-orm'),
  ]);
  const rows = await db
    .select()
    .from(dmReplyRecords)
    .where(
      and(
        eq(dmReplyRecords.sessionId, scope.sessionId),
        eq(dmReplyRecords.userId, scope.userId),
        or(
          and(eq(dmReplyRecords.state, 'held'), lt(dmReplyRecords.createdAt, scope.before)),
          and(eq(dmReplyRecords.state, 'ready'), lt(dmReplyRecords.updatedAt, readyBefore)),
        ),
        await sessionOwnedBy(scope.sessionId, scope.userId),
      ),
    );
  return rows.map((record) => ({
    id: record.id,
    sessionId: record.sessionId,
    userId: record.userId,
    state: record.state as DmReplyRecordState,
    text: record.text,
    envelope: (record.envelope as Record<string, unknown> | null) ?? null,
    createdAt: record.createdAt,
  }));
}

/** One owner-scoped conditional move of a stale held record: it must still be held and stale. */
async function moveHeldRecordForOwner(
  id: string,
  to: 'ready' | 'cancelled',
  scope: StaleHeldScope,
): Promise<boolean> {
  const [{ db }, { dmReplyRecords }, { and, eq, lt }] = await Promise.all([
    import('../../../../db/client.js'),
    import('../../../../db/schema/index.js'),
    import('drizzle-orm'),
  ]);
  const moved = await db
    .update(dmReplyRecords)
    .set({ state: to, updatedAt: new Date() })
    .where(
      and(
        eq(dmReplyRecords.id, id),
        eq(dmReplyRecords.sessionId, scope.sessionId),
        eq(dmReplyRecords.userId, scope.userId),
        eq(dmReplyRecords.state, 'held'),
        lt(dmReplyRecords.createdAt, scope.before),
        await sessionOwnedBy(scope.sessionId, scope.userId),
      ),
    )
    .returning({ id: dmReplyRecords.id });
  return moved.length > 0;
}

/**
 * One owner-scoped conditional claim of a stale ready record (#1502). It must still be ready and
 * untouched since the cutoff; the claim bumps `updated_at`, so a second concurrent load finds it fresh.
 */
async function claimReadyRecordForOwner(
  id: string,
  scope: StaleHeldScope,
  readyBefore: Date,
): Promise<boolean> {
  const [{ db }, { dmReplyRecords }, { and, eq, lt }] = await Promise.all([
    import('../../../../db/client.js'),
    import('../../../../db/schema/index.js'),
    import('drizzle-orm'),
  ]);
  const claimed = await db
    .update(dmReplyRecords)
    .set({ updatedAt: new Date() })
    .where(
      and(
        eq(dmReplyRecords.id, id),
        eq(dmReplyRecords.sessionId, scope.sessionId),
        eq(dmReplyRecords.userId, scope.userId),
        eq(dmReplyRecords.state, 'ready'),
        lt(dmReplyRecords.updatedAt, readyBefore),
        await sessionOwnedBy(scope.sessionId, scope.userId),
      ),
    )
    .returning({ id: dmReplyRecords.id });
  return claimed.length > 0;
}
