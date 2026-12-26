// External/SDK Imports
import { useRef, useCallback, useEffect, useState } from 'react';

import { formatCombatEndLine } from '../../shared/combat-outcome-transcript';

import type { SceneSpec } from '../../../server-bun/src/tactical/types';
import type { LocalNotice } from '@/hooks/ai/types';
import type { TurnPhaseReporter } from '@/infrastructure/api/rest-client';
import type { AIResponse } from '@/services/ai-service';
import type { ChatMessage } from '@/types/game';
import type { RollRequest } from '@/types/roll-request';
import type { CombatEngineBlock } from '@/utils/combat-engine-blocks';
import type { DetectedEnemy, DetectedCombatAction } from '@/utils/combatDetection';

import { useAuth } from '@/contexts/AuthContext';
import { useCharacter } from '@/contexts/CharacterContext';
import { useCombat } from '@/contexts/CombatContext';
import { isEngineTaggedRoll } from '@/contexts/game/dice-queue-visibility';
import { useGame } from '@/contexts/GameContext';
import { fetchGameContext, buildAIContext } from '@/hooks/ai/ai-utils';
import {
  heldEntryResult,
  holdCombatEntryBeforeDm,
  recentNarrationFrom,
} from '@/hooks/ai/combat-entry-hold';
import { REST_IN_COMBAT_NOTICE, isRestRequest } from '@/hooks/ai/combat-notice';
import {
  SPELL_CAST_CANCELLED_NOTICE,
  combatTurnErrorMessage,
  combatTurnUiStateForEncounter,
  INITIAL_COMBAT_TURN_UI_STATE,
  playerParticipantForCharacter,
  preflightErrorStatus,
  reconcileCombatTurnAfterAction,
  type CombatTurnUiState,
} from '@/hooks/ai/combat-turn-preflight';
import { shadowConfrontationWithoutCombatEntry } from '@/hooks/ai/confrontation-without-combat-entry-shadow';
import { conversationHistoryFrom } from '@/hooks/ai/conversation-history';
import { handleDmActionsAndTransitions } from '@/hooks/ai/dm-actions-handler';
import {
  DEATH_SAVE_NOT_COUNTED_NOTICE,
  DYING_ACTION_REFUSED_NOTICE,
  dyingTurnDeclaration,
} from '@/hooks/ai/dying-turn';
import { shadowFailedCheckHarm } from '@/hooks/ai/failed-check-harm-shadow';
import { updateGamePhase, clampCombatIntentFlags } from '@/hooks/ai/game-phase-updater';
import {
  enforceNarrationGate,
  gateRollOutcomeContradiction,
  narrativeTurnHasNoEngineEvent,
  playerPickedListedOption,
  releaseHeldSideEffects,
  type NarrativeTurn,
} from '@/hooks/ai/narration-gate';
import { processRollRequests } from '@/hooks/ai/roll-processor';
import { logIncomingRolls, logRollRequests } from '@/hooks/ai/session-logger';
import { suspectsFabricatedOutcome } from '@/hooks/ai/silent-player-turn';
import { isTypedEndTurn } from '@/hooks/ai/typed-end-turn';
import logger from '@/lib/logger';
import {
  extractSheetCombatNames,
  filterOptionsAgainstSheet,
  optionList,
} from '@/services/ai/sheet-option-filter';
import { AIService, isRollOutcomeStale } from '@/services/ai-service';
import {
  endedReasonFromResult,
  endingHasOwnScreen,
} from '@/services/combat/combat-action-boundary';
import { executeAuthoritativeCombatIntent } from '@/services/combat/combat-action-executor';
import { playerInputOriginOf } from '@/services/combat/combat-action-origin';
import { consumeCombatEntryTypedAnswer } from '@/services/combat/combat-entry-confirmation-bridge';
import {
  clearCombatEntryTurnConfirmed,
  markCombatEntryTurnConfirmed,
} from '@/services/combat/combat-entry-delivery';
import { deathSaveTurnFor, withTurnHolder } from '@/services/combat/death-save-turn';
import { participantVital } from '@/services/combat/participant-vital';
import {
  hasPendingDeathSaveRoll,
  hasPendingPlayerRoll,
  isNarrativeRollCommitted,
  pendingPlayerRollLabel,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { sheetCastSignal } from '@/services/combat/sheet-cast-progress';
import { holdSaveCardBeforeDm } from '@/services/combat/sheet-cast-save-hold';
import { followEngineRows } from '@/services/combat/told-rows';
import { withoutUntoldLines, type UntoldTurn } from '@/services/combat/untold-turn';
import { MemoryManager } from '@/services/memory-manager';
import { SessionStateService } from '@/services/session-state-service';
import { fetchSessionTrackers } from '@/services/session-trackers';
import { userDataApi } from '@/services/user-data-api';
import { voiceConsistencyService } from '@/services/voice-consistency-service';
import { sanitizeDMText } from '@/utils/chatSanitizer';
import { messagesSupersededByCombatEnd } from '@/utils/combat-engine-blocks';
import { stripEngineGeneratedLinesFromSegments } from '@/utils/engine-lines';
import { ensureActionOptions } from '@/utils/ensure-action-options';
import { isNarrativeRollRequest, loggableRollType } from '@/utils/roll-request/engine-channel';

// Voice narration types
export interface NarrationSegment {
  type: 'narration' | 'dialogue' | 'action' | 'thought' | 'dm' | 'character' | 'transition';
  text: string;
  character?: string;
  voice_category?: string;
  npc_id?: string;
}

export interface DiceRoll {
  type: 'attack' | 'damage' | 'saving_throw' | 'ability_check' | 'initiative' | 'skill_check';
  dice_notation: string; // e.g., "1d20+4", "2d6+3"
  result: number;
  modifier: number;
  target?: number; // DC or AC
  success?: boolean;
  critical?: boolean;
  actor: string;
  context: string; // Description of what the roll is for
}

/**
 * Render guidance handed to the early-text callback.
 *
 * `suppressRender` is set for any turn the engine may still resolve after the text has been
 * parsed but before the final narration exists (roll requests, combat entry, or an in-combat
 * turn). Rendering the declaration prose on those turns shows a hit or miss the dice have not
 * decided yet — see #2139.
 */
export interface TextReadyOptions {
  suppressRender: boolean;
  /**
   * Whether this turn's `roll_requests` may be put in front of the player from the early
   * callback.
   *
   * On a combat-start or in-combat turn the DM's `roll_requests` are an engine declaration
   * channel, not player dice prompts: `rules-prompts.ts` asks for `initiative` and `attack`
   * entries so the combat pipeline can read the declared action, and
   * `dm-actions-handler.ts` strips both types once the encounter is seated. Prompting with the
   * raw list takes the single visible dice slot away from the engine's own initiative prompt and
   * throws the player's die away — see #2190. So only a non-combat narrative roll turn may
   * prompt early; every other turn waits for the filtered final list.
   */
  earlyRollPromptAllowed: boolean;
}

export interface EnhancedChatMessage extends ChatMessage {
  narrationSegments?: NarrationSegment[];
  diceRolls?: DiceRoll[];
  rollRequests?: RollRequest[];
  /** Backwards-compatible newline-delimited engine notice text. */
  localNotice?: string;
  /** Engine-authored notices with per-message persistence ownership. */
  localNotices?: LocalNotice[];
  /** The row that the notices stand after. Not set when they came after the seating of a fight. */
  noticesTellThroughRowId?: string;
  sceneSpec?: SceneSpec | null;
  /** The model was asked and sent no text (#2134). Other empty replies are empty on purpose. */
  dmSentNothing?: boolean;
  combatDetection?: {
    isCombat: boolean;
    confidence: number;
    combatType?: string;
    shouldStartCombat: boolean;
    shouldEndCombat: boolean;
    enemies: DetectedEnemy[];
    combatActions: DetectedCombatAction[];
  };
}

const DEFERRED_TASK_TIMEOUT_MS = 20_000;

// #919: a session whose most recent combat still owes the DM its ending facts
// (who died, why the fight stopped) is marked in sessionStorage. The facts sit on
// the concluded board and are served by the tactical-context GET, but the
// encounter itself is already cleared by the first post-combat turn, so the turn
// code below keeps fetching for a marked session until a fetch actually delivers
// them. Storage, not a hook ref: the game tree remounts per session, and a
// remount between the last in-combat turn and the first post-combat one must not
// lose the mark. Storage can be unavailable (privacy modes); the mark then
// simply never persists and the post-combat fetch does not happen.
const COMBAT_END_FACTS_PENDING_KEY = 'ir:combat-end-facts-pending:';

/**
 * The engine's final lines for the fallen screen: the last round's lines only,
 * at most three, newest last. Rows without a round all count as one round.
 */
function finalRoundLines(
  rows: ReadonlyArray<{ text: string; round?: number }>,
  limit = 3,
): string[] {
  const last = rows[rows.length - 1];
  if (!last) return [];
  return rows
    .filter((row) => row.round === last.round)
    .map((row) => row.text.trim())
    .filter(Boolean)
    .slice(-limit);
}

function markCombatEndFactsPending(sessionId: string): void {
  try {
    window.sessionStorage.setItem(COMBAT_END_FACTS_PENDING_KEY + sessionId, '1');
  } catch {
    // Storage unavailable: the mark is best-effort by design.
  }
}

/** True while a fight this tab saw has ending facts the DM has not been given yet (#2133). */
export function combatEndFactsPending(sessionId: string): boolean {
  try {
    return window.sessionStorage.getItem(COMBAT_END_FACTS_PENDING_KEY + sessionId) === '1';
  } catch {
    return false;
  }
}

function clearCombatEndFactsPending(sessionId: string): void {
  try {
    window.sessionStorage.removeItem(COMBAT_END_FACTS_PENDING_KEY + sessionId);
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

type TurnAbortSignal = AbortSignal & {
  onPlayerWaitChange?: (waiting: boolean) => void;
};

function combineAbortSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const activeSignals = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  if (activeSignals.length === 0) return undefined;
  if (activeSignals.length === 1) return activeSignals[0];

  const controller = new AbortController();
  const abort = (): void => controller.abort();
  for (const signal of activeSignals) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener('abort', abort, { once: true });
  }
  return controller.signal;
}

function rejectWhenAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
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
}

function runDeferredTask(
  label: string,
  task: (signal?: AbortSignal) => Promise<unknown>,
  signal?: AbortSignal,
): void {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error(`${label} timed out after ${DEFERRED_TASK_TIMEOUT_MS}ms`)),
      DEFERRED_TASK_TIMEOUT_MS,
    );
  });

  const abort = signal
    ? new Promise<never>((_, reject) => {
        if (signal.aborted) {
          reject(new DOMException('The request was aborted.', 'AbortError'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('The request was aborted.', 'AbortError')),
          { once: true },
        );
      })
    : null;

  void Promise.race([
    Promise.resolve().then(() => {
      if (signal?.aborted) return;
      return task(signal);
    }),
    timeout,
    ...(abort ? [abort] : []),
  ])
    .catch((error) => logger.error(`[useAIResponse] Deferred ${label} failed:`, error))
    .finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    });
}

// Re-export RollRequest for backward compatibility
export type { RollRequest } from '@/types/roll-request';

/**
 * useAIResponse Hook
 *
 * Handles AI response generation with memory context window.
 * Formats tasks, fetches game context, and calls the DM Agent.
 *
 * Roll processing, session logging, and phase updates are delegated
 * to extracted modules in src/hooks/ai/.
 *
 * @author AI Dungeon Master Team
 */
export const useAIResponse = (): {
  getAIResponse: (
    messages: ChatMessage[],
    sessionId: string,
    turnCount?: number,
    onTurnPhase?: TurnPhaseReporter,
    onTextReady?: (message: EnhancedChatMessage, options: TextReadyOptions) => Promise<void> | void,
    dmMessageId?: string,
    onEngineNotice?: (notice: LocalNotice) => void,
    signal?: AbortSignal,
    /**
     * #633 PR2: progressive DM narration chunks, in order, while the turn
     * streams. The hook forwards them to `AIService.chatWithDM`; the caller
     * renders them (the authoritative final text still flows through the
     * existing path).
     */
    onStreamChunk?: (chunk: string) => void,
    onStreamReset?: () => void,
  ) => Promise<EnhancedChatMessage>;
  combatTurnUiState: CombatTurnUiState;
  resumeCombatTurn: () => Promise<void>;
  terminalDeathState: {
    state: 'party_defeated';
    encounterId: string | null;
    receivedAt: number;
    /** The engine's final lines for the fallen character, when this turn produced them. */
    finalLines?: string[];
  } | null;
  /**
   * #1020: the campaign's ending landed this turn — the server completed the
   * session in /generate and kept the `campaign_ending` field on the reply.
   * While set, the UI renders the completion end state.
   */
  campaignCompletedState: {
    /** The ending's summary, as declared by the DM and stored as the session summary. */
    summary: string;
    /** The session this ending belongs to; the screen renders it only for that session. */
    sessionId: string;
    /** When this completion arrived; distinguishes repeat arrivals. */
    receivedAt: number;
  } | null;
  /**
   * #2517: restore the death screen for a session that already ended in
   * defeat (page load / reconnect). Resolves true when the screen is shown.
   */
  checkRestoredDefeat: (sessionId: string) => Promise<boolean>;
} => {
  const { setGamePhase, state: gameState, cancelDiceRoll } = useGame();
  const { refreshCombatState, recordDeathSaveTally, state: combatState } = useCombat();
  // #2133: a fight played only from the action bar runs no DM turn, so the mark a turn sets below
  // never came and the DM did not hear of the hits or the victory. Mark any fight this tab sees.
  const fightSessionId = combatState?.isInCombat ? combatState.activeEncounter?.sessionId : null;
  useEffect(() => {
    if (fightSessionId) markCombatEndFactsPending(fightSessionId);
  }, [fightSessionId]);
  const { user, userPlan } = useAuth();
  // #400: the owned character sheet (equipment/spells) for the suggestion filter. The
  // session context's character payload is identity+stats only, so it cannot source this.
  const { state: characterState } = useCharacter();
  const [combatTurnUiState, setCombatTurnUiState] = useState<CombatTurnUiState>(
    INITIAL_COMBAT_TURN_UI_STATE,
  );
  /**
   * #2456: the server reported a handled terminal game state (the party was
   * defeated) instead of a DM reply. While set, the UI renders the death
   * screen with the player's choices instead of the chat input.
   */
  const [terminalDeathState, setTerminalDeathState] = useState<{
    state: 'party_defeated';
    encounterId: string | null;
    /** When this terminal response arrived; distinguishes repeat arrivals. */
    receivedAt: number;
    /** The engine's final lines for the fallen character, when this turn produced them. */
    finalLines?: string[];
  } | null>(null);
  /**
   * #1020: the campaign's ending landed — the server completed the session in
   * /generate (story-ending.ts) and kept the reply's `campaign_ending` field,
   * which it nulls whenever the ending did not apply. While set, the UI
   * renders the completion end state instead of the composer.
   */
  const [campaignCompletedState, setCampaignCompletedState] = useState<{
    summary: string;
    sessionId: string;
    receivedAt: number;
  } | null>(null);
  const terminalDeathSessionRef = useRef<string>('');
  // The queue as of the latest render: a turn started from a stale closure must not cancel a roll
  // the player has already answered.
  const diceRollQueueRef = useRef(gameState.diceRollQueue);
  diceRollQueueRef.current = gameState.diceRollQueue;
  const lastSigRef = useRef<string>('');
  const lastCombatSessionIdRef = useRef<string>('');
  const lastCombatCharacterIdRef = useRef<string>('');
  const lastCombatEncounterRef = useRef<Awaited<ReturnType<typeof refreshCombatState>>>();
  // Track processed roll request signatures to prevent infinite re-parsing loops
  const processedRollRequestsRef = useRef<Set<string>>(new Set());

  const resumeCombatTurn = useCallback(async (): Promise<void> => {
    const sessionId = lastCombatSessionIdRef.current;
    if (!sessionId) return;

    setCombatTurnUiState((previous) => ({ ...previous, preflight: 'running', error: undefined }));
    try {
      const reconciliation = await reconcileCombatTurnAfterAction({
        sessionId,
        activeEncounter: lastCombatEncounterRef.current,
        characterId: lastCombatCharacterIdRef.current,
        refreshCombatState,
      });
      lastCombatEncounterRef.current = reconciliation.activeEncounter;
      setCombatTurnUiState(reconciliation.uiState);
    } catch (error) {
      logger.warn('COMBAT_TURN_RESUME_FAILED', {
        sessionId,
        encounterId: lastCombatEncounterRef.current?.id ?? null,
        status: preflightErrorStatus(error),
      });
      setCombatTurnUiState((previous) => ({
        ...previous,
        preflight: 'failed',
        error: combatTurnErrorMessage(error),
      }));
    }
  }, [refreshCombatState]);

  /**
   * #2517: on session load (and reconnect), ask the server whether this
   * session's character has fallen and restore the end state. The truth is
   * `character_stats.vital_state` in the session load payload, not the
   * encounter row. Switching to a different session clears a previous
   * session's screen first.
   */
  const checkRestoredDefeat = useCallback(async (sessionId: string): Promise<boolean> => {
    if (!sessionId) return false;
    if (terminalDeathSessionRef.current !== sessionId) {
      terminalDeathSessionRef.current = sessionId;
      setTerminalDeathState(null);
      // #1020: a previous session's completion screen must not follow the player
      // into a different session either.
      setCampaignCompletedState(null);
    }
    try {
      const fallen = await userDataApi.fetchSessionFallenState(sessionId);
      if (!fallen) return false;
      setTerminalDeathState({
        state: 'party_defeated',
        encounterId: null,
        receivedAt: Date.now(),
      });
      return true;
    } catch (error) {
      logger.warn('TERMINAL_STATE_RESTORE_FAILED', {
        sessionId,
        status: preflightErrorStatus(error),
      });
      return false;
    }
  }, []);

  /**
   * Calls the DM Agent to generate a response based on chat history and game context.
   * Handles structured responses with narration segments for voice synthesis.
   *
   * ⚡ Bolt: Memoized response generation to prevent downstream re-renders of
   * components consuming this hook when the parent component re-renders.
   */
  const getAIResponse = useCallback(
    async (
      messages: ChatMessage[],
      sessionId: string,
      turnCount?: number,
      onTurnPhase?: TurnPhaseReporter,
      onTextReady?: (
        message: EnhancedChatMessage,
        options: TextReadyOptions,
      ) => Promise<void> | void,
      dmMessageId?: string,
      onEngineNotice?: (notice: LocalNotice) => void,
      signal?: AbortSignal,
      onStreamChunk?: (chunk: string) => void,
      onStreamReset?: () => void,
    ): Promise<EnhancedChatMessage> => {
      // #2133: this request took the fight's ending facts. If it fails, the next one must take them.
      let tookCombatEndFacts = false;
      const engineRowsOfTurn = followEngineRows(
        sessionId,
        messages[messages.length - 1]?.sequenceNumber,
      );
      try {
        let timingCheckpoint = performance.now();
        logger.info('Getting AI response for session:', sessionId);

        const latestMessage = messages[messages.length - 1];
        // #2160: the engine resolved this turn earlier and its telling failed. Only the telling is
        // asked for: nothing below may read the turn as a new action by the player.
        const untoldTurn =
          latestMessage.context?.intent === 'retell_combat_turn'
            ? (latestMessage.context.turn as UntoldTurn)
            : undefined;
        // #400: consume eagerly at turn start, so a turn that fails before the entry hold
        // does not leak the flag to a later unrelated turn. The skip applies only when this
        // turn's message is the one typed while the card was up.
        const typedEntryAnswer = consumeCombatEntryTypedAnswer(latestMessage.text);
        const turnSignal = signal as TurnAbortSignal | undefined;
        const awaitPlayerInput = async <T>(promise: Promise<T>): Promise<T> => {
          turnSignal?.onPlayerWaitChange?.(true);
          try {
            return await rejectWhenAborted(promise, signal);
          } finally {
            turnSignal?.onPlayerWaitChange?.(false);
          }
        };
        const throwIfAborted = (): void => {
          if (signal?.aborted) throw new DOMException('The request was aborted.', 'AbortError');
        };
        throwIfAborted();
        lastCombatSessionIdRef.current = sessionId;

        const deathSaveTurn =
          latestMessage.context?.intent === 'death_save_turn'
            ? deathSaveTurnFor(latestMessage.context.actionId as string | undefined)
            : undefined;
        // The save can have ended before this turn listened. A failed save is handled below.
        deathSaveTurn?.save.then(
          ({ execution }) =>
            engineRowsOfTurn.note(
              (
                execution.result as
                  | { engineRows?: Parameters<typeof engineRowsOfTurn.note>[0] }
                  | undefined
              )?.engineRows,
            ),
          () => undefined,
        );
        // A saved message that is asked for again can have engine lines under it already. Only a
        // system row counts: a late story has a high number and stands higher up.
        if (typeof latestMessage.sequenceNumber === 'number') {
          engineRowsOfTurn.note(
            messages
              .filter(
                (row) =>
                  row.sender === 'system' &&
                  (row.sequenceNumber ?? 0) > latestMessage.sequenceNumber!,
              )
              .map(({ id, sequenceNumber, context }) => ({
                id,
                sessionId,
                sequence: sequenceNumber,
                context,
              })),
          );
        }

        // Guard against repeated message processing. The history the player's message sits on is
        // part of its identity: the loaded message window is capped (PAGE_SIZE), so past the cap
        // `messages.length` is the same on every turn, and the same words typed twice in a row
        // were taken for one turn and silently skipped, with no request sent and no UI (#2530).
        const previousRow = messages[messages.length - 2];
        // #2134: a message with its own id is never a repeat of a different message.
        // #2178: two death saves told back to back have the same words; the save's id tells them apart.
        const sig = `${sessionId}|${latestMessage.id ?? ''}|${latestMessage.text}|${messages.length}|${
          previousRow?.id ?? ''
        }|${previousRow?.sequenceNumber ?? ''}|${previousRow?.timestamp ?? ''}|${
          deathSaveTurn?.actionId ?? ''
        }`;
        if (lastSigRef.current === sig) {
          logger.warn('DUPLICATE_PLAYER_TURN_SKIPPED', {
            sessionId,
            messageCount: messages.length,
          });
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: { emotion: 'neutral', intent: 'response' },
          };
        }
        lastSigRef.current = sig;
        // An aborted turn must not poison the duplicate guard. Otherwise an explicit retry with
        // the same text is mistaken for the late result of the timed-out turn and returns before
        // combat resolution can run again.
        signal?.addEventListener(
          'abort',
          () => {
            if (lastSigRef.current === sig) lastSigRef.current = '';
          },
          { once: true },
        );

        // Clear processed roll requests on new player ACTION (not dice roll)
        const isDiceRollMessage = latestMessage.context?.intent === 'dice_roll';
        // The DM's turn at a fight's end is not something the player did (#2133), so a roll that
        // still waits on the player stays.
        const isPlayerAction =
          !isDiceRollMessage && !untoldTurn && latestMessage.context?.intent !== 'combat_end_turn';
        // Taking any other action is an answer to a waiting attack die too, and the answer is
        // "not this one". Settle it engine-rolled before this turn starts, so the pending
        // attack resolves instead of sitting behind a popup the player has visibly left. There
        // is deliberately no wall-clock timeout: a popup open overnight is a player who came
        // back, not a failure.
        // #2178: a death save is never another action's to settle. It opens while an earlier turn
        // still waits on its prose, and only the player or its own timer answers it.
        if (isPlayerAction && hasPendingPlayerRoll() && !hasPendingDeathSaveRoll()) {
          const label = pendingPlayerRollLabel();
          logger.info('[PlayerRoll] superseded by a new player action; the engine rolls it');
          settlePendingPlayerRoll({ d20: null });
          onEngineNotice?.({
            text: `Your ${label ?? 'combat'} roll was rolled for you because you took another action.`,
            persist: true,
            tellsThroughRowId: engineRowsOfTurn.lastRowId(latestMessage.id),
          });
        }
        // A narrative roll the DM asked for (a skill check, a save) that is still unanswered
        // when the player takes another action is set aside the same way, and the player is told.
        // Nothing in the send pipeline waits on it (#2530). A retry of an unanswered turn is not
        // another action, and a die the player has already thrown is not set aside.
        if (isPlayerAction && latestMessage.context?.intent !== 'resume_unanswered') {
          for (const roll of diceRollQueueRef.current.pendingRolls) {
            if (
              roll.status !== 'pending' ||
              isEngineTaggedRoll(roll) ||
              isNarrativeRollCommitted(roll.id)
            ) {
              continue;
            }
            logger.warn('DM_ROLL_REQUEST_CANCELLED', {
              reason: 'superseded_by_player_action',
              type: loggableRollType(roll.requestType),
            });
            cancelDiceRoll(roll.id);
            onEngineNotice?.({
              text: `Your ${roll.description} roll was set aside because you took another action.`,
              persist: true,
              tellsThroughRowId: engineRowsOfTurn.lastRowId(latestMessage.id),
            });
          }
        }
        if (!isDiceRollMessage) {
          logger.debug('[useAIResponse] New player action - clearing processed roll requests');
          processedRollRequestsRef.current.clear();
        }

        // Log incoming dice roll results (delegated to session-logger)
        await rejectWhenAborted(logIncomingRolls(sessionId, latestMessage), signal);

        // Combat truth for this turn is re-read from the server rather than taken from the last
        // render. Everything below — the tactical-context fetch, the combat flag the DM is told,
        // and structured action execution — reads these two locals, so a fight the server ended
        // on a killing blow (or started while this closure was already captured) is seen here.
        let activeEncounter = await rejectWhenAborted(refreshCombatState(signal), signal);
        logger.info('TURN_PREFLIGHT_TIMING', {
          sessionId,
          stage: 'incoming-roll-log-and-combat-refresh',
          ms: Math.round(performance.now() - timingCheckpoint),
        });
        timingCheckpoint = performance.now();
        let isInCombat = activeEncounter?.phase === 'active';
        // #2178: the save does not wait for this turn, so the board can have moved on, or the fight
        // can be over. The turn tells the save on the board it was owed on; the truth is read again
        // after the resolution.
        if (deathSaveTurn) {
          activeEncounter = deathSaveTurn.encounter;
          isInCombat = true;
        }

        // Detect if this is the first player message in the session
        const isFirstMessage = messages.filter((m) => m.sender === 'player').length <= 1;

        const [gameContext, relevantMemories] = await rejectWhenAborted(
          Promise.all([
            fetchGameContext(sessionId).then((value) => {
              logger.info('TURN_PREFLIGHT_TIMING', {
                sessionId,
                stage: 'game-context',
                ms: Math.round(performance.now() - timingCheckpoint),
              });
              return value;
            }),
            MemoryManager.getRelevantMemories(sessionId, latestMessage.text, 8).then((value) => {
              logger.info('TURN_PREFLIGHT_TIMING', {
                sessionId,
                stage: 'relevant-memories',
                ms: Math.round(performance.now() - timingCheckpoint),
              });
              return value;
            }),
          ]),
          signal,
        );

        logger.info('TURN_PREFLIGHT_TIMING', {
          sessionId,
          stage: 'game-voice-memory-parallel',
          ms: Math.round(performance.now() - timingCheckpoint),
        });
        timingCheckpoint = performance.now();

        if (!gameContext) {
          throw new Error('Failed to fetch game context');
        }

        const characterRecord = gameContext.character as Record<string, unknown>;
        const characterId = String(characterRecord.id || '');
        lastCombatCharacterIdRef.current = characterId;
        lastCombatEncounterRef.current = activeEncounter;
        // #400: the DM's suggested options are filtered against the owned sheet —
        // an option naming a spell or attack the character cannot use never reaches the
        // screen. Without a sheet the filter is a no-op: filtering against an empty sheet
        // would drop legitimate suggestions.
        const sheetCombatNames = extractSheetCombatNames(
          characterState.character as Record<string, unknown> | null,
        );
        const filterSheetOptions = (options: unknown[]): unknown[] =>
          sheetCombatNames ? filterOptionsAgainstSheet(options, sheetCombatNames) : options;

        // A character on the floor cannot act (SRD 5.1): the one thing their turn holds is the
        // death saving throw, which the dying panel's driver sends as `death_save_turn`. Any other
        // message is refused here with the reason — no DM turn, no engine call. A dice result for
        // a narrative check is not an action and passes.
        const dyingPlayer = isInCombat
          ? playerParticipantForCharacter(activeEncounter, characterId)
          : undefined;
        const isDyingTurn = latestMessage.context?.intent === 'death_save_turn';
        const playerIsDying = Boolean(dyingPlayer && participantVital(dyingPlayer) === 'dying');
        if (playerIsDying && !isDyingTurn && !isDiceRollMessage && !untoldTurn) {
          logger.info('DYING_ACTION_REFUSED', { sessionId });
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: { emotion: 'neutral', intent: 'response' },
            localNotice: DYING_ACTION_REFUSED_NOTICE,
            localNotices: [{ text: DYING_ACTION_REFUSED_NOTICE, persist: true }],
          };
        }

        const playerInputOrigin = playerInputOriginOf(latestMessage);

        // #784: a typed message that is nothing but an end-of-turn takes the End turn intent,
        // before the DM is called. The DM model cannot emit `end_turn` (the `combat_actions`
        // vocabulary has no such action type), so routing the phrase through it produced "that was
        // not a combat action" and left the turn open. This is the same intent the button posts,
        // and the server writes the boundary row and the creatures that follow onto the response
        // (#2658).
        const endTurnPlayer =
          isInCombat && playerInputOrigin === 'typed'
            ? playerParticipantForCharacter(activeEncounter, characterId)
            : undefined;
        if (
          endTurnPlayer &&
          activeEncounter?.id &&
          activeEncounter.currentTurnParticipantId === endTurnPlayer.id &&
          isTypedEndTurn(latestMessage.text)
        ) {
          const endTurn = await executeAuthoritativeCombatIntent(activeEncounter.id, {
            type: 'end_turn',
            actorId: endTurnPlayer.id,
            actionId: crypto.randomUUID(),
          });
          const endedReason = endedReasonFromResult(endTurn);
          await rejectWhenAborted(refreshCombatState(signal), signal);
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: {
              emotion: 'neutral',
              intent: 'response',
              // #2178: a creature's turn ended the fight, and this turn asks the DM nothing.
              ...(endedReason && !endingHasOwnScreen(endedReason)
                ? { fightEndLine: formatCombatEndLine(endedReason) }
                : {}),
            },
          };
        }

        // The board the DM is told about. A creature can have acted since a death save began.
        let toldEncounter = activeEncounter;
        let deathSave = deathSaveTurn?.save;
        // #2178: a save that did not count is not told. The dying panel has the Roll control back.
        if (deathSaveTurn) {
          const counted = await awaitPlayerInput(
            deathSaveTurn.save.then(
              () => true,
              () => false,
            ),
          );
          if (!counted) {
            return {
              text: '',
              sender: 'dm',
              timestamp: new Date().toISOString(),
              context: { emotion: 'neutral', intent: 'response' },
              localNotice: DEATH_SAVE_NOT_COUNTED_NOTICE,
              localNotices: [{ text: DEATH_SAVE_NOT_COUNTED_NOTICE, persist: true }],
            };
          }
          const current = await rejectWhenAborted(refreshCombatState(signal), signal);
          if (current?.phase === 'active' && current.id === deathSaveTurn.encounter.id) {
            toldEncounter = current;
            deathSave = deathSaveTurn.save.then((settled) => withTurnHolder(settled, current));
          }
        }

        setCombatTurnUiState(
          combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId, 'running'),
        );

        const combatWasActiveAtRequestStart = isInCombat || Boolean(untoldTurn);

        /** The turn is withdrawn: no DM text, one notice, and the turn state reads as settled. */
        const castCancelledReply = (notice: string): EnhancedChatMessage => {
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: { emotion: 'neutral', intent: 'response' },
            localNotice: notice,
            localNotices: [{ text: notice, persist: true }],
          };
        };

        // #614: a rest request in a fight is refused in words before the DM is called. A rest is
        // not an action the engine resolves in a fight (SRD 5.1: a rest needs time out of combat).
        // Same shape as the dead-foe refusal (#1595): the notice persists, the turn settles, and
        // the player's own message stays in the timeline with the turn still theirs.
        if (isInCombat && !isDiceRollMessage && isRestRequest(latestMessage.text)) {
          logger.info('REST_IN_COMBAT_REFUSED', { sessionId });
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: { emotion: 'neutral', intent: 'response' },
            localNotice: REST_IN_COMBAT_NOTICE,
            localNotices: [{ text: REST_IN_COMBAT_NOTICE, persist: true }],
          };
        }

        // #2392: the sheet's Cast of a save spell asks the player before the DM is called; the
        // card needs no model output, and the DM's reply used to come first.
        const heldSave = await awaitPlayerInput(
          holdSaveCardBeforeDm({
            origin: playerInputOriginOf(latestMessage),
            spellId: latestMessage.context?.spellId,
            activeEncounter: isInCombat ? activeEncounter : null,
          }),
        );
        // Cancel cast (#2418): the DM was never called and the engine spent nothing.
        if (heldSave === 'cancelled') return castCancelledReply(SPELL_CAST_CANCELLED_NOTICE);

        logger.info('TURN_PREFLIGHT_TIMING', {
          sessionId,
          stage: 'save-card-player-wait',
          ms: Math.round(performance.now() - timingCheckpoint),
        });
        timingCheckpoint = performance.now();

        logger.debug('Calling DM Agent with context:', {
          gameContext,
          isFirstMessage,
          combatDetected: isInCombat,
        });

        // Build conversation history for AIService
        const conversationHistory = conversationHistoryFrom(messages.slice(0, -1));

        // Create AI context with combat awareness
        const aiContext = buildAIContext({
          sessionId,
          userId: user?.id,
          starterCampaignId: gameContext.starterCampaignId,
          currentSceneDescription: gameContext.currentSceneDescription,
          campaign: gameContext.campaign,
          character: gameContext.character,
          currentPhase: gameState.currentPhase,
          isInCombat,
          encounterId: toldEncounter?.id,
          currentTurnParticipantId: toldEncounter?.currentTurnParticipantId,
          pendingRollsCount: gameState.diceRollQueue.pendingRolls.length,
          currentRound: toldEncounter?.currentRound,
          participants: toldEncounter?.participants,
        });

        // The tactical server computes geometry. The DM receives only its bounded
        // ASCII/digest context and never derives distances or line of sight itself.
        //
        // #919: the fetch also runs on the first turn AFTER a combat this session
        // has seen. The ending facts are recorded on the concluded board and the
        // route serves them with no board left, but `refreshCombatState` has
        // already cleared the encounter by then, so an in-combat-only gate never
        // delivers them — the DM narrates from its pre-kill picture and offers
        // attacks on the dead (Hark D2-006). The entity id only centres the board
        // digest; with no board left a placeholder goes in its place, exactly as
        // the headless client passes on its post-combat turn.
        if (isInCombat && sessionId) markCombatEndFactsPending(sessionId);
        const postCombatFactsPending =
          !isInCombat && !untoldTurn && sessionId ? combatEndFactsPending(sessionId) : false;
        const tacticalEntityId = isInCombat
          ? toldEncounter?.currentTurnParticipantId
          : postCombatFactsPending
            ? '-'
            : undefined;
        if (sessionId && tacticalEntityId) {
          try {
            const tacticalRequest = signal
              ? userDataApi.getTacticalMapContext(sessionId, tacticalEntityId, signal)
              : userDataApi.getTacticalMapContext(sessionId, tacticalEntityId);
            const tacticalResponse = await rejectWhenAborted(tacticalRequest, signal);
            if (!tacticalResponse.ok && postCombatFactsPending) {
              // The route answers 404 only when no board is left and nothing is
              // pending on it: the ending facts are spent, so stop asking.
              clearCombatEndFactsPending(sessionId);
            }
            if (tacticalResponse.ok) {
              // #849: the delivery token travels with the one-shot facts; ai-service
              // echoes it on the generate call so the server can confirm delivery
              // and finally delete the batch.
              const payload = (await tacticalResponse.json()) as {
                tacticalContext?: string;
                deliveryToken?: string;
              };
              if (payload.tacticalContext)
                aiContext.gameState.tacticalContext = payload.tacticalContext;
              if (payload.deliveryToken && aiContext.gameState)
                aiContext.gameState.tacticalDeliveryToken = payload.deliveryToken;
              // The ending facts are one-shot, and only a response that actually
              // carried them ends the post-combat fetching: an ok response with
              // neither context nor a delivery token means the board is still
              // there but nothing was pending on it yet, and the fight's ending
              // facts can still be recorded against it (#919).
              if (postCombatFactsPending && (payload.tacticalContext || payload.deliveryToken)) {
                clearCombatEndFactsPending(sessionId);
                tookCombatEndFacts = true;
              }
            }
          } catch (error) {
            logger.warn('Unable to load tactical context; continuing without map context', error);
          }
        }

        logger.debug('AI Context with combat awareness:', {
          phase: gameState.currentPhase,
          inCombat: isInCombat,
          pendingRolls: gameState.diceRollQueue.pendingRolls.length,
          currentTurn: activeEncounter?.currentTurnParticipantId,
        });

        logger.info('TURN_PREFLIGHT_TIMING', {
          sessionId,
          stage: 'history-context-and-tactical-fetch',
          ms: Math.round(performance.now() - timingCheckpoint),
        });
        timingCheckpoint = performance.now();
        onTurnPhase?.('preflight');

        // #2341: a message that names an attack on a creature, with no encounter open, asks the
        // player before the DM is called. The DM answering first is how a Chill Touch got
        // narrated as a miss with no roll (run 14). Strike goes to the engine below with no
        // DM text yet; "Do something else" calls the DM with a note that nothing happened.
        // #400: a message typed while the card was up already answered it — the typed action
        // is the player's combat declaration, so the hold is skipped and the engine resolves it.
        // (typedEntryAnswer was consumed at turn start.)
        const heldEntry =
          !activeEncounter && !isDiceRollMessage && !typedEntryAnswer && !untoldTurn
            ? await awaitPlayerInput(
                holdCombatEntryBeforeDm({
                  sessionId,
                  message: latestMessage.text,
                  characterRecord,
                  recentNarration: recentNarrationFrom(messages.slice(0, -1)),
                }),
              )
            : null;
        logger.info('TURN_PREFLIGHT_TIMING', {
          sessionId,
          stage: 'combat-entry-detection-and-player-wait',
          ms: Math.round(performance.now() - timingCheckpoint),
        });
        // #1595: a named creature the ledger marks dead is refused in words. No DM call, no roll.
        if (heldEntry?.decision === 'refused') {
          logger.info('DEAD_FOE_ATTACK_REFUSED', { sessionId });
          // Settle the preflight the turn set to 'running' above, or the composer stays disabled.
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: { emotion: 'neutral', intent: 'response' },
            localNotice: heldEntry.notice,
            localNotices: [{ text: heldEntry.notice, persist: true }],
          };
        }
        // #1678: a newer card replaced the prompt this turn was holding. The held turn is dropped
        // in favour of that card: no DM call, no notice, and no 'declined' flag for the DM.
        if (heldEntry?.decision === 'replaced') {
          logger.info('COMBAT_ENTRY_HOLD_REPLACED', { sessionId });
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
          return {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: { emotion: 'neutral', intent: 'response' },
          };
        }
        const entryDeclined = heldEntry?.decision === 'declined';
        if (heldEntry?.decision === 'declined') {
          aiContext.gameState.combatEntryDeclined = heldEntry.label;
        }
        // #1041: a click on a listed option sends only the option's text, so whether this
        // turn answers one is determined against the previous DM reply's offered options.
        // #1050 B2: a combat end withdraws the pre-fight reply's options (#864), so a DM
        // reply the fight superseded is not an option source — its menu is no longer live,
        // and the renderer already refuses to show it.
        const supersededByCombatEnd = messagesSupersededByCombatEnd(messages);
        const previousDmMessage = [...messages]
          .reverse()
          .find((message) => message?.sender === 'dm' && !supersededByCombatEnd.has(message));
        // #1050 B1: a declined entry un-answers the pick — the player chose "Do something
        // else" after the click — so no part of the pick is left on the turn and the reply
        // is gated as the plain narrative turn the decline path makes it (#2341).
        const pickedListedOption =
          playerPickedListedOption(latestMessage.text, previousDmMessage) && !entryDeclined;
        // A declined entry's reply is checked as a plain narrative turn: its combat fields are
        // blanked below, whatever the model asked for. A turn that began in combat is never
        // narrative: its resolution can end the fight and clear `isInCombat`, and the DM is then
        // describing the engine's own hits.
        const narrativeTurnOf = (reply: AIResponse): NarrativeTurn => ({
          isInCombat: isInCombat || combatWasActiveAtRequestStart,
          isDiceRollMessage: !!isDiceRollMessage,
          playerInputOrigin,
          playerPickedListedOption: pickedListedOption,
          result: entryDeclined ? { text: reply.text } : reply,
        });
        // Only a turn that could end up gated parks its memory and world writes; the rest write
        // as they always did.
        const holdSideEffects = narrativeTurnHasNoEngineEvent(narrativeTurnOf({ text: '' }));
        // The dying player's turn has no declaration for the DM to write: the action is the
        // death save, built here from the engine's own state, and the DM is called once, after
        // the engine resolves it, to narrate (#2518).
        const dyingTurnPlayer =
          isDyingTurn && activeEncounter?.phase === 'active'
            ? playerParticipantForCharacter(activeEncounter, characterId)
            : undefined;
        const askDm = untoldTurn
          ? async (): Promise<AIResponse> => ({
              text: '',
              combat_actions: [],
              roll_requests: [],
              combat_transition: untoldTurn.remainder?.combatTransition ?? 'none',
              combat_exits: untoldTurn.remainder?.combatExits,
            })
          : heldEntry && heldEntry.decision !== 'declined'
            ? async () => heldEntryResult(heldEntry.pending)
            : isDyingTurn
              ? async () => dyingTurnDeclaration(dyingTurnPlayer)
              : AIService.chatWithDM;

        // A cast from the sheet can be cancelled while the DM reads the scene (#2418). Aborting
        // the request is safe: for a story cast the server skips the slot spend when the
        // request signal is aborted (#1021 FIX round 1), so a cancelled cast spends nothing;
        // an in-combat turn's prose and side effects are not saved until the engine is handed
        // the cast, after this reply.
        const castSignal = playerInputOrigin === 'sheet_cast' ? sheetCastSignal() : null;
        const requestSignal = combineAbortSignals(signal, castSignal ?? undefined);
        // Cancelled while queued behind another turn, or during the context fetch above.
        if (castSignal?.aborted) return castCancelledReply(SPELL_CAST_CANCELLED_NOTICE);
        const askDmUnlessCancelled = async (
          params: Parameters<typeof AIService.chatWithDM>[0],
        ): Promise<AIResponse | null> => {
          try {
            return await askDm({
              ...params,
              ...(requestSignal ? { signal: requestSignal } : {}),
            });
          } catch (error) {
            if (castSignal?.aborted) return null;
            throw error;
          }
        };

        // The poll can see the stored proposal before this request returns. A turn
        // that already struck must not be asked again (#913, #400).
        if (sessionId && (heldEntry?.decision === 'confirmed' || typedEntryAnswer)) {
          markCombatEntryTurnConfirmed(sessionId);
        }

        // #2234: a story stands after the last row that exists when the DM is asked for it. Outside
        // a fight only an engine row counts: there the player's row is the row before it already.
        let tellsThroughRowId = untoldTurn?.tellsThroughRowId;
        let askedToTellTheEngine = false;
        const nameLastRowTold = (): string | undefined => {
          tellsThroughRowId = engineRowsOfTurn.lastRowId(
            combatWasActiveAtRequestStart ? latestMessage.id : undefined,
          );
          return tellsThroughRowId;
        };
        if (!untoldTurn) nameLastRowTold();

        // Call AIService
        const answered = await askDmUnlessCancelled({
          message: latestMessage.text,
          // #2609: the dice-UI send path opens the roll-outcome gate from the
          // roll itself, not from message text. #2356: a retried roll has no dice on it, and its
          // request has always gone without the outcome. The log keeps the outcome now, so say so here.
          ...(isDiceRollMessage && latestMessage.context?.diceRoll ? { isDiceRollMessage } : {}),
          // #633 PR2: opt the main DM turn into streamed narration deltas. No
          // preview while combat is active: the early render suppresses those
          // turns (#2139), so the preview follows the same contract.
          ...(onStreamChunk && !combatWasActiveAtRequestStart ? { onStream: onStreamChunk } : {}),
          ...(onStreamReset && onStreamChunk && !combatWasActiveAtRequestStart
            ? { onStreamReset }
            : {}),
          context: aiContext,
          conversationHistory,
          userPlan: userPlan || undefined,
          turnCount,
          relevantMemories,
          onTurnPhase,
          ...(holdSideEffects ? { holdSideEffects } : {}),
          // #2218: the server persists a display-ready reply under the id the caller reserved.
          // `inCombat` carries the same combat-sequence test the early render uses below, so
          // the server never keeps prose for a turn the engine may still resolve.
          ...(dmMessageId
            ? {
                dmReply: {
                  messageId: dmMessageId,
                  ...(isDiceRollMessage && latestMessage.context?.rollRequestId
                    ? { rollRequestId: latestMessage.context.rollRequestId }
                    : {}),
                  // A sheet cast may be cancelled while the request is in flight, but the
                  // cancellation signal is not combat state. Reporting every sheet cast as
                  // `inCombat` made the server skip the story spell-slot spend (and the other
                  // story appliers) whenever the Cast button was used outside combat (#1021).
                  inCombat: Boolean(isInCombat),
                  // A sheet cast may still be cancelled after the request reaches the server.
                  // Keep that provisional prose out of the reload fallback without conflating
                  // cancellation with combat, so story spell slots still spend normally.
                  ...(castSignal ? { holdProse: true } : {}),
                  // The client's own gate predicate, so the server's harm check stands down on
                  // exactly the turns the client gate does (a dice-roll message, say).
                  narrationGated: holdSideEffects,
                },
              }
            : {}),
          ...(onTextReady
            ? {
                onTextReady: async (parsedResult: AIResponse) => {
                  // A combat response is not display-ready until the authoritative player and
                  // NPC sequence has been resolved. Rendering this speculative DM text early lets
                  // the NPC rows land after it in the transcript (#2127).
                  const combatSequencePending = isInCombat;
                  // A declined entry is not a combat turn: whatever the model asked for, no roll
                  // is prompted and no fight starts (#2341).
                  const earlyRollRequests = (
                    entryDeclined ? [] : parsedResult.roll_requests || []
                  ) as RollRequest[];
                  const earlyShouldStartCombat =
                    !entryDeclined &&
                    (!!parsedResult.combatDetection?.shouldStartCombat ||
                      parsedResult.combat_transition === 'start');
                  // The engine can still resolve this turn after the text is parsed:
                  // `requestPlayerAttackRoll` and combat resolution both run inside
                  // `handleDmActionsAndTransitions`, which executes after this callback. Rendering
                  // the declaration prose first shows an outcome the dice have not decided yet
                  // (#2139), so any turn the engine may resolve suppresses the early render.
                  // Non-combat, non-roll turns keep it (the #2095 fast-render win).
                  // A narrative reply the gate below would reject is not shown first (#2373); a
                  // clean one keeps the early render.
                  const earlyGateMayReject =
                    narrativeTurnHasNoEngineEvent(narrativeTurnOf(parsedResult)) &&
                    suspectsFabricatedOutcome(parsedResult.text, { playerMayHaveActed: true });
                  const suppressRender =
                    combatSequencePending ||
                    earlyShouldStartCombat ||
                    earlyRollRequests.length > 0 ||
                    earlyGateMayReject;
                  // Combat turns hand their roll requests to the engine, not to the dice popup
                  // (#2190). Only a narrative roll turn outside combat may prompt early.
                  const earlyRollPromptAllowed =
                    earlyRollRequests.length > 0 &&
                    !combatSequencePending &&
                    !earlyShouldStartCombat;
                  let earlyText = parsedResult.text;
                  const earlyOptions = optionList(parsedResult.options);
                  if (!suppressRender && earlyOptions.length) {
                    earlyText = `${earlyText.trim()}\n\n${filterSheetOptions(earlyOptions).join('\n')}`;
                  }

                  await onTextReady(
                    {
                      text: earlyText,
                      id: parsedResult.dmMessageId,
                      sender: 'dm',
                      timestamp: new Date().toISOString(),
                      context: {
                        emotion: 'neutral',
                        intent: 'response',
                        combat_transition: parsedResult.combat_transition ?? 'none',
                        scene_spec: parsedResult.scene_spec != null,
                        // #1315: the turn layer reads this to know a pending entry
                        // arrived even when the turn later times out before seating.
                        combat_entry_pending: parsedResult.combat_entry_pending != null,
                      },
                      narrationSegments: parsedResult.narrationSegments,
                      diceRolls: (parsedResult.dice_rolls || []) as DiceRoll[],
                      rollRequests: earlyRollRequests,
                      sceneSpec: (parsedResult.scene_spec as SceneSpec | null | undefined) ?? null,
                      combatDetection: {
                        isCombat: parsedResult.combatDetection?.isCombat || false,
                        confidence: parsedResult.combatDetection?.confidence || 1,
                        combatType: parsedResult.combatDetection?.combatType || 'none',
                        shouldStartCombat: earlyShouldStartCombat,
                        shouldEndCombat: !!parsedResult.combatDetection?.shouldEndCombat,
                        enemies: parsedResult.combatDetection?.enemies || [],
                        combatActions: parsedResult.combatDetection?.combatActions || [],
                      },
                    },
                    { suppressRender, earlyRollPromptAllowed },
                  );
                },
              }
            : {}),
        });
        if (!answered || castSignal?.aborted)
          return castCancelledReply(SPELL_CAST_CANCELLED_NOTICE);
        const dmSentNothing =
          askDm === AIService.chatWithDM && !sanitizeDMText(answered.text).trim();
        let result = answered;

        if (result.combatUtilityLine) {
          activeEncounter = await refreshCombatState(signal);
          return castCancelledReply(result.combatUtilityLine);
        }

        // #2456: the party was defeated. Settle the preflight state (it was
        // set to 'running' above and must not wedge the UI on "Checking whose
        // turn it is… / Resuming…"), surface the death screen, and return a
        // terminal message so the caller skips ordinary DM-reply processing.
        if (result.terminalState === 'party_defeated') {
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(null, false, lastCombatCharacterIdRef.current),
          );
          setTerminalDeathState({
            state: 'party_defeated',
            encounterId: result.terminalEncounterId ?? null,
            receivedAt: Date.now(),
          });
          const terminalMessage: EnhancedChatMessage = {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: {
              intent: 'terminal',
              terminalState: 'party_defeated',
            },
          };
          return terminalMessage;
        }

        if (entryDeclined) {
          // The prompt already says nothing happened; this is the half that does not depend on the
          // model complying, the same blanking the handler's own decline branch does.
          result = {
            ...result,
            combat_transition: 'none',
            combat_entry_pending: undefined,
            combat_actions: [],
            map_actions: [],
            roll_requests: [],
            ...(result.combatDetection
              ? { combatDetection: { ...result.combatDetection, shouldStartCombat: false } }
              : {}),
          };
        }

        // #2373: outside combat, a turn with no roll, no dice result and no combat declaration has
        // no engine line, so the reply is the only account of it. One that claims harm is asked
        // for again with the violation named, then replaced. The in-combat twin of this check is
        // in combat-resolution-step.ts, and both go through `enforceNarrationGate`.
        if (narrativeTurnHasNoEngineEvent(narrativeTurnOf(result))) {
          result = (
            await enforceNarrationGate({
              narration: result,
              sessionId,
              branch: 'narrative',
              playerMayHaveActed: true,
              // #1048: on a picked turn the gate's checks run, but the no-effect
              // replacement is skipped — the story advances on the DM's own offer.
              pickedListedOption,
              regenerate: (violation) =>
                AIService.chatWithDM({
                  message: latestMessage.text,
                  narrationViolation: violation,
                  holdSideEffects: true,
                  context: aiContext,
                  conversationHistory,
                  userPlan: userPlan || undefined,
                  turnCount,
                  relevantMemories,
                  ...(requestSignal ? { signal: requestSignal } : {}),
                }),
            })
          ).narration;
        } else {
          releaseHeldSideEffects(result);
        }

        // #610: a failed check that narrates injury with no engine damage is logged (shadow only).
        if (isDiceRollMessage && sessionId) {
          await shadowFailedCheckHarm({
            narration: result,
            sessionId,
            inCombat: isInCombat || combatWasActiveAtRequestStart,
            declaredDamage: result.damage,
            conversationHistory,
            getOutcome: (sid) => SessionStateService.getLatestRollOutcome(sid),
            isStale: (outcome, history) => isRollOutcomeStale(outcome, history),
          });
        }
        // #1704: a confrontation narrated with no combat-entry signal is logged (shadow only).
        if (!entryDeclined) {
          shadowConfrontationWithoutCombatEntry({
            reply: result,
            sessionId,
            inCombat: isInCombat || combatWasActiveAtRequestStart,
          });
        }
        // #266: a roll-result turn carries the engine's authoritative verdict for the roll, and
        // the reply must follow it. A failed check narrated as a success (or the reverse) is
        // rejected once with the verdict named, then replaced like any other gated reply. The
        // harm check does not run here: the engine did resolve something, so harm claims may
        // be legitimate — only contradiction of the verdict is gated.
        if (isDiceRollMessage && sessionId) {
          result = await gateRollOutcomeContradiction({
            narration: result,
            sessionId,
            isDiceRollMessage,
            conversationHistory,
            characterName: gameContext.character?.name ?? undefined,
            getOutcome: (sid) => SessionStateService.getLatestRollOutcome(sid),
            isStale: (outcome, history) => isRollOutcomeStale(outcome, history),
            runGate: (engineOutcome, narration) =>
              enforceNarrationGate({
                narration,
                sessionId,
                branch: 'narrative',
                playerMayHaveActed: true,
                engineOutcome,
                regenerate: (violation) =>
                  AIService.chatWithDM({
                    message: latestMessage.text,
                    narrationViolation: violation,
                    holdSideEffects: true,
                    context: aiContext,
                    conversationHistory,
                    userPlan: userPlan || undefined,
                    turnCount,
                    relevantMemories,
                    ...(requestSignal ? { signal: requestSignal } : {}),
                  }),
              }).then((gated) => gated.narration),
          });
        }

        // Extract response data (result type has both snake_case and camelCase variants)
        let responseText = result.text;
        let narrationSegments = result.narrationSegments;
        const diceRolls = (result.dice_rolls || []) as DiceRoll[];

        // The rows the server wrote this turn. When its creatures end the fight on the player,
        // the killing row (with its DEAD and ending lines) is what the end state shows (#2518).
        const turnEngineRows: Array<{ text: string; round?: number }> = [];
        const collectEngineRows = (event: Event): void => {
          for (const row of (event as CustomEvent<Array<{ text?: string; round?: number }>>)
            .detail ?? []) {
            if (row.text) turnEngineRows.push({ text: row.text, round: row.round });
          }
        };
        window.addEventListener('session-engine-rows', collectEngineRows);
        // Process DM Actions and transitions
        const dmActionsResult = await handleDmActionsAndTransitions({
          sessionId,
          result,
          characterRecord,
          // #1017: the loaded sheet, because the encounter participant has no scores.
          checkSheet: characterState.character as Record<string, unknown> | null,
          activeEncounter,
          isInCombat,
          refreshCombatState,
          recordDeathSaveTally,
          ...(deathSave ? { deathSave } : {}),
          aiContext,
          conversationHistory,
          combatRound: activeEncounter?.currentRound,
          userPlan: userPlan || undefined,
          turnCount,
          playerMessage: latestMessage.text,
          isDiceRollMessage: !!isDiceRollMessage,
          playerInputOrigin,
          // #400: a typed answer while the card was up already settled it — the typed action
          // is the player's answer, so a combat_entry_pending from the DM/gate must not
          // re-show the card (that loops now that the composer is unlocked).
          entryConfirmed: heldEntry?.decision === 'confirmed' || typedEntryAnswer,
          onEngineNotice,
          untoldTurn,
          onTelling: () => {
            askedToTellTheEngine = true;
            return nameLastRowTold();
          },
          signal,
          onPlayerWaitChange: turnSignal?.onPlayerWaitChange,
        }).finally(() => window.removeEventListener('session-engine-rows', collectEngineRows));
        if (deathSaveTurn) {
          // Its rows can have arrived before this turn listened, so they are read from the save.
          const saved = (await deathSaveTurn.save).execution.result as
            | { engineRows?: Array<{ text: string; round?: number }> }
            | undefined;
          turnEngineRows.splice(0, turnEngineRows.length, ...(saved?.engineRows ?? []));
        }
        throwIfAborted();

        // #2234: a reply that took the place of the DM's first text without a new telling (a roll
        // that was dismissed, a refused check) is made now, so it stands after the rows until now.
        const replyMadeNow =
          !askedToTellTheEngine &&
          !untoldTurn &&
          (dmActionsResult.responseText ?? '') !== (responseText ?? '');
        if (replyMadeNow) nameLastRowTold();

        result = dmActionsResult.result;
        responseText = dmActionsResult.responseText;
        narrationSegments = dmActionsResult.narrationSegments;

        // #1020: the campaign's ending landed — latch it only now, from the
        // final result. The server completed the session in /generate and kept
        // the field only when the ending applied (nulled otherwise, #768-style),
        // so a populated field is the engine's own ending. Latching here rather
        // than at parse time matters: the narration gate and the DM-action
        // processing above may have replaced the reply (a regenerated reply's
        // field is the server's verdict for THAT reply), and a turn that threw
        // before this point must not end the game on screen. The state carries
        // its session id, so a late-arriving turn can never render its ending
        // over a different session's screen.
        const declaredEnding = (result as { campaign_ending?: unknown }).campaign_ending;
        // #1161: the ending turn always potentially moves the sheet — its own
        // award via xp_award, or the deferred #1139 payment story-ending.ts
        // pays on this turn without attaching xp_award to the reply. The
        // story-effects gate below reads this flag so the ending turn
        // refreshes even when the final result carries no story-effect fields.
        let endingLatchedThisTurn = false;
        if (
          sessionId &&
          declaredEnding !== null &&
          typeof declaredEnding === 'object' &&
          typeof (declaredEnding as { summary?: unknown }).summary === 'string' &&
          (declaredEnding as { summary: string }).summary.trim().length > 0
        ) {
          endingLatchedThisTurn = true;
          setCampaignCompletedState({
            summary: (declaredEnding as { summary: string }).summary,
            sessionId,
            receivedAt: Date.now(),
          });
        }
        const deliveredHandouts = dmActionsResult.deliveredHandouts;
        isInCombat = dmActionsResult.isInCombat;
        activeEncounter = dmActionsResult.activeEncounter;
        // The notices of the turn stand with it. The fight's own rows come before them.
        const noticesTellThroughRowId = tellsThroughRowId;
        // The story that began the fight was made before the fight's own rows.
        if (
          isInCombat &&
          !combatWasActiveAtRequestStart &&
          !askedToTellTheEngine &&
          !replyMadeNow
        ) {
          tellsThroughRowId ??= latestMessage.id;
        }
        const localNotice = dmActionsResult.localNotice;
        const localNotices = dmActionsResult.localNotices;
        const combatEngineBlocks = (
          result as AIResponse & { combatEngineBlocks?: CombatEngineBlock[] }
        ).combatEngineBlocks;

        // #261 CB-027: the resolution step's own narrate() can return the handled terminal
        // state (the party fell during this turn's resolution). The check above only sees
        // the pre-resolution `answered`; without this the death screen depends on the
        // race-prone fetchSessionFallenState fallback and the DM wrap-up goes out empty.
        if ((result as AIResponse).terminalState === 'party_defeated') {
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(null, false, lastCombatCharacterIdRef.current),
          );
          setTerminalDeathState({
            state: 'party_defeated',
            encounterId: (result as AIResponse).terminalEncounterId ?? null,
            receivedAt: Date.now(),
          });
          const terminalMessage: EnhancedChatMessage = {
            text: '',
            sender: 'dm',
            timestamp: new Date().toISOString(),
            context: {
              intent: 'terminal',
              terminalState: 'party_defeated',
            },
          };
          return terminalMessage;
        }

        // Combat resolution and the autonomous NPC loop advance the server outside the browser
        // reducer. Re-read that truth before returning control to the UI so a player handoff is
        // reflected in both the composer and the action panel in the same turn.
        if (sessionId && isInCombat) {
          const reconciliation = await reconcileCombatTurnAfterAction({
            sessionId,
            activeEncounter,
            characterId,
            refreshCombatState,
            signal,
          });
          activeEncounter = reconciliation.activeEncounter as typeof activeEncounter;
          isInCombat = reconciliation.isInCombat;
          lastCombatEncounterRef.current = activeEncounter;
          setCombatTurnUiState(reconciliation.uiState);
        } else {
          lastCombatEncounterRef.current = activeEncounter;
          setCombatTurnUiState(
            combatTurnUiStateForEncounter(activeEncounter, isInCombat, characterId),
          );
        }
        // #2517: combat ended during this turn's resolution (the player's own
        // action, then the NPC loop inside it). If the ending was the party's
        // defeat, the death screen comes from this resolution — not from the
        // dead character's next message. The turn's own narration (if any)
        // still processes normally below; the end state then replaces the
        // game column, and the engine's final lines ride along for it.
        if (combatWasActiveAtRequestStart && !isInCombat) {
          try {
            const fallen = await userDataApi.fetchSessionFallenState(sessionId);
            if (fallen) {
              const finalLines = turnEngineRows.length
                ? finalRoundLines(turnEngineRows)
                : combatEngineBlocks?.[combatEngineBlocks.length - 1]?.lines;
              setTerminalDeathState({
                state: 'party_defeated',
                encounterId: null,
                receivedAt: Date.now(),
                ...(finalLines?.length ? { finalLines } : {}),
              });
            }
          } catch (error) {
            logger.warn('TERMINAL_STATE_POST_COMBAT_CHECK_FAILED', {
              sessionId,
              status: preflightErrorStatus(error),
            });
          }
        }
        throwIfAborted();

        // The engine may have ended combat during this turn. The roll drop reads this flag, and it
        // was set when the context was built, so a check the DM asks for after the killing blow
        // would be dropped as an in-combat request (#2386).
        aiContext.gameState.isInCombat = isInCombat;

        // Process roll requests (parse, deduplicate, execute NPC rolls)
        const processedRolls = await processRollRequests({
          responseText,
          existingRequests: result.roll_requests || [],
          isDiceRollMessage: !!isDiceRollMessage,
          processedSet: processedRollRequestsRef.current,
          aiContext,
          sessionId,
          characterId: (characterRecord.id as string) || 'player',
          signal,
        });
        throwIfAborted();

        // Log outgoing roll requests off the critical path; the processed requests themselves
        // already gate the dice UI and composer state below.
        runDeferredTask(
          'roll request logging',
          (taskSignal) =>
            taskSignal
              ? logRollRequests(sessionId, processedRolls.playerRollRequests, taskSignal)
              : logRollRequests(sessionId, processedRolls.playerRollRequests),
          signal,
        );

        // Update game phase based on combat detection (delegated to game-phase-updater)
        updateGamePhase({
          combatDetection: result.combatDetection,
          currentPhase: gameState.currentPhase,
          isInCombat,
          setGamePhase,
        });

        // Voice mapping is useful, but it must not delay text or combat/roll gating.
        if (narrationSegments && narrationSegments.length > 0) {
          logger.info(
            'Received structured response with',
            narrationSegments.length,
            'narration segments',
          );
          runDeferredTask(
            'voice assignment',
            async (taskSignal) => {
              const segments = stripEngineGeneratedLinesFromSegments(narrationSegments);
              if (taskSignal) {
                await voiceConsistencyService.processVoiceAssignments(
                  sessionId,
                  segments,
                  taskSignal,
                );
              } else {
                await voiceConsistencyService.processVoiceAssignments(sessionId, segments);
              }
              logger.info('Processed voice assignments successfully');
            },
            signal,
          );
        } else {
          logger.info('Received text-only response');
        }

        // Clamp combat intent flags (delegated to game-phase-updater)
        const { shouldStartCombat, shouldEndCombat } = clampCombatIntentFlags(
          !!result.combatDetection?.shouldStartCombat,
          !!result.combatDetection?.shouldEndCombat,
          isInCombat,
        );

        // Append NPC roll continuation to response text
        let finalResponseText = responseText;
        if (processedRolls.npcRollContinuationText) {
          finalResponseText = `${responseText}\n\n${processedRolls.npcRollContinuationText}`;
          logger.info('Appended NPC roll continuation to response');
        }

        // A reply with a narrative roll pending is not shown until the player rolls, and its
        // engine lines are the facts that explain the tracker. Show them now, once, rather than
        // behind the popup: the roll that survives on a combat-ending turn would otherwise hold
        // the kill line back (#2386).
        let replyEngineBlocks = combatEngineBlocks;
        if (untoldTurn?.linesSaved) {
          // Its own row shows them already. A block the telling added after them stays.
          finalResponseText = withoutUntoldLines(untoldTurn, finalResponseText);
          replyEngineBlocks = combatEngineBlocks?.slice(untoldTurn.blocks.length);
        } else if (
          processedRolls.playerRollRequests.some(isNarrativeRollRequest) &&
          onEngineNotice &&
          combatEngineBlocks?.length
        ) {
          const engineText = combatEngineBlocks
            .flatMap((block) => block.lines)
            .filter(Boolean)
            .join('\n\n');
          if (engineText && finalResponseText.startsWith(engineText)) {
            const cards = combatEngineBlocks.flatMap((block) => block.cards ?? []);
            onEngineNotice({
              text: engineText,
              persist: true,
              engineBlocks: combatEngineBlocks,
              ...(noticesTellThroughRowId ? { tellsThroughRowId: noticesTellThroughRowId } : {}),
              ...(cards.length ? { cards } : {}),
            });
            finalResponseText = finalResponseText.slice(engineText.length).trimStart();
            replyEngineBlocks = undefined;
          } else if (engineText) {
            // The reply does not lead with its engine lines, so they stay in it, behind the roll.
            logger.warn('ENGINE_LINES_STRIP_SKIPPED', { sessionId });
          }
        }

        // Guarantee clickable options on ordinary narrative turns. Combat turns
        // render server-provided legal actions, and roll-request turns pause on
        // the dice UI, so both are excluded. GP-015 (#219): a narration turn
        // that carries no choices is marked so the UI can say why there are
        // none instead of rendering nothing.
        const isNarrationTurn =
          !isInCombat &&
          !shouldStartCombat &&
          result.combat_transition !== 'start' &&
          processedRolls.playerRollRequests.length === 0;
        // #400: sheet-illegal suggestions never reach the screen; the emptiness checks read
        // the filtered list so the UI can say why there are no choices.
        const listedOptions = optionList(result.options);
        const sheetOptions = listedOptions.length ? filterSheetOptions(listedOptions) : [];
        if (isNarrationTurn) {
          if (sheetOptions.length) {
            finalResponseText = `${finalResponseText.trim()}\n\n${sheetOptions.join('\n')}`;
          } else {
            runDeferredTask(
              'action options',
              async (taskSignal) => {
                if (taskSignal?.aborted) return;
                await ensureActionOptions(finalResponseText);
              },
              signal,
            );
          }
        }

        // #1062: the server-attached tracker line, read once here so the
        // message below carries it without a non-null assertion.
        // #1095: the envelope carries trackers only on turns the tracker
        // step ran; on the turns it skipped, the line vanished and the
        // player read the values from DM prose instead. Fall back to GET
        // the session's trackers so every turn's message carries the
        // clock. The envelope stays primary: a present field is never
        // refetched. A failed GET leaves the message as today (no line,
        // no invented state). The turn's abort signal bounds the GET
        // like every other await in this pipeline — a hung GET must
        // not outlive the turn that asked for it.
        let storyTrackers = (result as AIResponse).story_trackers;
        if ((!Array.isArray(storyTrackers) || storyTrackers.length === 0) && sessionId) {
          const fetched = await rejectWhenAborted(fetchSessionTrackers(sessionId, signal), signal);
          if (fetched && fetched.length > 0) storyTrackers = fetched;
        }

        // #1085: the turn's story effects reached the sheet server-side, but
        // the panel only refreshes on the session socket's
        // `character_state_updated` broadcast — and the socket has no
        // reconnect, so a dead socket leaves the panel stale for the rest of
        // the session while DM turns still work over HTTP. Dispatch the same
        // window event the socket forwards, so the existing refresh hook
        // refetches the character into CharacterContext through the path the
        // panel already reads. Read from the final result like the latch
        // above: the handler may have replaced the reply. Only damage is
        // nulled server-side when not applied; the other fields may stay
        // populated on turns the appliers skipped (combat, roll-requested,
        // closed session) — a skipped turn refetches unchanged state, which
        // is the safe direction for a freshness bug. Slot and feature spends
        // have no envelope field (gate-driven); those refresh via the
        // server's broadcast.
        const storyEffectPresent = (value: unknown): boolean =>
          value !== null && value !== undefined && (!Array.isArray(value) || value.length > 0);
        const storyEffectsChangedCharacter =
          storyEffectPresent((result as AIResponse).xp_award) ||
          storyEffectPresent((result as AIResponse).damage) ||
          storyEffectPresent((result as AIResponse).items) ||
          storyEffectPresent((result as AIResponse).conditions) ||
          storyEffectPresent((result as AIResponse).rest);
        // #1161: the ending turn refreshes even with no story-effect fields
        // (see the latch above) — one dispatch per turn, at this single
        // site, so an ending turn carrying its own award still fires once.
        // The completion screen waits for this refresh before showing XP.
        if (
          typeof window !== 'undefined' &&
          sessionId &&
          (storyEffectsChangedCharacter || endingLatchedThisTurn)
        ) {
          window.dispatchEvent(
            new CustomEvent('character-state-updated', {
              detail: {
                type: 'character_state_updated',
                reason: endingLatchedThisTurn ? 'campaign_ending' : 'story_effects',
              },
            }),
          );
        }

        // Format the response as an EnhancedChatMessage
        return {
          text: finalResponseText,
          id: answered.dmMessageId,
          sender: 'dm',
          timestamp: new Date().toISOString(),
          context: {
            emotion: 'neutral',
            intent: 'response',
            combat_transition: result.combat_transition ?? 'none',
            scene_spec: result.scene_spec != null,
            npcRollResults:
              processedRolls.npcRollResults.length > 0 ? processedRolls.npcRollResults : undefined,
            handouts: deliveredHandouts,
            combatEngineBlocks: replyEngineBlocks,
            combatEnded: combatWasActiveAtRequestStart && !isInCombat,
            ...(tellsThroughRowId ? { tellsThroughRowId } : {}),
            // #1062: the server-attached tracker line, latched from the
            // final result like the ending above — the handler may have
            // replaced the reply, so an early parse-time read would be
            // the wrong turn's line. Absent on turns the server attached
            // nothing (non-DM or session-less turns, or a failed read);
            // the render keeps the line only on the message that carried it.
            ...(Array.isArray(storyTrackers) && storyTrackers.length > 0 ? { storyTrackers } : {}),
            // GP-015 (#219): narration turn with no action choices — the UI
            // says why there are none instead of rendering nothing.
            noActionOptions: isNarrationTurn && !sheetOptions.length,
            ...(isNarrationTurn && sheetOptions.length
              ? { actionOptions: sheetOptions as string[] }
              : {}),
          },
          narrationSegments,
          diceRolls,
          rollRequests: processedRolls.playerRollRequests,
          localNotice,
          localNotices,
          ...(noticesTellThroughRowId ? { noticesTellThroughRowId } : {}),
          sceneSpec: (result.scene_spec as SceneSpec | null | undefined) ?? null,
          dmSentNothing,
          combatDetection: {
            isCombat: result.combatDetection?.isCombat || false,
            confidence: result.combatDetection?.confidence || 1,
            combatType: result.combatDetection?.combatType || 'none',
            shouldStartCombat,
            shouldEndCombat,
            enemies: result.combatDetection?.enemies || [],
            combatActions: result.combatDetection?.combatActions || [],
          },
        };
      } catch (error) {
        logger.error('Error in getAIResponse:', error);
        if (tookCombatEndFacts) markCombatEndFactsPending(sessionId);
        // #2456: the preflight was set to 'running' at the top of getAIResponse.
        // If the turn fails, settle it back to idle so the UI cannot wedge on
        // "Checking whose turn it is… / Resuming…".
        setCombatTurnUiState(
          combatTurnUiStateForEncounter(null, false, lastCombatCharacterIdRef.current),
        );
        throw error;
      } finally {
        engineRowsOfTurn.stop();
        if (sessionId) clearCombatEntryTurnConfirmed(sessionId);
      }
    },
    [
      gameState.currentPhase,
      gameState.diceRollQueue.pendingRolls.length,
      refreshCombatState,
      recordDeathSaveTally,
      userPlan,
      user?.id,
      setGamePhase,
      cancelDiceRoll,
      characterState.character,
    ],
  );

  return {
    getAIResponse,
    combatTurnUiState,
    resumeCombatTurn,
    terminalDeathState,
    campaignCompletedState,
    checkRestoredDefeat,
  };
};
