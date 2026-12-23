import { useMemo, useRef, useCallback, useState, useEffect } from 'react';

import type { MessageSendContext, DiceRollContext } from '../MessageList';
import type { RolledResultDetails } from '@/hooks/game/use-dice-roll-request';
import type { DiceRoll, DiceRollRequest } from '@/types/combat';
import type { ChatMessage } from '@/types/game';
import type { RollRequest } from '@/types/roll-request';
import type { MutableRefObject } from 'react';

import { isEngineTaggedRoll } from '@/contexts/game/dice-queue-visibility';
import { useGame } from '@/contexts/GameContext';
import { useTableLookActive } from '@/features/campaigns/table/useTableLookActive';
import {
  formatDiceRoll as formatDiceRollUtil,
  getDiceRollOutcome,
} from '@/features/game-session/components/chat/message-list/utils/dice-roll-formatter';
import {
  settleCombatAttackRoll,
  settleCombatCheckRoll,
  settleCombatDeathSaveRoll,
  settleCombatInitiativeRoll,
} from '@/hooks/combat/use-player-roll-host';
import logger from '@/lib/logger';
import {
  hasPendingPlayerRoll,
  markDeathSavePromptDismissed,
} from '@/services/combat/player-roll-bridge';
import {
  engineRollOutcome,
  engineRollWasRefused,
  subscribeEngineRollRefusal,
  subscribeEngineRollOutcome,
  subscribeDismissedInitiativeRoll,
  dismissedInitiativeTotal,
  type EngineRollOutcome,
} from '@/services/combat/roll-outcome-display';
import { declinedRollMessage, dismissedEngineRollMessage } from '@/utils/dm-roll-recovery';
import { handleAsyncError } from '@/utils/error-handler';
import { isEngineChannelRollType } from '@/utils/roll-request/engine-channel';

export const ROLL_SUBMISSION_TIMEOUT_MS = 90_000;

const sumFaces = (faces: number[] | undefined): number | undefined =>
  faces?.length ? faces.reduce((sum, face) => sum + face, 0) : undefined;

/** The tray's result flash (#84): the settled die, its modifier, its total. */
interface CompletedRollFlash {
  die: number;
  dice?: number[];
  modifier: number;
  total: number;
  rollId?: string;
  engineOutcome?: EngineRollOutcome;
  checkSuccess?: boolean;
}

/** How long the result flash stays in the tray after the roll settles (#84). */
export const ROLL_RESULT_FLASH_MS = 1500;

async function boundedRollSave(save: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      save,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Roll save timed out')),
          ROLL_SUBMISSION_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Type for last roll metadata
export type LastRollMeta = {
  kind: 'attack' | 'skill_check' | 'save' | 'damage' | 'initiative' | 'generic';
  skill?: string;
  weapon?: string;
  label?: string;
  result: number;
  nat?: number;
  dc?: number;
  ac?: number;
  success?: boolean;
};

interface UseMessageDiceRollsProps {
  onSendMessage: (message: ChatMessage) => Promise<void>;
  onSendFullMessage?: (message: string, context?: MessageSendContext) => Promise<void>;
  /** The transcript, so a failed roll's banner clears once its own row is saved (#1288). */
  messages?: readonly ChatMessage[];
}

const NO_MESSAGES: readonly ChatMessage[] = [];

/** A failed submission, tied to the roll it came from so no other prompt inherits it (#1288). */
interface RollFailure {
  message: string;
  rollId: string;
  rollRequestId?: string;
}

function getRollErrorMessage(error: unknown): string {
  return error instanceof Error && /timed out|timeout/i.test(error.message)
    ? 'Roll timed out. Please try again.'
    : 'Roll submission failed. Please try again.';
}

/**
 * Hook to manage dice roll queue and submission logic for MessageList
 */
export function useMessageDiceRolls({
  onSendMessage,
  onSendFullMessage,
  messages = NO_MESSAGES,
}: UseMessageDiceRollsProps): {
  currentRoll: DiceRollRequest | null;
  batchProgress: { current: number; total: number } | null;
  rollRequest: RollRequest | null;
  handleManualResult: (result: number, details?: RolledResultDetails) => Promise<boolean>;
  handleCancelRoll: () => void;
  handleRetryRoll: () => Promise<void>;
  isRetrying: boolean;
  lastRollRef: MutableRefObject<LastRollMeta | null>;
  pendingRollId: string | null;
  rollError: string | null;
  /** The just-settled roll's flash, while it stays in the tray (≤ 1.5 s). */
  completedRoll: CompletedRollFlash | null;
  /** True when the flashed die is a d20 face read from the dice. */
  completedRollNatural: boolean;
} {
  const { state, getCurrentDiceRoll, completeDiceRoll, cancelDiceRoll, clearBatch } = useGame();
  const tableLook = useTableLookActive();

  const failedSubmissionRef = useRef<(() => Promise<void>) | null>(null);
  const retryingRef = useRef(false);
  const lastRollRef = useRef<LastRollMeta | null>(null);
  const pendingRollIdRef = useRef<string | null>(null);
  // Rolls whose result is being handled. A narrative roll's handler awaits the whole DM turn,
  // and that turn can open an engine prompt (combat-entry initiative) whose result arrives here
  // while the first handler is still running. The guard is per roll, never one global slot (#2587).
  const handlingRollIdsRef = useRef<Set<string>>(new Set());
  const cancelledRollIdRef = useRef<string | null>(null);
  const dismissedInitiativeIdsRef = useRef<Set<string>>(new Set());
  const [pendingRollId, setPendingRollId] = useState<string | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [rollFailure, setRollFailure] = useState<RollFailure | null>(null);

  // The banner clears once the failed roll's row is saved AND the DM has replied after it (#1288).
  // The send can throw after the row saved, with the DM turn still to come. A resend is deduped
  // against that row (use-message-queue.ts:287-296, use-message-handler-logic.ts:566-585), so Retry
  // is the only way to re-drive the turn: the banner must stay until the reply lands.
  useEffect(() => {
    if (!rollFailure) return;
    const savedIndex = messages.findIndex(
      (message) =>
        message.sender === 'player' &&
        (message.id === rollFailure.rollId ||
          (rollFailure.rollRequestId !== undefined &&
            message.context?.rollRequestId === rollFailure.rollRequestId)),
    );
    if (savedIndex < 0) return;
    const replied = messages.slice(savedIndex + 1).some((message) => message.sender === 'dm');
    if (!replied) return;
    failedSubmissionRef.current = null;
    setRollFailure(null);
  }, [messages, rollFailure]);

  /**
   * Format a single dice roll with enhanced context for both AI and human readability
   * Returns: "Stealth Check: 15 (nat 13+2) vs DC 13 ✓"
   */
  const formatDiceRoll = useCallback((roll: DiceRollRequest): string => {
    return formatDiceRollUtil(roll);
  }, []);

  /**
   * Whether an `attack` or `initiative` die that no engine settler claimed must be dropped
   * instead of sent to the DM.
   *
   * Once an encounter exists or is being seated, those dice belong to the engine: it prompts for
   * them itself and consumes the result. A leftover one is a prompt the engine never owned — a
   * raw DM declaration request that reached the popup. Sending its result as a player message
   * starts a turn for an attack the engine never resolved, which is exactly the fabricated
   * "attacks X with their longsword: 9 (nat 4+5) miss" line from #2190. `hasPendingPlayerRoll`
   * covers the seating window, where the engine's own prompt is already waiting but neither
   * context reports combat yet.
   */
  const shouldDropUnownedCombatRoll = useCallback(
    (requestType: string): boolean =>
      isEngineChannelRollType(requestType) &&
      (state.isInCombat || state.currentPhase === 'combat' || hasPendingPlayerRoll()),
    [state.isInCombat, state.currentPhase],
  );

  // Subscribe to current dice roll from queue state
  const currentRoll = useMemo(() => {
    if (!state.diceRollQueue.currentRollId) return null;

    return (
      state.diceRollQueue.pendingRolls.find(
        (roll) => roll.id === state.diceRollQueue.currentRollId && roll.status === 'pending',
      ) || null
    );
  }, [state.diceRollQueue.currentRollId, state.diceRollQueue.pendingRolls]);

  // Calculate batch progress for multi-roll scenarios
  const batchProgress = useMemo(() => {
    if (!currentRoll?.batchId) return null;

    const batchRolls = state.diceRollQueue.pendingRolls.filter(
      (roll) => roll.batchId === currentRoll.batchId,
    );
    const completedInBatch = batchRolls.filter((roll) => roll.status === 'completed').length;
    const currentPosition = completedInBatch + 1;
    const totalRolls = batchRolls.length;

    return { current: currentPosition, total: totalRolls };
  }, [currentRoll, state.diceRollQueue.pendingRolls]);

  /**
   * The result flash (#84): when the current roll settles and nothing replaces
   * it, the tray shows the settled die for 1.5 s instead of vanishing at once.
   * A cancelled roll has no result and flashes nothing; a batch advancing to
   * its next roll shows that roll, not the flash.
   */
  const [completedRoll, setCompletedRoll] = useState<CompletedRollFlash | null>(null);
  const [completedRollNatural, setCompletedRollNatural] = useState(false);
  const prevCurrentRollIdRef = useRef<string | null>(null);
  const completedRollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const prevId = prevCurrentRollIdRef.current;
    prevCurrentRollIdRef.current = currentRoll?.id ?? null;
    // Queue cleanup may run after the flash has started. It must not erase a
    // still-pending server verdict merely because the completed row was pruned.
    if (!currentRoll && !prevId) return;
    if (completedRollTimerRef.current) {
      clearTimeout(completedRollTimerRef.current);
      completedRollTimerRef.current = null;
    }
    if (currentRoll) {
      setCompletedRoll(null);
      return;
    }
    const done = state.diceRollQueue.pendingRolls.find(
      (roll) => roll.id === prevId && roll.status === 'completed' && roll.result,
    );
    if (!done?.result) {
      setCompletedRoll(null);
      return;
    }
    const total = done.result.total;
    // #2134: the queue keeps modifier 0 for a check, so read the bonus from the dice.
    const natural = done.result.naturalRoll;
    const dice = done.result.keptResults;
    const counted = natural ?? sumFaces(dice);
    const modifier = counted !== undefined ? total - counted : done.rollConfig.modifier;
    const rollId =
      tableLook && (done.combatAttackRoll || done.combatCheckRoll) ? done.id : undefined;
    if (rollId && engineRollWasRefused(rollId)) {
      setCompletedRoll(null);
      return;
    }
    const engineOutcome = rollId ? engineRollOutcome(rollId) : undefined;
    setCompletedRollNatural(natural !== undefined);
    setCompletedRoll({
      die: natural ?? total - modifier,
      modifier,
      ...(natural === undefined && dice && dice.length > 1 ? { dice } : {}),
      total,
      ...(rollId ? { rollId } : {}),
      ...(engineOutcome ? { engineOutcome } : {}),
      ...(tableLook && typeof done.result.checkSuccess === 'boolean'
        ? { checkSuccess: done.result.checkSuccess }
        : {}),
    });
    // The server's combat verdict can arrive after the die settles. A bounded wait
    // keeps the result slot available without leaving it mounted forever on failure.
    const wait = rollId && !engineOutcome ? 15_000 : ROLL_RESULT_FLASH_MS;
    completedRollTimerRef.current = setTimeout(() => setCompletedRoll(null), wait);
  }, [currentRoll, state.diceRollQueue.pendingRolls, tableLook]);
  useEffect(() => {
    if (tableLook || !completedRoll?.rollId) return;
    if (completedRollTimerRef.current) clearTimeout(completedRollTimerRef.current);
    setCompletedRoll((current) =>
      current ? { die: current.die, modifier: current.modifier, total: current.total } : null,
    );
    completedRollTimerRef.current = setTimeout(() => setCompletedRoll(null), ROLL_RESULT_FLASH_MS);
  }, [tableLook, completedRoll?.rollId]);
  useEffect(
    () =>
      subscribeEngineRollRefusal((rollId) => {
        setCompletedRoll((current) => (current?.rollId === rollId ? null : current));
      }),
    [],
  );
  useEffect(
    () =>
      subscribeEngineRollOutcome((outcome) => {
        setCompletedRoll((current) => {
          if (!current || current.rollId !== outcome.rollId || current.engineOutcome)
            return current;
          return { ...current, engineOutcome: outcome };
        });
      }),
    [],
  );
  useEffect(() => {
    if (!completedRoll?.engineOutcome) return;
    if (completedRollTimerRef.current) clearTimeout(completedRollTimerRef.current);
    completedRollTimerRef.current = setTimeout(() => setCompletedRoll(null), ROLL_RESULT_FLASH_MS);
  }, [completedRoll?.engineOutcome]);
  useEffect(
    () => () => {
      if (completedRollTimerRef.current) clearTimeout(completedRollTimerRef.current);
    },
    [],
  );

  /**
   * Memoized roll request object for DiceRollRequest stable props
   */
  const rollRequest = useMemo(() => {
    if (!currentRoll) return null;
    return {
      type: currentRoll.requestType as RollRequest['type'],
      formula: currentRoll.rollConfig.abilityModifier
        ? `${currentRoll.rollConfig.count}d${currentRoll.rollConfig.dieType}+${currentRoll.rollConfig.abilityModifier}`
        : `${currentRoll.rollConfig.count}d${currentRoll.rollConfig.dieType}${currentRoll.rollConfig.modifier >= 0 ? '+' : ''}${currentRoll.rollConfig.modifier}`,
      purpose: currentRoll.description,
      ...(isEngineTaggedRoll(currentRoll) ? { engineOwned: true } : {}),
      advantage: currentRoll.rollConfig.advantage,
      disadvantage: currentRoll.rollConfig.disadvantage,
      ...(currentRoll.dc !== undefined ? { dc: currentRoll.dc } : {}),
      ...(currentRoll.ac !== undefined ? { ac: currentRoll.ac } : {}),
      ...(currentRoll.coverBonus !== undefined ? { coverBonus: currentRoll.coverBonus } : {}),
    };
  }, [currentRoll]);

  const sendDismissedInitiativeLine = useCallback(
    (rollId: string, total: number) => {
      dismissedInitiativeIdsRef.current.delete(rollId);
      const dismissed = dismissedEngineRollMessage(total);
      Promise.resolve()
        .then(() => onSendMessage(dismissed))
        .catch((error: unknown) =>
          logger.warn('[useMessageDiceRolls] dismissed engine roll line not saved', {
            rollId,
            error,
          }),
        );
    },
    [onSendMessage],
  );

  /**
   * Memoized cancel callback
   */
  const handleCancelRoll = useCallback(() => {
    if (!currentRoll) return;
    // A double click can reach here twice against the same stale `currentRoll` before the queue
    // re-renders; the second call must not write a second declined-roll line (#2291).
    if (cancelledRollIdRef.current === currentRoll.id) return;
    cancelledRollIdRef.current = currentRoll.id;
    // RG-019: dismissing a death-save prompt must NEVER roll the save — it can kill the
    // character. Close the panel without settling; the bridge's bounded timer is the backstop
    // that resolves the turn. Every other prompt type keeps its dismiss semantics.
    const isDeathSave = currentRoll.requestType === 'death_save';
    if (!isDeathSave) {
      // Dismissing a combat attack prompt withdraws the attack: the resolution waiting on it skips
      // that action instead of rolling it for the player (#2234). Only a timeout lets the engine
      // roll. A dismissed initiative prompt still seats the encounter, with the engine's die.
      // Settlers are keyed by roll id only (use-player-roll-host.ts), so an initiative prompt's
      // settler must not be consumed by the attack settler first. Decide by the queued roll's tag.
      let attackSettled = false;
      let initiativeSettled = false;
      let checkSettled = false;
      if (currentRoll.combatInitiativeRoll === true) {
        initiativeSettled = settleCombatInitiativeRoll(currentRoll.id, null);
      } else {
        attackSettled = settleCombatAttackRoll(currentRoll.id, null, { cancelled: true });
        initiativeSettled = settleCombatInitiativeRoll(currentRoll.id, null);
        // A dismissed check prompt withdraws the check, like a dismissed attack (#2420).
        checkSettled = settleCombatCheckRoll(currentRoll.id, null, { cancelled: true });
      }
      cancelDiceRoll(currentRoll.id);
      // A cancelled narrative check is an answer too, so it goes in the transcript (#2291): the
      // DM's withheld reply shows, a reload does not re-open the popup, and the next DM turn
      // sees the choice. Engine-owned attack prompts keep #2237's behavior (withdrawn, no line);
      // initiative now writes the engine line after the entry flow settles (#115).
      const engineOwned =
        attackSettled ||
        initiativeSettled ||
        checkSettled ||
        isEngineTaggedRoll(currentRoll) ||
        isEngineChannelRollType(currentRoll.requestType);
      if (initiativeSettled) {
        dismissedInitiativeIdsRef.current.add(currentRoll.id);
        if (dismissedInitiativeIdsRef.current.size > 32) {
          const first = dismissedInitiativeIdsRef.current.values().next().value;
          if (first) dismissedInitiativeIdsRef.current.delete(first);
        }
        const total = dismissedInitiativeTotal(currentRoll.id);
        if (total !== undefined) {
          sendDismissedInitiativeLine(currentRoll.id, total);
        }
      } else if (!engineOwned) {
        const declined = declinedRollMessage(currentRoll.description, currentRoll.rollRequestId);
        Promise.resolve()
          .then(() => onSendMessage(declined))
          .catch((error: unknown) =>
            logger.warn('[useMessageDiceRolls] declined-roll line not saved', {
              rollId: currentRoll.id,
              error,
            }),
          );
      }
    } else {
      // The prompt stays dismissible but the 45 s timer still runs; the composer slot keeps
      // its Roll button so the player can re-open the prompt and roll when ready.
      markDeathSavePromptDismissed();
      cancelDiceRoll(currentRoll.id);
    }
    if (pendingRollIdRef.current === currentRoll.id) {
      pendingRollIdRef.current = null;
      setPendingRollId(null);
    }
    setRollFailure(null);
  }, [currentRoll, cancelDiceRoll, onSendMessage, sendDismissedInitiativeLine]);

  const handleRetryRoll = useCallback(async () => {
    if (!failedSubmissionRef.current || retryingRef.current) return;
    retryingRef.current = true;
    setIsRetrying(true);
    try {
      await failedSubmissionRef.current();
      setRollFailure(null);
      failedSubmissionRef.current = null;
    } catch (error) {
      setRollFailure((failure) => failure && { ...failure, message: getRollErrorMessage(error) });
    } finally {
      retryingRef.current = false;
      setIsRetrying(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeDismissedInitiativeRoll((event) => {
      if (!dismissedInitiativeIdsRef.current.has(event.rollId)) return;
      sendDismissedInitiativeLine(event.rollId, event.total);
    });
    // Flush any dismissed ids whose total is already cached, so a publish that
    // landed while this effect was re-subscribing is not lost.
    for (const id of [...dismissedInitiativeIdsRef.current]) {
      const total = dismissedInitiativeTotal(id);
      if (total !== undefined) {
        sendDismissedInitiativeLine(id, total);
      }
    }
    return unsubscribe;
  }, [onSendMessage, sendDismissedInitiativeLine]);

  // Handle manual dice result input with batching support
  // #1472: resolves true only when this roll's die was recorded (the message saved, or the
  // engine took the die). The dice hook spends Inspiration on true alone, so a roll that
  // did not land never consumes the flag.
  const handleManualResult = useCallback(
    async (result: number, details?: RolledResultDetails): Promise<boolean> => {
      const roll = getCurrentDiceRoll();
      if (!roll) {
        logger.warn('[useMessageDiceRolls] No current dice roll in queue');
        return false;
      }

      if (handlingRollIdsRef.current.has(roll.id)) return false;
      handlingRollIdsRef.current.add(roll.id);
      pendingRollIdRef.current = roll.id;
      setPendingRollId(roll.id);
      setRollFailure(null);

      let retrySubmission: (() => Promise<void>) | null = null;
      try {
        let numericResult: number;
        if (typeof result === 'number') {
          numericResult = result;
        } else if (typeof result === 'object' && result && 'total' in result) {
          numericResult = (result as { total: number }).total;
        } else {
          logger.error('[useMessageDiceRolls] Invalid result type:', result);
          return false;
        }

        // The engine settlers take the bare d20. The popup's animated roll reports its natural
        // face alongside the total (#2210); a hand-entered number has no details and IS the face,
        // since the popup asks for a bare d20.
        const naturalFace = details?.naturalRoll ?? numericResult;

        if (
          roll.combatInitiativeRoll &&
          (!Number.isInteger(naturalFace) || naturalFace < 1 || naturalFace > 20)
        ) {
          logger.warn('[useMessageDiceRolls] initiative result must be a natural d20 (1-20)');
          return false;
        }

        // CRITICAL FIX: Calculate batch completion status BEFORE dispatch
        let willCompleteBatch = true;
        if (roll.batchId) {
          const remainingPendingInBatch = state.diceRollQueue.pendingRolls.filter(
            (r) => r.batchId === roll.batchId && r.status === 'pending' && r.id !== roll.id,
          ).length;
          willCompleteBatch = remainingPendingInBatch === 0;
          logger.info('[useMessageDiceRolls] Manual roll batch status check:', {
            batchId: roll.batchId,
            remainingPendingInBatch,
            willCompleteBatch,
          });
        }

        // The animated popup reports its natural face alongside the total (#2210). Carry it
        // into the settled roll and the DM context so narrative rolls keep their "nat X" and the
        // DM can flag a natural 20/1 (#2219). A hand-entered number has no details and IS the
        // face, so nothing is added and the typed-entry format is unchanged.
        const settledResult = (details?.naturalRoll !== undefined
          ? { total: numericResult, naturalRoll: details.naturalRoll }
          : {
              total: numericResult,
              ...(details?.keptResults ? { keptResults: details.keptResults } : {}),
            }) as unknown as DiceRoll;

        // The queue stores modifier 0 for a save. The dialog total already includes the
        // character's bonus, so the saved modifier is total minus the natural face.
        const queuedModifier = roll.rollConfig.modifier;
        const counted = details?.naturalRoll ?? sumFaces(details?.keptResults);
        const recordedModifier = counted !== undefined ? numericResult - counted : queuedModifier;
        const completedRoll = {
          ...roll,
          rollConfig: {
            ...roll.rollConfig,
            // Without a natural face the message text keeps the queued modifier: it prints
            // "(nat N+M)", which is wrong for a sum of damage dice.
            modifier: details?.naturalRoll !== undefined ? recordedModifier : queuedModifier,
            // #1414 round 2 (B4): the popup's details carry what the dice actually rolled
            // with — the request's values plus any armed Inspiration. The queued config
            // predates the arm and would record a paid advantage as a straight roll.
            advantage: details?.advantage ?? roll.rollConfig.advantage,
            disadvantage: details?.disadvantage ?? roll.rollConfig.disadvantage,
          },
          result: settledResult,
        };
        const formattedRoll = formatDiceRoll(completedRoll);
        const outcome = getDiceRollOutcome(completedRoll);
        // Combat outcomes arrive from the server; the narrative check uses the
        // dice engine verdict already sent with this turn.
        if (!isEngineTaggedRoll(roll) && outcome?.targetType === 'dc') {
          settledResult.checkSuccess = outcome.success;
        }
        const signedModifier = `${recordedModifier >= 0 ? '+' : ''}${recordedModifier}`;
        const formula =
          recordedModifier === queuedModifier && roll.rollConfig.abilityModifier
            ? `${roll.rollConfig.count}d${roll.rollConfig.dieType}+${roll.rollConfig.abilityModifier}`
            : `${roll.rollConfig.count}d${roll.rollConfig.dieType}${signedModifier}`;
        const diceRollContext: DiceRollContext = {
          intent: 'dice_roll',
          ...(roll.rollRequestId ? { rollRequestId: roll.rollRequestId } : {}),
          diceRoll: {
            formula,
            count: roll.rollConfig.count,
            dieType: roll.rollConfig.dieType,
            modifier: recordedModifier,
            // #1414 round 2 (B4): same as completedRoll above — the details say what the
            // dice actually rolled with, so the DM-facing record names the paid advantage.
            advantage: details?.advantage ?? roll.rollConfig.advantage,
            disadvantage: details?.disadvantage ?? roll.rollConfig.disadvantage,
            results: details?.results ?? [naturalFace],
            ...(details?.keptResults ? { keptResults: details.keptResults } : {}),
            total: numericResult,
            ...(details?.naturalRoll !== undefined ? { naturalRoll: details.naturalRoll } : {}),
            requestType: roll.requestType,
            description: roll.description,
            dc: roll.dc,
            ac: roll.ac,
            success: outcome?.success,
            timestamp: new Date().toISOString(),
          },
        };

        // The popup's die is the player's die for an attack already mid-resolution, and must
        // not reach the DM as a message.
        // A manually-rolled death save goes back to the death-save resolution waiting on it
        // (RG-019): it must not fall through to the attack settler by accident.
        if (roll.requestType === 'death_save') {
          if (settleCombatDeathSaveRoll(roll.id, naturalFace)) {
            completeDiceRoll(roll.id, settledResult);
            logger.info('[useMessageDiceRolls] manual death save die returned to the engine');
            return true;
          }
        }
        // The popup rolled two dice for advantage/disadvantage: carry the dropped face with
        // the kept one so the engine line can name both (#263 CB-028). `details.results` is
        // every face the animation showed; a hand-entered number has no details and no
        // dropped face, so nothing is added and the typed-entry format is unchanged.
        const faces = details?.results;
        const d20Rolls =
          details?.naturalRoll !== undefined && faces?.length === 2 && faces.includes(naturalFace)
            ? ([naturalFace, faces[0] === naturalFace ? faces[1] : faces[0]] as [number, number])
            : undefined;
        if (settleCombatAttackRoll(roll.id, naturalFace, d20Rolls ? { d20Rolls } : undefined)) {
          completeDiceRoll(roll.id, settledResult);
          logger.info('[useMessageDiceRolls] manual combat attack die returned to the engine');
          return true;
        }
        if (settleCombatInitiativeRoll(roll.id, naturalFace)) {
          completeDiceRoll(roll.id, settledResult);
          logger.info(
            '[useMessageDiceRolls] manual combat initiative die returned to the entry flow',
          );
          return true;
        }

        // A mid-combat check's die returns to the engine for the same reason an attack's does:
        // the check is already mid-resolution (#2420).
        if (settleCombatCheckRoll(roll.id, naturalFace)) {
          completeDiceRoll(roll.id, settledResult);
          logger.info('[useMessageDiceRolls] manual combat check die returned to the engine');
          return true;
        }

        // An attack/initiative die with no engine settler, during or just before an encounter,
        // is a raw DM declaration request and must not reach the DM as a message (#2190).
        if (shouldDropUnownedCombatRoll(roll.requestType)) {
          completeDiceRoll(roll.id, settledResult);
          logger.warn(
            '[useMessageDiceRolls] dropped an unowned manual combat die; not sent to the DM',
            {
              requestType: roll.requestType,
              description: roll.description,
              total: numericResult,
            },
          );
          return false;
        }

        const playerMessage: ChatMessage = {
          id: roll.id,
          text: formattedRoll,
          sender: 'player',
          timestamp: new Date().toISOString(),
          context: diceRollContext as ChatMessage['context'],
        };
        const submit =
          roll.batchId && !willCompleteBatch
            ? async () => {
                await boundedRollSave(onSendMessage(playerMessage));
                completeDiceRoll(roll.id, settledResult);
              }
            : onSendFullMessage
              ? () => onSendFullMessage(formattedRoll, diceRollContext)
              : () => onSendMessage(playerMessage);
        retrySubmission = submit;
        // The die is resolved. The DM turn may take longer or fail after its player row saves.
        if (!roll.batchId || willCompleteBatch) completeDiceRoll(roll.id, settledResult);
        if (!roll.batchId || willCompleteBatch) {
          pendingRollIdRef.current = null;
          setPendingRollId(null);
        }
        if (roll.batchId && willCompleteBatch) clearBatch();
        await submit();
        if (failedSubmissionRef.current === submit) failedSubmissionRef.current = null;
        return true;
      } catch (error) {
        failedSubmissionRef.current = retrySubmission;
        setRollFailure({
          message: getRollErrorMessage(error),
          rollId: roll.id,
          rollRequestId: roll.rollRequestId,
        });
        handleAsyncError(error, {
          userMessage: 'Failed to process dice result',
          context: { location: 'useMessageDiceRolls.handleManualResult' },
        });
        return false;
      } finally {
        handlingRollIdsRef.current.delete(roll.id);
        if (pendingRollIdRef.current === roll.id) {
          // An earlier handler may still be running; the pending id falls back to it.
          const stillHandling = Array.from(handlingRollIdsRef.current).pop() ?? null;
          pendingRollIdRef.current = stillHandling;
          setPendingRollId(stillHandling);
        }
      }
    },
    [
      onSendMessage,
      onSendFullMessage,
      getCurrentDiceRoll,
      completeDiceRoll,
      clearBatch,
      formatDiceRoll,
      shouldDropUnownedCombatRoll,
      state.diceRollQueue.pendingRolls,
    ],
  );

  // A different prompt (an initiative roll, say) replaces the failed roll, so the failure goes with
  // it. Engine-owned prompts can be dismissed without touching this hook, so the clear lives here
  // rather than in the cancel handler, and an old Retry cannot come back after them (#1288).
  useEffect(() => {
    if (!rollFailure || !currentRoll || currentRoll.id === rollFailure.rollId) return;
    failedSubmissionRef.current = null;
    setRollFailure(null);
  }, [currentRoll, rollFailure]);

  // Gated at render too: the effect above clears the failure only after the first render in which
  // a different prompt is current, and that render must not hand the old error to its dialog.
  const rollError =
    rollFailure && (!currentRoll || currentRoll.id === rollFailure.rollId)
      ? rollFailure.message
      : null;

  return {
    currentRoll,
    batchProgress,
    rollRequest,
    handleManualResult,
    handleCancelRoll,
    handleRetryRoll,
    isRetrying,
    lastRollRef,
    pendingRollId,
    rollError,
    completedRoll,
    completedRollNatural,
  };
}
