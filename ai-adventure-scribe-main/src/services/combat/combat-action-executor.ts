/* eslint-disable max-lines -- one client seam owns authoritative intents and their DM adapter. */
import {
  combatBoundaryFromResult,
  isEngineRowReplay,
  type StructuredCombatActionExecution,
} from './combat-action-boundary';
import { reportCombatIntentFailure } from './combat-intent-failure';
import {
  HELP_REFUSAL,
  READY_REFUSAL,
  objectCombatIntent,
} from '../../../shared/combat-object-action';

export {
  combatBoundaryFromResult,
  resultCarriesPersistedPlayerRow,
  type CombatActionBoundary,
  type StructuredCombatActionExecution,
} from './combat-action-boundary';

import type { CombatActionOrigin } from './combat-action-origin';
import type { DamageType } from '@/types/combat';

import { logServerRequestId } from '@/infrastructure/api/request-id-log';
import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { playerCombatSpellLabel } from '@/services/combat/player-combat-spell';

/**
 * #51: the intent POST's network-retry budget. Short on purpose — see the
 * comment at the intent POST: long enough for one quick retry of a dropped
 * response (which the server dedups), short enough that a dead connection
 * surfaces its error in ~3 s instead of the 20 s default.
 */
const COMBAT_INTENT_RETRY_BUDGET_MS = 3_000;

/**
 * #51 FIX round: how many times the executor resends an intent the server
 * answered 409 for (a first attempt with the same id is still executing),
 * and how long it waits between resends. 3 retries ~1 s apart: the first
 * delivery stores its response in ~100 ms, so the retry almost always
 * replays it; a first attempt stuck longer than ~3 s surfaces its 409
 * instead of hanging the turn.
 */
const INTENT_CONFLICT_MAX_RETRIES = 3;
const INTENT_CONFLICT_WAIT_MS = 1_000;

/**
 * #1805: an AbortError the transport raised on its own timer — the 10 s
 * per-attempt abort or the 30 s route ceiling — while the caller did not
 * cancel. The server may still be executing the intent, so the caller
 * retries with the same id instead of reporting a failure. A caller abort
 * (the DM turn's 90 s abort, an unmount) is not a timeout: `signal.aborted`
 * tells the two apart, since both surface as AbortError.
 */
function isTransportTimeout(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

export interface StructuredCombatAction {
  actor_id: string;
  action_type:
    | 'attack'
    | 'move'
    | 'cast_spell'
    | 'dash'
    | 'disengage'
    | 'dodge'
    | 'help'
    | 'hide'
    | 'ready'
    | 'use_object'
    /**
     * #262: a typed yield/flee the DM declares in `combat_actions`. Dispatched to
     * the same intent the inline option sends, so the typed and clicked paths agree.
     */
    | 'yield'
    | 'flee'
    /**
     * The dying player's death saving throw (#2518). Never declared by the DM: the client builds
     * it when the turn reaches a player on the floor, and the die is the player's.
     */
    | 'death_save'
    /**
     * #975: the Fighter's short-rest features. Second Wind is a bonus action that heals;
     * Action Surge grants one additional action this turn. Both spend the tracked use on
     * the character's sheet server-side.
     */
    | 'second_wind'
    | 'action_surge'
    | 'divine_sense'
    | 'rage';
  target_ids: string[];
  weapon_id: string | null;
  spell_id: string | null;
  slot_level: number | null;
  movement_feet: number;
  /** #1362: for an attack, the Paladin's Divine Smite slot level, spent only if the attack hits. */
  divine_smite_slot_level?: number;
  /** #1639: the off-hand attack, a bonus action after the Attack action with a light melee weapon. */
  off_hand?: boolean;
  reckless?: boolean;
  /** #1233: a Metamagic option armed for this cast; the server checks it and spends the points. */
  metamagic?: string;
  /** #2271: what the caster chose for the spell, the word of Command. */
  spell_option?: string;
  /**
   * The id the server stores the row of a death save (#2178) or of the player's attack or spell
   * (#2160) under, so a repeat post cannot resolve it twice.
   */
  action_id?: string;
  x?: number;
  y?: number;
}

export interface ResolvedTargetDamage {
  participantId: string;
  newHp?: number;
  damageType?: DamageType;
  hit?: boolean;
  finalDamage?: number;
  isCritical?: boolean;
}

type RawCombatOutcome = {
  targetNewHp?: number;
  damageType?: DamageType;
  hit?: boolean;
  finalDamage?: number;
  isCritical?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export type ClientCombatIntent =
  | {
      type: 'attack';
      actorId: string;
      targetId: string;
      weaponId?: string;
      expectedVersion?: number;
      advantage?: boolean;
      disadvantage?: boolean;
      /** The player's own attack die, when the dice popup rolled it. Absent = engine rolls. */
      d20?: number;
      /** Both popup dice `[kept, dropped]` when it rolled two for advantage/disadvantage (#263). */
      d20Rolls?: [number, number];
      /** #1362: the slot a Paladin spends on Divine Smite if this melee attack hits. */
      divineSmiteSlotLevel?: number;
      offerSmite?: true;
      smiteChoiceId?: string;
      /** #1639: the off-hand attack, a bonus action. */
      offHand?: boolean;
      reckless?: boolean;
    }
  | {
      type: 'spell';
      actorId: string;
      targetIds: string[];
      spellId?: string;
      spellName: string;
      slotLevel?: number | null;
      expectedVersion?: number;
      /** Player's attack-roll die from the spell popup. Absent for saves and auto-hit. */
      d20?: number;
      /** Both popup dice `[kept, dropped]` when it rolled two for advantage/disadvantage (#263). */
      d20Rolls?: [number, number];
      /** #1233: a Metamagic option armed for this cast. */
      metamagic?: string;
      /** #2271: what the caster chose for the spell, the word of Command. */
      spellOption?: string;
    }
  | { type: 'dash' | 'dodge' | 'disengage'; actorId: string; expectedVersion?: number }
  /** #1635: Cunning Action, a Rogue's bonus action; the server spends it and runs the mode. */
  | {
      type: 'cunning_action';
      actorId: string;
      mode: 'dash' | 'disengage' | 'hide';
      expectedVersion?: number;
    }
  /** #975: the Fighter's short-rest features; the server spends the tracked use. */
  | {
      type: 'second_wind' | 'action_surge' | 'divine_sense' | 'rage';
      actorId: string;
      expectedVersion?: number;
    }
  /** #1147: drinking a healing consumable; the server heals, then spends the item. */
  | (ReturnType<typeof objectCombatIntent> & { expectedVersion?: number })
  | { type: 'use_item'; actorId: string; itemId: string; expectedVersion?: number }
  /**
   * #1233: Flexible Casting, a bonus action. `convert` turns a spell slot of `slotLevel` into
   * sorcery points; `create` spends sorcery points on a spell slot of `slotLevel`. The server
   * resolves the cost and the table.
   */
  | {
      type: 'flexible_casting';
      actorId: string;
      direction: 'convert' | 'create';
      slotLevel: number;
      expectedVersion?: number;
    }
  /**
   * #1554: Lay on Hands, an Action. `amount` heals the target from the pool; `cure` spends 5
   * points on a disease or poison instead. The server caps the heal and refuses a full-HP target.
   */
  | {
      type: 'lay_on_hands';
      actorId: string;
      targetId: string;
      amount?: number;
      cure?: 'disease' | 'poison';
      expectedVersion?: number;
    }
  /** #2580: the player's own exits — the way out of a fight nothing else can end. */
  | { type: 'flee' | 'yield'; actorId: string; expectedVersion?: number }
  /**
   * A mid-combat ability check (#2420). Costs the action like an attack; `d20` is the player's
   * own die when the roll dialog rolled it, and absent means the engine rolls the whole check.
   */
  | {
      type: 'check';
      actorId: string;
      targetId?: string;
      checkKind: 'shove' | 'grapple' | 'escape' | 'hide' | 'parley';
      parleySkill?: 'persuade' | 'intimidate';
      shoveOutcome?: 'prone' | 'push';
      expectedVersion?: number;
      d20?: number;
    }
  | { type: 'end_turn'; actorId: string; actionId?: string }
  /** The dying player's save; `d20` is the die they rolled, absent when the prompt timed out. */
  | { type: 'death_save'; actorId: string; d20?: number }
  | { type: 'move'; actorId: string; x: number; y: number };

/**
 * The intent types the route's player variant requires `expectedVersion` on. Keyed by type,
 * never by key presence: an object literal that simply omits the optional field has no
 * `expectedVersion` key at all, so the old `'expectedVersion' in intent` guard was false for
 * every caller that constructed an intent without one — which was all of them. That silence is
 * how run 10 sent three versionless attacks straight into the route's union.
 */
const INTENT_TYPES_REQUIRING_VERSION = new Set([
  'attack',
  'spell',
  'check',
  'dash',
  'dodge',
  'disengage',
  'flee',
  'yield',
  'second_wind',
  'action_surge',
  'divine_sense',
  'rage',
  'use_item',
  'use_object',
  'flexible_casting',
  'lay_on_hands',
]);

type VersionedClientIntent = Extract<ClientCombatIntent, { expectedVersion?: number }>;

const requiresExpectedVersion = (intent: ClientCombatIntent): intent is VersionedClientIntent =>
  INTENT_TYPES_REQUIRING_VERSION.has(intent.type);

/** What the intent route attaches to a client-fixable refusal (server `AppError.details`). */
export interface CombatRefusalDetails {
  role?: 'actor' | 'target';
  intentType?: string;
  roster?: string;
  resource?: string;
  id?: string;
  reason?: string;
  /** With `reason: 'no_ammunition'`: what is missing ("bolts"). */
  ammunition?: string;
  /** The server's machine-readable code, e.g. COMBAT_INTENT_IN_FLIGHT for a 409. */
  code?: string;
  stage?: string;
  dialect?: string;
  variant?: string;
  detail?: string;
  missing?: string[];
  currentParticipantId?: string | null;
  currentParticipantSlug?: string | null;
}

/**
 * A refusal the engine issued on purpose, carrying enough for the caller to fix it.
 *
 * The route answers an out-of-turn actor 422 and an unresolvable reference 404-with-roster
 * (#1700), but the client used to flatten both into `new Error(payload.error)` — dropping the
 * status and the roster on the floor. So the one thing that could have told the DM what it got
 * wrong reached the browser and was discarded one line before it could be used, and the player
 * saw "Actor is not the current-turn participant" as a raw error instead.
 */
export class CombatIntentRefusedError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: CombatRefusalDetails,
  ) {
    super(message);
    this.name = 'CombatIntentRefusedError';
  }

  /** A refusal the DM can plausibly correct by re-choosing an actor or target. */
  get isRepairable(): boolean {
    return this.status === 422 || this.status === 404;
  }
}

/**
 * `source` is the body's dialect and says `dm` for the player's own casts; `origin` says who
 * produced the action, and the server refuses a player action no player input made (#2305).
 */
export async function executeAuthoritativeCombatIntent(
  encounterId: string,
  intent: ClientCombatIntent,
  source: 'player' | 'dm' = 'player',
  dmStartedAt?: number,
  origin?: CombatActionOrigin,
  signal?: AbortSignal,
  /**
   * The player's own words for this turn (#749). Sent so the server can tell a DM-declared exit
   * the player asked for from one declared over free-text movement. Blank is omitted.
   */
  playerInput?: string,
): Promise<unknown> {
  try {
    let authoritativeIntent = intent;
    // DM-sourced intents skip the read: the server dispatch is the authoritative sequencer and
    // fills the version itself. Player-sourced ones must still say which version they read.
    if (
      source !== 'dm' &&
      requiresExpectedVersion(intent) &&
      intent.expectedVersion === undefined
    ) {
      const statusResponse = await fetchWithAuth(
        `/v1/combat/${encodeURIComponent(encounterId)}/status`,
        {
          retryBudgetMs: 0,
          headers: { 'Content-Type': 'application/json' },
          ...(signal ? { signal } : {}),
        },
      );
      logServerRequestId('/v1/combat', statusResponse);
      if (!statusResponse.ok)
        throw new Error(`Combat state unavailable (${statusResponse.status})`);
      authoritativeIntent = {
        ...intent,
        expectedVersion: Number((await statusResponse.json()).encounter?.version ?? 1),
      };
    }
    // #51: one id per intent submission, sent as the idempotency key. A
    // retry of this same call resends it, so the server replays the stored
    // response instead of re-executing the intent; a fresh call mints a
    // fresh id. The fetch keeps a SHORT retry budget (3 s, not the 20 s
    // default, and not `retryBudgetMs: 0`): a dropped response — network
    // error after the server executed — is retried by `fetchWithAuth` with
    // the same headers, so the retry carries the same key and the server
    // dedups it. But a genuinely dead connection must still surface its
    // error promptly (the combat bar shows it) instead of retrying for
    // 20 s: with a 3 s budget the error lands at ~3 s (one 1 s backoff,
    // one capped 2 s backoff), which the flee test waits for. Only that
    // internal retry reuses the id, except for a transport timeout (#1805
    // below): a caller-level retry is a fresh call with a fresh id (a
    // manual re-submit after a timeout relies on the engine's version
    // guards).
    const requestId = crypto.randomUUID();
    const postIntent = (): Promise<Response> =>
      fetchWithAuth(`/v1/combat/${encodeURIComponent(encounterId)}/intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-request-id': requestId },
        retryBudgetMs: COMBAT_INTENT_RETRY_BUDGET_MS,
        body: JSON.stringify({
          intent: authoritativeIntent,
          source,
          dmStartedAt,
          ...(origin ? { origin } : {}),
          // Blank/whitespace is omitted so an inline option sends no wording (#749).
          ...(playerInput && playerInput.trim() ? { playerInput } : {}),
        }),
        ...(signal ? { signal } : {}),
      });
    // #51 FIX round: the server answers 409 while a first attempt with
    // the same id is still executing (its pending-row claim). Wait a beat
    // and resend the same id — the first delivery stores its response, and
    // this retry replays it instead of executing twice. Bounded: after the
    // retries the 409 surfaces as a refusal carrying code
    // COMBAT_INTENT_IN_FLIGHT, so upstream can tell a still-running first
    // attempt from a refusal that needs a fix. A caller-level retry mints
    // a fresh id — a different claim row that proceeds immediately, not a
    // takeover: the 60 s window only gates retries reusing the SAME id, so
    // a re-run of the same move while the first attempt is still executing
    // stays possible (upstream treating a 409 as transient is a follow-up
    // — see the PR Friction).
    // #1805: a per-attempt timeout (10 s) means the server may still be
    // executing the first attempt — the reply was lost, not the intent.
    // Re-issue the SAME id once: the server replays the stored response
    // if it finished, or answers 409 while it is still executing (the
    // conflict loop below waits and replays). A caller cancel is not a
    // timeout: when the caller's signal aborted, the error propagates
    // with no recovery. One round only — a second timeout means the
    // server is still executing past ~20 s or the connection is dead,
    // and the failure surfaces like before.
    let response: Response;
    try {
      response = await postIntent();
    } catch (error) {
      if (!isTransportTimeout(error, signal)) throw error;
      response = await postIntent();
    }
    for (
      let attempt = 0;
      attempt < INTENT_CONFLICT_MAX_RETRIES && response.status === 409;
      attempt++
    ) {
      await new Promise((resolve) => setTimeout(resolve, INTENT_CONFLICT_WAIT_MS));
      response = await postIntent();
    }
    logServerRequestId('/v1/combat', response);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const payloadRecord = isRecord(payload) ? payload : {};
      const rawDetails = isRecord(payloadRecord.details) ? payloadRecord.details : {};
      const stage =
        typeof payloadRecord.stage === 'string'
          ? payloadRecord.stage
          : typeof rawDetails.stage === 'string'
            ? rawDetails.stage
            : undefined;
      const reason =
        typeof payloadRecord.reason === 'string'
          ? payloadRecord.reason
          : typeof rawDetails.reason === 'string'
            ? rawDetails.reason
            : stage === 'intent_schema'
              ? 'COMBAT_INTENT_SCHEMA_REJECTED'
              : undefined;
      const details: CombatRefusalDetails = {
        ...(rawDetails as CombatRefusalDetails),
        ...(stage ? { stage } : {}),
        ...(reason ? { reason } : {}),
        // #51: the 409 carries its code at the top level, not in details —
        // without it upstream cannot tell a still-running first attempt
        // (transient, never repair) from a refusal that needs fixing.
        ...(typeof payloadRecord.code === 'string' ? { code: payloadRecord.code } : {}),
        ...(typeof payloadRecord.dialect === 'string' ? { dialect: payloadRecord.dialect } : {}),
        ...(typeof payloadRecord.variant === 'string' ? { variant: payloadRecord.variant } : {}),
        ...(typeof payloadRecord.detail === 'string' ? { detail: payloadRecord.detail } : {}),
        ...(Array.isArray(payloadRecord.missing)
          ? {
              missing: payloadRecord.missing.filter(
                (field): field is string => typeof field === 'string',
              ),
            }
          : {}),
      };
      throw new CombatIntentRefusedError(
        String(payloadRecord.error || `Combat action rejected (${response.status})`),
        response.status,
        Object.keys(details).length > 0 ? details : undefined,
      );
    }
    if (
      typeof window !== 'undefined' &&
      (payload.result as { engineRows?: unknown[] })?.engineRows?.length
    ) {
      window.dispatchEvent(
        new CustomEvent('session-engine-rows', {
          detail: (payload.result as { engineRows: unknown[] }).engineRows,
        }),
      );
    }
    // A replay by action id carries no rows, because they are saved already: read them again.
    const { actionId } = intent as { actionId?: string };
    if (typeof window !== 'undefined' && isEngineRowReplay(payload.result, actionId)) {
      window.dispatchEvent(new CustomEvent('session-engine-rows-saved'));
    }
    return payload.result;
  } catch (error) {
    // Repairable DM refusals are handled by the structured combat loop. Surface player-owned
    // failures and non-repairable DM failures, which otherwise become a vague message upstream.
    if (
      source === 'player' ||
      !(error instanceof CombatIntentRefusedError) ||
      !error.isRepairable
    ) {
      reportCombatIntentFailure(encounterId, error);
    }
    throw error;
  }
}

/**
 * `CombatRefusalDetails.reason` for a declared action the engine has no owner for:
 * Help, Ready, and anything else
 * that reaches the executor's catch-all (an action_type outside the union from the DM's
 * parsed JSON). `hide` is not among them: it routes to the Stealth check intent (#2420).
 */
export const ACTION_NOT_SUPPORTED_REASON = 'action_not_supported';
/** A declared attack that named no target: malformed, not unsupported (#2606). */
export const ACTION_MISSING_TARGET_REASON = 'action_missing_target';
/** A declared move with no destination square: malformed, not unsupported (#2606). */
export const ACTION_MISSING_DESTINATION_REASON = 'action_missing_destination';
/** A DM-declared hide whose Stealth check the engine would not route (#2606). */
export const HIDE_CHECK_UNROUTABLE_REASON = 'hide_check_unroutable';

export async function executeStructuredCombatActionWithBoundary(
  encounterId: string,
  action: StructuredCombatAction,
  /** The natural d20 the player rolled for this action, when they rolled one. */
  providedD20?: number,
  /** Both popup dice `[kept, dropped]` when it rolled two for advantage/disadvantage (#263). */
  providedD20Rolls?: [number, number],
  /** Who produced the action; the server refuses a player action that no player input made. */
  origin?: CombatActionOrigin,
  signal?: AbortSignal,
  /**
   * The player's own words for this turn, passed for a player-actor action. Forwarded to the
   * server, which lets a DM-declared flee/yield/disengage stand only when those words asked for
   * that exit, and reports `exit_without_player_wording` (handled below) when they did not (#749).
   */
  playerInput?: string,
): Promise<StructuredCombatActionExecution> {
  const dmStartedAt = Date.now();
  let result: unknown;
  if (action.action_type === 'attack') {
    if (!action.target_ids[0]) {
      // A declaration that names no target is malformed, not an unsupported action type:
      // settling it would end the turn and advance NPCs on an action that never ran.
      // Refuse instead — the resolution step records it and keeps the turn open.
      throw new CombatIntentRefusedError(
        'No target named — pick a target or type who you attack.',
        422,
        { reason: ACTION_MISSING_TARGET_REASON, intentType: 'attack' },
      );
    }
    const attackIntent = {
      type: 'attack' as const,
      actorId: action.actor_id,
      ...(action.action_id ? { actionId: action.action_id } : {}),
      targetId: action.target_ids[0],
      weaponId: action.weapon_id || undefined,
      d20: providedD20,
      ...(providedD20Rolls ? { d20Rolls: providedD20Rolls } : {}),
      ...(typeof action.divine_smite_slot_level === 'number'
        ? { divineSmiteSlotLevel: action.divine_smite_slot_level }
        : {}),
      ...(action.off_hand === true ? { offHand: true } : {}),
      ...(action.reckless === true ? { reckless: true } : {}),
      ...(origin === 'action_bar' && action.divine_smite_slot_level === undefined
        ? { offerSmite: true as const }
        : {}),
    };
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      attackIntent,
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (action.action_type === 'cast_spell') {
    const spellName = playerCombatSpellLabel(action.spell_id, action.spell_id);
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      {
        type: 'spell',
        actorId: action.actor_id,
        ...(action.action_id ? { actionId: action.action_id } : {}),
        targetIds: action.target_ids,
        ...(action.spell_id ? { spellId: action.spell_id } : {}),
        spellName,
        ...(typeof action.slot_level === 'number' && action.slot_level >= 1
          ? { slotLevel: action.slot_level }
          : {}),
        d20: providedD20,
        ...(providedD20Rolls ? { d20Rolls: providedD20Rolls } : {}),
        ...(action.metamagic ? { metamagic: action.metamagic } : {}),
        ...(action.spell_option ? { spellOption: action.spell_option } : {}),
      },
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (action.action_type === 'death_save') {
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      {
        type: 'death_save',
        actorId: action.actor_id,
        ...(action.action_id ? { actionId: action.action_id } : {}),
        d20: providedD20,
      },
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (
    ['dash', 'dodge', 'disengage', 'second_wind', 'action_surge', 'divine_sense', 'rage'].includes(
      action.action_type,
    )
  ) {
    // #975: Second Wind / Action Surge dispatch here too — self-targeted intents whose
    // whole effect is server-side (the tracked use, the heal, the extra action).
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      {
        type: action.action_type as
          | 'dash'
          | 'dodge'
          | 'disengage'
          | 'second_wind'
          | 'action_surge'
          | 'divine_sense'
          | 'rage',
        actorId: action.actor_id,
      },
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (action.action_type === 'yield' || action.action_type === 'flee') {
    // #262: a typed yield/flee the DM declared. The same intent the inline option
    // sends: the engine records the exit and, for a player yield, concludes the
    // encounter with the `player_surrendered` reason. Routing through the intent —
    // instead of the old `combat_transition:'end'` + player `combat_exits` the end
    // guard drops — is what makes the DM prompt and the guard agree.
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      {
        type: action.action_type,
        actorId: action.actor_id,
      },
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (action.action_type === 'move') {
    if (typeof action.x !== 'number' || typeof action.y !== 'number') {
      // A move with no destination square is malformed: settling it would end the turn
      // and advance NPCs on a move that never happened. Refuse instead — the resolution
      // step records it and keeps the turn open.
      throw new CombatIntentRefusedError('No destination — pick a square on the map.', 422, {
        reason: ACTION_MISSING_DESTINATION_REASON,
        intentType: 'move',
      });
    }
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      { type: 'move', actorId: action.actor_id, x: action.x, y: action.y },
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (action.action_type === 'hide') {
    // A DM-declared hide is a Stealth check: post the check intent the player-initiated
    // Hide uses (#2603) instead of settling an empty success. When the engine will not
    // route it, the refusal names the fix rather than fabricating an outcome.
    try {
      result = await executeAuthoritativeCombatIntent(
        encounterId,
        { type: 'check', actorId: action.actor_id, checkKind: 'hide', d20: providedD20 },
        'dm',
        dmStartedAt,
        origin,
        signal,
        playerInput,
      );
    } catch (error) {
      if (!(error instanceof CombatIntentRefusedError)) throw error;
      // Known limitation: this copy points at the player's Hide option even when the
      // declaration named a non-player actor, for whom there is no Hide button. The
      // executor never sees the roster, so it cannot tell the two apart; the fixed
      // sentence was the decided copy, and a misleading pointer beats a silent settle.
      throw new CombatIntentRefusedError('Hide needs a Stealth check — use the Hide option.', 422, {
        reason: HIDE_CHECK_UNROUTABLE_REASON,
        intentType: 'hide',
      });
    }
  } else if (action.action_type === 'use_object') {
    result = await executeAuthoritativeCombatIntent(
      encounterId,
      objectCombatIntent(action.actor_id),
      'dm',
      dmStartedAt,
      origin,
      signal,
      playerInput,
    );
  } else if (action.action_type === 'help' || action.action_type === 'ready') {
    throw new CombatIntentRefusedError(
      action.action_type === 'help' ? HELP_REFUSAL : READY_REFUSAL,
      422,
      { reason: ACTION_NOT_SUPPORTED_REASON, intentType: action.action_type },
    );
  } else {
    // The typed union is fully covered above, but declared actions arrive as parsed DM
    // JSON: an action_type outside the union (a typo, a hallucinated verb) still reaches
    // here at runtime. Settling it as an empty success ended the turn and advanced NPCs
    // on an action the engine never ran — refuse it like any other unowned declaration.
    throw new CombatIntentRefusedError('That action is not supported yet', 422, {
      reason: ACTION_NOT_SUPPORTED_REASON,
      intentType: String(action.action_type),
    });
  }
  // The server refused a DM-declared player exit the player's own words did not support (#749).
  // Nothing was applied and no turn was spent: report it as skipped so the batch keeps going.
  if (isRecord(result) && result.skipped === 'exit_without_player_wording') {
    return { outcomes: [], boundary: null, skipped: true };
  }
  if (isRecord(result) && result.smiteChoice) return { outcomes: [], boundary: null, result };
  const boundary = combatBoundaryFromResult(result);
  // A post-conclusion no-op has no engine outcome. In particular, do not turn the marker into a
  // fabricated empty-damage result for the narration pass.
  if (boundary === 'encounter_already_concluded') return { outcomes: [], boundary };
  const movementOnly = isRecord(result) && result.resolvedAs === 'movement_only';
  const outcomes: RawCombatOutcome[] = movementOnly
    ? []
    : action.action_type === 'attack'
      ? [result as RawCombatOutcome]
      : ((result as { results?: RawCombatOutcome[] } | null)?.results ?? []);
  return {
    outcomes: outcomes.map((outcome, index) => ({
      participantId: action.target_ids[index] || action.target_ids[0],
      newHp: outcome.targetNewHp,
      damageType: outcome.damageType,
      hit: outcome.hit,
      finalDamage: outcome.finalDamage,
      isCritical: outcome.isCritical,
    })),
    result,
    boundary,
  };
}
