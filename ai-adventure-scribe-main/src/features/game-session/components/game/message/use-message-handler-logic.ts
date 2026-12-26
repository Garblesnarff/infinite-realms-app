import React from 'react';

import { outageMessage } from './outage-message';
import { readSavedDmReply, waitForSavedDmReply } from './saved-dm-reply';
import { toHeaderExcerpt } from './scene-blurb';
import { ATTACK_WAIT_RESOLVING, TURN_WAIT_WORKING } from './turn-wait-copy';
import { isUnansweredReply, NO_DM_REPLY_MESSAGE } from './unanswered-reply';
import { useHeldEntryRecovery, playerMessageIsStillNewest } from './use-held-entry-recovery';
import { useMessageCommandHandler } from './use-message-command-handler';
import { useMessageSendQueue } from './use-message-send-queue';
import { typedHealingChoice } from '../../../../../../shared/healing-choices';
import { isClearlyLethalAction } from '../../../../../../shared/lethal-action-detector';
import { useSessionValidator } from '../session/SessionValidator';

import type { ExtendedGameSession, SessionStateUpdater } from '../../../types/session';
import type { MessageSendContext } from '../../chat/MessageList';
import type { LocalNotice } from '@/hooks/ai/types';
import type { EnhancedChatMessage } from '@/hooks/use-ai-response';
import type { ChatMessage } from '@/types/game';
import type { RollRequest } from '@/types/roll-request';

import { useCharacter } from '@/contexts/CharacterContext';
import { useGame } from '@/contexts/GameContext';
import { useMemoryContext } from '@/contexts/MemoryContext';
import { useMessageContext } from '@/contexts/MessageContext';
import { useDecidedTurn } from '@/features/game-session/hooks/use-engine-deciding';
import {
  INITIAL_COMBAT_TURN_UI_STATE,
  logCombatTurnUiState,
  type CombatTurnUiState,
} from '@/hooks/ai/combat-turn-preflight';
import { combatEndFactsPending, useAIResponse } from '@/hooks/use-ai-response';
import { useToast } from '@/hooks/use-toast';
import {
  createTurnPhaseReporter,
  isNetworkError,
  DmProviderKeyLimitError,
  QuotaExceededError,
  SESSION_EXPIRED_MESSAGE,
  SessionExpiredError,
  subscribeToNetworkRetry,
} from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { clearPendingInput } from '@/services/auth/TokenService';
import { CombatIntentRefusedError } from '@/services/combat/combat-action-executor';
import {
  hasPendingCombatEntryConfirmation,
  markCombatEntryTypedAnswer,
  onCombatEntryConfirmationPendingChange,
  settlePendingCombatEntryConfirmation,
} from '@/services/combat/combat-entry-confirmation-bridge';
import { registerCombatEntryPlayerSource } from '@/services/combat/combat-entry-delivery';
import { submitDeathSave, DeathSaveRejectedError } from '@/services/combat/death-save-api';
import {
  clearEngineLinesPreview,
  ownsEngineLinesPreview,
  replacingEngineLinesPreview,
} from '@/services/combat/engine-lines-preview';
import { decideLethalFreeTextSend } from '@/services/combat/lethal-free-text-send';
import {
  hasPendingDeathSaveRoll,
  hasPendingPlayerRoll,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { settlePendingSpellTargetSave } from '@/services/combat/spell-target-save-bridge';
import { buildCombatEntryPlayer } from '@/services/combat/structured-combat-payload';
import {
  holdUntoldTurn,
  untoldTurnFor,
  untoldTurnLines,
  type UntoldTurn,
} from '@/services/combat/untold-turn';
import { isTerminalDefeatError, userDataApi } from '@/services/user-data-api';
import { sanitizeDMText } from '@/utils/chatSanitizer';
import { identifyDmRollRequests } from '@/utils/dm-roll-recovery';
import { stripEngineGeneratedLines } from '@/utils/engine-lines';
import { handleAsyncError } from '@/utils/error-handler';
import { parseMessageOptions } from '@/utils/parseMessageOptions';
import { isNarrativeRollRequest } from '@/utils/roll-request/engine-channel';

interface UseMessageHandlerLogicProps {
  sessionId: string;
  campaignId: string | null;
  characterId: string | null;
  turnCount: number;
  updateGameSessionState: (newStateOrUpdater: SessionStateUpdater) => Promise<void>;
  onAIResponse?: (message: ChatMessage) => Promise<void>;
}

/**
 * ⚡ Bolt: Static configuration and helper functions hoisted outside the hook
 * to reduce render cycle overhead and stabilize identity.
 */
const headerMode = String(import.meta.env.VITE_SCENE_SUMMARY_HEADER ?? 'short').toLowerCase();
const DEFERRED_TASK_TIMEOUT_MS = 20_000;
/** #1696: how long the roll tray waits for its DM row to be saved before it opens anyway. */
const ROLL_ROW_SAVE_BEFORE_PROMPT_TIMEOUT_MS = 1_500;
export const DM_STILL_THINKING_TIMEOUT_MS = 30_000;
export const DM_TURN_TIMEOUT_MS = 90_000;
export const DM_TIMEOUT_MESSAGE = 'The DM did not respond in time. Your message is still here.';
export const DM_NETWORK_ERROR_MESSAGE = 'The connection was lost. Your message is still here.';
export const DM_PROCESSING_ERROR_MESSAGE =
  'The DM could not finish this turn. Your message is still here. Retry to continue.';
/** #2160: the engine resolved the turn and only the DM's telling of it is missing. */
export const UNTOLD_TURN_MESSAGE = "The result stands. The DM's story for it did not arrive.";
export const UNTOLD_TURN_RETRY_MESSAGE = `${UNTOLD_TURN_MESSAGE} Retry asks for the story only.`;
/** #2236: a Retry of a message that has an answer, or that a newer turn follows. */
export const RETRY_REFUSED_MESSAGE =
  'The story has moved on since this message. Write your next action. If you see no answer to it, reload the page.';
// #350: a provider key/credit limit. Same words as the server's degraded text.
export const DM_KEY_LIMIT_MESSAGE =
  'The Dungeon Master is unavailable right now. Your turn was not lost; try again in a few minutes.';

export { ATTACK_WAIT_RESOLVING, TURN_WAIT_WORKING };

type TurnAbortSignal = AbortSignal & {
  onPlayerWaitChange?: (waiting: boolean) => void;
};

function rejectWhenAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('The request was aborted.', 'AbortError');
}

function runDeferredTask(label: string, task: () => Promise<unknown>, signal?: AbortSignal): void {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error(`${label} timed out after ${DEFERRED_TASK_TIMEOUT_MS}ms`)),
      DEFERRED_TASK_TIMEOUT_MS,
    );
  });

  void Promise.race([
    Promise.resolve().then(() => {
      if (signal?.aborted) return;
      return task();
    }),
    timeout,
  ])
    .catch((error) => logger.error(`[MessageHandler] Deferred ${label} failed:`, error))
    .finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    });
}

/** What the player reads when the daily AI budget is spent; the reset time is the server's. */
export function quotaExceededMessage(resetAt?: string): string {
  const reset = resetAt ? new Date(resetAt) : null;
  const when =
    reset && !Number.isNaN(reset.getTime())
      ? ` It resets ${reset.toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        })}.`
      : '';
  return `You've reached today's story turn limit.${when} Send your message after the reset, or upgrade to Legend on your Account page for higher limits.`;
}

/**
 * The saved form of a DM reply that asked for narrative rolls (#2280): the reply itself, under
 * this turn's id, with the requests in its context. It always has text; a model reply with no
 * prose gets one line naming the rolls, so the row is valid and still readable after the roll.
 */
export function rollReplyMessage(
  reply: ChatMessage,
  dmMessageId: string,
  rollRequests: RollRequest[],
): ChatMessage {
  rollRequests = identifyDmRollRequests(rollRequests, dmMessageId);
  const text =
    reply.text.trim() ||
    `The DM asks for a roll: ${rollRequests.map((request) => request.purpose).join('; ')}.`;
  return {
    ...reply,
    id: dmMessageId,
    text,
    sender: 'dm',
    rollRequests,
    context: { ...reply.context, rollRequests },
  };
}

function characterStatsWithVitals(
  character: { character_stats?: unknown } | null | undefined,
  patch: { vital_state: string; current_hit_points: number },
) {
  const stats = character?.character_stats;
  if (Array.isArray(stats)) {
    const first = { ...(stats[0] ?? {}), ...patch };
    return [first, ...stats.slice(1)];
  }
  if (stats && typeof stats === 'object') {
    return { ...(stats as Record<string, unknown>), ...patch };
  }
  return patch;
}

export const useMessageHandlerLogic = ({
  sessionId,
  campaignId,
  characterId,
  turnCount,
  updateGameSessionState,
  onAIResponse,
}: UseMessageHandlerLogicProps): {
  handleSendMessage: (playerInput: string, context?: MessageSendContext) => Promise<void>;
  isProcessing: boolean;
  isReconnecting: boolean;
  isStillThinking: boolean;
  /** #2536: staged attack wait in the composer. Null once the prompt, engine line, or turn end replaces it. */
  attackWaitLabel: string | null;
  sendError: string | null;
  /** #1315: the last turn timed out after a pending combat entry arrived. */
  timedOutWithPendingEntry: boolean;
  /** Resolves true when the text was not sent, because the retry only asked for a telling (#2160). */
  retrySendMessage: (editedInput: string) => Promise<boolean | void>;
  retryInFlight: boolean;
  /**
   * #2048: the saved-reply reads for a failed turn are running. The server may already have
   * applied that turn, so a Retry now could write a second DM reply for the same player message.
   * The UI hides Retry until the reads end (a hit, a new turn, or the last read).
   */
  savedReplyReading: boolean;
  combatTurnUiState: CombatTurnUiState;
  resumeCombatTurn: () => Promise<void>;
  /** #2456: handled terminal death state; when set, the UI renders the death screen. */
  terminalDeathState: {
    state: 'party_defeated';
    encounterId: string | null;
    receivedAt: number;
    finalLines?: string[];
  } | null;
  /** #1020: the campaign's ending landed; when set, the UI renders the completion screen. */
  campaignCompletedState: {
    summary: string;
    sessionId: string;
    receivedAt: number;
  } | null;
} => {
  const { messages, messagesReady, sendMessage, updateMessage, removeMessage } =
    useMessageContext();
  const { extractMemories } = useMemoryContext();
  const {
    getAIResponse,
    combatTurnUiState = INITIAL_COMBAT_TURN_UI_STATE,
    resumeCombatTurn = async () => {},
    terminalDeathState = null,
    campaignCompletedState = null,
    checkRestoredDefeat = async () => false,
  } = useAIResponse();
  const { processAiResponse, state: gameState } = useGame();
  const gameStateRef = React.useRef(gameState);
  gameStateRef.current = gameState;
  const { toast } = useToast();
  const characterContext = useCharacter();
  const character = characterContext.state.character;
  const dispatchCharacter = characterContext.dispatch;

  React.useEffect(
    () =>
      registerCombatEntryPlayerSource(() =>
        buildCombatEntryPlayer(character as Record<string, unknown> | null),
      ),
    [character],
  );

  const { handleSafetyCommand, handleDiceCommand } = useMessageCommandHandler({
    sessionId,
    updateGameSessionState,
    onAIResponse,
  });

  // Extract message queue and sending-state logic
  const {
    handleSendMessage: queuedHandleSendMessage,
    isSending,
    actualSendMessageRef,
  } = useMessageSendQueue();

  // Refs to track current values for async operations
  const turnCountRef = React.useRef(turnCount);
  const messagesRef = React.useRef(messages);
  const turnPhaseRef = React.useRef<ReturnType<typeof createTurnPhaseReporter> | null>(null);
  const wasSendingRef = React.useRef(false);
  const [composerBlocked, setComposerBlockedState] = React.useState(false);
  const composerBlockedRef = React.useRef(false);
  const [isReconnecting, setIsReconnecting] = React.useState(false);
  const [isStillThinking, setIsStillThinking] = React.useState(false);
  const [attackWaitLabel, setAttackWaitLabel] = React.useState<string | null>(null);
  const decidedTurn = useDecidedTurn(sessionId);
  React.useEffect(() => {
    const onSeated = (): void => setAttackWaitLabel(null);
    window.addEventListener('combat-entry-seated', onSeated);
    return () => window.removeEventListener('combat-entry-seated', onSeated);
  }, []);
  const [sendError, setSendError] = React.useState<string | null>(null);
  // #1315: the last turn timed out after a pending combat entry arrived, so the
  // previous DM message's options stay usable instead of staying disabled until Retry.
  const [timedOutWithPendingEntry, setTimedOutWithPendingEntry] = React.useState(false);
  const retryInputRef = React.useRef<string | null>(null);
  const retryContextRef = React.useRef<MessageSendContext | undefined>(undefined);
  /** #2236: the last Retry was refused, so nothing was sent. */
  const retryRefusedRef = React.useRef(false);
  // #783: turn-failure beacon tracking. Records when the turn started and the
  // last SSE event type seen, so the beacon sent when the error chip shows can
  // be correlated with the server log.
  const turnStartTimeRef = React.useRef<number | null>(null);
  const lastSseEventRef = React.useRef<string | null>(null);
  const beaconDmMessageIdRef = React.useRef<string | null>(null);

  const inFlightRollsRef = React.useRef(new Map<string, Promise<void>>());
  /** #2048: stops the reads for a failed turn's saved reply. A new turn or leaving the session aborts it. */
  const savedReplyWaitRef = React.useRef<AbortController | null>(null);
  const [savedReplyReading, setSavedReplyReading] = React.useState(false);
  React.useEffect(
    () => () => {
      savedReplyWaitRef.current?.abort();
      savedReplyWaitRef.current = null;
      setSavedReplyReading(false);
    },
    [sessionId],
  );
  const [retryInFlight, setRetryInFlight] = React.useState(false);
  const handleSendMessage = React.useCallback(
    async (typed: string, context?: MessageSendContext): Promise<void> => {
      // #2291: "Bram" or "1" under the question about a healing spell is the tap on that choice.
      const newest = messagesRef.current.at(-1);
      const input =
        (!context && newest?.sender === 'system' && typedHealingChoice(newest.text, typed)) ||
        typed;
      // #144: some sends never reach the turn queue. A send queued behind a turn waits.
      if (!isSending) clearEngineLinesPreview();
      // #2160: not an action, so no check on what the player may do applies to it.
      if (context?.intent === 'retell_combat_turn') return queuedHandleSendMessage(input, context);
      const saved = [...messagesRef.current]
        .reverse()
        .find((message) => message.sender === 'player');
      // #1668: a roll answer is not an answer to the fight card. The save roll and the card
      // can be up together; only typed words (or the card's own buttons) answer the card.
      // The roll stays queued behind the parked turn until the card is answered.
      const answersRoll =
        context?.intent === 'dice_roll' ||
        (context?.intent === 'resume_unanswered' && saved?.context?.intent === 'dice_roll');
      // #400: typing (or a sheet pick) while the entry card is up answers the card — dismiss
      // it first so the suspended turn can finish. Without the settle, the queued send would
      // wait forever on a turn parked at the confirmation. The message then runs as a new
      // turn, and the pre-DM hold starts combat through the engine when it declares one.
      // The typed answer also arms the skip for the next hold, so the new turn is not
      // re-prompted with another card. The input text is stored so a send that never
      // becomes a turn cannot leak the skip to an unrelated later message.
      if (!answersRoll && hasPendingCombatEntryConfirmation()) {
        settlePendingCombatEntryConfirmation(false);
        markCombatEntryTypedAnswer(input);
      }
      // #468 item 2: a clearly lethal free-text act outside a fight asks "Are you sure?"
      // first. Cancel leaves the typed text in place and never sends the turn. Confirm
      // goes to the engine, not the generate path, so only the engine can kill or harm.
      // Ordinary sends (including roll retries) must not await this, or the Retry
      // controls miss each other.
      // #1811: a hero dying outside a fight spends each message on one engine
      // death save. The typed action is never sent to the DM.
      const dyingStats = Array.isArray(character?.character_stats)
        ? character?.character_stats?.[0]
        : character?.character_stats;
      // #1811: a roll answer belongs to the roll that asked for it, never to a death save.
      const isDyingOutsideFight =
        !answersRoll &&
        !gameState.isInCombat &&
        dyingStats?.vital_state === 'dying' &&
        (dyingStats?.current_hit_points ?? 0) === 0;
      if (isDyingOutsideFight) {
        try {
          const result = await submitDeathSave(sessionId);
          const lines = result.engineLines ?? [];
          if (lines.length > 0) {
            await sendMessage({
              text: lines.join('\n\n'),
              sender: 'system',
              timestamp: new Date().toISOString(),
              persist: true,
              context: {
                engineCards:
                  result.engineCards.length > 0
                    ? result.engineCards
                    : lines.map((line) => ({
                        kind: 'death_save' as const,
                        side: 'party' as const,
                        line,
                        title: 'Death saving throw',
                      })),
              },
            });
          }
          const terminal = result.terminal === true || result.vitalState === 'dead';
          if (terminal) {
            await checkRestoredDefeat(sessionId);
          }
          if (typeof dispatchCharacter === 'function') {
            dispatchCharacter({
              type: 'UPDATE_CHARACTER',
              payload: {
                character_stats: characterStatsWithVitals(character, {
                  vital_state: result.vitalState,
                  current_hit_points: result.currentHitPoints,
                }),
              },
            });
          }
        } catch (error) {
          await sendMessage({
            text: "You can't do that now.",
            sender: 'system',
            timestamp: new Date().toISOString(),
            persist: false,
          });
          if (error instanceof DeathSaveRejectedError) {
            if (error.vitalState !== null && error.currentHitPoints !== null) {
              if (typeof dispatchCharacter === 'function') {
                dispatchCharacter({
                  type: 'UPDATE_CHARACTER',
                  payload: {
                    character_stats: characterStatsWithVitals(character, {
                      vital_state: error.vitalState,
                      current_hit_points: error.currentHitPoints,
                    }),
                  },
                });
              }
            }
            // #1811: a 409 means this client's dying/fight view is stale. The existing
            // listeners refetch the character and the fight state, so the next message
            // takes the normal path instead of being refused until a reload.
            window.dispatchEvent(new CustomEvent('combat-state-updated'));
            if (error.vitalState === 'dead') {
              await checkRestoredDefeat(sessionId);
            }
          }
        }
        setComposerBlocked(false);
        return;
      }

      const mightBeLethal =
        context?.intent !== 'dice_roll' &&
        context?.intent !== 'resume_unanswered' &&
        !gameState.isInCombat &&
        isClearlyLethalAction(input);
      let lethalDecision: Awaited<ReturnType<typeof decideLethalFreeTextSend>> = {
        kind: 'send-normal' as const,
      };
      if (mightBeLethal) {
        try {
          lethalDecision = await decideLethalFreeTextSend({
            text: input,
            inCombat: false,
            intent: context?.intent,
            sessionId,
          });
        } catch {
          await sendMessage({
            text: "You can't do that now.",
            sender: 'system',
            timestamp: new Date().toISOString(),
            persist: false,
          });
          return;
        }
      }
      if (lethalDecision.kind === 'cancelled') return;
      if (lethalDecision.kind === 'engine') {
        const { result } = lethalDecision;
        await sendMessage({
          text: input,
          sender: 'player',
          timestamp: new Date().toISOString(),
          persist: true,
        });
        await sendMessage({
          text: result.engineCard.line,
          sender: 'system',
          timestamp: new Date().toISOString(),
          persist: true,
          context: { engineCards: [result.engineCard] },
        });
        if (result.vitalState && typeof dispatchCharacter === 'function') {
          dispatchCharacter({
            type: 'UPDATE_CHARACTER',
            payload: {
              character_stats: characterStatsWithVitals(character, {
                vital_state: result.vitalState,
                current_hit_points: result.currentHitPoints,
              }),
            },
          });
        }
        return;
      }

      const rollRequestId =
        context?.intent === 'dice_roll'
          ? context.rollRequestId
          : context?.intent === 'resume_unanswered' && saved?.context?.intent === 'dice_roll'
            ? (saved.context.rollRequestId ?? saved.id)
            : undefined;
      if (!rollRequestId) return queuedHandleSendMessage(input, context);
      const existing = inFlightRollsRef.current.get(rollRequestId);
      if (existing) return existing;
      const sending = queuedHandleSendMessage(input, context).finally(() => {
        inFlightRollsRef.current.delete(rollRequestId);
        setRetryInFlight(inFlightRollsRef.current.size > 0);
      });
      inFlightRollsRef.current.set(rollRequestId, sending);
      setRetryInFlight(true);
      return sending;
    },
    [queuedHandleSendMessage, isSending, gameState.isInCombat, sessionId, sendMessage],
  );

  React.useEffect(() => subscribeToNetworkRetry(setIsReconnecting), []);

  // #2517: restore the death screen when a session that already ended in
  // defeat is loaded (or remounted after a reconnect). Without this, a reload
  // dropped the screen and re-enabled the composer for a dead character.
  React.useEffect(() => {
    void checkRestoredDefeat(sessionId);
  }, [sessionId, checkRestoredDefeat]);

  // #2517: a reconnect can straddle the death (the killing turn landed while
  // this tab was offline). When the connection comes back, re-check the
  // terminal state instead of leaving a live composer for a dead character.
  const wasReconnectingRef = React.useRef(false);
  React.useEffect(() => {
    if (wasReconnectingRef.current && !isReconnecting) {
      void checkRestoredDefeat(sessionId);
    }
    wasReconnectingRef.current = isReconnecting;
  }, [isReconnecting, sessionId, checkRestoredDefeat]);

  const setComposerBlocked = React.useCallback((blocked: boolean) => {
    composerBlockedRef.current = blocked;
    setComposerBlockedState(blocked);
    if (!blocked) {
      turnPhaseRef.current?.('composer enabled');
      turnPhaseRef.current = null;
    }
  }, []);

  // #400: the entry card is a question the player may answer by typing (or a sheet pick), so
  // the composer stays live while it is up. A dice-roll prompt is different: it owns the
  // single dice slot, so the composer stays blocked there. The bridge notifies on present and
  // on settle, covering both the pre-DM hold and the post-DM card.
  React.useEffect(
    () =>
      onCombatEntryConfirmationPendingChange((isPending) => {
        if (!isPending) return;
        // The Strike card is the answer to "The DM is working on your action…".
        // A generate that never returns still stored the proposal; the poll
        // shows the card on this tab (#913).
        setComposerBlocked(false);
        setAttackWaitLabel(null);
      }),
    [setComposerBlocked],
  );

  // Update refs when values change
  React.useEffect(() => {
    turnCountRef.current = turnCount;
  }, [turnCount]);

  React.useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  React.useEffect(() => {
    if (wasSendingRef.current && !isSending && !composerBlockedRef.current) {
      turnPhaseRef.current?.('composer enabled');
      turnPhaseRef.current = null;
    }
    wasSendingRef.current = isSending;
  }, [isSending]);

  // Assuming validateSession is still relevant or adapted
  const validateSession = useSessionValidator({ sessionId, campaignId, characterId });

  // The client's save of a DM reply. A failure used to be a logger line: the queue rolled the
  // optimistic row back off the screen and nothing retried it (#2218). The reply now stays
  // visible and the player gets a retry. The save is idempotent by message id, and the server
  // replaces its own provisional copy of the turn in place, so a retry never writes a second row.
  const persistDmReply = async (message: ChatMessage, onPersisted?: () => void): Promise<void> => {
    try {
      await sendMessage(message);
      onPersisted?.();
    } catch (error) {
      logger.error('[MessageHandler] DM reply save failed; offering a retry', {
        messageId: message.id,
        error,
      });
      // Only a reply with prose is worth a retry, and only prose may go back on screen: putting
      // a text-less row back into the cache blanked the visible reply on M5 (#2280).
      if (!message.text.trim()) return;
      updateMessage(message);
      toast({
        title: "The DM's reply wasn't saved",
        description: 'It is still on screen. Retry to keep it in your story.',
        variant: 'destructive',
        duration: Infinity,
        action: {
          label: 'Retry',
          onClick: () => void persistDmReply(message, onPersisted),
        },
      });
    }
  };

  /**
   * #1696: save the DM roll row before the roll tray opens, so a reload finds the row the popup
   * came from. The row is written provisional: the turn's final save replaces it in place through
   * the server's provisional-row path (dm-reply-persistence.ts). The wait is short; on failure or
   * timeout the tray still opens, and the miss is logged.
   */
  const saveRollRowBeforePrompt = async (row: ChatMessage): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('DM roll row save timed out')),
        ROLL_ROW_SAVE_BEFORE_PROMPT_TIMEOUT_MS,
      );
    });
    const provisionalRow: ChatMessage = {
      ...row,
      context: { ...row.context, provisional: true },
    };
    try {
      await Promise.race([sendMessage(provisionalRow), timeout]);
      return true;
    } catch (error) {
      logger.warn('DM_ROW_SAVE_BEFORE_PROMPT_FAILED', { messageId: row.id, error });
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  /** #2134: the player's message is saved and the DM answered it with nothing: say so, once. */
  const offerRetryForNoReply = (savedText: string): void => {
    logger.warn('DM_REPLY_EMPTY', { sessionId });
    retryInputRef.current = savedText;
    retryContextRef.current = { intent: 'resume_unanswered' };
    setSendError(NO_DM_REPLY_MESSAGE);
    userDataApi.reportClientFailure('client_turn_failure', sessionId, NO_DM_REPLY_MESSAGE, {
      message: NO_DM_REPLY_MESSAGE,
      provisionalFetched: false,
    });
  };

  /** #2160: the engine's result stands and has no story: Retry asks for the telling only. */
  const offerRetelling = (turn: UntoldTurn, savedText: string, message: string): void => {
    retryInputRef.current = savedText;
    retryContextRef.current = { intent: 'retell_combat_turn', turn };
    setSendError(message);
    userDataApi.reportClientFailure('client_turn_failure', sessionId, message, {
      message,
      lastEventType: lastSseEventRef.current ?? undefined,
      provisionalFetched: false,
    });
  };

  // The actual message sending logic (extracted from handleSendMessage)
  /** The engine's lines and notices of a turn the DM did not tell, as rows of their own (#2160). */
  const saveUntoldTurnRows = async (turn: UntoldTurn): Promise<void> => {
    const { tellsThroughRowId } = turn;
    const ofTheTurn = tellsThroughRowId ? { tellsThroughRowId } : {};
    try {
      const lines = untoldTurnLines(turn).join('\n\n');
      if (lines && !turn.linesSaved) {
        const cards = turn.blocks.flatMap((block) => block.cards ?? []);
        const row = replacingEngineLinesPreview({
          text: lines,
          sender: 'system',
          timestamp: new Date().toISOString(),
          persist: true,
          context: {
            intent: 'combat_pending_intent',
            ...(cards.length ? { engineCards: cards } : {}),
            ...ofTheTurn,
          },
        });
        await sendMessage(row);
        // As for a DM row: a refetch can take the mark away before the list has read it.
        const previewKey = row.context?.replacesEnginePreview as string | undefined;
        if (previewKey) setTimeout(() => clearEngineLinesPreview(previewKey), 0);
        turn.linesSaved = true;
      }
      for (const notice of turn.remainder?.notices.splice(0) ?? []) {
        await sendMessage({
          text: notice.text,
          sender: 'system',
          timestamp: new Date().toISOString(),
          persist: notice.persist,
          context: {
            intent: 'combat_pending_intent',
            ...(notice.cards ? { engineCards: notice.cards } : {}),
            ...ofTheTurn,
          },
        });
      }
    } catch (error) {
      // Not saved: the lines stay in the preview, and the telling carries them.
      logger.warn('UNTOLD_TURN_ROWS_NOT_SAVED', { sessionId, error });
    }
  };

  const actualSendMessage = async (
    playerInput: string,
    providedContext?: MessageSendContext,
  ): Promise<void> => {
    // #2133: the DM tells the end of a fight the action bar ended. A turn the player sent first has
    // already carried the ending facts, so there is nothing left to tell.
    const isCombatEndTurn = providedContext?.intent === 'combat_end_turn';
    if (isCombatEndTurn && !combatEndFactsPending(sessionId)) return;
    // #2160: the DM's telling of a turn that is already saved, counted and resolved.
    const retoldTurn =
      providedContext?.intent === 'retell_combat_turn' ? providedContext.turn : null;
    holdUntoldTurn(retoldTurn);
    // Any new turn ends the offer; a retelling that fails makes it again.
    if (retryContextRef.current?.intent === 'retell_combat_turn')
      retryContextRef.current = undefined;
    /** What the player says with this send; a retelling says nothing new. */
    const sentInput = retoldTurn ? '' : playerInput;
    const abortController = new AbortController();
    const turnSignal = abortController.signal as TurnAbortSignal;
    let timedOut = false;
    let pendingEntryReceivedThisTurn = false;
    // #783: record the turn start for the failure beacon.
    turnStartTimeRef.current = Date.now();
    lastSseEventRef.current = null;
    beaconDmMessageIdRef.current = null;
    let playerMessagePersisted = providedContext?.intent === 'resume_unanswered';
    let turnTimeoutRemaining = DM_TURN_TIMEOUT_MS;
    let activeSegmentStartedAt = performance.now();
    let pausedForPlayerInput = false;
    let stillThinkingTimer: ReturnType<typeof setTimeout> | undefined;
    let turnTimeoutTimer: ReturnType<typeof setTimeout> | undefined;
    // #2133: a roll that waited on the player before the DM's end-of-fight turn is not that turn's
    // to settle when it fails.
    const keepsOpenRoll = (isCombatEndTurn || retoldTurn !== null) && hasPendingPlayerRoll();
    const settlePendingPlayerInput = (): void => {
      settlePendingCombatEntryConfirmation(false);
      settlePendingSpellTargetSave('cancel');
      // #2178: a dying hero's save is not this turn's to settle; it opened beside it.
      // Nor is a roll that is open once the engine is done with this turn: the bar opened it.
      if (!keepsOpenRoll && !hasPendingDeathSaveRoll() && !untoldTurnFor(sessionId))
        settlePendingPlayerRoll({ d20: null });
    };
    const clearTurnTimers = (): void => {
      if (stillThinkingTimer) clearTimeout(stillThinkingTimer);
      if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer);
      stillThinkingTimer = undefined;
      turnTimeoutTimer = undefined;
    };
    // The 30 s label is not paused while a prompt waits on the player: a prompt the player cannot
    // see would otherwise leave the screen with no sign of life at all (#2530). Only the 90 s
    // abort stops, because that wait is the player's.
    const scheduleTurnTimeout = (): void => {
      if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer);
      activeSegmentStartedAt = performance.now();
      turnTimeoutTimer = setTimeout(() => {
        timedOut = true;
        // Abort the whole turn and close whichever player-facing combat prompt owns the wait.
        // The signal rejects the pipeline; settling the bridge prevents a stale card/popup from
        // surviving into the explicit retry.
        settlePendingPlayerInput();
        abortController.abort();
      }, turnTimeoutRemaining);
    };
    const pauseTurnTimers = (): void => {
      if (pausedForPlayerInput) return;
      const elapsed = performance.now() - activeSegmentStartedAt;
      turnTimeoutRemaining = Math.max(0, turnTimeoutRemaining - elapsed);
      pausedForPlayerInput = true;
      if (turnTimeoutTimer) clearTimeout(turnTimeoutTimer);
      turnTimeoutTimer = undefined;
    };
    const resumeTurnTimers = (): void => {
      if (!pausedForPlayerInput || timedOut) return;
      pausedForPlayerInput = false;
      scheduleTurnTimeout();
    };
    // #2536: every send shows a composer line before the first await, inside the 2 s window.
    // The words stay neutral until the queue's current roll is an attack die — that is the
    // first moment "attack" is known. NPC notices during generate are not the replacement.
    // `attackNoticesReplaceStatus` flips once the attack die is in, so a post-roll notice
    // can take "Resolving…" down.
    let attackPhase: 'deciding' | 'resolving' | null = null;
    let attackNoticesReplaceStatus = false;
    const setAttackPhase = (next: 'deciding' | 'resolving' | null): void => {
      attackPhase = next;
      setAttackWaitLabel(
        next === 'deciding'
          ? TURN_WAIT_WORKING
          : next === 'resolving'
            ? ATTACK_WAIT_RESOLVING
            : null,
      );
    };
    turnSignal.onPlayerWaitChange = (waiting) => {
      if (waiting) {
        pauseTurnTimers();
        // Do not drop the line here. This fires at the start of awaitPlayerInput, before
        // proposeAuthoritativeAttack / detectDeclaredAttack return and before any prompt is
        // on screen. The tray replaces the line (GameMainContent passes null while
        // rollBlocksInput); this callback only changes the line once that wait ends.
      } else {
        resumeTurnTimers();
        if (abortController.signal.aborted) return;
        // The die is still the queue's current roll here: the bridge settles before the queue
        // marks it complete. Only that attack die starts "Resolving…". An initiative or check
        // prompt closing returns to the neutral line; the attack prompt has not happened yet.
        const queue = gameStateRef.current?.diceRollQueue;
        const current = queue?.pendingRolls?.find(
          (roll) => roll.id === queue.currentRollId && roll.status === 'pending',
        );
        const attackDie = Boolean(current?.combatAttackRoll || current?.requestType === 'attack');
        if (attackDie) {
          attackNoticesReplaceStatus = true;
          setAttackPhase('resolving');
        } else {
          setAttackPhase('deciding');
        }
      }
    };
    stillThinkingTimer = setTimeout(() => setIsStillThinking(true), DM_STILL_THINKING_TIMEOUT_MS);
    scheduleTurnTimeout();

    // #2048: a new turn (Retry included) ends the wait for the previous turn's saved reply.
    savedReplyWaitRef.current?.abort();
    savedReplyWaitRef.current = null;
    setSavedReplyReading(false);
    setSendError(null);
    // #144: the last turn's unreplaced engine lines go when the player sends again.
    clearEngineLinesPreview();
    // A new turn retires the previous timeout's option unlock.
    setTimedOutWithPendingEntry(false);
    setIsStillThinking(false);
    setAttackPhase('deciding');
    const turnPhase = createTurnPhaseReporter();
    turnPhaseRef.current = turnPhase;
    setComposerBlocked(true);
    turnPhase('submit');
    let turnCountAdvanced = false;
    let textShown = false;
    let earlyMessage: EnhancedChatMessage | null = null;
    let rollTurnStarted = false;
    /** #1696: the roll row was saved before the tray opened, so the turn's own save is skipped. */
    let textPhaseEmitted = false;
    /** #2048: the DM row id this turn reserved and sent; the failure path reads it back. */
    let reservedDmRowId: string | null = null;
    try {
      logger.info('[Memory Flow] Starting message handling for:', playerInput);

      // Validate session before proceeding (if still needed)
      const isValid = await rejectWhenAborted(validateSession(), turnSignal);
      if (!isValid) return;

      // Check if this is a manual safety command
      const manualSafetyResult = await rejectWhenAborted(
        handleSafetyCommand(sentInput),
        turnSignal,
      );
      if (manualSafetyResult.isSafetyCommand) {
        return;
      }

      // Check if this is a dice roll command
      let diceRollPending = false;
      let combatPreflightPending = false;
      const diceCommandResult = await rejectWhenAborted(
        handleDiceCommand(sentInput, async (earlyResponse) => {
          if (abortController.signal.aborted) return;
          diceRollPending = Boolean(earlyResponse.rollRequests?.length);
          combatPreflightPending = Boolean(
            diceRollPending ||
            (earlyResponse as unknown as EnhancedChatMessage).combatDetection?.shouldStartCombat ||
            earlyResponse.context?.combat_transition === 'start',
          );
          turnPhase('text shown');
          // The save route refuses an empty message (#2134).
          if (earlyResponse.text.trim()) {
            runDeferredTask(
              'dice DM message persistence',
              async () => {
                await sendMessage(earlyResponse);
                turnPhase('persist');
              },
              turnSignal,
            );
          }
          setComposerBlocked(combatPreflightPending);
          if (!combatPreflightPending) setComposerBlocked(false);
        }),
        turnSignal,
      );
      if (diceCommandResult.isDiceCommand) {
        if (diceCommandResult.unansweredRoll)
          offerRetryForNoReply(diceCommandResult.unansweredRoll.text);
        if (!combatPreflightPending) setComposerBlocked(false);
        return;
      }

      // Use ref to get current turn count to avoid stale closure
      const currentTurnCount = turnCountRef.current;
      const newTurnCount = currentTurnCount + 1;
      const currentMessages = messagesRef.current;
      const isFirstMessage = currentMessages.length === 0;
      // #2341: a resumed turn answers a message that is already saved and already counted.
      const answeredRollIndex =
        providedContext?.intent === 'dice_roll' && providedContext.rollRequestId
          ? currentMessages.findIndex(
              (message) =>
                message.sender === 'player' &&
                message.context?.rollRequestId === providedContext.rollRequestId,
            )
          : -1;
      const resumingSavedMessage =
        providedContext?.intent === 'resume_unanswered' || answeredRollIndex >= 0;
      const savedMessageIndex =
        answeredRollIndex >= 0
          ? answeredRollIndex
          : resumingSavedMessage
            ? (
                currentMessages as unknown as {
                  findLastIndex(predicate: (message: ChatMessage) => boolean): number;
                }
              ).findLastIndex((message: ChatMessage) => message.sender === 'player')
            : -1;
      const savedMessage = savedMessageIndex >= 0 ? currentMessages[savedMessageIndex] : undefined;

      // Send-time guard: resuming must never answer a turn that already has a
      // reply. This covers dice_roll resumes, failed-turn retries
      // (retryContext.intent === 'resume_unanswered'), and the #265
      // orphaned-message Retry offer — the offer-time newest check in
      // use-held-entry-recovery runs before an unbounded user-think window,
      // so the check has to be redone here at click time.
      if (resumingSavedMessage && savedMessage?.id) {
        const stillUnanswered = await rejectWhenAborted(
          // Retry shows only after a failed turn or a checked offer.
          playerMessageIsStillNewest(sessionId, savedMessage.id, { turnFailed: true }),
          turnSignal,
        );
        if (!stillUnanswered) {
          logger.debug(
            `[MessageHandler] resume skipped: saved message ${savedMessage.id} is no longer the newest`,
          );
          // The recovery after a reload resumes by itself (no `retryInput`): nobody pressed Retry.
          const pressedRetry =
            answeredRollIndex >= 0 ||
            (providedContext?.intent === 'resume_unanswered' &&
              providedContext.retryInput !== undefined);
          if (pressedRetry) {
            retryRefusedRef.current = true;
            toast({
              title: 'Not sent again',
              description: RETRY_REFUSED_MESSAGE,
              // The default place covers the composer on a phone.
              position: 'top-center',
              duration: 10_000,
            });
          }
          setComposerBlocked(false);
          return;
        }
      }

      // Add player message
      // CRITICAL FIX: Use provided context if available (for dice roll results)
      // This preserves the 'dice_roll' intent through the message flow,
      // enabling the roll suppression logic in use-ai-response.ts
      const playerMessage = (
        resumingSavedMessage && savedMessage
          ? providedContext?.intent === 'resume_unanswered' &&
            providedContext.retryInput !== undefined
            ? { ...savedMessage, text: providedContext.retryInput }
            : savedMessage
          : retoldTurn
            ? { text: sentInput, sender: 'system', context: providedContext }
            : {
                // The turn's story can name this row as the last one it tells (#2234).
                id: crypto.randomUUID(),
                text: playerInput,
                sender: 'player',
                characterName: character?.name,
                characterAvatar: character?.avatar_url,
                context: providedContext ?? {
                  intent: isFirstMessage ? 'first_action' : 'query',
                  isFirstMessage,
                },
              }
      ) as ChatMessage;
      // The player said nothing at a fight's end: no player row, no turn counted (#2133).
      if (!resumingSavedMessage && !isCombatEndTurn && !retoldTurn) {
        // This adds to UI and saves to dialogue_history
        const saved: ChatMessage | undefined = await rejectWhenAborted(
          sendMessage(playerMessage),
          turnSignal,
        );
        // An engine row with a lower number belongs to an earlier turn (#2234).
        if (saved?.sequenceNumber) playerMessage.sequenceNumber = saved.sequenceNumber;
        playerMessagePersisted = true;
        // #354: the server accepted the turn — drop the pending-input snapshot
        // now, not when the DM turn completes. A reload from here on must not
        // refill the composer with the sent text (one tap would duplicate the
        // turn). Recovery for an accepted-but-unanswered turn is
        // resume_unanswered from the saved row (#309), not this snapshot. If
        // the persist above threw, this line is never reached, so a truly
        // dropped turn keeps its pending input.
        clearPendingInput();

        // Update turn count immediately after player message is sent using functional form
        await rejectWhenAborted(
          updateGameSessionState((prev: ExtendedGameSession) => ({
            ...prev,
            turn_count: (prev.turn_count || 0) + 1,
          })),
          turnSignal,
        );
        turnCountAdvanced = true;

        // Update the ref to reflect the new turn count
        turnCountRef.current = newTurnCount;
      }

      // Optional: System acknowledgment (can be removed if AI response is fast)
      // const systemMessage: ChatMessage = { text: "Processing...", sender: 'system', context: { intent: 'acknowledgment' } };
      // await sendMessage(systemMessage);

      logger.info('[Memory Flow] Getting AI response for session:', sessionId);
      // #2218: one id for this turn's DM row, reserved before generation. The server persists a
      // display-ready reply under it, and the early render and the final save below reuse it,
      // so the turn is one row whichever side writes it and a dead tab cannot lose the reply.
      let dmMessageId: string = crypto.randomUUID();
      reservedDmRowId = dmMessageId;
      let engineNoticeShown = false;
      const showEngineNotice = (notice: LocalNotice): void => {
        engineNoticeShown = true;
        if (attackNoticesReplaceStatus && attackPhase) {
          setAttackPhase(null);
        }
        runDeferredTask(
          'local notice persistence',
          () => {
            const row: ChatMessage = {
              text: notice.text,
              sender: 'system',
              timestamp: new Date().toISOString(),
              persist: notice.persist,
              context: {
                intent: 'combat_pending_intent',
                ...(notice.cards ? { engineCards: notice.cards } : {}),
                ...(notice.tellsThroughRowId
                  ? { tellsThroughRowId: notice.tellsThroughRowId }
                  : {}),
              },
            };
            // A reply that waits on a roll saves its engine lines here instead (#2386).
            return sendMessage(
              ownsEngineLinesPreview(notice.engineBlocks) ? replacingEngineLinesPreview(row) : row,
            );
          },
          abortController.signal,
        );
      };
      // #633 PR2: progressive DM narration. Chunks accumulate into the
      // dmMessageId row the early/final render already owns; the authoritative
      // final text replaces this preview through the existing path below. The
      // preview follows the early-render suppression contract: no preview
      // starts in combat (gated in use-ai-response), and a turn the parse
      // suppresses (roll requests, combat start, narration gate) has its
      // preview withdrawn in onTextReady so withheld prose never lingers.
      let streamedNarration = '';
      // The row id the preview wrote under, captured before any reassignment.
      const previewRowId = dmMessageId;
      let previewWithdrawn = false;
      const onStreamChunk = (chunk: string): void => {
        if (abortController.signal.aborted || previewWithdrawn) return;
        // #783: track that we received stream deltas for the beacon.
        lastSseEventRef.current = 'delta';
        streamedNarration += chunk;
        updateMessage({
          id: previewRowId,
          text: sanitizeDMText(streamedNarration),
          sender: 'dm',
          timestamp: new Date().toISOString(),
          context: { intent: 'response' },
        });
      };
      // #633: a rejected attempt (retry or failover) is discarded server-side;
      // clear the preview so its prose does not prefix the next attempt.
      const onStreamReset = (): void => {
        // #783: track the last SSE event for the failure beacon.
        lastSseEventRef.current = 'reset';
        if (abortController.signal.aborted || previewWithdrawn) return;
        streamedNarration = '';
        updateMessage({
          id: previewRowId,
          text: '',
          sender: 'dm',
          timestamp: new Date().toISOString(),
          context: { intent: 'response' },
        });
      };
      const withdrawPreview = (): void => {
        if (previewWithdrawn) return;
        previewWithdrawn = true;
        if (streamedNarration) removeMessage(previewRowId);
      };
      // Pass necessary context to getAIResponse. It fetches its own campaign/char details if needed.
      // Use ref to get current messages to avoid stale closure
      const aiResponseMessage = await rejectWhenAborted(
        getAIResponse(
          [
            ...(resumingSavedMessage && savedMessageIndex >= 0
              ? messagesRef.current.filter((_message, index) => index !== savedMessageIndex)
              : messagesRef.current),
            playerMessage,
          ],
          sessionId,
          undefined,
          turnPhase,
          async (earlyResponse, textReadyOptions) => {
            if (abortController.signal.aborted) return;
            if (earlyResponse.id) dmMessageId = earlyResponse.id;
            // #1315: the parsed reply carried a pending entry, even if the turn
            // later times out before seating it.
            if (earlyResponse.context?.combat_entry_pending) {
              pendingEntryReceivedThisTurn = true;
            }
            const hasEarlyRollRequests = Boolean(earlyResponse.rollRequests?.length);
            const combatGatePending = Boolean(
              hasEarlyRollRequests ||
              earlyResponse.combatDetection?.shouldStartCombat ||
              earlyResponse.context?.combat_transition === 'start',
            );

            // `use-ai-response` always supplies this. The fallback keeps a structured roll
            // request suppressed even for a caller that does not pass render guidance.
            const suppressRender = textReadyOptions?.suppressRender ?? hasEarlyRollRequests;

            if (suppressRender) {
              // #633 PR2: withdraw the streaming preview. This turn's prose is
              // withheld until the engine resolves it (roll requests, combat
              // start, narration gate); the final path below skips
              // updateMessage here, so without this the preview would linger
              // with prose the player must not see yet.
              withdrawPreview();
              // The engine may resolve this turn before the final narration exists — a roll
              // request, combat entry, or any in-combat turn (`requestPlayerAttackRoll` runs
              // inside `handleDmActionsAndTransitions`, after this callback). Declaration-turn
              // prose can describe a hit or miss the dice have not decided yet, so nothing is
              // rendered here; the composer stays blocked until resolution.
              // A narrative roll turn outside combat may show its prompt immediately — the
              // structured request is the authoritative UI boundary there. A combat-start or
              // in-combat turn may not: those `roll_requests` are the DM's engine declaration
              // channel, `dm-actions-handler` strips `attack`/`initiative` once the encounter is
              // seated, and prompting with the raw list steals the single visible dice slot from
              // the engine's own initiative prompt (#2190). Those turns wait for the final,
              // filtered list. The type filter is defence in depth: no engine-channel request is
              // ever forwarded from here, whatever the flag says.
              const earlyPromptRollRequests = textReadyOptions?.earlyRollPromptAllowed
                ? identifyDmRollRequests(
                    (earlyResponse.rollRequests ?? []).filter(isNarrativeRollRequest),
                    dmMessageId,
                  )
                : [];
              if (earlyPromptRollRequests.length > 0) {
                rollTurnStarted = true;
                turnPhase('text shown');
                textPhaseEmitted = true;
                await saveRollRowBeforePrompt(
                  rollReplyMessage(
                    {
                      ...earlyResponse,
                      id: dmMessageId,
                      sender: 'dm',
                      text: sanitizeDMText(earlyResponse.text),
                      timestamp: new Date().toISOString(),
                    } as unknown as ChatMessage,
                    dmMessageId,
                    earlyPromptRollRequests,
                  ),
                );
                processAiResponse(
                  earlyPromptRollRequests as unknown as Parameters<typeof processAiResponse>[0],
                );
              } else if (hasEarlyRollRequests) {
                logger.info('[RollPrompt] early roll prompt withheld for an engine-resolved turn', {
                  requestTypes: (earlyResponse.rollRequests ?? []).map((request) => request.type),
                  inCombatTurn: !textReadyOptions?.earlyRollPromptAllowed,
                });
              }
              return;
            }

            const earlyText = sanitizeDMText(earlyResponse.text);

            earlyMessage = {
              ...earlyResponse,
              id: dmMessageId,
              text: earlyText,
            };
            textShown = Boolean(earlyText || earlyResponse.narrationSegments?.length);
            if (textShown) {
              // Render-only: the row enters the message cache but is NOT persisted here. The
              // final authoritative text is saved once below, so dialogue_history never keeps an
              // early draft that the UI has already replaced (#2139).
              turnPhase('text shown');
              textPhaseEmitted = true;
              setComposerBlocked(combatGatePending);
              updateMessage(earlyMessage);

              if (providedContext?.intent !== 'dice_roll' && !isCombatEndTurn && !retoldTurn) {
                runDeferredTask(
                  'player memory extraction',
                  () => extractMemories(playerInput),
                  abortController.signal,
                );
              }

              const narrativeOnly = parseMessageOptions(earlyText).content;
              if (narrativeOnly) {
                runDeferredTask(
                  'AI response memory extraction',
                  () => extractMemories(narrativeOnly),
                  abortController.signal,
                );
              }

              if (earlyText) {
                const blurb = headerMode === 'off' ? '' : toHeaderExcerpt(earlyText);
                runDeferredTask(
                  'scene-state persistence',
                  () =>
                    updateGameSessionState((prev: ExtendedGameSession) => ({
                      ...prev,
                      // An engine-only reply leaves no scene text: keep the previous description.
                      current_scene_description:
                        blurb || headerMode === 'off' ? blurb : prev.current_scene_description,
                    })),
                  abortController.signal,
                );
              }
            }
          },
          dmMessageId,
          showEngineNotice,
          abortController.signal,
          onStreamChunk,
          onStreamReset,
        ),
        turnSignal,
      );
      // The returned row is the attack's result: its text leads with the engine line
      // (`prependCombatEngineTranscript`) or it is the turn that had no roll. Either way the
      // composer line has been replaced.
      setAttackPhase(null);
      // #2456: the party was defeated. The hook has already surfaced the death
      // screen state and settled the combat preflight. Skip ordinary DM-reply
      // processing — no sanitizing, no persistence, no generic error text.
      if (aiResponseMessage.id) {
        dmMessageId = aiResponseMessage.id;
        // #783: track for the failure beacon.
        beaconDmMessageIdRef.current = aiResponseMessage.id;
        // #783: the turn completed; record the done event.
        lastSseEventRef.current = 'done';
      }
      if (aiResponseMessage.context?.terminalState === 'party_defeated') {
        setComposerBlocked(false);
        // The killing round's paragraph (#2518) is the one thing a terminal turn can carry: save
        // it as the DM's row so the story the end state links to ends on the death.
        if (aiResponseMessage.text.trim()) {
          const deathRow = replacingEngineLinesPreview({
            ...aiResponseMessage,
            id: dmMessageId,
            text: sanitizeDMText(aiResponseMessage.text),
            sender: 'dm',
          });
          if (messagesRef.current.some((row) => row.id === deathRow.id)) updateMessage(deathRow);
          await persistDmReply(deathRow);
        }
        return;
      }
      // Sanitize the AI response text first
      const processedText = sanitizeDMText(aiResponseMessage.text);

      const sanitizedAiResponseMessage: EnhancedChatMessage = {
        ...aiResponseMessage,
        text: processedText,
      };

      const untoldTurn = untoldTurnFor(sessionId);
      if (
        isUnansweredReply(sanitizedAiResponseMessage, untoldTurn !== null) &&
        !engineNoticeShown &&
        !isCombatEndTurn
      ) {
        withdrawPreview();
        // Frees the duplicate-turn guard, which would skip the retry of a turn it holds as done.
        abortController.abort();
        setComposerBlocked(false);
        // #2160: the engine resolved this turn, so sending it again would act a second time.
        if (untoldTurn) offerRetelling(untoldTurn, playerInput, UNTOLD_TURN_RETRY_MESSAGE);
        else offerRetryForNoReply(playerMessage.text);
        return;
      }

      // Check for auto-triggered safety commands in AI response
      const autoSafetyResult = await rejectWhenAborted(
        handleSafetyCommand(sentInput, sanitizedAiResponseMessage.text),
        turnSignal,
      );
      throwIfAborted(abortController.signal);
      if (autoSafetyResult.isSafetyCommand) {
        return;
      }

      // Same boundary as the early path: `attack` and `initiative` entries are the DM's engine
      // declaration channel and the engine prompts for those dice itself. `dm-actions-handler`
      // strips them on combat entry, but an in-combat turn that is not an entry turn does not go
      // through that filter, so the raw list can still carry one (#2190 / #2200). Every gate
      // below reads the filtered list: a turn whose only requests are engine-channel ones is a
      // resolved turn, and must show its narration, unblock the composer and reach
      // `onAIResponse` like any other. Counting the raw list there withheld the text, queued no
      // popup, skipped combat detection and never released the composer block. An engine prompt the player still owes cannot reach
      // this point: `requestPlayerAttackRoll` is awaited inside `handleDmActionsAndTransitions`,
      // so the composer stays blocked from submit until that roll settles.
      const rawRollRequests = sanitizedAiResponseMessage.rollRequests ?? [];
      const narrativeRollRequests = identifyDmRollRequests(
        rawRollRequests.filter(isNarrativeRollRequest),
        dmMessageId,
      );
      const hasRollRequests = narrativeRollRequests.length > 0;
      if (rawRollRequests.length > narrativeRollRequests.length) {
        logger.info('[RollPrompt] final roll prompt withheld engine-channel requests', {
          requestTypes: rawRollRequests.map((request) => request.type),
        });
      }

      // Engine-authored notices may have different persistence owners. The seating transcript
      // is already written by the server's `/enter` endpoint, while decline/failure/no-host and
      // queued-intent notices still belong in the client message history.
      const localNotices =
        aiResponseMessage.localNotices ??
        (aiResponseMessage.localNotice
          ? [{ text: aiResponseMessage.localNotice, persist: true }]
          : []);
      // They stand with this turn's story, above it (#2234).
      const tellsThroughRowId = aiResponseMessage.noticesTellThroughRowId;
      for (const notice of localNotices) showEngineNotice({ ...notice, tellsThroughRowId });

      // #2178: a typed End turn asks the DM nothing. When a creature's turn then ended the fight,
      // the end is told by the same turn the action bar sends (#2133), queued behind this one.
      const fightEndLine = aiResponseMessage.context?.fightEndLine;
      if (typeof fightEndLine === 'string') {
        void queuedHandleSendMessage(fightEndLine, { intent: 'combat_end_turn' });
      }

      // A roll is still pending: the player has not rolled, so no narration may be shown or
      // saved for this turn. Everything else renders — including a turn whose early render was
      // suppressed and which the engine has since resolved, so the resolved narration can never
      // be eaten by the sticky `rollTurnStarted` flag.
      if (
        !hasRollRequests &&
        (sanitizedAiResponseMessage.text || sanitizedAiResponseMessage.narrationSegments?.length)
      ) {
        // `earlyMessage` is assigned inside the `onTextReady` callback TS cannot see through,
        // so the read site still narrows it to its `null` initializer. The alias widens it back.
        const seenEarlyMessage = earlyMessage as EnhancedChatMessage | null;
        const replyRow: ChatMessage = seenEarlyMessage
          ? {
              ...sanitizedAiResponseMessage,
              id: seenEarlyMessage.id,
              timestamp: seenEarlyMessage.timestamp,
            }
          : { ...sanitizedAiResponseMessage, id: dmMessageId };
        // #144: the reply replaces the engine lines shown ahead of it. A row that waits on a
        // roll is hidden, so it replaces nothing.
        const finalMessage = hasRollRequests ? replyRow : replacingEngineLinesPreview(replyRow);
        const previewKey = finalMessage.context?.replacesEnginePreview as string | undefined;

        if (!textPhaseEmitted) {
          turnPhase('text shown');
          textPhaseEmitted = true;
        }
        if (!textShown) {
          setComposerBlocked(Boolean(sanitizedAiResponseMessage.combatDetection?.isCombat));
        }
        // The early response is already the visible DM row. Replace that row in place so
        // engine-authored final narration cannot append a duplicate paragraph/message. A row
        // that is not on screen yet is added by its save, after the deferred local notices.
        if (
          (textShown && earlyMessage) ||
          (previewKey && messagesRef.current.some((row) => row.id === finalMessage.id))
        ) {
          updateMessage(finalMessage);
        }

        // The single persistence point for DM narration on this turn. The early render is
        // cache-only, so dialogue_history receives the authoritative text exactly once.
        runDeferredTask(
          'DM continuation persistence',
          () =>
            persistDmReply(finalMessage, () => {
              turnPhase('persist');
              // Normally the marked row has cleared it. This covers a mark that never reached the
              // screen. It runs a tick later, after the cache has told the list about the row.
              if (previewKey) setTimeout(() => clearEngineLinesPreview(previewKey), 0);
            }),
          abortController.signal,
        );
      }

      if (hasRollRequests && !rollTurnStarted) {
        await saveRollRowBeforePrompt(
          rollReplyMessage(sanitizedAiResponseMessage, dmMessageId, narrativeRollRequests),
        );
        processAiResponse(
          narrativeRollRequests as unknown as Parameters<typeof processAiResponse>[0],
        );
      }

      if (
        !hasRollRequests &&
        !sanitizedAiResponseMessage.combatDetection?.shouldStartCombat &&
        sanitizedAiResponseMessage.context?.combat_transition !== 'start'
      ) {
        setComposerBlocked(false);
      }

      if (hasRollRequests) {
        // One row per DM reply (#2280). The reply's prose and its narrative roll requests are
        // saved together under this turn's id, so a reload can restore the popup from the same
        // row. The message list withholds this row's prose until the roll is answered
        // (`withheldDmRollReplies`), so neither a live tab nor a reload shows an outcome the player
        // has not rolled. The old separate textless row under this id failed the route's
        // `minLength: 1` on every narrative roll (422) and poisoned the save queue.
        runDeferredTask(
          'DM roll reply persistence',
          () =>
            persistDmReply(
              rollReplyMessage(sanitizedAiResponseMessage, dmMessageId, narrativeRollRequests),
              () => turnPhase('persist'),
            ),
          abortController.signal,
        );
      }

      // Combat detection still runs after the first render; turns still waiting on a roll have
      // their critical gate handled above and do not need a second transcript callback here.
      if (!hasRollRequests) {
        // Process AI response for combat detection and other features
        if (onAIResponse) {
          try {
            logger.info('[Combat Flow] Processing AI response for combat detection');
            await rejectWhenAborted(
              onAIResponse({
                ...sanitizedAiResponseMessage,
                text: stripEngineGeneratedLines(sanitizedAiResponseMessage.text),
              }),
              turnSignal,
            );
          } catch (combatError) {
            handleAsyncError(combatError, {
              userMessage: 'Failed to process combat response',
              logLevel: 'warn',
              showToast: false,
              context: { location: 'MessageHandler.onAIResponse.combatDetection' },
            });
            // Don't throw here - combat processing should not break the message flow
          }
          throwIfAborted(abortController.signal);
        }

        // Check if we have narration segments for voice synthesis
        if (
          sanitizedAiResponseMessage.narrationSegments &&
          sanitizedAiResponseMessage.narrationSegments.length > 0
        ) {
          logger.info(
            '[Voice Flow] AI response contains',
            sanitizedAiResponseMessage.narrationSegments.length,
            'narration segments',
          );
          // Note: Voice playback will be handled by MultiVoicePlayer component
          // when it detects the narrationSegments in the message
        }

        // Update current_scene_description with short blurb (not full reply)
        if (sanitizedAiResponseMessage.text) {
          // The parsed response callback already scheduled scene persistence and narrative
          // extraction. Keep the fallback for callers/tests that do not provide onTextReady.
          if (!textShown) {
            if (providedContext?.intent !== 'dice_roll' && !isCombatEndTurn && !retoldTurn) {
              runDeferredTask(
                'player memory extraction',
                () => extractMemories(playerInput),
                abortController.signal,
              );
            }
            const blurb =
              headerMode === 'off' ? '' : toHeaderExcerpt(sanitizedAiResponseMessage.text);
            runDeferredTask(
              'scene-state persistence',
              () =>
                updateGameSessionState((prev: ExtendedGameSession) => ({
                  ...prev,
                  // An engine-only reply leaves no scene text: keep the previous description.
                  current_scene_description:
                    blurb || headerMode === 'off' ? blurb : prev.current_scene_description,
                })),
              abortController.signal,
            );
            const narrativeOnly = parseMessageOptions(sanitizedAiResponseMessage.text).content;
            if (narrativeOnly) {
              runDeferredTask(
                'AI response memory extraction',
                () => extractMemories(narrativeOnly),
                abortController.signal,
              );
            }
          }
        }
      }
    } catch (error) {
      // #2517: the server refused the send because this character has
      // already fallen. Restore the death screen; a generic processing
      // error would tell the player to retry a message that can never send.
      if (isTerminalDefeatError(error)) {
        await checkRestoredDefeat(sessionId);
        setComposerBlocked(false);
        return;
      }
      const sessionExpired =
        error instanceof SessionExpiredError ||
        (typeof error === 'object' &&
          error !== null &&
          (error as { status?: unknown }).status === 401);
      const networkError = isNetworkError(error);
      const quotaExceeded = error instanceof QuotaExceededError;
      const keyLimitOutage = error instanceof DmProviderKeyLimitError;
      abortController.abort();
      settlePendingPlayerInput();

      // #2048: the turn ended without its reply on screen, but the server may have saved the
      // reply under the reserved id before the stream closed, the timer fired or the
      // connection dropped. Show that saved row, as a reload would, instead of the error. A
      // refusal (expired session, quota, key limit, combat action) produced no reply to find.
      // The first read is made at once. A hit returns normally instead of rethrowing on purpose:
      // the turn has its reply, so the send queue clears and the composer unlocks with no error.
      const untoldTurn = untoldTurnFor(sessionId);
      const savedReplyRowId =
        reservedDmRowId &&
        !untoldTurn &&
        !sessionExpired &&
        !quotaExceeded &&
        !keyLimitOutage &&
        !(error instanceof CombatIntentRefusedError)
          ? reservedDmRowId
          : null;
      // Registered before the first await, so a turn that starts during the reads below stops them.
      const savedReplyWait = savedReplyRowId ? new AbortController() : null;
      if (savedReplyWait) savedReplyWaitRef.current = savedReplyWait;
      if (savedReplyRowId && savedReplyWait) {
        const savedReply = await readSavedDmReply(sessionId, savedReplyRowId);
        if (savedReply && !savedReplyWait.signal.aborted) {
          savedReplyWaitRef.current = null;
          logger.info('DM_SAVED_REPLY_RECOVERED', {
            sessionId,
            timedOut,
            networkError,
            lastEventType: lastSseEventRef.current ?? undefined,
            attempt: 1,
          });
          updateMessage(savedReply);
          setComposerBlocked(false);
          return;
        }
      }
      // #2133: the player did not ask for this turn, so its failure shows nothing and holds nothing.
      // The ending facts stay pending for the player's next message.
      if (isCombatEndTurn) {
        savedReplyWaitRef.current = null;
        logger.warn('COMBAT_END_TURN_FAILED', { sessionId, timedOut, networkError });
        if (reservedDmRowId && !textShown) removeMessage(reservedDmRowId);
        setComposerBlocked(false);
        return;
      }
      // #2160: the engine's result stands, so the turn is over. Nothing here may invite the player
      // to send the action again: the row is the result, and Retry asks for the telling only.
      if (untoldTurn) {
        logger.warn('COMBAT_TURN_UNTOLD', { sessionId, timedOut, networkError });
        setComposerBlocked(false);
        const untoldMessage = sessionExpired
          ? `${UNTOLD_TURN_MESSAGE} ${SESSION_EXPIRED_MESSAGE}`
          : keyLimitOutage
            ? `${UNTOLD_TURN_MESSAGE} ${outageMessage(error) ?? DM_KEY_LIMIT_MESSAGE}`
            : quotaExceeded
              ? `${UNTOLD_TURN_MESSAGE} ${quotaExceededMessage(error.resetAt)}`
              : UNTOLD_TURN_RETRY_MESSAGE;
        offerRetelling(untoldTurn, playerInput, untoldMessage);
        // With no connection or session the save fails too, and its toast offers a resend.
        if (!networkError && !sessionExpired) await saveUntoldTurnRows(untoldTurn);
        return;
      }
      handleAsyncError(error, {
        userMessage: sessionExpired ? SESSION_EXPIRED_MESSAGE : 'Failed to process your message',
        showToast: false,
        context: {
          location: 'MessageHandler.actualSendMessage',
          playerInput,
          turnCount: turnCountRef.current,
        },
      });

      // Provide user feedback and recovery options
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
      const combatIntentFailure = error instanceof CombatIntentRefusedError && !error.isRepairable;
      const recoveryMessage = keyLimitOutage
        ? (outageMessage(error) ?? DM_KEY_LIMIT_MESSAGE)
        : quotaExceeded
          ? quotaExceededMessage(error.resetAt)
          : combatIntentFailure
            ? 'The server could not complete that combat action. Please try again.'
            : 'Something went wrong while processing your turn. Try sending your message again or rephrasing your action.';

      // Add a system error message to the conversation
      if (!sessionExpired && !networkError && !timedOut) {
        try {
          const systemErrorMessage: ChatMessage = {
            text: recoveryMessage,
            sender: 'system',
            context: {
              intent: 'error_recovery',
              originalError: errorMessage,
            },
          };
          await sendMessage(systemErrorMessage);
        } catch (systemMessageError) {
          handleAsyncError(systemMessageError, {
            userMessage: 'Failed to send error recovery message',
            logLevel: 'warn',
            showToast: false,
            context: { location: 'MessageHandler.errorRecovery' },
          });
        }
      }

      // Revert turn count if AI response failed (use original value from when error occurred)
      if (turnCountAdvanced) {
        try {
          const revertCount = Math.max(0, turnCountRef.current - 1);
          const revert = () =>
            updateGameSessionState((prev: ExtendedGameSession) => ({
              ...prev,
              turn_count: Math.max(0, (prev.turn_count || 0) - 1),
            }));
          turnCountRef.current = revertCount;
          runDeferredTask('failed turn count rollback', revert);
        } catch (revertError) {
          handleAsyncError(revertError, {
            userMessage: 'Failed to revert turn count',
            logLevel: 'warn',
            showToast: false,
            context: { location: 'MessageHandler.revertTurnCount' },
          });
        }
      }

      // Any failed turn needs the same visible recovery path. Combat entry can fail after the
      // initiative die has already settled; leaving the composer blocked for a non-network error
      // makes that committed roll look like a pending prompt with no way forward.
      setComposerBlocked(false);
      retryInputRef.current = playerInput;
      retryContextRef.current = playerMessagePersisted
        ? { intent: 'resume_unanswered', retryInput: playerInput }
        : providedContext;
      const displayErrorMessage = timedOut
        ? DM_TIMEOUT_MESSAGE
        : networkError
          ? DM_NETWORK_ERROR_MESSAGE
          : sessionExpired
            ? SESSION_EXPIRED_MESSAGE
            : keyLimitOutage
              ? (outageMessage(error) ?? DM_KEY_LIMIT_MESSAGE)
              : quotaExceeded
                ? recoveryMessage
                : combatIntentFailure
                  ? recoveryMessage
                  : DM_PROCESSING_ERROR_MESSAGE;
      setSendError(displayErrorMessage);
      // #1315: a timeout after a pending entry arrived leaves the player with
      // no way forward but Retry on the same action. Unlock the previous DM
      // message's options so another option can be picked instead.
      if (timedOut && pendingEntryReceivedThisTurn) setTimedOutWithPendingEntry(true);

      // #783: send a beacon when the turn-failure chip shows, so the failed
      // turn can be correlated with the server log. One beacon per chip-show.
      if (
        displayErrorMessage === DM_PROCESSING_ERROR_MESSAGE ||
        displayErrorMessage === DM_NETWORK_ERROR_MESSAGE
      ) {
        const elapsedMs =
          turnStartTimeRef.current !== null ? Date.now() - turnStartTimeRef.current : undefined;
        // #783: the DM message id from a completed response, if any. For early
        // failures the ref is null and the beacon carries no message id.
        const beaconMessageId = beaconDmMessageIdRef.current ?? undefined;
        userDataApi.reportClientFailure('client_turn_failure', sessionId, displayErrorMessage, {
          message: displayErrorMessage,
          messageId: beaconMessageId,
          lastEventType: lastSseEventRef.current ?? undefined,
          elapsedMs,
          provisionalFetched: false,
        });
      }

      toast({
        title: sessionExpired
          ? 'Session expired'
          : keyLimitOutage
            ? 'DM unavailable'
            : quotaExceeded
              ? 'Daily story turn limit reached'
              : combatIntentFailure
                ? 'Combat action failed'
                : timedOut
                  ? 'Response timed out'
                  : networkError
                    ? 'Connection lost'
                    : 'Could not process your turn',
        description: sessionExpired
          ? SESSION_EXPIRED_MESSAGE
          : keyLimitOutage
            ? (outageMessage(error) ?? DM_KEY_LIMIT_MESSAGE)
            : quotaExceeded || combatIntentFailure
              ? recoveryMessage
              : 'Something went wrong while processing your turn. Please try again.',
        variant: 'destructive',
      });

      // #2048 review: the first read is usually too early, because the server is still
      // generating. Keep reading on a bounded schedule while the error and Retry show; the
      // first hit replaces the error with the reply, as a reload would.
      if (savedReplyRowId && savedReplyWait && !savedReplyWait.signal.aborted) {
        const wait = savedReplyWait;
        const turnCountWasReverted = turnCountAdvanced;
        setSavedReplyReading(true);
        void waitForSavedDmReply(sessionId, savedReplyRowId, wait.signal)
          .catch(() => null)
          .then((savedReply) => {
            // The reads ended. A new turn already cleared the flag; otherwise this wait was the
            // last one standing, so Retry may show again (no reply came) or the reply replaces it.
            if (savedReplyWaitRef.current === wait) {
              savedReplyWaitRef.current = null;
              setSavedReplyReading(false);
            }
            if (!savedReply || wait.signal.aborted) return;
            logger.info('DM_SAVED_REPLY_RECOVERED', {
              sessionId,
              timedOut,
              networkError,
              lastEventType: lastSseEventRef.current ?? undefined,
              attempt: 'later',
            });
            updateMessage(savedReply);
            setSendError(null);
            setTimedOutWithPendingEntry(false);
            retryInputRef.current = null;
            retryContextRef.current = undefined;
            // The failure path took the turn back; the turn did happen, so count it again.
            if (turnCountWasReverted) {
              turnCountRef.current += 1;
              runDeferredTask('recovered turn count', () =>
                updateGameSessionState((prev: ExtendedGameSession) => ({
                  ...prev,
                  turn_count: (prev.turn_count || 0) + 1,
                })),
              );
            }
          });
      }

      // Let ChatInput retain the pending text for retry, while the send queue's
      // finally block clears its sending state and unlocks the composer.
      throw error;
    } finally {
      clearTurnTimers();
      delete turnSignal.onPlayerWaitChange;
      setIsStillThinking(false);
      setAttackPhase(null);
    }
  };

  // Keep the ref current so processSendQueue always dispatches to the latest closure.
  // Synchronous assignment (not useEffect) ensures it's updated before any render-triggered call.
  actualSendMessageRef.current = actualSendMessage;

  // Retry of a saved-but-unanswered row: intent 'resume_unanswered' makes actualSendMessage
  // skip the player save and the turn-count increment, re-sending the last saved player row once.
  // #2160: a second click while the retelling runs would send the player's words as a new turn.
  const retellingRef = React.useRef(false);
  const retrySendMessage = React.useCallback(
    async (editedInput: string): Promise<boolean | void> => {
      if (retellingRef.current) return editedInput.trim() !== '';
      if (retryContextRef.current?.intent === 'retell_combat_turn') {
        setSendError(null);
        retellingRef.current = true;
        try {
          await handleSendMessage(retryInputRef.current ?? '', retryContextRef.current);
        } finally {
          retellingRef.current = false;
        }
        return editedInput.trim() !== '';
      }
      const retryInput = editedInput.trim() || retryInputRef.current;
      if (!retryInput) return;
      retryInputRef.current = retryInput;
      const retryContext =
        retryContextRef.current?.intent === 'resume_unanswered'
          ? { ...retryContextRef.current, retryInput }
          : retryContextRef.current;
      retryContextRef.current = retryContext;
      setSendError(null);
      retryRefusedRef.current = false;
      await handleSendMessage(retryInput, retryContext);
      // Nothing was sent, so the words in the composer stay there.
      if (retryRefusedRef.current) return editedInput.trim() !== '';
    },
    [handleSendMessage],
  );

  // One shared offer: a saved-but-unanswered player row (a roll whose DM resolution
  // never landed, or a plain message orphaned by a dropped turn) gets the same Retry
  // setup — resume_unanswered re-sends the saved row with no duplicate save and no
  // turn-count increment.
  const offerRetryForSavedMessage = React.useCallback(
    (message: ChatMessage) => {
      // #783: This runs only when useHeldEntryRecovery determines the player
      // message is still the newest on the server (no DM reply, provisional or
      // otherwise, exists). The hook's gating already prefers a provisional
      // row over the chip; if we reach here, there is none to render.
      retryInputRef.current = message.text;
      retryContextRef.current = { intent: 'resume_unanswered' };
      setSendError(DM_PROCESSING_ERROR_MESSAGE);
      // #783: beacon for the reload-time chip. messageId is the player row id
      // (the DM reply id was never assigned); provisionalFetched is false
      // because the hook confirmed no newer server row exists.
      userDataApi.reportClientFailure(
        'client_turn_failure',
        sessionId,
        DM_PROCESSING_ERROR_MESSAGE,
        {
          message: DM_PROCESSING_ERROR_MESSAGE,
          messageId: message.id,
          provisionalFetched: false,
        },
      );
    },
    [sessionId],
  );

  useHeldEntryRecovery({
    sessionId,
    messages,
    messagesReady,
    characterRecord: character as Record<string, unknown> | null | undefined,
    resumeTurn: (playerInput) => handleSendMessage(playerInput, { intent: 'resume_unanswered' }),
    onUnansweredRoll: offerRetryForSavedMessage,
    // #265: a plain player message orphaned by a dropped turn gets the same retry setup.
    onOrphanedMessage: offerRetryForSavedMessage,
  });

  React.useEffect(() => {
    logCombatTurnUiState({ ...combatTurnUiState, isSending });
  }, [combatTurnUiState, isSending]);

  const isProcessing = isSending && composerBlocked;

  return {
    handleSendMessage,
    isProcessing,
    isReconnecting: isProcessing && isReconnecting,
    isStillThinking,
    // #2178: "Resolving your attack…" is not true any more once the engine has decided it.
    attackWaitLabel: decidedTurn ? null : attackWaitLabel,
    sendError,
    timedOutWithPendingEntry,
    retrySendMessage,
    retryInFlight,
    savedReplyReading,
    combatTurnUiState,
    resumeCombatTurn,
    terminalDeathState,
    campaignCompletedState,
  };
};
