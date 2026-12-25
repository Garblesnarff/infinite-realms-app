import { useCallback, useEffect, useMemo, useState } from 'react';

import { STORY_ENDED_EVENT } from './use-held-entry-recovery';
import { useMessageHandlerLogic } from './use-message-handler-logic';

import type { StoryEndedDetail } from './use-held-entry-recovery';
import type { MessageSendContext } from '../../chat/MessageList';
import type { SpellCastHandlerRef } from '../spell-cast-handler';
import type { CombatTurnUiState } from '@/hooks/ai/combat-turn-preflight';
import type { ChatMessage } from '@/types/game';
import type React from 'react';

import { useToast } from '@/hooks/use-toast';

interface MessageHandlerProps {
  sessionId: string; // Should be non-null if we reach here
  campaignId: string | null;
  characterId: string | null;
  turnCount: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  updateGameSessionState: (newState: Partial<any>) => Promise<void>;
  onAIResponse?: (message: ChatMessage) => Promise<void>; // Callback for processing AI responses (e.g., combat detection)
  spellCastHandlerRef?: SpellCastHandlerRef;
  /**
   * #2517: reports the terminal death state upward so the game screen can
   * swap to the fallen end state as a page state (not an overlay inside the
   * chat column).
   */
  onTerminalDeathStateChange?: (
    state: {
      state: 'party_defeated';
      encounterId: string | null;
      receivedAt: number;
      finalLines?: string[];
    } | null,
  ) => void;
  /**
   * #1020: reports the campaign-completion state upward so the game screen
   * can swap to the completion end state, the same page-state pattern as the
   * fallen end state above.
   */
  onCampaignCompletedStateChange?: (
    state: {
      summary: string;
      sessionId: string;
      receivedAt: number;
    } | null,
  ) => void;
  children: (props: {
    handleSendMessage: (message: string, context?: MessageSendContext) => Promise<void>;
    isProcessing: boolean;
    isReconnecting: boolean;
    isStillThinking: boolean;
    attackWaitLabel: string | null;
    sendError: string | null;
    /** #1315: the last turn timed out after a pending combat entry arrived. */
    timedOutWithPendingEntry: boolean;
    retryInFlight: boolean;
    /** #2048: the saved-reply reads for a failed turn are running; the UI hides Retry. */
    savedReplyReading: boolean;
    onRetry: (input: string) => Promise<boolean | void>;
    combatTurnUiState: CombatTurnUiState;
    onResumeTurn: () => Promise<void>;
    /** #2456: handled terminal death state; when set, the UI renders the death screen. */
    terminalDeathState: {
      state: 'party_defeated';
      encounterId: string | null;
      receivedAt: number;
      finalLines?: string[];
    } | null;
  }) => React.ReactNode;
}

export const MessageHandler: React.FC<MessageHandlerProps> = (props) => {
  const { toast } = useToast();
  const {
    handleSendMessage: sendToTheDm,
    isProcessing,
    isReconnecting,
    isStillThinking,
    attackWaitLabel,
    sendError,
    timedOutWithPendingEntry,
    retrySendMessage,
    retryInFlight,
    savedReplyReading,
    combatTurnUiState,
    resumeCombatTurn,
    terminalDeathState: fallInOwnTurn,
    campaignCompletedState: endingOfOwnTurn,
  } = useMessageHandlerLogic(props);

  // #2320: a page that was loaded during the last turn did not send it, and hears of its end here.
  const [endAfterReload, setEndAfterReload] = useState<
    (StoryEndedDetail & { receivedAt: number }) | null
  >(null);
  useEffect(() => {
    const hear = (event: Event): void =>
      setEndAfterReload({
        ...(event as CustomEvent<StoryEndedDetail>).detail,
        receivedAt: Date.now(),
      });
    window.addEventListener(STORY_ENDED_EVENT, hear);
    return () => window.removeEventListener(STORY_ENDED_EVENT, hear);
  }, []);
  const { campaignCompletedState, terminalDeathState } = useMemo(() => {
    const end = endAfterReload?.sessionId === props.sessionId ? endAfterReload : null;
    const fell = end?.summary === null;
    return {
      campaignCompletedState:
        end && end.summary !== null ? { ...end, summary: end.summary } : endingOfOwnTurn,
      terminalDeathState:
        fallInOwnTurn ??
        (fell
          ? {
              state: 'party_defeated' as const,
              encounterId: null,
              receivedAt: end.receivedAt,
            }
          : null),
    };
  }, [endAfterReload, props.sessionId, endingOfOwnTurn, fallInOwnTurn]);

  // #2320: the last page stays on the screen with the sheet beside it, so a cast or an option can
  // still be pressed. The session is closed on the server: nothing more is sent.
  const storyEnded = campaignCompletedState?.sessionId === props.sessionId && !isProcessing;
  const handleSendMessage = useCallback<typeof sendToTheDm>(
    async (message, context) => {
      if (!storyEnded) return sendToTheDm(message, context);
      toast({
        title: 'The adventure is complete',
        description: 'Nothing more can be added to it.',
      });
    },
    [sendToTheDm, storyEnded, toast],
  );

  useEffect(() => {
    if (!props.spellCastHandlerRef) return;

    props.spellCastHandlerRef.current = handleSendMessage;
    return () => {
      if (props.spellCastHandlerRef?.current === handleSendMessage) {
        props.spellCastHandlerRef.current = null;
      }
    };
  }, [handleSendMessage, props.spellCastHandlerRef]);

  const onTerminalDeathStateChange = props.onTerminalDeathStateChange;
  useEffect(() => {
    // #2517: report the terminal state only once no send is in flight. The
    // death state can be set while the killing turn is still finishing —
    // the DM reply and engine-row persistence run after the combat check
    // inside the turn — and swapping the tree mid-send would unmount this
    // handler before those saves settle. Holding the report lets the turn
    // land in history first; the end state then replaces a completed turn
    // and "Read the story so far" holds the killing blow.
    if (terminalDeathState && isProcessing) return;
    onTerminalDeathStateChange?.(terminalDeathState);
  }, [onTerminalDeathStateChange, terminalDeathState, isProcessing]);

  const onCampaignCompletedStateChange = props.onCampaignCompletedStateChange;
  useEffect(() => {
    // #1020: same hold as the death state above — the completion can be set
    // while the ending turn is still finishing (the DM reply and the engine
    // ending row persist after the reply arrives), and swapping the tree
    // mid-send would unmount this handler before those saves settle. The end
    // state then replaces a completed turn, and "Read the story so far"
    // holds the ending.
    if (campaignCompletedState && isProcessing) return;
    onCampaignCompletedStateChange?.(campaignCompletedState);
  }, [onCampaignCompletedStateChange, campaignCompletedState, isProcessing]);

  return props.children({
    handleSendMessage,
    isProcessing,
    isReconnecting,
    isStillThinking,
    attackWaitLabel,
    sendError,
    timedOutWithPendingEntry,
    onRetry: retrySendMessage,
    retryInFlight,
    savedReplyReading,
    combatTurnUiState,
    onResumeTurn: resumeCombatTurn,
    terminalDeathState,
  });
};
