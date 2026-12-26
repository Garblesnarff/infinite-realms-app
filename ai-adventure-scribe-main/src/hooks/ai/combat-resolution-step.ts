/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  COMBAT_INTENT_OUT_OF_TURN,
  COMBAT_INTENT_UNRESOLVED_TARGET,
  REST_IN_COMBAT_NOTICE,
  combatRefusalReason,
  isRestRequest,
  noMechanicalActionNotice,
  playerFacingRefusal,
  redactedCombatIntent,
  repairedTurnNotice,
  stillYourTurnNotice,
  turnNotice,
  unresolvedTargetNotice,
  unsupportedActionNotice,
} from './combat-notice';
import { enforceNarrationGate, gateInventedExtraStrike } from './narration-gate';
import { SILENT_PLAYER_TURN_SETUP, silentPlayerTurnPayload } from './silent-player-turn';
import { withBoardAfterTurn } from './telling-board';
import { ownDeathSaveTally } from '../../../shared/death-save-lines';
import {
  facingName,
  playerFacingWeaponName,
  type EngineRosterEntry,
} from '../../../shared/engine-display-name';
import { engineHitsOnPlayer } from '../../../shared/narration-extra-strike';
import { declaresKnockout } from '../../../shared/player-knockout-wording';

import type {
  CombatEngineResult,
  EngineDeathSave,
} from '../../../shared/combat-outcome-transcript';
import type { DMAoESpellAction } from '@/services/ai/dm-response-schema';
import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';
import type { SettledDeathSave } from '@/services/combat/death-save-turn';
import type { EngineResultCard } from '@/services/combat/engine-result-card';
import type {
  SpellTargetSaveAnswer,
  SpellTargetSaveSpec,
} from '@/services/combat/spell-target-save-bridge';
import type { AdvanceNpcTurnsResponse } from '@/services/user-data-api';

import logger from '@/lib/logger';
import {
  AOE_AWAITING_CONFIRMATION,
  executeAoECombatAction,
  isAoESpellAction,
  slotLevelOf,
  SpellAreaCancelledError,
} from '@/services/combat/aoe-combat-action';
import { isEngineRowReplay, withoutOwnEngineRow } from '@/services/combat/combat-action-boundary';
import {
  ACTION_MISSING_DESTINATION_REASON,
  ACTION_MISSING_TARGET_REASON,
  ACTION_NOT_SUPPORTED_REASON,
  CombatIntentRefusedError,
  combatBoundaryFromResult,
  executeStructuredCombatActionWithBoundary,
  HIDE_CHECK_UNROUTABLE_REASON,
  resultCarriesPersistedPlayerRow,
} from '@/services/combat/combat-action-executor';
import {
  isPlayerInputOrigin,
  type CombatActionOrigin,
  type PlayerInputOrigin,
} from '@/services/combat/combat-action-origin';
import {
  engineRosterOf,
  formatCombatEngineParts,
  formatDeathSaveParts,
  formatOwnDeathSaveParts,
  formatWakeParts,
  formatRefusedSpellPart,
  prependCombatEngineTranscript,
} from '@/services/combat/combat-outcome-transcript';
import { repairRefusedCombatAction } from '@/services/combat/combat-repair';
import { requestDeathSave } from '@/services/combat/death-save-turn';
import { isSameSpell } from '@/services/combat/declared-player-spell';
import { dmFacingResolvedActions, ENGINE_FACT_NOTE } from '@/services/combat/dm-resolved-action';
import { endTurnUnlessAlreadyMoved } from '@/services/combat/end-turn-already-moved';
import { showEngineLinesPreview } from '@/services/combat/engine-lines-preview';
import { chatWithDMLoggingPayloadSize } from '@/services/combat/narration-payload-size';
import { askPlayerForAttackDie, isPlayerActor } from '@/services/combat/player-attack-roll';
import { actorHasUsableBonusAction } from '@/services/combat/player-bonus-action-remaining';
import {
  castsWithBonusAction,
  playerCombatSpellLabel,
  resolvePlayerCombatSpell,
} from '@/services/combat/player-combat-spell';
import { actorMovementRemaining } from '@/services/combat/player-movement-remaining';
import { trackPlayerRollDismissal } from '@/services/combat/player-roll-bridge';
import { askPlayerForSpellCast } from '@/services/combat/player-spell-cast';
import { publishEngineRollOutcome } from '@/services/combat/roll-outcome-display';
import { sessionShowTargetNumbers } from '@/services/combat/session-target-numbers-store';
import {
  askTargetSave,
  beginSheetCastCommit,
  reopenSheetCast,
  reportSheetCastResult,
} from '@/services/combat/sheet-cast-progress';
import { standingHostiles } from '@/services/combat/sheet-cast-save-hold';
import {
  holdUntoldTurn,
  type UntoldTurn,
  type UntoldTurnRemainder,
} from '@/services/combat/untold-turn';
import {
  combatRoundFrom,
  combatSequenceFrom,
  orderCombatEngineBlocks,
  type CombatEngineBlock,
} from '@/utils/combat-engine-blocks';
import { slugify } from '@/utils/slug';

/**
 * Handing the DM's declared combat actions to the engine, and narrating what the engine did.
 *
 * Lifted verbatim out of `dm-actions-handler` when the zero-action guard pushed that file past
 * its line budget. It reads better as its own step regardless — the handler above it dispatches
 * side effects, while this is the one place where the engine is authoritative and the DM is
 * merely reporting.
 *
 * "The engine is authoritative and the DM is merely reporting" is the whole contract, and #1744
 * is what it looks like when half of it is missing. The DM was told what the engine RESOLVED and
 * never told what it REFUSED, so a refused action left no trace in the narration pass at all —
 * and the DM, reading back its own declaration as established fact, narrated the outcome of an
 * attack that was never rolled. A report of what happened has to include the things that did
 * not.
 */

/**
 * Refusal reasons the batch short-circuits on: the engine has no owner for the action type,
 * or the declaration is malformed (attack with no target, move with no destination, hide
 * no Stealth check will take). No repair is attempted — nothing can re-declare these into
 * an executable action — so the turn stays open and the player is told what was missing.
 *
 * A function, not a module-level set: the constants are read when called, inside the
 * resolution flow, so tests that partially mock the executor module keep working.
 */
const isUnrepairableDeclarationReason = (reason: unknown): boolean =>
  reason === ACTION_NOT_SUPPORTED_REASON ||
  reason === ACTION_MISSING_TARGET_REASON ||
  reason === ACTION_MISSING_DESTINATION_REASON ||
  reason === HIDE_CHECK_UNROUTABLE_REASON;

export interface CombatResolutionParams {
  encounterId: string;
  /** The session route is the stable client entry point for the autonomous turn loop. */
  sessionId?: string;
  /** Records the tally the engine printed for a death save, so the dying tray matches it (#906). */
  recordDeathSaveTally?: (
    participantId: string,
    tally: { successes: number; failures: number },
  ) => void;
  /** The dying hero's save the panel already started (#2178); without one, the step asks for it. */
  deathSave?: Promise<SettledDeathSave>;
  combatActions: unknown[];
  /** #1554: engine lines the server attached to this turn (a typed Lay on Hands it resolved). */
  serverEngineLines?: string[];
  /** The declaration the resolution narration is written against. */
  declarationText: string;
  aiContext: any;
  conversationHistory: any[];
  userPlan?: string;
  turnCount?: number;
  /** The encounter's participants, so the player's own attacks can be told apart. */
  participants?: Array<{
    id: string;
    characterId?: string | null;
    name?: string;
    /** Player-facing name when it differs from `name` (bestiary heading, #2398). */
    displayName?: string | null;
    participantType?: string;
    turnOrder?: number;
    initiative?: number;
    isDead?: boolean;
    isUnconscious?: boolean;
    currentHitPoints?: number;
    maxHitPoints?: number;
    position?: { x: number; y: number } | null;
  }>;
  /**
   * The human player's character id. Companions are seated through their characterId too
   * and are 'player'-typed on both server and client, so the roster alone cannot say
   * which 'player' row is the human; the dm-actions handler's own player finds
   * disambiguate the same way.
   */
  playerCharacterId?: string;
  /** Actors whose refused declarations are already queued for their next legal turn. */
  queuedIntentActorIds?: string[];
  /** The entry endpoint already proposed this first action, and its die was requested upstream. */
  playerAttackRoll?: {
    action: StructuredCombatAction;
    d20?: number;
    autoRolled: boolean;
    /** The player dismissed this action's roll prompt; it must not resolve (#2234). */
    cancelled?: boolean;
  };
  /** NPC actions resolved before the player's declaration reached chatWithDM. */
  preResolvedNpcTurns?: AdvanceNpcTurnsResponse;
  /**
   * The pre-resolved NPC turns' engine lines were already on screen before the player's die was
   * asked for (#2378). The DM still narrates them; this pass must not print them a second time.
   */
  /** Encounter round at the start of this resolution, used for older server payloads. */
  combatRound?: number;
  /**
   * How the player gave this turn's input, or `null` when no player message started the turn.
   * A player-actor action resolves only on player input (#2305).
   */
  playerInputOrigin?: PlayerInputOrigin | null;
  /** What the player typed this turn; a typed cantrip in the area shape takes its target from it. */
  playerMessage?: string;
  /**
   * The spell the player's own message declared (the sheet's Cast button tags it). When the DM's
   * batch never casts it, the engine says so in its own line rather than leaving silence (#2304).
   */
  declaredPlayerSpell?: { spellId: string; spellName: string } | null;
  /**
   * The player's typed message reached the DM and produced no combat action — nothing declared,
   * nothing refused, so the engine has no line for it (#2342). Narration is told so, and the
   * turn stays the player's.
   */
  silentPlayerTurn?: { playerMessage: string };
  /**
   * The player's mid-combat ability check the engine already resolved before this pass (#2420).
   * The turn ends here like any other accepted player action, unless the hero has an attack or the
   * action left (`turnStays`, #2236). The narration is told the engine line rather than the DM's
   * first-pass prose.
   */
  resolvedPlayerCheck?: {
    actorId: string;
    engineLine: string;
    dmFact: string;
    turnStays?: boolean;
  };
  /** What the caller still does after the telling, kept for a retry of the telling (#2160). */
  untoldRemainder?: UntoldTurnRemainder;
  /** Names the last row that the telling tells, at the moment it is asked for (#2234). */
  onTelling?: () => string | undefined;
  signal?: AbortSignal;
  onPlayerWaitChange?: (waiting: boolean) => void;
}

type DeclaredCombatAction = StructuredCombatAction | DMAoESpellAction;

/** A targeted-shaped view of any declared action, for refusal reporting and the repair prompt. */
const asTargeted = (action: DeclaredCombatAction): StructuredCombatAction =>
  isAoESpellAction(action)
    ? {
        actor_id: action.actor_id,
        action_type: 'cast_spell',
        target_ids: [],
        weapon_id: null,
        spell_id: action.spell_id,
        // #782 item 7: slot_level is now optional on the wire — normalize absent to null.
        slot_level: action.slot_level ?? null,
        movement_feet: 0,
      }
    : {
        // #782 item 7: targeted weapon_id/spell_id/slot_level are plain
        // optionals on the wire — normalize absent to null so strict
        // comparisons (sameAction) treat omission like an explicit null.
        ...action,
        weapon_id: action.weapon_id ?? null,
        spell_id: action.spell_id ?? null,
        slot_level: action.slot_level ?? null,
      };

const isDeclaredCombatAction = (action: unknown): action is DeclaredCombatAction =>
  Boolean(action && typeof action === 'object' && 'target_ids' in action) ||
  isAoESpellAction(action);

/**
 * Whether the player's message is exactly the combat action list's chip for the spell.
 * `getLegalCombatActions` labels the chip `Cast <name>` and the list sends the label as the
 * message, so the bare label names no creature. A hand-typed message identical to the label
 * (modulo case and surrounding whitespace) is indistinguishable from the button and gets the
 * same treatment; anything else the player typed keeps the refusal, since the words may name
 * a target the roster does not know (#2438).
 */
const isBareActionListCast = (message: string, spellId: string | null): boolean => {
  const label = playerCombatSpellLabel(spellId, spellId).toLowerCase();
  return message.trim().toLowerCase() === `cast ${label}`;
};

const sameAction = (left: StructuredCombatAction, right: StructuredCombatAction): boolean =>
  left.actor_id === right.actor_id &&
  left.action_type === right.action_type &&
  left.weapon_id === right.weapon_id &&
  left.spell_id === right.spell_id &&
  left.slot_level === right.slot_level &&
  left.target_ids.length === right.target_ids.length &&
  left.target_ids.every((target, index) => target === right.target_ids[index]);

/**
 * The roll_result payload for an engine-resolved player attack (#467). An action-card
 * attack's die never reaches the DM message flow, so logIncomingRolls never writes its
 * roll_result — and the narration repair would see no engine outcome for the attack the
 * DM is about to narrate. Null when the result is not a single attack roll: a save
 * spell's result wears attack vocabulary (`hit` = failed save, #2391) but rolled no
 * attack, a multi-target result has no single verdict, and an unnamed weapon leaves no
 * accurate description to anchor on. The description mirrors describeAttackRoll's
 * output ("Chill Touch spell attack vs Mechanical Server") so the repair and the
 * dismissal patterns read the same words the roll prompt showed.
 */
export function engineAttackRollResult(
  action: StructuredCombatAction,
  result: unknown,
  targetLabel: string,
): {
  success: boolean;
  total: number;
  ac?: number;
  requestType: 'attack';
  description: string;
  timestamp: string;
} | null {
  if (action.action_type !== 'attack' && action.action_type !== 'cast_spell') return null;
  if (!result || typeof result !== 'object') return null;
  const outcome = result as CombatEngineResult;
  if (Array.isArray(outcome.results)) return null;
  if (typeof outcome.hit !== 'boolean' || typeof outcome.totalAttackRoll !== 'number') return null;
  // A saving-throw spell has no attack roll, so it has no hit or miss to contradict.
  if (outcome.saveAbility && typeof outcome.saved === 'boolean') return null;
  let name: string | null = null;
  if (action.action_type === 'cast_spell') {
    const spell =
      outcome.spellName?.trim() || playerCombatSpellLabel(action.spell_id, action.spell_id);
    if (spell && spell !== 'unknown spell') name = spell;
  } else {
    const weapon =
      typeof outcome.weaponResolution?.resolved === 'string'
        ? outcome.weaponResolution.resolved.trim()
        : '';
    if (weapon) name = playerFacingWeaponName(weapon, outcome.actorName);
  }
  if (!name) return null;
  return {
    success: outcome.hit,
    total: outcome.totalAttackRoll,
    ...(typeof outcome.targetAC === 'number' ? { ac: outcome.targetAC } : {}),
    requestType: 'attack',
    description:
      action.action_type === 'cast_spell'
        ? `${name} spell attack vs ${targetLabel}`
        : `${name} attack vs ${targetLabel}`,
    timestamp: new Date().toISOString(),
  };
}

/** The action types whose server handling reads the player's own words (#749). */
const PLAYER_WORDING_ACTION_TYPES = new Set(['flee', 'yield', 'disengage', 'move']);

/**
 * Resolves targeted actions until the first turn or combat boundary, then asks the DM to narrate
 * the outcomes the engine produced — and only those. Refused actions travel into the narration
 * pass named as refusals, and when the player's own declaration was among them the turn holder is
 * stated by this layer rather than left to the model. A refusal that leaves the turn with nothing
 * at all to report is rethrown.
 */
export async function resolveDeclaredCombatActions(params: CombatResolutionParams): Promise<any> {
  const {
    encounterId,
    sessionId,
    recordDeathSaveTally,
    deathSave,
    combatActions,
    declarationText,
    aiContext,
    conversationHistory,
    userPlan,
    turnCount,
    participants,
    playerCharacterId,
    queuedIntentActorIds,
    playerAttackRoll,
    preResolvedNpcTurns,
    combatRound,
    playerInputOrigin,
    playerMessage,
    declaredPlayerSpell,
    silentPlayerTurn,
    resolvedPlayerCheck,
    signal,
    onPlayerWaitChange,
  } = params;

  const rejectWhenAborted = <T>(promise: Promise<T>): Promise<T> => {
    if (!signal) return promise;
    if (signal.aborted) {
      return Promise.reject(new DOMException('The request was aborted.', 'AbortError'));
    }
    return Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('The request was aborted.', 'AbortError')),
          { once: true },
        );
      }),
    ]);
  };
  const awaitPlayerInput = async <T>(promise: Promise<T>): Promise<T> => {
    onPlayerWaitChange?.(true);
    try {
      return await rejectWhenAborted(promise);
    } finally {
      onPlayerWaitChange?.(false);
    }
  };

  /** The round the player is acting in: the server's pre-drain can wrap the order first. */
  let playerRound = combatRound;
  const resolvedActions: Array<Record<string, unknown>> = [];
  const engineBlocks: CombatEngineBlock[] = [];
  /**
   * The result cards of this turn that are in saved rows and not in the reply's own blocks. The
   * check for an invented strike counts both (#2160).
   */
  const savedRowCards: EngineResultCard[] = [];
  const countedRowIds = new Set<unknown>();
  const countSavedRows = (result: unknown): void => {
    if (!result || typeof result !== 'object') return;
    const { engineRows, npcTurns, results } = result as {
      engineRows?: unknown;
      npcTurns?: unknown;
      results?: unknown;
    };
    for (const row of Array.isArray(engineRows) ? engineRows : []) {
      if (!row || typeof row !== 'object' || countedRowIds.has(row.id ?? row)) continue;
      countedRowIds.add(row.id ?? row);
      const cards = (row.context as { engineCards?: unknown } | null)?.engineCards;
      if (Array.isArray(cards)) savedRowCards.push(...(cards as EngineResultCard[]));
    }
    countSavedRows(npcTurns);
    for (const turn of Array.isArray(results) ? results : []) {
      countSavedRows((turn as { engineResult?: unknown } | null)?.engineResult);
    }
  };
  /**
   * The actions the engine refused. They produced no roll, no damage, and no state change, so
   * they carry no outcome — and a narration pass that is never told about them writes one
   * anyway. On 2026-08-12 the player punched, the engine refused the action as out of turn, and
   * the DM opened with "Your strike with the greataxe leaves a deep gash in Balthazar's form…
   * He is clearly bloodied": a hit, a wound, a condition tier, and a weapon, none of which
   * existed. Recorded here so the resolution pass is told what did NOT happen.
   */
  const refusedActions: Array<Record<string, unknown>> = [];
  /**
   * The engine line each refusal printed, so a refusal that a retry later overturns takes its
   * line with it. Run 13 showed REFUSED and then HIT for one Chill Touch because the retry
   * dropped the refusal record and left its line behind (#2303): one cast, one engine line.
   */
  const refusalLines = new Map<Record<string, unknown>, CombatEngineBlock>();
  const withdrawRefusalAt = (index: number): Record<string, unknown> | undefined => {
    const [refusal] = refusedActions.splice(index, 1);
    const line = refusal ? refusalLines.get(refusal) : undefined;
    if (line) engineBlocks.splice(engineBlocks.indexOf(line), 1);
    return refusal;
  };
  /**
   * Player-actor actions no player input produced (#2305): the DM's own batch on a turn the
   * player did not start, or a repair's re-declaration. None of them reached the engine, and the
   * narration pass is told they did not happen.
   */
  const withheldPlayerActions: Array<Record<string, unknown>> = [];
  /**
   * Who produced each action. The DM's batch is the translation of this turn's player input when
   * there was one — a declaration the server queues for the player's next turn included, since
   * the player confirms it before it resolves. The repair loop tags its own actions below.
   */
  const actionOrigins = new WeakMap<DeclaredCombatAction, CombatActionOrigin>();
  const originOf = (action: DeclaredCombatAction): CombatActionOrigin | undefined => {
    const tagged = actionOrigins.get(action);
    if (tagged) return tagged;
    // `undefined` is a caller that predates origins and is not gated; `null` is a turn no
    // player message started, whose DM batch is the DM's alone.
    if (playerInputOrigin === undefined) return undefined;
    return playerInputOrigin ?? 'dm';
  };
  /** Whose turn it is once everything the engine accepted has been applied. */
  let turnHolder: {
    id?: string;
    name?: string;
    displayName?: string | null;
    vitalState?: string;
  } | null = null;
  let encounterAlreadyConcluded = false;
  /** Set when a result of this turn ended the fight. */
  let fightEnded = false;
  let playerDeclarationWasRefused = false;
  /**
   * The player's declaration was refused and the repair replaced it with the turn holder's own
   * action. The refusal leaves the narration payload (the repaired turn is what happened), but
   * the player still has to be told whose turn it is when it is not theirs (#1744).
   */
  let playerRefusalRepaired = false;
  // Area spells travel in the same batch as targeted actions (#2304). They used to be proposed
  // on the side, where a refusal was a console warning and a success was never narrated.
  // A model can still copy the old targeted shape for Burning Hands. Treat that target as the
  // player's aimed cell and send the area route, instead of opening the Strike/spell-roll card.
  // The server owns the caster cell and cone geometry; the client only supplies the named target
  // cell as the direction hint for a Self-range cone.
  const areaActionFromTargeted = (action: unknown): unknown => {
    if (!action || typeof action !== 'object' || !('target_ids' in action)) return action;
    const targeted = action as StructuredCombatAction;
    if (
      targeted.action_type !== 'cast_spell' ||
      typeof targeted.spell_id !== 'string' ||
      !targeted.target_ids.length ||
      !isPlayerActor(targeted.actor_id, participants)
    )
      return action;
    const spell = resolvePlayerCombatSpell(targeted.spell_id, targeted.spell_id);
    if (!spell?.areaOfEffect) return action;
    const target = participants?.find(
      (participant) =>
        participant.id === targeted.target_ids[0] ||
        slugify(participant.name ?? '') === slugify(targeted.target_ids[0]),
    );
    const position = target?.position;
    if (
      !position ||
      typeof position.x !== 'number' ||
      !Number.isFinite(position.x) ||
      typeof position.y !== 'number' ||
      !Number.isFinite(position.y)
    )
      return action;
    return {
      actor_id: targeted.actor_id,
      action_type: 'cast_spell',
      spell_id: targeted.spell_id,
      origin: { x: position.x, y: position.y },
      direction: null,
      slot_level: targeted.slot_level ?? null,
      ...(targeted.metamagic ? { metamagic: targeted.metamagic } : {}),
    } satisfies DMAoESpellAction & { metamagic?: string };
  };
  const targetedActions = combatActions.map(areaActionFromTargeted).filter(isDeclaredCombatAction);
  /** The dying player's turn: the declared action is their death save (#2518). */
  const declaredDeathSave = targetedActions.some(
    (action) => (action as { action_type?: string }).action_type === 'death_save',
  );
  /**
   * Set once the spell the player declared reached the engine — resolved, refused, or placed on
   * the map. Keyed on the spell, not on "some player spell": a batch that casts Chill Touch for a
   * declared Burning Hands has not cast Burning Hands, and saying nothing about it is #2304 again.
   */
  let declaredSpellReachedEngine = false;
  /** A different player spell the DM cast in the declared one's place, for the refusal reason. */
  let substitutedPlayerSpell: string | null = null;
  const notePlayerSpell = (action: StructuredCombatAction): void => {
    if (action.action_type !== 'cast_spell' || !isPlayerActor(action.actor_id, participants))
      return;
    if (!declaredPlayerSpell) return;
    if (isSameSpell(action.spell_id, declaredPlayerSpell.spellId)) {
      declaredSpellReachedEngine = true;
    } else {
      substitutedPlayerSpell ??= playerCombatSpellLabel(action.spell_id, action.spell_id);
    }
  };
  /** Player area spells placed on the map that wait for the player's own confirmation. */
  const pendingPlayerAreaSpells: Array<{ actor: string; spell: string }> = [];
  // One repair attempt per turn, not per action: the budget belongs to the turn, and a DM
  // that got the actor wrong once will get it wrong for every action in the same batch.
  let repairSpent = false;
  type PlayerAttackRoll =
    | (Omit<Awaited<ReturnType<typeof askPlayerForAttackDie>>, 'movementOnly'> & {
        cancelled?: boolean;
      })
    | null;
  /** The player's own action whose roll prompt they dismissed. Nothing after it resolves. */
  let cancelledPlayerAction: StructuredCombatAction | null = null;
  /** How it was withdrawn: a dismissed roll prompt, or Cancel cast (nothing was spent). */
  let withdrawnHow: 'dismissed' | 'cancelled' = 'dismissed';
  const playerDieByAction = new WeakMap<StructuredCombatAction, PlayerAttackRoll>();
  const queuedActorIds = new Set(queuedIntentActorIds ?? []);
  const queuedActorSlugs = new Set(
    participants
      ?.filter((participant) => queuedActorIds.has(participant.id))
      .map((participant) => slugify(participant.name ?? ''))
      .filter(Boolean),
  );
  const isQueuedIntentActor = (actorId: string): boolean =>
    queuedActorIds.has(actorId) || queuedActorSlugs.has(slugify(actorId));
  const roster: EngineRosterEntry[] = engineRosterOf(participants);
  const labelFor = (actorId: string): string => facingName(undefined, actorId, roster);
  const appendEngineBlock = ({
    source,
    actorId,
    lines,
    cards,
    round,
    serverSequence,
  }: {
    source: CombatEngineBlock['source'];
    actorId?: string;
    lines: string[];
    cards?: EngineResultCard[];
    round: number;
    serverSequence?: number;
  }): CombatEngineBlock | undefined => {
    const cleanLines = lines.filter((line): line is string => typeof line === 'string' && !!line);
    if (!cleanLines.length) return undefined;
    const block: CombatEngineBlock = {
      sequence: engineBlocks.length,
      ...(serverSequence === undefined ? {} : { serverSequence }),
      round,
      source,
      ...(actorId ? { actor: labelFor(actorId) } : {}),
      lines: cleanLines,
      ...(cards?.length ? { cards } : {}),
    };
    engineBlocks.push(block);
    return block;
  };
  // #1554: the server's engine line for a typed Lay on Hands is an engine event of this turn. It
  // goes in first, so the narration gate sees engine lines and does not replace the reply.
  if (params.serverEngineLines?.length) {
    appendEngineBlock({
      source: 'player',
      lines: params.serverEngineLines,
      round: playerRound ?? 1,
    });
  }
  const recordRefusal = (
    declared: DeclaredCombatAction,
    refusal: CombatIntentRefusedError,
  ): void => {
    const action = asTargeted(declared);
    notePlayerSpell(action);
    const queued = isQueuedIntentActor(action.actor_id);
    const actorIsPlayer = isPlayerActor(action.actor_id, participants);
    const reason = combatRefusalReason(refusal);
    if (actorIsPlayer) playerDeclarationWasRefused = true;
    const refusalRecord: Record<string, unknown> = {
      resolved: false,
      ...(queued ? { queued: true } : {}),
      actor: labelFor(action.actor_id),
      actorIsPlayer,
      action: action.action_type,
      ...(action.action_type === 'cast_spell'
        ? { spell: playerCombatSpellLabel(action.spell_id, action.spell_id) }
        : {}),
      targets: action.target_ids?.map(labelFor) ?? [],
      engineRefusal: refusal.message,
      refusalReason: reason,
      playerFacingReason: playerFacingRefusal(refusal, {
        actorIsPlayer,
        actor: labelFor(action.actor_id),
        turnHolder: refusal.details?.currentParticipantId
          ? labelFor(refusal.details.currentParticipantId)
          : null,
      }),
      // The engine names the turn holder on every out-of-turn refusal (#1700). It is the one
      // thing the player actually needs to be told, and it was being discarded.
      currentTurn: refusal.details?.currentParticipantId
        ? labelFor(refusal.details.currentParticipantId)
        : (refusal.details?.currentParticipantSlug ?? null),
    };
    refusedActions.push(refusalRecord);
    logger.warn('[CombatRepair] rejected intent', {
      reason,
      ...(refusal.details?.detail ? { detail: refusal.details.detail } : {}),
      intent: redactedCombatIntent(action),
    });
    if (action.action_type === 'cast_spell') {
      const spell = playerCombatSpellLabel(action.spell_id, action.spell_id);
      const refused = formatRefusedSpellPart(
        action.actor_id,
        spell,
        playerFacingRefusal(refusal, {
          actorIsPlayer,
          actor: labelFor(action.actor_id),
          turnHolder:
            refusal.details?.currentParticipantId || refusal.details?.currentParticipantSlug
              ? labelFor(
                  refusal.details.currentParticipantId ??
                    refusal.details.currentParticipantSlug ??
                    '',
                )
              : null,
        }),
        roster,
      );
      const line = appendEngineBlock({
        source: actorIsPlayer ? 'player' : 'npc',
        actorId: action.actor_id,
        lines: [refused.line],
        cards: [refused.card],
        round: playerRound ?? 1,
      });
      if (line) refusalLines.set(refusalRecord, line);
      if (actorIsPlayer) {
        logger.warn('PLAYER_ACTION_UNRESOLVED', { actionType: 'cast_spell', spell });
      }
    }
  };
  type BatchBoundary = 'turn_ended' | 'combat_ended';

  /**
   * A wire projection names the turn holder by its seating label; the encounter roster
   * the client holds carries the name the cards show for the same seat. Fill it in, so
   * the notices below name the holder the way every other surface does (#876).
   */
  const withCardName = (
    holder: { id?: string; name?: string; displayName?: string | null } | null | undefined,
  ): typeof turnHolder => {
    if (!holder) return null;
    if (holder.displayName) return holder as typeof turnHolder;
    const seated = participants?.find((participant) => participant.id === holder.id);
    return seated?.displayName
      ? { ...holder, displayName: seated.displayName }
      : (holder as typeof turnHolder);
  };

  const retainNpcResults = (advanced: AdvanceNpcTurnsResponse): BatchBoundary => {
    countSavedRows(advanced);
    for (const { transcriptLines: _printedLines, ...result } of advanced.results) {
      resolvedActions.push({ ...result, actorIsPlayer: false });
    }
    if (advanced.combatEnded) fightEnded = true;
    if (advanced.currentParticipant) turnHolder = withCardName(advanced.currentParticipant);
    return advanced.combatEnded ? 'combat_ended' : 'turn_ended';
  };
  const preflightBoundary = preResolvedNpcTurns ? retainNpcResults(preResolvedNpcTurns) : null;

  /**
   * The sheet's cast is about to reach the engine. False means go on; true means the player
   * cancelled first, so the action is withdrawn and nothing is spent.
   */
  const withdrawnBySheetCancel = (
    action: DeclaredCombatAction,
    origin: CombatActionOrigin | undefined,
    targetName: string | undefined,
  ): boolean => {
    if (origin !== 'sheet_cast' || !isPlayerActor(action.actor_id, participants)) return false;
    if (beginSheetCastCommit(targetName)) return false;
    cancelledPlayerAction = asTargeted(action);
    withdrawnHow = 'cancelled';
    logger.info('[SpellCast] player cancelled the cast before the engine; action withdrawn');
    return true;
  };

  /** `null` when the action was withheld and nothing reached the engine; the batch goes on. */
  const runAction = async (declared: DeclaredCombatAction): Promise<BatchBoundary | null> => {
    if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    const origin = originOf(declared);
    if (origin && isPlayerActor(declared.actor_id, participants) && !isPlayerInputOrigin(origin)) {
      const withheld = asTargeted(declared);
      logger.warn('PLAYER_ACTION_REFUSED_NO_INPUT', {
        source: origin,
        actionType: withheld.action_type,
        intent: redactedCombatIntent(withheld),
      });
      withheldPlayerActions.push({
        actor: labelFor(withheld.actor_id),
        action: withheld.action_type,
        targets: withheld.target_ids?.map(labelFor) ?? [],
        source: origin,
      });
      return null;
    }
    if (isAoESpellAction(declared)) {
      // The engine spends the slot inside the area call, so the commit is taken first; a Cancel
      // pressed while it runs is refused. A refused area (single-target spell in the area shape)
      // spent nothing: `runAoEAction` reopens the cast before it falls back to `runAction`.
      if (withdrawnBySheetCancel(declared, origin, undefined)) return 'turn_ended';
      return runAoEAction(declared, origin);
    }
    const action = declared;
    if (action.action_type === 'death_save' && isPlayerActor(action.actor_id, participants)) {
      // The dying player's whole turn is this one die. Never withdrawn by dismissal: a
      // dismissed prompt closes without rolling (RG-019) and the bridge's bounded timer
      // rolls it on timeout; the line says which happened.
      const actorLabel =
        participants?.find((participant) => participant.id === action.actor_id)?.name ??
        action.actor_id;
      const { execution, autoRolled } = await awaitPlayerInput(
        deathSave ?? requestDeathSave({ encounterId, actorId: action.actor_id, actorLabel }),
      );
      if (execution.boundary === 'encounter_already_concluded') {
        encounterAlreadyConcluded = true;
        return 'combat_ended';
      }
      return settleExecutedAction(action, execution, autoRolled);
    }
    // The player throws their own attack die; monsters keep rolling behind the screen. The
    // detour is scoped to attacks with a target, since that is the roll the popup can describe.
    let playerDie: PlayerAttackRoll;
    if (playerDieByAction.has(action)) {
      playerDie = playerDieByAction.get(action) ?? null;
    } else {
      const entryRoll =
        playerAttackRoll && sameAction(playerAttackRoll.action, action) ? playerAttackRoll : null;
      const actorLabel =
        participants?.find((participant) => participant.id === action.actor_id)?.name ??
        action.actor_id;
      const asksPlayer =
        !entryRoll &&
        !isQueuedIntentActor(action.actor_id) &&
        isPlayerActor(action.actor_id, participants) &&
        (action.action_type === 'attack' || action.action_type === 'cast_spell');
      if (entryRoll) {
        playerDie = entryRoll;
      } else if (asksPlayer) {
        const asked = await awaitPlayerInput(
          trackPlayerRollDismissal(() =>
            action.action_type === 'attack'
              ? askPlayerForAttackDie({ encounterId, action, actorLabel })
              : askPlayerForSpellCast({
                  encounterId,
                  action,
                  actorLabel,
                  participants,
                  fromSheetCast: origin === 'sheet_cast',
                }),
          ),
        );
        const cancelledOnCard = (asked.value as { cancelled?: boolean } | null)?.cancelled === true;
        if (cancelledOnCard) withdrawnHow = 'cancelled';
        playerDie =
          asked.dismissed || cancelledOnCard ? { autoRolled: false, cancelled: true } : asked.value;
      } else {
        playerDie = null;
      }
      playerDieByAction.set(action, playerDie);
    }
    // A dismissed prompt withdraws the action. It is not submitted, the turn is not ended, and
    // nothing else in this declaration runs: the player chose not to act yet (#2234).
    if (playerDie?.cancelled) {
      cancelledPlayerAction = action;
      logger.info('[PlayerRoll] player dismissed the roll prompt; action withdrawn', {
        actionType: action.action_type,
      });
      return 'turn_ended';
    }
    // From here the engine spends the slot. A Cancel cast pressed before this line wins, and the
    // action is withdrawn like a dismissed prompt; one pressed after it is refused (#2418).
    const targetId = action.target_ids[0];
    if (withdrawnBySheetCancel(action, origin, targetId ? labelFor(targetId) : undefined)) {
      return 'turn_ended';
    }
    // The player's own words travel only with the player-actor actions the server reads them on
    // (#749): a DM-declared exit stands only on those words, and the Disengage-then-move path
    // reads them on the move that follows. Attack rolls read them for an explicit knockout.
    // An NPC's action carries none.
    const readsPlayerWords =
      PLAYER_WORDING_ACTION_TYPES.has(action.action_type) ||
      (origin === 'typed' &&
        (action.action_type === 'attack' || action.action_type === 'cast_spell') &&
        declaresKnockout(playerMessage));
    const playerInput =
      readsPlayerWords && isPlayerActor(action.actor_id, participants) ? playerMessage : undefined;
    // #2160: the server saves the line of the player's own attack or spell with the result, under
    // this id. A post that is repeated after a timeout then returns that result.
    const actionId =
      isPlayerActor(action.actor_id, participants) &&
      (action.action_type === 'attack' || action.action_type === 'cast_spell')
        ? crypto.randomUUID()
        : undefined;
    const submitted = actionId ? { ...action, action_id: actionId } : action;
    const execution =
      playerInput !== undefined
        ? await executeStructuredCombatActionWithBoundary(
            encounterId,
            submitted,
            playerDie?.d20,
            playerDie?.d20Rolls,
            origin,
            signal,
            playerInput,
          )
        : signal
          ? await executeStructuredCombatActionWithBoundary(
              encounterId,
              submitted,
              playerDie?.d20,
              playerDie?.d20Rolls,
              origin,
              signal,
            )
          : await executeStructuredCombatActionWithBoundary(
              encounterId,
              submitted,
              playerDie?.d20,
              playerDie?.d20Rolls,
              ...(origin ? [origin] : []),
            );
    publishEngineRollOutcome(playerDie?.rollId, execution.result);
    if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    // The server refused a DM-declared player exit the player's own words did not support.
    // Nothing was applied, so the turn stays open and the rest of the batch — a move, say —
    // still runs (#749).
    if (execution.skipped) return null;
    // A retry that arrived after victory is a clean server no-op, not an outcome to narrate.
    // The batch is over either way; do not submit the next action against the dissolved board.
    if (execution.boundary === 'encounter_already_concluded') {
      encounterAlreadyConcluded = true;
      return 'combat_ended';
    }
    return settleExecutedAction(action, execution, playerDie?.autoRolled === true, actionId);
  };

  /**
   * An area spell has no die for the player to throw — every target rolls its own save — so it
   * goes straight to the engine. The tactical route resolves the area into targets and returns
   * the targeted action it actually cast, and from there it is settled like any other.
   */
  const runAoEAction = async (
    action: DMAoESpellAction & { metamagic?: string },
    origin: CombatActionOrigin | undefined,
  ): Promise<BatchBoundary | null> => {
    if (!sessionId) {
      throw new CombatIntentRefusedError(
        'the session is not known, so the spell area cannot be placed — cast it again',
        422,
        { reason: 'aoe_no_session' },
      );
    }
    // The area card (#2271). For the sheet's own cast nothing is spent yet, so its dock goes back to
    // a cast that can be cancelled while the player reads who stands in the area.
    const askArea = async (spec: SpellTargetSaveSpec): Promise<SpellTargetSaveAnswer> => {
      const isSheet = origin === 'sheet_cast';
      if (isSheet) reopenSheetCast();
      const answer = await awaitPlayerInput(askTargetSave(spec, isSheet));
      return isSheet && answer !== 'cancel' && !beginSheetCastCommit() ? 'cancel' : answer;
    };
    let cast: Awaited<ReturnType<typeof executeAoECombatAction>>;
    try {
      cast = await executeAoECombatAction(sessionId, action, origin, signal, askArea);
    } catch (error) {
      if (error instanceof SpellAreaCancelledError) {
        cancelledPlayerAction = asTargeted(action);
        withdrawnHow = 'cancelled';
        return 'turn_ended';
      }
      // The sheet's Cast names no target, and a typed cast names it in words; either way the DM
      // wrote a single-target spell (Acid Splash) in the area shape. Anything else that reaches
      // `no_area_of_effect` (a monster's cast, an area spell the catalog lacks) keeps its
      // refusal: guessing a target there casts something the player never asked for (#2374).
      const playerCastOfKnownSpell =
        (origin === 'sheet_cast' || origin === 'typed') &&
        isPlayerActor(action.actor_id, participants) &&
        !['heal', 'help', 'self', undefined].includes(
          resolvePlayerCombatSpell(action.spell_id, action.spell_id)?.kind,
        );
      if (
        !(error instanceof CombatIntentRefusedError) ||
        error.details?.reason !== 'no_area_of_effect' ||
        !playerCastOfKnownSpell
      )
        throw error;
      // The sheet's Cast has one standing hostile as the only creature it can mean (it showed
      // its card for that creature before the DM was called, `holdSaveCardBeforeDm`, #2392); with
      // more, the player is asked, since the engine must not choose for them. A typed cast means
      // the one creature the player named; when the words name none or several, the engine's
      // refusal stands (#2438 reports it). The action list's chip is the exception: it sends the
      // bare label ("Cast Acid Splash"), which names no creature, so with one standing hostile
      // the cast goes there — the only creature it can mean (#564).
      const hostiles = standingHostiles(participants ?? []);
      let targets = hostiles;
      if (origin === 'typed') {
        const message = (playerMessage ?? '').toLowerCase();
        const named = hostiles.filter(
          (hostile) => !!hostile.name && message.includes(hostile.name.toLowerCase()),
        );
        if (named.length === 1) {
          targets = named;
        } else if (named.length > 1) {
          throw error;
        } else if (hostiles.length === 1 && isBareActionListCast(message, action.spell_id)) {
          targets = hostiles;
        } else {
          throw error;
        }
      }
      if (targets.length !== 1) {
        throw new CombatIntentRefusedError(
          `no target selected — name the creature you cast ${playerCombatSpellLabel(action.spell_id, action.spell_id)} at`,
          422,
          { reason: 'no_target_selected' },
        );
      }
      // The DM names the caster by digest slug; the save card labels whoever `actor_id` matches.
      const caster = participants?.find(
        (participant) =>
          participant.id === action.actor_id || slugify(participant.name ?? '') === action.actor_id,
      );
      if (origin === 'sheet_cast') reopenSheetCast();
      const targeted: StructuredCombatAction = {
        actor_id: caster?.id ?? action.actor_id,
        action_type: 'cast_spell',
        target_ids: [targets[0].id],
        weapon_id: null,
        spell_id: action.spell_id,
        slot_level: slotLevelOf(action.slot_level),
        movement_feet: 0,
        ...(action.metamagic ? { metamagic: action.metamagic } : {}),
      };
      if (origin) actionOrigins.set(targeted, origin);
      return runAction(targeted);
    }
    const { execution, resolvedAction } = cast;
    if (execution.boundary === 'encounter_already_concluded') {
      encounterAlreadyConcluded = true;
      return 'combat_ended';
    }
    return settleExecutedAction(resolvedAction, execution, false);
  };

  /**
   * Cross the turn boundary an accepted player action produced: end the actor's turn, settle death
   * saves, and — for the player — run the NPC turns that follow.
   */
  const crossTurnBoundary = async (
    actorId: string,
    /**
     * A death saving throw IS the dying player's whole turn: the engine ended it with the save
     * (its result already names whoever is up), so there is no `end_turn` to send and its lines
     * are already printed. Pass that result here to skip the boundary call.
     */
    turnEndedByAction?: unknown,
  ): Promise<BatchBoundary> => {
    const endedWithAction = turnEndedByAction !== undefined;
    // Keyed, so the server writes the boundary's row once and a replay takes no second turn.
    const boundaryActionId = crypto.randomUUID();
    // The engine ends an NPC's turn itself now (#1744), so this either performs the boundary or
    // is told the boundary already happened. Both answers name whoever is up, which is what the
    // player has to be told when their own declaration was refused.
    const turn = endedWithAction
      ? turnEndedByAction
      : await endTurnUnlessAlreadyMoved(
          encounterId,
          { type: 'end_turn', actorId, actionId: boundaryActionId },
          'dm',
          signal,
        );
    countSavedRows(turn);
    // The boundary's death saves, wake and ending are in the row the server wrote for it.
    if (combatBoundaryFromResult(turn)) {
      fightEnded = true;
      return 'combat_ended';
    }
    const turnState = turn as {
      currentParticipant?: { id?: string; name?: string; displayName?: string | null } | null;
    } | null;
    if (turnState?.currentParticipant) {
      const holder = turnState.currentParticipant;
      turnHolder = withCardName(
        holder.name
          ? holder
          : ((participants?.find((p) => p.id === holder.id) as typeof holder) ?? holder),
      );
    }
    // The server ran the creatures that followed before it answered (#2658).
    const npcTurns = (turn as { npcTurns?: AdvanceNpcTurnsResponse } | null)?.npcTurns;
    return npcTurns ? retainNpcResults(npcTurns) : 'turn_ended';
  };

  /** Print the engine line, report the result, and cross the turn boundary it produced. */
  const settleExecutedAction = async (
    action: StructuredCombatAction,
    execution: Awaited<ReturnType<typeof executeStructuredCombatActionWithBoundary>>,
    autoRolled: boolean,
    /** The id the action was sent with, when the server saves its row. */
    actionId?: string,
  ): Promise<BatchBoundary | null> => {
    if (execution.boundary === 'combat_ended') fightEnded = true;
    countSavedRows(execution.result);
    if (!isPlayerActor(action.actor_id, participants)) {
      resolvedActions.push({
        action,
        outcomes: execution.outcomes,
        engineResult: execution.result,
        actorIsPlayer: false,
      });
      return execution.boundary === 'combat_ended'
        ? 'combat_ended'
        : crossTurnBoundary(action.actor_id);
    }
    notePlayerSpell(action);
    // Creatures still holding the turn are run by the server before the player's action (its
    // pre-drain). A death save's own `npcTurns` are the turn it ended, read by the boundary.
    const preDrained = (execution.result as { npcTurns?: AdvanceNpcTurnsResponse } | null)
      ?.npcTurns;
    if (preDrained && action.action_type !== 'death_save') {
      retainNpcResults(preDrained);
      playerRound = preDrained.round ?? playerRound;
    }
    // Death saves on a single executed action get their own engine lines and cards (#2457).
    const actionParts = formatCombatEngineParts(action, execution.result, roster);
    // #874: the player's own save prints as the compact chat line. Saves settled for other
    // creatures at a turn boundary keep the named sentence.
    const saveParts =
      action.action_type === 'death_save'
        ? formatOwnDeathSaveParts(execution.result, roster)
        : formatDeathSaveParts(execution.result, roster);
    // A save handed over by the dying panel was recorded there; the board can be ahead by now.
    if (action.action_type === 'death_save' && !deathSave) {
      // #906: the dying tray shows the tally this save printed, in the same render as its card.
      // Only the actor's own saves count: a dying teammate's boundary save can sit in the same result.
      const ownTally = ownDeathSaveTally(
        (execution.result as { deathSaves?: EngineDeathSave[] } | null)?.deathSaves ?? [],
        action.actor_id,
      );
      if (ownTally && recordDeathSaveTally) recordDeathSaveTally(action.actor_id, ownTally);
    }
    const engineParts = [...actionParts, ...saveParts];
    if (isPlayerActor(action.actor_id, participants)) {
      for (const part of engineParts) {
        if (part.card.kind === 'spell') reportSheetCastResult(part.card);
      }
    }
    // The 45 s timer is the stall guard for a dismissed death-save prompt: when it fires the
    // engine rolls the save, and the transcript says so first (strategist decision, #261).
    // The server's own row says it already when there is one.
    const replayed = isEngineRowReplay(execution.result, actionId);
    const persistedOwnRow = replayed || resultCarriesPersistedPlayerRow(execution.result);
    // A replay carries no row, so its cards are made from the stored result.
    if (replayed) savedRowCards.push(...engineParts.map((part) => part.card));
    if (action.action_type === 'death_save' && autoRolled && !persistedOwnRow) {
      appendEngineBlock({
        source: 'player',
        actorId: action.actor_id,
        lines: ['Death save auto-rolled after 45 s.'],
        cards: [],
        round: combatRoundFrom(execution.result, playerRound ?? 1),
        serverSequence: combatSequenceFrom(execution.result),
      });
    }
    // #570, #2160: for an attack or a spell, the server persisted the actor's own
    // engine row (action lines, death-save lines, wake lines and the end line) so
    // the Victory notice could post behind it. Appending the same parts to this
    // reply would print the blow twice; the row is the transcript record.
    if (!persistedOwnRow) {
      appendEngineBlock({
        source: isPlayerActor(action.actor_id, participants) ? 'player' : 'npc',
        actorId: action.actor_id,
        lines: engineParts.length ? [engineParts.map((part) => part.line).join('\n\n')] : [],
        cards: engineParts.map((part) => part.card),
        round: combatRoundFrom(execution.result, playerRound ?? 1),
        serverSequence: combatSequenceFrom(execution.result),
      });
    }
    // A stable hero waking after the fight ended on them (#2518): the hours the engine rolled,
    // printed before the boundary check below so the line survives the fight ending.
    const wakeParts = formatWakeParts(execution.result);
    if (wakeParts.length && !persistedOwnRow) {
      appendEngineBlock({
        source: 'player',
        actorId: action.actor_id,
        lines: [wakeParts.map((part) => part.line).join('\n\n')],
        cards: wakeParts.map((part) => part.card),
        round: combatRoundFrom(execution.result, playerRound ?? 1),
        serverSequence: combatSequenceFrom(execution.result),
      });
    }
    resolvedActions.push({
      action,
      outcomes: execution.outcomes,
      ...(execution.result !== undefined
        ? { engineResult: withoutOwnEngineRow(execution.result, actionId) }
        : {}),
      // Carried into the resolution prompt so a die the player did not throw is narrated as
      // such rather than passed off as theirs.
      ...(autoRolled ? { autoRolled: true } : {}),
    });
    // #467: an action-card attack's die never reaches the DM message flow, so logIncomingRolls
    // never writes its roll_result — the narration repair would see no engine outcome for the
    // attack the DM is about to narrate. Log the engine's authoritative verdict so the repair
    // can check the narration against it. The state service is lazy-imported: its user-data-api
    // chain resets the auth gate at module load, which must not run for every importer of this
    // module (narration-outcome.ts does the same for db/client). A failed write fails open
    // (the repair stays silent), never the turn.
    if (sessionId) {
      const attackOutcome = engineAttackRollResult(
        action,
        execution.result,
        facingName(
          (execution.result as CombatEngineResult | null)?.targetName,
          action.target_ids[0],
          roster,
        ),
      );
      if (attackOutcome) {
        try {
          const { SessionStateService } = await import('@/services/session-state-service');
          await SessionStateService.appendRollEvent(sessionId, {
            kind: 'roll_result',
            payload: attackOutcome,
          });
        } catch (error) {
          logger.warn('[CombatResolution] attack outcome log failed; narration repair fails open', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    if (execution.boundary === 'combat_ended') return 'combat_ended';
    // #975: neither Fighter feature ends the turn. Second Wind spends only the bonus
    // action; Action Surge's whole point is another action THIS turn. Settling either
    // across the boundary would advance NPC turns on a turn the player still owns.
    if (
      (action.action_type === 'second_wind' || action.action_type === 'action_surge') &&
      isPlayerActor(action.actor_id, participants)
    )
      return null;
    // A melee declaration can spend movement without resolving an attack. The engine leaves
    // Action unused in this movement-only result, so keep the player on the same turn and let
    // the refreshed legal-action menu offer the strike again instead of advancing NPC turns.
    if (
      execution.result &&
      typeof execution.result === 'object' &&
      (execution.result as { resolvedAs?: string }).resolvedAs === 'movement_only' &&
      isPlayerActor(action.actor_id, participants)
    )
      return null;
    // #2047: a declared move is movement, not the turn. The engine moved the token and told the
    // DM to keep the Action unused; ending the turn here passed the player's turn with no action.
    // A move a reaction stopped (it can down the hero) or one that left the fight still ends it.
    const moved = execution.result as { applied?: boolean; interrupted?: boolean; exit?: unknown };
    if (
      action.action_type === 'move' &&
      isPlayerActor(action.actor_id, participants) &&
      moved?.applied === true &&
      moved.interrupted !== true &&
      moved.exit === undefined
    )
      return null;
    // #2271: a bonus-action cast (Healing Word) leaves the Action for this turn.
    if (
      action.action_type === 'cast_spell' &&
      isPlayerActor(action.actor_id, participants) &&
      castsWithBonusAction(action)
    )
      return null;
    // One attack or attack-roll spell does not end the turn when the player still has
    // movement: keep the player on the same turn and let the refreshed legal-action menu
    // offer Move / End turn (#263 CB-011). Unknown movement keeps the old settlement.
    if (
      (action.action_type === 'attack' || action.action_type === 'cast_spell') &&
      isPlayerActor(action.actor_id, participants)
    ) {
      // #2261: a quickened cast spent the bonus action, and the points bought the Action.
      if (action.metamagic === 'quickened') return null;
      // #1185: the DM names the player by digest slug; the board and the legal-action menu
      // key the player by participant id, so a slug read was always "unknown".
      const playerId =
        participants?.find(
          (participant) =>
            participant.participantType === 'player' &&
            (participant.id === action.actor_id ||
              slugify(participant.name ?? '') === action.actor_id),
        )?.id ?? action.actor_id;
      const movementLeft = await actorMovementRemaining(sessionId, playerId);
      if (movementLeft !== null && movementLeft > 0) return null;
      // #1185: a cast that spent the Action leaves the turn open while a bonus action is usable.
      if (
        action.action_type === 'cast_spell' &&
        (await actorHasUsableBonusAction(encounterId, playerId))
      )
        return null;
    }
    return crossTurnBoundary(
      action.actor_id,
      action.action_type === 'death_save' ? execution.result : undefined,
    );
  };

  for (
    let actionIndex = 0;
    preflightBoundary !== 'combat_ended' && actionIndex < targetedActions.length;
    actionIndex += 1
  ) {
    if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    const action = targetedActions[actionIndex];
    try {
      const boundary = await runAction(action);
      const dropped = targetedActions.length - actionIndex - 1;
      if (boundary && dropped > 0) {
        logger.info(`[CombatBatch] boundary=${boundary} dropped=${dropped}`);
      }
      if (boundary) break;
    } catch (error) {
      if (!(error instanceof CombatIntentRefusedError)) throw error;
      if (error.details?.reason === AOE_AWAITING_CONFIRMATION) {
        // Not a refusal: the area is placed and waits for the player's click. Reporting it as
        // "refused" would tell the player their cast failed while it is only waiting for them.
        const placed = asTargeted(action);
        const actor = labelFor(placed.actor_id);
        const spell = playerCombatSpellLabel(placed.spell_id, placed.spell_id);
        notePlayerSpell(placed);
        pendingPlayerAreaSpells.push({ actor, spell });
        appendEngineBlock({
          source: isPlayerActor(placed.actor_id, participants) ? 'player' : 'npc',
          actorId: placed.actor_id,
          lines: [
            `⚙️ Engine: ${actor}'s ${spell} is placed on the tactical map and waits for you — confirm the spell area there to cast it. Nothing has been rolled yet.`,
          ],
          round: playerRound ?? 1,
        });
        continue;
      }
      recordRefusal(action, error);
      const refusalReason = error.details?.reason;
      if (refusalReason && isUnrepairableDeclarationReason(refusalReason)) {
        // No repair can fix these: the engine has no owner for the action type
        // (`action_not_supported`), or the declaration is malformed — an attack with no
        // target, a move with no destination, a hide no Stealth check will take. The
        // refusal is recorded above; the batch moves on with the turn still open —
        // nothing settled for this actor, and no NPC turn advances on an action that
        // never happened.
        logger.info(
          `[CombatBatch] outcome=${refusalReason} actor=${action.actor_id} actionType=${action.action_type}`,
        );
        continue;
      }
      const refusedCurrentParticipantId = error.details?.currentParticipantId;
      if (isQueuedIntentActor(action.actor_id)) {
        // A pending declaration is deliberately not re-declared as whoever owns the current
        // turn. PR2 will confirm it when this actor becomes current; it must not consume the
        // one-shot repair budget or become another participant's action (#1908).
        logger.info(`[CombatRepair] outcome=queued actor=${action.actor_id}`);
        continue;
      }
      if (repairSpent) {
        // A second refusal is not repaired again, and it is no longer thrown while the engine
        // has results to report either. Throwing here is what turned an NPC's refusal into
        // "I encountered an issue processing your message" on a turn where real actions had
        // already been resolved.
        logger.warn(`[CombatRepair] outcome=refused_again actor=${action.actor_id}`);
        continue;
      }
      const repairRefusalIndex = refusedActions.length - 1;
      // A refused player action cannot be repaired into anything: the repair's re-declaration of
      // it is withheld in `runAction` (#2305), and only a creature's turn can come back (the
      // out-of-turn case names whose turn it is). Anything else would spend an `llm` unit for
      // nothing — three on one typed Acid Splash in run M10, the last of the day's quota (#2443).
      const refusedOrigin = originOf(action);
      const playerActionNoRepairCanReplace =
        !!refusedOrigin &&
        isPlayerInputOrigin(refusedOrigin) &&
        isPlayerActor(action.actor_id, participants) &&
        !(refusedCurrentParticipantId && !isPlayerActor(refusedCurrentParticipantId, participants));
      let repaired: Awaited<ReturnType<typeof repairRefusedCombatAction>> = null;
      if (playerActionNoRepairCanReplace) {
        // Same end as a repair whose re-declaration is withheld: the refusal stays in the report
        // and the turn is narrated, not thrown.
        logger.info(`[CombatRepair] outcome=skipped actor=${action.actor_id} reason=player_action`);
        break;
      } else {
        repairSpent = true;
        repaired = await repairRefusedCombatAction({
          refusal: error,
          refusedAction: asTargeted(action),
          aiContext,
          conversationHistory,
          userPlan,
          turnCount,
          signal,
        });
      }
      const corrected = repaired?.combat_actions?.filter(isDeclaredCombatAction);
      // The repair re-asks the DM, and a DM re-declaration is not the player's input: a player
      // action it produces is withheld in `runAction` (#2305). Run 13's HIT line came from here.
      for (const correctedAction of corrected ?? []) actionOrigins.set(correctedAction, 'repair');
      if (!corrected?.length) {
        logger.warn('[CombatRepair] outcome=failed no usable corrected action; surfacing');
        if (action.action_type === 'cast_spell' && engineBlocks.length) {
          // A refused spell already has an engine line. Do not swallow it behind a thrown error.
          break;
        }
        // A target that is not in the fight is the player's to re-name, not a failed turn: the
        // refusal is recorded and the notice below tells them who is here (#2438). A creature's
        // refusal only costs its own action, as in the `repairSpent` branch above.
        if (combatRefusalReason(error) === COMBAT_INTENT_UNRESOLVED_TARGET) {
          if (isPlayerActor(action.actor_id, participants)) break;
          continue;
        }
        throw error;
      }
      // The corrected turn replaces the refused one. A second refusal is not repaired again.
      let correctedBoundary: BatchBoundary | null = null;
      let repairRefused = false;
      for (let correctedIndex = 0; correctedIndex < corrected.length; correctedIndex += 1) {
        const correctedAction = corrected[correctedIndex];
        try {
          correctedBoundary = await runAction(correctedAction);
        } catch (correctedError) {
          if (!(correctedError instanceof CombatIntentRefusedError)) throw correctedError;
          // The repair was refused too. Report it like any refusal instead of throwing: a throw
          // here dropped every engine line and showed "I encountered an issue processing your
          // message" (#2234). The original refusal stays in the report.
          recordRefusal(correctedAction, correctedError);
          logger.warn(`[CombatRepair] outcome=repair_refused actor=${correctedAction.actor_id}`);
          repairRefused = true;
          break;
        }
        const dropped = corrected.length - correctedIndex - 1;
        if (dropped > 0) {
          logger.info(`[CombatBatch] boundary=${correctedBoundary} dropped=${dropped}`);
        }
        if (correctedBoundary) break;
      }
      if (repairRefused) break;
      if (correctedBoundary === null) {
        // Every corrected action was withheld: nothing replaced the refused one, so its refusal
        // is still what happened.
        logger.warn('[CombatRepair] outcome=withheld no corrected action came from player input');
        break;
      }
      // The corrected action was accepted, so the original refusal is no longer an unresolved
      // player notice. Keep it only when the repair itself was refused.
      const repairedRefusal = withdrawRefusalAt(repairRefusalIndex);
      if (repairedRefusal?.actorIsPlayer && correctedBoundary !== 'combat_ended') {
        playerRefusalRepaired = true;
      }
      logger.info('[CombatRepair] outcome=repaired');
      if (correctedBoundary) break;
      // The original assigned `responseText = repaired.text` here. It was dead: the resolution
      // narration below overwrites `responseText` unconditionally on every path out of this
      // function, so the repaired declaration never reached the player either way. Dropped in
      // the extraction rather than carried across as a line that cannot have an effect.
    }
  }

  if (resolvedPlayerCheck?.turnStays) {
    const holder = participants?.find((entry) => entry.id === resolvedPlayerCheck.actorId);
    if (holder) turnHolder = withCardName(holder);
  } else if (
    resolvedPlayerCheck &&
    preflightBoundary !== 'combat_ended' &&
    !encounterAlreadyConcluded
  ) {
    try {
      await crossTurnBoundary(resolvedPlayerCheck.actorId);
    } catch (error) {
      if (!(error instanceof CombatIntentRefusedError)) throw error;
      // The check already resolved and its line is on screen; a refused end-of-turn must not
      // throw the turn away (#2234). The player keeps the turn and can end it themselves.
      logger.warn('[CombatCheck] end of turn refused after a resolved check', {
        reason: error.details?.reason,
      });
    }
  }

  if (cancelledPlayerAction) {
    // No DM narration: the declaration prose describes an action that did not happen, and the
    // narration pass would be handed it as setup. Engine lines already produced (NPC turns
    // resolved before the declaration) still stand and are shown.
    const orderedBlocks = orderCombatEngineBlocks(engineBlocks);
    return {
      text: prependCombatEngineTranscript(
        withdrawnActionNotice(cancelledPlayerAction, withdrawnHow),
        orderedBlocks.flatMap((block) => block.lines),
      ),
      combatEngineBlocks: orderedBlocks,
    };
  }

  // Companions are 'player'-typed too, so prefer the row whose characterId is the
  // human's; roster shapes that predate characterId on the wire fall back to the first
  // 'player' row rather than losing the player entirely.
  const playerRows =
    participants?.filter((participant) => participant.participantType === 'player') ?? [];
  const playerParticipant =
    (playerCharacterId
      ? playerRows.find((participant) => participant.characterId === playerCharacterId)
      : undefined) ?? playerRows[0];
  const combatOver = encounterAlreadyConcluded || preflightBoundary === 'combat_ended';
  if (declaredPlayerSpell && !declaredSpellReachedEngine && !combatOver) {
    // The player declared a spell and the DM's batch never cast it — no action, the wrong
    // action or spell, or only other creatures' actions. Before #2304 that was silence, and the
    // DM narrated the previous turn's spell in its place. The engine says it did not happen.
    const actor = playerParticipant?.name ?? 'The player';
    const reason = substitutedPlayerSpell
      ? `the DM declared ${substitutedPlayerSpell} instead, so the engine never cast it — cast it again and name your target`
      : 'the DM did not declare it as a combat action, so the engine never saw it — cast it again and name your target';
    playerDeclarationWasRefused = true;
    refusedActions.push({
      resolved: false,
      actor,
      actorIsPlayer: true,
      action: 'cast_spell',
      spell: declaredPlayerSpell.spellName,
      targets: [],
      engineRefusal: reason,
      playerFacingReason: reason,
      refusalReason: 'PLAYER_SPELL_NOT_DECLARED',
      currentTurn: null,
    });
    const refused = formatRefusedSpellPart(actor, declaredPlayerSpell.spellName, reason);
    appendEngineBlock({
      source: 'player',
      ...(playerParticipant ? { actorId: playerParticipant.id } : {}),
      lines: [refused.line],
      cards: [refused.card],
      round: playerRound ?? 1,
    });
    logger.warn('PLAYER_ACTION_UNRESOLVED', {
      actionType: 'cast_spell',
      spell: declaredPlayerSpell.spellName,
      reason: substitutedPlayerSpell ? 'substituted' : 'not_declared',
    });
  }

  const refusedPlayerActions = refusedActions.filter((refusal) => refusal.actorIsPlayer);
  /**
   * A refusal that was not about turn order leaves the turn where it was: nothing was resolved,
   * so nothing ended it. The engine names the turn holder on every out-of-turn refusal; when it
   * named nobody, the turn is still the player's, and the handoff has to say so (#2304).
   */
  const keptBy =
    !combatOver &&
    !turnHolder &&
    (refusedPlayerActions.length > 0 || pendingPlayerAreaSpells.length > 0) &&
    refusedPlayerActions.every(
      (refusal) => !refusal.currentTurn && refusal.refusalReason !== COMBAT_INTENT_OUT_OF_TURN,
    )
      ? playerParticipant
      : undefined;
  /**
   * A declaration the engine cannot execute as-is is refused no matter whose turn it is,
   * so the refusal keeps the turn wherever the pre-flight left it. NPC turns resolved ahead
   * of the declaration leave `turnHolder` on the player, where `keptBy` above (which
   * requires no holder yet) never fires — without this, the refusal below would be
   * announced as "declared out of turn" on the player's own turn, and the narration
   * would be told it is not their turn.
   */
  const unrepairablePlayerRefusal = refusedPlayerActions.find((refusal) =>
    isUnrepairableDeclarationReason(refusal.refusalReason),
  );
  if (keptBy) turnHolder = { id: keptBy.id, name: keptBy.name, displayName: keptBy.displayName };
  const unrepairableKeepsTurn =
    Boolean(unrepairablePlayerRefusal) &&
    !combatOver &&
    isPlayerActor(turnHolder?.id ?? '', participants);
  const playerKeepsTurn = Boolean(keptBy) || unrepairableKeepsTurn;
  // A silent turn resolved nothing, so nothing ended the player's turn. If an NPC pre-flight
  // stopped short of the player (its safety cap), the note would be false; say nothing then.
  const silentTurn =
    Boolean(silentPlayerTurn) &&
    !combatOver &&
    refusedActions.length === 0 &&
    pendingPlayerAreaSpells.length === 0 &&
    (!turnHolder || isPlayerActor(turnHolder.id ?? '', participants));
  if (silentTurn && !turnHolder && playerParticipant) {
    turnHolder = {
      id: playerParticipant.id,
      name: playerParticipant.name,
      displayName: playerParticipant.displayName,
    };
  }
  const stillTheirTurn = playerKeepsTurn
    ? ` It is still ${keptBy?.displayName ?? keptBy?.name ?? turnHolder?.displayName ?? turnHolder?.name ?? 'the player'}'s turn.`
    : '';
  /** What the narration pass is told, in words, about the player's own unresolved action. */
  const unresolvedPlayerAction = refusedPlayerActions.length
    ? refusedPlayerActions
        .map((refusal) => {
          const what =
            refusal.action === 'cast_spell'
              ? String(refusal.spell ?? 'spell')
              : String(refusal.action ?? 'action');
          return (
            `${String(refusal.actor)}'s ${what} was NOT resolved ` +
            `(${String(refusal.engineRefusal)}). Do not narrate its effect, any damage, or any ` +
            'reaction to it, and do not narrate any other spell or attack in its place.'
          );
        })
        .join(' ') + stillTheirTurn
    : null;
  const pendingPlayerAction = pendingPlayerAreaSpells.length
    ? pendingPlayerAreaSpells
        .map(
          ({ actor, spell }) =>
            `${actor}'s ${spell} is placed on the map but NOT cast: it waits for the player to ` +
            'confirm the area. Nothing was rolled; do not narrate its effect or any damage.',
        )
        .join(' ') + stillTheirTurn
    : null;
  /**
   * The declaration the narration is written against — withheld when it declared something the
   * engine then refused.
   *
   * This is the channel the fabricated greataxe came down. Everything else the resolution pass
   * sees is engine output, and a refused action produces none, so the ONLY place the DM could
   * have read a player attack that never happened is its own declaration prose, handed back to
   * it as established fact. A repaired turn's real actions are in `authoritativeCombatResults`
   * and need no prose to be narrated from.
   */
  const setupText = declaredDeathSave
    ? 'The player character is unconscious and dying; their turn was a death saving throw, ' +
      'rolled by the player and already resolved. Narrate only the authoritative ' +
      'results supplied. The character cannot act, speak or decide anything.'
    : playerDeclarationWasRefused
      ? 'The declaration for this turn was refused and is void. Narrate only the ' +
        'authoritative results supplied, and state whose turn it is.'
      : pendingPlayerAreaSpells.length
        ? 'The declared area spell has not been cast yet; it waits for the player to confirm it on ' +
          'the map. Narrate only the authoritative results supplied, and state whose turn it is.'
        : resolvedPlayerCheck
          ? "The player's declared ability check is already resolved. Narrate only the " +
            'authoritative check result supplied and any authoritative combat results; do not ' +
            'add or change an outcome.'
          : silentTurn
            ? SILENT_PLAYER_TURN_SETUP
            : encounterAlreadyConcluded
              ? 'Combat has already concluded. This batch is a no-op; do not narrate its declared action ' +
                'as something that happened.'
              : declarationText;

  // A player on the floor holds the turn only to roll a death save: the DM is not to hand them
  // the turn with "what do you do?", because they cannot do anything (#2518).
  const playerDying = turnHolder?.vitalState === 'dying';
  const playerTurn = isPlayerActor(turnHolder?.id ?? '', participants) && !playerDying;
  const playerName =
    participants?.find((participant) => participant.id === turnHolder?.id)?.name ??
    turnHolder?.name ??
    'Player';
  const orderedEngineBlocks = orderCombatEngineBlocks(engineBlocks);
  const orderedEngineTranscriptLines = orderedEngineBlocks.flatMap((block) => block.lines);
  const hadEngineLines =
    orderedEngineTranscriptLines.length > 0 ||
    resolvedActions.some((entry) => !entry.actorIsPlayer);
  const narrationGated = silentTurn && !hadEngineLines;
  /** Where the results of this turn leave the hero: the board of before, then each blow in order. */
  const heroDown = ((): boolean => {
    if (turnHolder?.vitalState && turnHolder.id === playerParticipant?.id)
      return turnHolder.vitalState !== 'standing';
    let down =
      playerParticipant?.isDead === true ||
      playerParticipant?.isUnconscious === true ||
      playerParticipant?.currentHitPoints === 0;
    for (const { outcomes } of resolvedActions) {
      for (const outcome of (outcomes ?? []) as Array<{ participantId?: string; newHp?: number }>) {
        if (outcome.participantId === playerParticipant?.id && typeof outcome.newHp === 'number')
          down = outcome.newHp <= 0;
      }
    }
    return down;
  })();
  const creaturesMayMove = heroDown || fightEnded || encounterAlreadyConcluded;
  let tellingState = aiContext.gameState;
  const narrate = (signal?: AbortSignal, violation?: string): Promise<any> =>
    chatWithDMLoggingPayloadSize({
      message: JSON.stringify({
        authoritativeCombatResults: dmFacingResolvedActions(
          resolvedActions,
          roster,
          sessionShowTargetNumbers(sessionId),
        ),
        ...(resolvedActions.length ? { authoritativeCombatResultsNote: ENGINE_FACT_NOTE } : {}),
        ...(resolvedPlayerCheck
          ? {
              authoritativeCheckResult: {
                engineLine: resolvedPlayerCheck.engineLine,
                fact: resolvedPlayerCheck.dmFact,
              },
              authoritativeCheckResultNote: ENGINE_FACT_NOTE,
            }
          : {}),
        ...(encounterAlreadyConcluded ? { encounterAlreadyConcluded: true } : {}),
        // Named as refusals, not as results, and carrying no outcome to narrate — because there
        // is none. The engine rolled nothing for these.
        ...(refusedActions.length
          ? {
              refusedActions,
              refusedActionsNote:
                'These were REJECTED. They did not happen: no roll was made, no ' +
                'damage was dealt, no condition changed. Never narrate an outcome for them. ' +
                (playerKeepsTurn
                  ? "If a refused action was the player's, say plainly that it did not happen " +
                    'and that it is still their turn.'
                  : "If a refused action was the player's, say plainly that it is not their turn " +
                    'yet and whose turn it is.'),
            }
          : {}),
        ...(withheldPlayerActions.length
          ? {
              withheldPlayerActions,
              withheldPlayerActionsNote:
                'The player did NOT declare these; they were not resolved. They did not ' +
                'happen. Never narrate the player doing anything the player did not say.',
            }
          : {}),
        ...(unresolvedPlayerAction ? { unresolvedPlayerAction } : {}),
        ...(silentTurn && silentPlayerTurn
          ? silentPlayerTurnPayload(silentPlayerTurn.playerMessage, hadEngineLines)
          : {}),
        ...(pendingPlayerAction ? { pendingPlayerAction } : {}),
        ...(turnHolder
          ? { currentTurn: turnHolder.displayName ?? turnHolder.name ?? turnHolder.id }
          : {}),
        ...(playerTurn
          ? {
              turnHandoff: `End your response with: "${playerName}, what do you do?"`,
            }
          : {}),
        ...(playerDying
          ? {
              turnHandoff:
                `${playerName} is unconscious and dying. Do not ask what they do and do not ` +
                'give them anything to decide: end on the state of the scene around them. Their ' +
                'next turn is a death saving throw they are prompted for.',
            }
          : {}),
      }),
      context: { ...aiContext, gameState: { ...tellingState, resolutionOnly: true } },
      conversationHistory: [
        ...conversationHistory,
        {
          id: `resolution-setup-${Date.now()}`,
          role: 'assistant' as const,
          content: setupText,
          timestamp: new Date(),
        },
      ],
      turnCount,
      userPlan: userPlan || undefined,
      ...(signal ? { signal } : {}),
      ...(narrationGated ? { holdSideEffects: true } : {}),
      // The gate's second ask: the reply it rejected, named (#2373). A param, not part of
      // `message`, so it reaches the prompt rules and never the memory-extraction input.
      ...(violation ? { narrationViolation: violation } : {}),
      ...(creaturesMayMove ? { creaturesMayMove } : {}),
    });
  /** Everything after the engine: the DM's telling and what the reply says around it. */
  const tellTurn = async (signal?: AbortSignal): Promise<any> => {
    // #144: the engine has decided. Put its lines on screen now; the narration is still to come.
    if (orderedEngineTranscriptLines.length > 0 && !untoldTurn?.linesSaved && !signal?.aborted) {
      showEngineLinesPreview(sessionId, orderedEngineBlocks);
    }
    tellingState = await withBoardAfterTurn(
      aiContext.gameState,
      sessionId,
      turnHolder?.id ?? playerParticipant?.id,
      signal,
    );
    if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    let narration = await narrate(signal);
    if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    // #261 CB-027: the DM envelope can carry the handled terminal state directly (the server
    // answers 200 with terminalState). Short-circuit before the gate and repair passes: they
    // would rewrite the empty-text terminal envelope into a "Processing Error". The caller
    // takes the terminal path from the flag.
    if (narration?.terminalState === 'party_defeated') {
      return { ...narration, combatEngineBlocks: orderedEngineBlocks };
    }
    if (narrationGated) {
      narration = (
        await enforceNarrationGate({
          narration,
          sessionId,
          branch: 'combat',
          encounterId,
          regenerate: (violation) => narrate(signal, violation),
        })
      ).narration;
      if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    } else if (orderedEngineTranscriptLines.length > 0 || resolvedActions.length > 0) {
      // The player's facing name, computed over the same roster the card producers used, so
      // the hit counter can tell the player's HP block from a companion's (#716).
      const engineHits = engineHitsOnPlayer(
        [...savedRowCards, ...orderedEngineBlocks.flatMap((b) => b.cards ?? [])],
        playerParticipant ? labelFor(playerParticipant.id) : undefined,
      );
      narration = await gateInventedExtraStrike({
        narration,
        engineHits,
        sessionId,
        encounterId,
        regenerate: (violation) => narrate(signal, violation),
      });
      if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
    }

    const narratedText = prependCombatEngineTranscript(
      narration?.text ?? '',
      orderedEngineTranscriptLines,
    );
    const handedOffText =
      playerTurn && !encounterAlreadyConcluded
        ? ensurePlayerTurnHandoff(narratedText, playerName)
        : narratedText;
    if (silentTurn) {
      // #614: the notice is an engine line, not story prose. A rest request gets its own line.
      const notice = isRestRequest(silentPlayerTurn?.playerMessage)
        ? REST_IN_COMBAT_NOTICE
        : noMechanicalActionNotice(hadEngineLines);
      const noticeBlock: CombatEngineBlock = {
        sequence: (orderedEngineBlocks.at(-1)?.sequence ?? -1) + 1,
        round: combatRound ?? 1,
        source: 'player',
        actor: playerName,
        lines: [notice],
      };
      return {
        ...narration,
        combatEngineBlocks: [...orderedEngineBlocks, noticeBlock],
        text: ensurePlayerTurnHandoff(
          withoutPlayerTurnHandoff(narratedText, playerName),
          playerName,
        ),
      };
    }
    if (!refusedPlayerActions.length) {
      // After a successful repair the refusal is stale only if the turn came back to the player —
      // the handoff line then says so. If a creature still holds the turn, the player is told who
      // deterministically; a prompt instruction alone is the #1744 lockout.
      const repairNotice =
        playerRefusalRepaired && !playerTurn && !encounterAlreadyConcluded
          ? repairedTurnNotice(turnHolder)
          : null;
      if (repairNotice) {
        return {
          ...narration,
          combatEngineBlocks: orderedEngineBlocks,
          text: `${narratedText}\n\n${repairNotice}`.trim(),
        };
      }
      // The engine paused with a creature up and the DM said nothing: the reply must still say whose
      // turn it is, or it goes out empty and the player has nothing to act on (#2641).
      if (
        !narratedText.trim() &&
        turnHolder &&
        !isPlayerActor(turnHolder.id ?? '', participants) &&
        !combatOver
      ) {
        return {
          ...narration,
          text: repairedTurnNotice(turnHolder),
          combatEngineBlocks: orderedEngineBlocks,
        };
      }
      return orderedEngineTranscriptLines.length || handedOffText !== narratedText
        ? { ...narration, text: handedOffText, combatEngineBlocks: orderedEngineBlocks }
        : narration;
    }
    // Whose turn it is, stated by the engine rather than hoped for from the model. The prompt above
    // asks for it; this is the half that does not depend on compliance, and #1702 is the standing
    // argument for not leaving a rule the model follows half the time as the only guarantee.
    logger.warn(
      `[CombatRepair] player_action_refused actor=${refusedPlayerActions[0].actor} ` +
        `turn=${String(refusedPlayerActions[0].currentTurn ?? 'unknown')}`,
    );
    // #1640: a Help, Ready or Use an Object declaration is an engine line, not story text. The
    // turn is not used, so no prose notice is needed and the engine block says what to do.
    const unsupportedRefusal =
      !refusedPlayerActions.some(
        (refusal) => refusal.refusalReason === COMBAT_INTENT_UNRESOLVED_TARGET,
      ) && unrepairablePlayerRefusal?.refusalReason === ACTION_NOT_SUPPORTED_REASON
        ? unrepairablePlayerRefusal
        : undefined;
    // Said whoever holds the turn: after NPC pre-flight `turnHolder` is already the player, which
    // would otherwise read as "declared out of turn" for a target that simply is not here.
    const notice: string | null = unsupportedRefusal
      ? null
      : refusedPlayerActions.some(
            (refusal) => refusal.refusalReason === COMBAT_INTENT_UNRESOLVED_TARGET,
          )
        ? unresolvedTargetNotice(
            // List the names the player has actually seen — the ones on the result cards —
            // not the seating labels only the engine knows (#876).
            standingHostiles(participants ?? []).flatMap((participant) => {
              const label = participant.displayName ?? participant.name;
              return label ? [label] : [];
            }),
            { holder: turnHolder, holderIsPlayer: playerTurn },
            resolvedActions.length > 0,
          )
        : unrepairablePlayerRefusal
          ? // Named in every case: an unrepairable declaration was never "declared out of
            // turn", and when another action in the batch settled the turn it must not claim
            // the turn is still the player's either.
            playerKeepsTurn
            ? stillYourTurnNotice(String(unrepairablePlayerRefusal.playerFacingReason ?? ''))
            : `*(That action was not resolved: ${String(
                unrepairablePlayerRefusal.playerFacingReason ?? 'the game could not resolve it',
              )})*`
          : playerKeepsTurn
            ? stillYourTurnNotice(
                String(
                  refusedPlayerActions[0].playerFacingReason ??
                    refusedPlayerActions[0].engineRefusal ??
                    '',
                ),
              )
            : turnNotice(
                turnHolder,
                isPlayerActor(turnHolder?.id ?? '', participants),
                String(refusedPlayerActions[0].refusalReason ?? ''),
              );
    const refusedText = notice === null ? narratedText : `${narratedText}\n\n${notice}`.trim();
    // #1640: the unsupported-action line travels as an engine block, plain text, saved with the
    // message (#614). It names the refused action and the choices the player still has.
    const unsupportedBlock: CombatEngineBlock | null = unsupportedRefusal
      ? {
          sequence: (orderedEngineBlocks.at(-1)?.sequence ?? -1) + 1,
          round: combatRound ?? 1,
          source: 'player',
          actor: playerName,
          lines: [unsupportedActionNotice(String(unsupportedRefusal.action))],
        }
      : null;
    // #975 (strategist check): a refused fighter feature otherwise exists only
    // inside this reply text, and the in-combat reply is not persisted — a
    // player who reloads sees nothing, and nothing on screen says the feature
    // was refused until engine lines for something else arrive. The handler
    // turns these into a persisted system line of their own.
    const refusedFighterFeatures = refusedPlayerActions
      .filter((refusal) => refusal.action === 'second_wind' || refusal.action === 'action_surge')
      .map((refusal) => ({
        actionType: String(refusal.action),
        reason: String(refusal.playerFacingReason ?? refusal.engineRefusal ?? ''),
      }));
    return {
      ...narration,
      combatEngineBlocks: unsupportedBlock
        ? [...orderedEngineBlocks, unsupportedBlock]
        : orderedEngineBlocks,
      ...(refusedFighterFeatures.length ? { refusedFighterFeatures } : {}),
      text:
        playerTurn && !encounterAlreadyConcluded
          ? ensurePlayerTurnHandoff(refusedText, playerName)
          : refusedText,
    };
  };
  // #2160: the engine is done here, so a failure from now on is the telling's alone.
  const tellsThroughRowId = params.onTelling?.();
  const untoldTurn: UntoldTurn | null =
    sessionId &&
    (resolvedActions.length || resolvedPlayerCheck || orderedEngineTranscriptLines.length)
      ? {
          sessionId,
          blocks: orderedEngineBlocks,
          remainder: params.untoldRemainder,
          linesSaved: false,
          tellsThroughRowId,
          retell: tellTurn,
        }
      : null;
  if (untoldTurn) holdUntoldTurn(untoldTurn);
  return tellTurn(signal);
}

/** What the player sees after dismissing an attack or spell prompt. */
export function withdrawnActionNotice(
  action: StructuredCombatAction,
  how: 'dismissed' | 'cancelled' = 'dismissed',
): string {
  const what =
    action.action_type === 'cast_spell'
      ? `casting ${playerCombatSpellLabel(action.spell_id, action.spell_id)}`
      : 'that attack';
  if (how === 'cancelled') {
    return `You cancelled the cast, so ${what} did not happen and no spell slot was used. It is still your turn — what do you do?`;
  }
  return `You dismissed the roll, so ${what} did not happen. It is still your turn — what do you do?`;
}

/** The notice goes before the handoff, so a handoff the DM already wrote is taken off first. */
function withoutPlayerTurnHandoff(text: string, playerName: string): string {
  const handoff = `${playerName}, what do you do?`;
  const trimmed = text.trimEnd();
  return trimmed.toLowerCase().endsWith(handoff.toLowerCase())
    ? trimmed.slice(0, -handoff.length).trimEnd()
    : trimmed;
}

function ensurePlayerTurnHandoff(text: string, playerName: string): string {
  const handoff = `${playerName}, what do you do?`;
  if (text.trimEnd().toLowerCase().endsWith(handoff.toLowerCase())) return text;
  return `${text}\n\n${handoff}`.trim();
}
