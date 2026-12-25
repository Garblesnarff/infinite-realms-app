import React from 'react';

import { CompanionMessage } from './CompanionMessage';
import { DMMessage } from './DMMessage';
import { DynamicOptionsSection } from './DynamicOptionsSection';
import { engineLineFromDiceRoll, isEngineRow, parseEngineLine } from './engine-line-model';
import { EngineLine } from './EngineLine';
import { NarrationSegmentsProvider } from './narration-read-along';
import { PlayerMessage } from './PlayerMessage';
import { SystemMessage } from './SystemMessage';
import { hasHealingChoices } from '../../../../../../shared/healing-choices';

import type { ChatMessage } from '@/types/game';

import {
  CombatMessage,
  CombatSummaryMessage,
  type CombatMessageData,
} from '@/components/combat/CombatMessage';
import { InitiativeMessage } from '@/components/combat/messages/InitiativeMessage';
import { withoutSpellCastTag } from '@/services/combat/declared-player-spell';
import { parseMessageOptions } from '@/utils/parseMessageOptions';

interface MessageRendererProps {
  message: ChatMessage;
  messageId: string;
  groupIndex: number;
  msgIndex: number;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  isPlayer: boolean;
  isDM: boolean;
  isCompanion: boolean;
  expandedMessages: Set<string>;
  setExpandedMessages: React.Dispatch<React.SetStateAction<Set<string>>>;
  imageByMessage: Record<string, { url: string; prompt: string }>;
  generatingFor: Set<string>;
  genErrorByMessage: Record<string, string>;
  onGenerateScene: (message: ChatMessage & { id?: string; timestamp?: string }) => Promise<void>;
  onOptionSelect: (optionText: string) => Promise<void>;
  onSendMessage?: (message: ChatMessage) => Promise<void>;
  /** #88: retry a failed player send (the bubble's Try again button). */
  onRetryFailed?: (message: ChatMessage) => void | Promise<void>;
  characterName?: string;
  /** The divider key of the last engine block printed before this message (#2417). */
  previousEngineKey?: string;
  /**
   * #90: an encounter is active. The ActionBar is the one place to act, so the DM's option
   * buttons do not render; they come back once combat ends.
   */
  encounterActive?: boolean;
  /**
   * Only the newest message carries the live combat menu. An earlier group shows the options the
   * DM saved with it, whatever the game mode is now (#2641).
   */
  isLatestMessage?: boolean;
  /**
   * The latest DM message actually rendered (#1026): the scene band's fallback
   * shows the current place above this reply, even while a player reply below
   * it awaits a DM response. The container computes it; this component only
   * forwards it to DMMessage.
   */
  isLatestDmMessage?: boolean;
  /** Payments the server refused in this DM reply's turn; forwarded to DMMessage (#2136). */
  refusedPayments?: ChatMessage[];
  /**
   * A later message in the transcript ended a fight after this one (#864): its saved options
   * belong to the pre-fight world and no longer render.
   */
  optionsSuperseded?: boolean;
  /** A roll tray is open, so option clicks must not start another action (#760). */
  rollTrayOpen?: boolean;
}

/**
 * MessageRenderer Component
 * Renders individual messages with proper delegation to DMMessage or PlayerMessage
 * Handles special message types (dice rolls, combat)
 */
export const MessageRenderer: React.FC<MessageRendererProps> = React.memo(
  ({
    message,
    messageId,
    isFirstInGroup,
    isLastInGroup,
    isPlayer,
    isDM,
    isCompanion,
    expandedMessages,
    setExpandedMessages,
    imageByMessage,
    generatingFor,
    genErrorByMessage,
    onGenerateScene,
    onOptionSelect,
    onSendMessage,
    onRetryFailed,
    characterName,
    previousEngineKey,
    encounterActive = false,
    isLatestMessage = true,
    isLatestDmMessage = false,
    refusedPayments,
    optionsSuperseded = false,
    rollTrayOpen = false,
  }) => {
    // Parse for this message
    // #2291: the engine asks whom a healing spell is for, with choices to tap.
    const isHealingQuestion = message.sender === 'system' && hasHealingChoices(message.text);
    const inlineMessage = isDM || isHealingQuestion ? parseMessageOptions(message.text) : null;
    const savedChoices = message.context?.actionOptions;
    const restoredOptions =
      isDM && Array.isArray(savedChoices)
        ? parseMessageOptions(
            savedChoices
              .filter((choice): choice is string => typeof choice === 'string')
              .join('\n'),
          )
        : null;
    const parsedMessage =
      inlineMessage && !inlineMessage.hasOptions && restoredOptions?.hasOptions
        ? { ...inlineMessage, options: restoredOptions.options, hasOptions: true }
        : inlineMessage;
    const displayContent = parsedMessage ? parsedMessage.content || message.text : message.text;

    // Truncation logic
    const baseText = parsedMessage
      ? parsedMessage.content || message.text
      : message.sender === 'player'
        ? withoutSpellCastTag(message.text)
        : message.text;
    const isLongMessage = baseText.length > 200;
    const isExpanded = expandedMessages.has(messageId);
    const displayText =
      isLongMessage && !isExpanded ? `${baseText.substring(0, 200)}... ` : baseText;

    const toggleExpanded = () => {
      setExpandedMessages((prev) => {
        const newSet = new Set(prev);
        if (newSet.has(messageId)) {
          newSet.delete(messageId);
        } else {
          newSet.add(messageId);
        }
        return newSet;
      });
    };

    const isStandaloneEngineLine = isEngineRow(message);

    // Image presence (persisted or ephemeral) for DM messages
    const hasMessageImages = isDM && Array.isArray(message.images) && message.images.length > 0;
    const firstMessageImgUrl = hasMessageImages ? message.images?.[0]?.url : undefined;
    const ephemeralImgUrl = isDM && !hasMessageImages ? imageByMessage[messageId]?.url : undefined;

    return (
      <div
        id={`m-${messageId}`}
        data-anchor={isDM ? 'true' : 'false'}
        className={`w-full ${isFirstInGroup ? '' : 'mt-1'}`}
      >
        {/* Special message types */}
        {message.context?.diceRoll ? (
          // A settled roll renders from its persisted fields, so a reload shows the same row (#87).
          <EngineLine model={engineLineFromDiceRoll(message.context.diceRoll)} />
        ) : isStandaloneEngineLine ? (
          <EngineLine model={parseEngineLine(message.text)} />
        ) : message.context?.combatData ? (
          <div className="w-full">
            {message.context.combatData.type === 'initiative' ? (
              <InitiativeMessage
                participants={message.context.combatData.participants || []}
                timestamp={
                  message.timestamp
                    ? new Date(message.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : undefined
                }
              />
            ) : message.context.combatData.summary ? (
              <CombatSummaryMessage
                summary={message.context.combatData.summary}
                timestamp={
                  message.timestamp
                    ? new Date(message.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : undefined
                }
              />
            ) : (
              <CombatMessage
                data={message.context.combatData as CombatMessageData}
                timestamp={
                  message.timestamp
                    ? new Date(message.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : undefined
                }
              />
            )}
          </div>
        ) : message.sender === 'system' || (message.sender === 'player' && !isPlayer) ? (
          <SystemMessage
            message={message}
            isFirstInGroup={isFirstInGroup}
            isLastInGroup={isLastInGroup}
            displayText={displayText}
            previousEngineKey={previousEngineKey}
          />
        ) : isDM ? (
          <NarrationSegmentsProvider message={message} shown={displayContent}>
            <DMMessage
              message={message}
              messageId={messageId}
              isFirstInGroup={isFirstInGroup}
              isLastInGroup={isLastInGroup}
              displayContent={displayContent}
              isExpanded={isExpanded}
              onToggleExpanded={toggleExpanded}
              imageUrl={firstMessageImgUrl || ephemeralImgUrl}
              isGeneratingImage={generatingFor.has(messageId)}
              imageError={genErrorByMessage[messageId]}
              onGenerateImage={() => onGenerateScene(message)}
              previousEngineKey={previousEngineKey}
              isLatestDmMessage={isLatestDmMessage}
              refusedPayments={refusedPayments}
            />
          </NarrationSegmentsProvider>
        ) : isCompanion ? (
          <CompanionMessage message={message} displayText={displayText} />
        ) : (
          <PlayerMessage
            message={message}
            messageId={messageId}
            isFirstInGroup={isFirstInGroup}
            isLastInGroup={isLastInGroup}
            displayText={displayText}
            isLongMessage={isLongMessage}
            isExpanded={isExpanded}
            onToggleExpanded={toggleExpanded}
            characterName={characterName}
            onRetrySend={onRetryFailed ? () => void onRetryFailed(message) : undefined}
          />
        )}

        {/* Action Options - render inline for DM bubbles on last message.
            GP-015 (#219): a narration turn with no action choices still
            renders, so it can say why there are none. */}
        {isLastInGroup &&
          !optionsSuperseded &&
          !encounterActive &&
          (isDM || isHealingQuestion) &&
          (parsedMessage?.hasOptions || message.context?.noActionOptions === true) && (
            <DynamicOptionsSection
              options={parsedMessage?.options ?? []}
              onOptionSelect={onOptionSelect}
              onSendMessage={onSendMessage}
              hasDynamicOverlay={false}
              isLatest={isLatestMessage}
              rollTrayOpen={rollTrayOpen}
              showNoOptionsNotice={message.context?.noActionOptions === true}
              showAll={isHealingQuestion}
              showImmediately={
                isHealingQuestion ||
                message.context?.initialGreeting === true ||
                message.context?.initial_greeting === true
              }
            />
          )}
      </div>
    );
  },
  (prev, next) => {
    // Return true if props are equal (prevents re-render)
    // Standard props check - skip collections which are checked specifically below
    const basicPropsMatch =
      prev.message === next.message &&
      prev.messageId === next.messageId &&
      prev.isFirstInGroup === next.isFirstInGroup &&
      prev.isLastInGroup === next.isLastInGroup &&
      prev.isPlayer === next.isPlayer &&
      prev.isDM === next.isDM &&
      prev.isCompanion === next.isCompanion &&
      prev.characterName === next.characterName &&
      prev.previousEngineKey === next.previousEngineKey &&
      prev.refusedPayments === next.refusedPayments &&
      prev.onGenerateScene === next.onGenerateScene &&
      prev.onOptionSelect === next.onOptionSelect;

    if (prev.onSendMessage !== next.onSendMessage) return false;
    if (prev.onRetryFailed !== next.onRetryFailed) return false;

    if (
      !basicPropsMatch ||
      prev.encounterActive !== next.encounterActive ||
      prev.isLatestMessage !== next.isLatestMessage ||
      prev.isLatestDmMessage !== next.isLatestDmMessage ||
      prev.optionsSuperseded !== next.optionsSuperseded ||
      prev.rollTrayOpen !== next.rollTrayOpen
    ) {
      return false;
    }

    // Optimized check for collection-based props to avoid re-renders when OTHER messages change
    // We only care if the state relevant to THIS specific message has changed
    const expandedMatch =
      prev.expandedMessages.has(prev.messageId) === next.expandedMessages.has(next.messageId);
    const generatingMatch =
      prev.generatingFor.has(prev.messageId) === next.generatingFor.has(next.messageId);
    const imageMatch = prev.imageByMessage[prev.messageId] === next.imageByMessage[next.messageId];
    const errorMatch =
      prev.genErrorByMessage[prev.messageId] === next.genErrorByMessage[next.messageId];

    return expandedMatch && generatingMatch && imageMatch && errorMatch;
  },
);
