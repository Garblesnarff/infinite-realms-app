import React, { useState, useRef } from 'react';
import { useParams } from 'react-router-dom';

import { AiVoiceNotice } from './message-list/AiVoiceNotice';
import { MessageListContainer } from './message-list/MessageListContainer';
import { useEngineLinesPreview } from './message-list/use-engine-lines-preview';
import { useImageGeneration } from './message-list/useImageGeneration';
import { useScrollBehavior } from './message-list/useScrollBehavior';

import type { CampaignContext as ImageCampaignContext } from './message-list/buildSceneImageRequest';
import type { UntoldTurn } from '@/services/combat/untold-turn';
import type { ChatMessage } from '@/types/game';

import { useCampaignAssetsContext } from '@/contexts/CampaignAssetsContext';
import { useCampaign } from '@/contexts/CampaignContext';
import { useCharacter } from '@/contexts/CharacterContext';
import { useCombat } from '@/contexts/CombatContext';
import { useMessageContext } from '@/contexts/MessageContext';
import logger from '@/lib/logger';
import { handleAsyncError } from '@/utils/error-handler';

/**
 * Context for dice roll messages to preserve intent through the message flow
 */
export interface DiceRollContext {
  rollRequestId?: string;
  intent: 'dice_roll';
  diceRoll?: {
    formula: string;
    count: number;
    dieType: number;
    modifier: number;
    advantage?: boolean;
    disadvantage?: boolean;
    results?: number[];
    keptResults?: number[];
    total: number;
    naturalRoll?: number;
    critical?: boolean;
    requestType?: string;
    description?: string;
    dc?: number;
    ac?: number;
    success?: boolean;
    timestamp?: string;
  };
}

export interface SpellCastContext {
  intent: 'spell_cast';
  spellId: string;
  spellLevel: number | null;
}

/**
 * Re-run the turn for the player's last message, which has no DM reply because the page was
 * reloaded while the combat-entry popup held it (#2341). The message is already saved.
 */
export interface ResumeUnansweredTurnContext {
  intent: 'resume_unanswered';
  /** Replacement text supplied by the retry composer; the saved row remains untouched. */
  retryInput?: string;
}

/**
 * The dying player's turn (#2518). It is sent by the dying panel's driver, not typed: the turn is
 * a death saving throw the player rolls, resolved by the engine, then narrated by the DM.
 */
export interface DeathSaveTurnContext {
  intent: 'death_save_turn';
  /** The save this turn tells; the panel started it already (#2178). */
  actionId?: string;
}

/**
 * The DM's turn after a fight that ended from the action bar (#2133). The text is the engine's own
 * end line, which the transcript already shows, so the player's side gets no row.
 */
export interface CombatEndTurnContext {
  intent: 'combat_end_turn';
}

/**
 * The DM's telling of a turn the engine resolved and the DM did not tell (#2160). The player's
 * message and the engine's result are on screen already, so nothing is sent again but the request.
 */
export interface RetellCombatTurnContext {
  intent: 'retell_combat_turn';
  turn: UntoldTurn;
}

export type MessageSendContext =
  | DiceRollContext
  | SpellCastContext
  | ResumeUnansweredTurnContext
  | DeathSaveTurnContext
  | CombatEndTurnContext
  | RetellCombatTurnContext;

interface MessageListProps {
  retryInFlight?: boolean;
  /** #1315: the last turn timed out after a pending combat entry arrived. */
  timedOutWithPendingEntry?: boolean;
  onSendFullMessage?: (message: string, context?: MessageSendContext) => Promise<void>;
  /** #88: re-run a failed turn (the composer banner's retry action). */
  onRetryTurn?: (input: string) => void | Promise<boolean | void>;
  /** #88: the DM is composing; the container shows the writing row. */
  isDmWriting?: boolean;
  sessionId?: string;
  containerRef?: React.RefObject<HTMLDivElement>;
  suppressEmptyState?: boolean;
  /** How many times the player acted on the combat bar, which adds no line of theirs (#2132). */
  barActions?: number;
  /** #2320: the story has ended, so the choices of the last page cannot be taken. */
  storyEnded?: boolean;
  /** #2337: a fight or the opening runs, so the AI-voice note waits. */
  holdVoiceNotice?: boolean;
}

/**
 * MessageList Component
 * Displays a list of chat messages with styling based on sender type
 * Refactored to use sub-components and custom hooks for better maintainability
 *
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the entire message list
 * when parent components update. Sub-components (MessageListContainer) are already
 * memoized or optimized via custom hooks.
 */
export const MessageList: React.FC<MessageListProps> = React.memo(
  ({
    onSendFullMessage,
    onRetryTurn,
    isDmWriting = false,
    sessionId,
    containerRef,
    suppressEmptyState,
    retryInFlight,
    timedOutWithPendingEntry = false,
    barActions = 0,
    storyEnded = false,
    holdVoiceNotice = false,
  }) => {
    const {
      messages: savedMessages = [],
      isLoading,
      messagesReady,
      sendMessage,
      hasMore,
      loadMore,
      isFetchingMore,
      failedSends = [],
      clearFailedSend,
    } = useMessageContext();
    const messages = useEngineLinesPreview(sessionId, savedMessages);
    const { state: characterState } = useCharacter();
    const { state: campaignState } = useCampaign();
    const { state: combatState } = useCombat();
    const { getAssetImageUrl } = useCampaignAssetsContext();
    const { id: routeCampaignId } = useParams<{ id: string }>();

    const [expandedMessages, setExpandedMessages] = useState<Set<string>>(new Set());
    const internalRef = useRef<HTMLDivElement | null>(null);
    const messagesRef = (containerRef as React.RefObject<HTMLDivElement>) || internalRef;

    // Custom hooks for feature isolation
    const { generatingFor, imageByMessage, genErrorByMessage, handleGenerateScene } =
      useImageGeneration({
        sessionId,
        routeCampaignId,
        character: characterState.character,
        campaign: campaignState.campaign as unknown as ImageCampaignContext | null,
        messages,
        getAssetImageUrl,
      });

    useScrollBehavior(
      messagesRef,
      messages,
      hasMore,
      loadMore,
      isFetchingMore,
      combatState.isInCombat,
      barActions,
    );

    // #88: retry a failed send. The row clears first so a failed retry
    // replaces it instead of stacking a second one. The turn retry is the
    // same action as the composer banner's Retry, so a retried turn clears
    // the banner and runs the whole turn — a plain re-persist would leave
    // the turn dead with no DM reply.
    const handleRetryFailed = React.useCallback(
      async (message: ChatMessage) => {
        clearFailedSend?.(message);
        if (onRetryTurn) {
          const textNotSent = await onRetryTurn(message.text);
          if (textNotSent) await onSendFullMessage?.(message.text);
        } else if (onSendFullMessage) {
          await onSendFullMessage(message.text);
        } else {
          const { context, ...rest } = message;
          await sendMessage({
            ...rest,
            ...(context ? { context: { ...context, sendFailed: false } } : {}),
          });
        }
      },
      [clearFailedSend, onRetryTurn, onSendFullMessage, sendMessage],
    );

    // Options and combat text fallbacks use the same send path as typed text.
    const handleOptionSelect = React.useCallback(
      async (optionText: string) => {
        logger.info('[MessageList] Handling option selection:', optionText);
        try {
          if (onSendFullMessage) {
            await onSendFullMessage(optionText);
          } else {
            const playerMessage: ChatMessage = {
              text: optionText,
              sender: 'player',
              timestamp: new Date().toISOString(),
            };
            await sendMessage(playerMessage);
          }
        } catch (error) {
          handleAsyncError(error, {
            userMessage: 'Failed to send option selection',
            context: { location: 'MessageList.handleOptionSelect' },
          });
          // #1407: rethrow so the option row can re-enable after a failed send.
          throw error;
        }
      },
      [onSendFullMessage, sendMessage],
    );

    return (
      // No minimum height: the stream is what shrinks when the roll tray opens below it, so the
      // tray and the chat box stay on screen and the newest line stays visible (#2252).
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Outside the scrolling log. The log pins to the newest line, which hid this note. */}
        <AiVoiceNotice hold={holdVoiceNotice || isLoading || !messagesReady} />
        <div
          className="ir-ts-page ir-parchment ir-parchment-edge chat-scroll parchment-panel flex-1 min-h-0 min-w-0 max-w-full space-y-6 overflow-x-hidden overflow-y-auto bg-gradient-to-b from-background/50 to-background/30 px-4 py-4 md:px-6 md:py-6"
          role="log"
          aria-live="polite"
          ref={messagesRef}
          style={{
            scrollbarWidth: 'none',
            msOverflowStyle: 'none',
          }}
        >
          <MessageListContainer
            messages={messages}
            storyEnded={storyEnded}
            messagesRef={messagesRef}
            expandedMessages={expandedMessages}
            setExpandedMessages={setExpandedMessages}
            imageByMessage={imageByMessage}
            generatingFor={generatingFor}
            genErrorByMessage={genErrorByMessage}
            onGenerateScene={handleGenerateScene}
            onOptionSelect={handleOptionSelect}
            onSendMessage={sendMessage}
            onSendFullMessage={onSendFullMessage}
            failedMessages={failedSends}
            onRetryFailed={handleRetryFailed}
            isDmWriting={isDmWriting}
            retryInFlight={retryInFlight}
            timedOutWithPendingEntry={timedOutWithPendingEntry}
            sessionId={sessionId}
            messagesReady={messagesReady && !isLoading}
            isFetchingMore={isFetchingMore}
            hasMore={hasMore}
            suppressEmptyState={suppressEmptyState}
          />
        </div>
      </div>
    );
  },
);
