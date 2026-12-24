import React from 'react';

import { DyingPanel } from './DyingPanel';
import { ownDeathSaveTally } from '../../../../../../shared/death-save-lines';

import type { EngineDeathSave } from '../../../../../../shared/combat-outcome-transcript';
import type { MessageSendContext } from '../../chat/MessageList';
import type { CombatEncounter } from '@/types/combat';

import { useOptionalCombat } from '@/contexts/CombatContext';
import logger from '@/lib/logger';
import {
  endedReasonFromResult,
  endingHasOwnScreen,
} from '@/services/combat/combat-action-boundary';
import {
  deathSaveTurnForKey,
  latestDeathSaveTurn,
  startDeathSaveTurn,
  untoldDeathSaveTurns,
  type DeathSaveTurn,
} from '@/services/combat/death-save-turn';
import { participantVital } from '@/services/combat/participant-vital';
import {
  hasPendingDeathSaveRoll,
  pendingDeathSaveDeadline,
  representPendingDeathSaveRoll,
  wasDeathSavePromptDismissed,
} from '@/services/combat/player-roll-bridge';

/** The player row the dying turn leaves in the story: the roll the player is about to make. */
export const DEATH_SAVE_TURN_TEXT = 'Death saving throw.';

export interface DyingComposerSlotProps {
  /** The message handler's send. The dying turn goes through it like every other turn. */
  onSendMessage: (message: string, context?: MessageSendContext) => Promise<void>;
  /** A turn is being answered: the engine and the DM are still working on the last one. */
  isProcessing: boolean;
  /** The roll prompt is open in the tray (it carries the Roll button and the countdown). */
  promptOpen: boolean;
  /** The composer, shown whenever the character is on their feet. */
  children: React.ReactNode;
}

/**
 * The composer, or — while the player's character is on the floor — the dying panel in its place
 * (#2518, spec §8 of #2520). It also starts the dying turn: when the order reaches a player at 0
 * HP with saves owed, it opens the roll prompt at once, whatever an earlier DM turn still waits
 * on (#2178), and sends the chat turn that tells the save when the chat is free. Nothing the player
 * types can reach the engine while they are down: there is no composer to type in.
 *
 * Each (encounter, round, turn holder, tally) rolls once. A turn that did not complete (a failed
 * send, a refused save) leaves the panel's Roll button to try again; it never loops.
 */
export const DyingComposerSlot: React.FC<DyingComposerSlotProps> = ({
  onSendMessage,
  isProcessing,
  promptOpen,
  children,
}) => {
  const combat = useOptionalCombat();
  const encounter =
    combat?.state.isInCombat && combat.state.activeEncounter?.phase === 'active'
      ? combat.state.activeEncounter
      : null;
  const player = encounter?.participants.find(
    (participant) => participant.participantType === 'player',
  );
  const vital = player ? participantVital(player) : 'standing';
  const isOwnTurn = Boolean(player && encounter?.currentTurnParticipantId === player.id);
  // #906: the tally the engine printed on this player's last death-save card. The snapshot
  // catches up on the next refresh; until then the pips agree with the card on screen.
  const printedTally = player ? combat?.state.deathSaveTallies?.[player.id] : undefined;
  const successes = printedTally?.successes ?? player?.deathSaves.successes ?? 0;
  const failures = printedTally?.failures ?? player?.deathSaves.failures ?? 0;

  // The key reads the snapshot, not the printed tally. Recording a tally must not look like a new
  // turn: the start below fires once per key, so a changed key before the refresh moves the
  // turn would send a second death save (#906).
  const turnKey =
    encounter && player && vital === 'dying' && isOwnTurn
      ? [
          encounter.id,
          encounter.currentRound,
          encounter.currentTurnParticipantId,
          player.deathSaves.successes,
          player.deathSaves.failures,
        ].join(':')
      : null;
  const turnRef = React.useRef<{ key: string; turn: DeathSaveTurn } | null>(null);
  // #2178: the saves whose telling is not sent yet. The save itself waits for no DM turn.
  const [owedTellings, setOwedTellings] = React.useState<DeathSaveTurn[]>([]);
  const oweTellings = (added: DeathSaveTurn[]): void =>
    setOwedTellings((owed) => [...owed, ...added.filter((turn) => !owed.includes(turn))]);
  // #261 CB-025: the panel's Roll button is a retry path only. While the auto-send for the
  // current turn is in flight the button must not render at all — a click in that window
  // dispatched a duplicate turn the server's compare-and-set then refused. A send that
  // actually failed records its turn key here so the button comes back as the retry.
  const [failedKey, setFailedKey] = React.useState<string | null>(null);
  // Dismissing the death-save prompt is "not now", not "never" (RG-019): the bridge's 45 s
  // timer keeps running as the stall guard, and the Roll button stays visible so the player
  // can re-open the prompt and roll when ready. Keyed like failedKey so a new tally or a
  // settled turn clears it.
  const [dismissedKey, setDismissedKey] = React.useState<string | null>(null);

  const beginTurn = (
    key: string,
    dying: NonNullable<typeof player>,
    board: CombatEncounter,
  ): void => {
    // A panel that mounts again takes up the save that waits on its prompt, or the one already made
    // for this turn; it never asks twice.
    const made = hasPendingDeathSaveRoll()
      ? latestDeathSaveTurn(board.id)
      : deathSaveTurnForKey(key);
    const turn =
      made && !made.saveFailed
        ? made
        : startDeathSaveTurn({
            encounter: board,
            actorId: dying.id,
            actorLabel: dying.name,
            turnKey: key,
          });
    turnRef.current = { key, turn };
    setFailedKey(null);
    if (!turn.tellingSent) oweTellings([turn]);
    turn.save.then(
      ({ execution }) => {
        const result = execution.result as { deathSaves?: EngineDeathSave[] } | null | undefined;
        const tally = ownDeathSaveTally(result?.deathSaves ?? [], dying.id);
        if (tally) combat?.recordDeathSaveTally?.(dying.id, tally);
        // The end screen of a lost fight comes from the turn that tells it. Reading the board now
        // would clear the fight and show the composer under a dead hero until then.
        if (!endingHasOwnScreen(endedReasonFromResult(result))) void refreshBoard();
      },
      (error) => {
        // The save did not count (refused, or the request failed). Give the Roll button back.
        logger.warn('DEATH_SAVE_NOT_COUNTED', { error });
        setOwedTellings((owed) => owed.filter((owedTurn) => owedTurn !== turn));
        setDismissedKey(null);
        setFailedKey(key);
        void refreshBoard();
      },
    );
  };

  /** A failed read is not a failed save: the next board event or DM turn reads it again. */
  const refreshBoard = async (): Promise<void> => {
    try {
      await combat?.refreshCombatState?.();
    } catch (error) {
      logger.warn('DEATH_SAVE_BOARD_REFRESH_FAILED', { error });
    }
  };

  // A panel that went away before the chat was free left its tellings to this one.
  const encounterId = encounter?.id;
  React.useEffect(() => {
    if (encounterId) oweTellings(untoldDeathSaveTurns(encounterId));
  }, [encounterId]);

  React.useEffect(() => {
    if (!turnKey || !player || !encounter || turnRef.current?.key === turnKey) return;
    const refused = hasPendingDeathSaveRoll() ? undefined : deathSaveTurnForKey(turnKey);
    if (refused?.saveFailed) {
      // Already rolled and refused before this panel mounted: the player has the Roll button.
      turnRef.current = { key: turnKey, turn: refused };
      setFailedKey(turnKey);
      return;
    }
    // Another roll the player still owes has the tray; the save opens when it is answered.
    if (promptOpen && !hasPendingDeathSaveRoll()) return;
    beginTurn(turnKey, player, encounter);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one start for each turn key
  }, [turnKey, promptOpen]);

  const sendTelling = React.useCallback(
    (turn: DeathSaveTurn): void => {
      if (turn.tellingSent) return;
      turn.tellingSent = true;
      void onSendMessage(DEATH_SAVE_TURN_TEXT, {
        intent: 'death_save_turn',
        actionId: turn.actionId,
      }).catch(() => {
        // The send queue reports its own failure; the panel's Roll button stays for a retry.
        if (turnRef.current?.turn === turn) setFailedKey(turnRef.current.key);
      });
    },
    [onSendMessage],
  );

  React.useEffect(() => {
    if (isProcessing || owedTellings.length === 0) return;
    setOwedTellings([]);
    owedTellings.forEach(sendTelling);
  }, [isProcessing, owedTellings, sendTelling]);

  /** The panel button's retry: a save that did not count is made again, a lost telling is resent. */
  const retryDyingTurn = (): void => {
    const current = turnRef.current;
    if (!turnKey || failedKey !== turnKey || !current || !player || !encounter) return;
    if (current.turn.saveFailed) {
      beginTurn(turnKey, player, encounter);
      return;
    }
    setFailedKey(null);
    current.turn.tellingSent = false;
    sendTelling(current.turn);
  };

  // After a dismiss the bridge still holds the waiting death-save prompt with its timer
  // running. Record this turn key so the Roll button stays visible until the tally changes,
  // the turn settles, or a new prompt is requested.
  React.useEffect(() => {
    if (turnKey && wasDeathSavePromptDismissed()) {
      setDismissedKey(turnKey);
    } else if (!turnKey) {
      setDismissedKey(null);
    }
  }, [turnKey, promptOpen, isProcessing]);

  /** The panel button after a dismiss: re-open the waiting prompt; the timer keeps running. */
  const rollAfterDismiss = React.useCallback(() => {
    if (!turnKey || dismissedKey !== turnKey) return;
    representPendingDeathSaveRoll();
  }, [turnKey, dismissedKey]);

  const [autoRollSecondsLeft, setAutoRollSecondsLeft] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!isOwnTurn || vital !== 'dying') {
      setAutoRollSecondsLeft(null);
      return undefined;
    }
    const read = (): number | null => {
      const deadline = pendingDeathSaveDeadline();
      return deadline === null ? null : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    };
    setAutoRollSecondsLeft(read());
    const interval = setInterval(() => setAutoRollSecondsLeft(read()), 1000);
    return () => clearInterval(interval);
  }, [turnKey, promptOpen, isProcessing, isOwnTurn, vital]);

  if (!player || (vital !== 'dying' && vital !== 'stable')) return <>{children}</>;

  // The Roll button is the retry for a failed send, not a second way to roll: it renders
  // only when this turn's auto-send actually failed — or when the player dismissed the
  // death-save prompt and can roll when ready (RG-019: dismiss alone never rolls).
  const retryFailedSend = turnKey !== null && failedKey === turnKey;
  const rollAfterDismissedPrompt = turnKey !== null && dismissedKey === turnKey;
  const onRoll = rollAfterDismissedPrompt
    ? rollAfterDismiss
    : retryFailedSend
      ? retryDyingTurn
      : undefined;

  const actor = encounter?.participants.find(
    (participant) => participant.id === encounter.currentTurnParticipantId,
  );
  const waitingOn =
    actor && player && actor.id !== player.id ? (actor.displayName ?? actor.name) : null;

  return (
    <DyingPanel
      name={player.displayName ?? player.name}
      state={vital === 'stable' ? 'stable' : 'dying'}
      successes={successes}
      failures={failures}
      isOwnTurn={isOwnTurn}
      promptOpen={promptOpen}
      onRoll={onRoll}
      lastSaveNotCounted={retryFailedSend && Boolean(turnRef.current?.turn.saveFailed)}
      waitingOn={waitingOn}
      autoRollSecondsLeft={autoRollSecondsLeft}
    />
  );
};
