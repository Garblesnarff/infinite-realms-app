import React, { useEffect, useMemo, useRef, useState } from 'react';

import { DmLineAutoplay } from './DmLineAutoplay';
import { isEngineRow } from './engine-line-model';
import { foesRoundLine } from './foes-round';
import { MessageRenderer } from './MessageRenderer';
import { refusedPaymentsByReply } from './refused-payments';
import { RollAutoCountdown } from './RollAutoCountdown';
import { useLiveDmFallbackPush } from './use-live-dm-fallback-push';
import { useMessageDiceRolls } from './use-message-dice-rolls';
import { usePendingDmRollRecovery } from './use-pending-dm-roll-recovery';
import { newestReplyTop, REPLY_MARGIN } from './useScrollBehavior';
import { isPlayerChatBubble } from './utils/player-chat-bubble';
import {
  rosterEntryForParticipant,
  type EngineRosterEntry,
} from '../../../../../../shared/engine-display-name';

import type { MessageSendContext } from '../MessageList';
import type { ChatMessage } from '@/types/game';

import { CombatEntryConfirmation } from '@/components/combat/CombatEntryConfirmation';
import { LethalActionConfirmation } from '@/components/combat/LethalActionConfirmation';
import { PendingIntentConfirmation } from '@/components/combat/PendingIntentConfirmation';
import { DiceRollRequest } from '@/components/game/DiceRollRequest';
import { DiceRollResultFlash } from '@/components/game/DiceRollResultFlash';
import { NpcVoiceCastList } from '@/components/game/voice/NpcVoiceCastList';
import { Button } from '@/components/ui/button';
import { useCombat } from '@/contexts/CombatContext';
import { isEngineTaggedRoll } from '@/contexts/game/dice-queue-visibility';
import { SmallPicture } from '@/features/campaigns/table/SmallPicture';
import { RollTray } from '@/features/game-session/components/game/game-content/roll-tray-slot';
import { SpellTargetSaveCard } from '@/features/game-session/components/game/SpellTargetSaveCard';
import { useCombatEntryConfirmationHost } from '@/hooks/combat/use-combat-entry-confirmation-host';
import { useLethalActionConfirmationHost } from '@/hooks/combat/use-lethal-action-confirmation-host';
import { usePendingCombatEntryOffer } from '@/hooks/combat/use-pending-combat-entry-offer';
import { usePlayerRollHost } from '@/hooks/combat/use-player-roll-host';
import { useSpellTargetSaveHost } from '@/hooks/combat/use-spell-target-save-host';
import {
  markNarrativeRollCommitted,
  markPlayerRollCommitted,
} from '@/services/combat/player-roll-bridge';
import {
  messagesSupersededByCombatEnd,
  previousEngineDividerKeys,
} from '@/utils/combat-engine-blocks';
import { withheldDmRollReplies } from '@/utils/dm-roll-recovery';
import { repeatedDeathSaveRows } from '@/utils/repeated-death-save-rows';

// #2132: text within this distance of the bottom counts as seen.
const MORE_BELOW_PX = 24;
// The newest reply's first line ends at most 40 px below the top of its text, and the "More below"
// pill needs the last 72 px of the stream's box. In a shorter box the pill would cover that line.
const REPLY_FIRST_LINE_PX = 40;
const MORE_BELOW_PILL_PX = 72;
// On a phone the mark is a 36 px strip. The next page starts above it, with the line that it cut.
const STRIP_AND_LINE_PX = 66;

interface MessageListContainerProps {
  retryInFlight?: boolean;
  messages: ChatMessage[];
  messagesRef: React.RefObject<HTMLDivElement>;
  expandedMessages: Set<string>;
  setExpandedMessages: React.Dispatch<React.SetStateAction<Set<string>>>;
  imageByMessage: Record<string, { url: string; prompt: string }>;
  generatingFor: Set<string>;
  genErrorByMessage: Record<string, string>;
  onGenerateScene: (message: ChatMessage & { id?: string; timestamp?: string }) => Promise<void>;
  onOptionSelect: (optionText: string) => Promise<void>;
  onSendMessage: (message: ChatMessage) => Promise<void>;
  onSendFullMessage?: (message: string, context?: MessageSendContext) => Promise<void>;
  /** #88: player sends the server never recorded; rendered after real messages. */
  failedMessages?: ChatMessage[];
  /** #88: retry a failed send (the bubble's Try again button). */
  onRetryFailed?: (message: ChatMessage) => void | Promise<void>;
  /** #88: the DM is composing; show the writing row at the stream's bottom. */
  isDmWriting?: boolean;
  /** #2320: the story has ended, so no choice is the current one any more. */
  storyEnded?: boolean;
  /** #1315: the last turn timed out after a pending combat entry arrived. */
  timedOutWithPendingEntry?: boolean;
  sessionId?: string;
  isFetchingMore?: boolean;
  hasMore?: boolean;
  suppressEmptyState?: boolean;
  messagesReady?: boolean;
}

/**
 * MessageListContainer Component
 * Main orchestrator for message list functionality
 * - Groups messages by sender
 * - Handles scroll behavior
 * - Manages dice roll queue from GameContext
 * - Renders message groups with avatars
 */
export const MessageListContainer: React.FC<MessageListContainerProps> = React.memo(
  ({
    messages,
    messagesRef,
    expandedMessages,
    setExpandedMessages,
    imageByMessage,
    generatingFor,
    genErrorByMessage,
    onGenerateScene,
    onOptionSelect,
    onSendMessage,
    onSendFullMessage,
    failedMessages = [],
    onRetryFailed,
    isDmWriting = false,
    storyEnded = false,
    timedOutWithPendingEntry = false,
    retryInFlight = false,
    sessionId,
    isFetchingMore,
    hasMore,
    suppressEmptyState = false,
    messagesReady = true,
  }) => {
    const { state: combatState, refreshCombatState } = useCombat();
    usePendingDmRollRecovery({ sessionId, messages, messagesReady });
    useLiveDmFallbackPush({ sessionId, messages });
    const entryConfirmation = useCombatEntryConfirmationHost(sessionId);
    usePendingCombatEntryOffer(sessionId);
    const spellTargetSave = useSpellTargetSaveHost();
    const lethalActionConfirmation = useLethalActionConfirmationHost();
    // Player-visible names for the pre-cast save alert, resolved the same way
    // the tracker and the engine lines resolve them (#2343 B4).
    const engineRoster = useMemo<EngineRosterEntry[]>(
      () => (combatState.activeEncounter?.participants ?? []).map(rosterEntryForParticipant),
      [combatState.activeEncounter?.participants],
    );
    const {
      currentRoll,
      rollRequest,
      handleManualResult,
      handleCancelRoll,
      handleRetryRoll,
      isRetrying,
      lastRollRef: _lastRollRef,
      pendingRollId,
      rollError,
      completedRoll,
      completedRollNatural,
    } = useMessageDiceRolls({ onSendMessage, onSendFullMessage, messages });

    // Combat asks the player for their own attack die through this popup. Registered here
    // because this is where the queue is already rendered; see use-player-roll-host.
    usePlayerRollHost();

    const foesRound = useMemo(() => foesRoundLine(messages), [messages]);
    const previousEngineKeys = useMemo(() => previousEngineDividerKeys(messages), [messages]);

    // Options saved with a message from before a combat end are stale once that fight is
    // over (#864); the DM reply that ended the fight supplies the new ones.
    const supersededByCombatEnd = useMemo(
      () => messagesSupersededByCombatEnd(messages),
      [messages],
    );

    // #1315: after a timeout with a pending entry, the previous DM message's
    // options come back so another option can be picked instead of Retry.
    // isLatestMessage gates only the options section in MessageRenderer, so
    // treating the latest DM message as latest re-enables exactly those buttons.
    const latestDmMessage = useMemo(() => {
      // #2134: the same when a /roll was sent but the DM did not answer it.
      const rollTurnFailed = messages[messages.length - 1]?.context?.intent === 'dice_roll_error';
      if (!timedOutWithPendingEntry && !rollTurnFailed) return null;
      return [...messages].reverse().find((message) => message.sender === 'dm') ?? null;
    }, [messages, timedOutWithPendingEntry]);

    // #88: whether the player sits away from the bottom, and the newest real
    // message's key — the pill fires only when a NEW newest message lands
    // while scrolled up, never on first load and never for loadMore prepends
    // (those leave the newest message untouched).
    const scrolledUpRef = useRef(false);
    const lastMessageKeyRef = useRef<string | null>(null);
    const hasSeenMessagesRef = useRef(false);
    const [showNewMessagePill, setShowNewMessagePill] = useState(false);

    useEffect(() => {
      const el = messagesRef.current;
      if (!el) return;
      const onScroll = (): void => {
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        scrolledUpRef.current = distance >= 120;
        if (distance < 120) setShowNewMessagePill(false);
      };
      el.addEventListener('scroll', onScroll, { passive: true });
      return () => el.removeEventListener('scroll', onScroll);
    }, [messagesRef]);

    useEffect(() => {
      const newest = messages[messages.length - 1];
      const newestKey = newest
        ? (newest.id ?? newest.timestamp ?? `index-${messages.length - 1}`)
        : null;
      const prevKey = lastMessageKeyRef.current;
      lastMessageKeyRef.current = newestKey;
      if (!hasSeenMessagesRef.current) {
        hasSeenMessagesRef.current = true;
        return;
      }
      if (newestKey !== null && newestKey !== prevKey && scrolledUpRef.current) {
        // #2132: a player held on the newest reply's first line has not scrolled away. The
        // stream is already placed (useScrollBehavior, a layout effect) when this runs.
        const el = messagesRef.current;
        const top = el ? newestReplyTop(el) : null;
        const onReply =
          !!el &&
          top !== null &&
          // A new row slides 10 px as it fades in, so its place is not exact at first.
          Math.abs(el.scrollTop - Math.min(top, el.scrollHeight - el.clientHeight)) <= REPLY_MARGIN;
        setShowNewMessagePill(!onReply);
      }
    }, [messages, messagesRef]);

    // #2132: a reply held at its first line can leave text and choices under the fold.
    const [hasMoreBelow, setHasMoreBelow] = useState(false);
    useEffect(() => {
      const el = messagesRef.current;
      if (!el) return;
      const check = (): void => {
        const reply = el.querySelector('[data-latest-reply]');
        const firstLineEnd = reply
          ? reply.getBoundingClientRect().top - el.getBoundingClientRect().top + REPLY_FIRST_LINE_PX
          : 0;
        const coversFirstLine =
          firstLineEnd > el.clientHeight - MORE_BELOW_PILL_PX &&
          firstLineEnd < el.clientHeight + REPLY_FIRST_LINE_PX;
        setHasMoreBelow(
          !coversFirstLine && el.scrollHeight - el.scrollTop - el.clientHeight > MORE_BELOW_PX,
        );
      };
      check();
      el.addEventListener('scroll', check, { passive: true });
      // Choices load after the reply, and the box shrinks when the roll tray opens.
      const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
      const added = typeof MutationObserver === 'undefined' ? null : new MutationObserver(check);
      resized?.observe(el);
      added?.observe(el, { childList: true, subtree: true });
      return () => {
        el.removeEventListener('scroll', check);
        resized?.disconnect();
        added?.disconnect();
      };
    }, [messagesRef, messages]);

    // One page at a time, so no text is skipped on the way down.
    const scrollDownAPage = (): void => {
      const el = messagesRef.current;
      if (!el) return;
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const strip = window.matchMedia?.('(max-width: 699px)').matches;
      const page = strip
        ? // In a very low box (a fight on a small phone) still a little.
          Math.max(20, Math.min(el.clientHeight * 0.8, el.clientHeight - STRIP_AND_LINE_PX))
        : el.clientHeight * 0.8;
      el.scrollTo({
        top: el.scrollTop + page,
        behavior: reduced ? 'auto' : 'smooth',
      });
    };

    const scrollToNewest = (): void => {
      const el = messagesRef.current;
      if (!el) return;
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      // #2132: a new reply is read from its first line.
      const top = newestReplyTop(el) ?? el.scrollHeight;
      el.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' });
      setShowNewMessagePill(false);
    };

    const refusedPayments = useMemo(() => {
      const withheld = withheldDmRollReplies(messages);
      return refusedPaymentsByReply(messages.filter((message) => !withheld.has(message)));
    }, [messages]);

    // Group consecutive messages from the same sender
    const groupedMessages = useMemo(() => {
      // A DM reply waiting on its narrative roll keeps its prose off screen until the roll is
      // answered (#2280); the roll tray is what the player sees for that turn.
      const withheld = withheldDmRollReplies(messages);
      const shownWithReply = new Set([...refusedPayments.values()].flat());
      const repeated = repeatedDeathSaveRows(messages);
      const transcriptMessages = messages.filter(
        (message) =>
          !withheld.has(message) && !shownWithReply.has(message) && !repeated.has(message),
      );
      // #88: failed sends render after the real transcript. They join grouping
      // only — the dice, recovery, and engine hooks above still see real
      // messages, so a failed row can't disturb them.
      const renderMessages = [...transcriptMessages, ...failedMessages];
      if (!renderMessages.length) {
        return [];
      }

      const groups: {
        sender: string;
        messages: ChatMessage[];
        isPlayer: boolean;
        isCompanion: boolean;
      }[] = [];
      let currentGroup = {
        sender: renderMessages[0].sender,
        messages: [renderMessages[0]],
        isPlayer: isPlayerChatBubble(renderMessages[0]),
        isCompanion: renderMessages[0].sender === 'companion',
      };

      for (let i = 1; i < renderMessages.length; i++) {
        const message = renderMessages[i];
        const sameBubble =
          message.sender === currentGroup.sender &&
          isPlayerChatBubble(message) === currentGroup.isPlayer;
        if (sameBubble) {
          currentGroup.messages.push(message);
        } else {
          groups.push(currentGroup);
          currentGroup = {
            sender: message.sender,
            messages: [message],
            isPlayer: isPlayerChatBubble(message),
            isCompanion: message.sender === 'companion',
          };
        }
      }
      groups.push(currentGroup);
      return groups;
    }, [messages, failedMessages, refusedPayments]);

    // The scene band's fallback shows the current place above the latest DM
    // reply (#1026). That is the last DM message actually rendered — not the
    // absolute last message, so the latest DM reply keeps its band while a
    // player reply below it awaits a DM response — and not the last message
    // of a group, since in an alternating transcript each DM reply is the
    // sole message of its group. Withheld DM roll replies are already out of
    // groupedMessages, so a hidden reply never carries the band. An engine line saved as a DM
    // row has no story text, so the reply above it stays the newest (#2132).
    const latestDmMessageForBand = useMemo(
      () =>
        groupedMessages
          .flatMap((group) => group.messages)
          .reverse()
          .find((message) => message.sender === 'dm' && !isEngineRow(message)) ?? null,
      [groupedMessages],
    );

    return (
      <>
        <DmLineAutoplay
          messages={messages}
          messagesReady={messagesReady}
          isDmWriting={isDmWriting}
        />
        <NpcVoiceCastList />
        <SpellTargetSaveCard pending={spellTargetSave} roster={engineRoster} />

        <PendingIntentConfirmation
          encounter={combatState.activeEncounter}
          onRefresh={refreshCombatState}
          onSendFullMessage={onSendFullMessage}
        />

        {/* Loading indicator at top when fetching more */}
        {isFetchingMore && hasMore && (
          <div className="flex justify-center py-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span>Loading older messages...</span>
            </div>
          </div>
        )}

        {groupedMessages.map((group, groupIndex) => (
          <div
            key={`group-${groupIndex}`}
            className={`ir-ts-group ${group.isPlayer ? 'ir-ts-group--player justify-end' : 'ir-ts-group--dm justify-start'} flex group`}
          >
            <div
              className={`flex max-w-[90%] [body.ir-table-look_&]:w-full ${group.isPlayer ? 'flex-row-reverse' : 'flex-row'} items-start`}
            >
              {/* Avatar for first message in group */}
              {group.isCompanion ? (
                <div className="ir-ts-avatar flex-shrink-0 mr-3 mb-2">
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-medium bg-infinite-teal/20 text-infinite-teal border-2 border-infinite-teal/50"
                    aria-hidden
                  >
                    {(group.messages[0].speakerName || group.messages[0].characterName || 'C')
                      .charAt(0)
                      .toUpperCase()}
                  </div>
                </div>
              ) : !group.isPlayer ? (
                <div className="ir-ts-avatar flex-shrink-0 mr-3 mb-2">
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-medium bg-primary text-primary-foreground"
                    aria-hidden
                  >
                    DM
                  </div>
                </div>
              ) : (
                <div className="ir-ts-avatar flex-shrink-0 ml-3 mb-2">
                  {group.messages[0].characterAvatar ? (
                    <SmallPicture
                      source={group.messages[0].characterAvatar}
                      pixels={[144, 144]}
                      alt="Character avatar"
                      className="w-10 h-10 rounded-full object-cover border-2 border-card"
                    />
                  ) : (
                    <div
                      className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-medium bg-card text-card-foreground border-2 border-primary"
                      aria-hidden
                    >
                      {group.messages[0].characterName?.charAt(0).toUpperCase() || 'P'}
                    </div>
                  )}
                </div>
              )}

              <div
                className={`flex flex-col ${group.isPlayer ? 'items-end' : 'items-start'} space-y-2 w-full max-[699px]:min-w-0`}
              >
                {group.messages.map((message, msgIndex) => {
                  const messageId = message.id || message.timestamp || `${groupIndex}-${msgIndex}`;
                  const isLastMessage =
                    groupIndex === groupedMessages.length - 1 &&
                    msgIndex === group.messages.length - 1;
                  return (
                    <MessageRenderer
                      key={messageId}
                      message={message}
                      messageId={messageId}
                      groupIndex={groupIndex}
                      msgIndex={msgIndex}
                      isFirstInGroup={msgIndex === 0}
                      isLastInGroup={msgIndex === group.messages.length - 1}
                      isPlayer={group.isPlayer}
                      isDM={message.sender === 'dm'}
                      isCompanion={group.isCompanion}
                      expandedMessages={expandedMessages}
                      setExpandedMessages={setExpandedMessages}
                      imageByMessage={imageByMessage}
                      generatingFor={generatingFor}
                      genErrorByMessage={genErrorByMessage}
                      onGenerateScene={onGenerateScene}
                      onOptionSelect={onOptionSelect}
                      onSendMessage={onSendMessage}
                      onRetryFailed={onRetryFailed}
                      encounterActive={combatState.isInCombat}
                      isLatestMessage={
                        !storyEnded && (isLastMessage || message === latestDmMessage)
                      }
                      isLatestDmMessage={message === latestDmMessageForBand}
                      refusedPayments={refusedPayments.get(message)}
                      rollTrayOpen={Boolean(currentRoll && rollRequest)}
                      optionsSuperseded={supersededByCombatEnd.has(message)}
                      characterName={group.messages[0].characterName}
                      previousEngineKey={previousEngineKeys.get(message)}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        ))}

        {foesRound && (
          <p className="hidden text-[15px] font-semibold leading-snug text-card-foreground max-[699px]:block [body.ir-table-look_&]:!text-[#2a1a0c]">
            {foesRound}
          </p>
        )}

        <CombatEntryConfirmation confirmation={entryConfirmation} />
        <LethalActionConfirmation confirmation={lethalActionConfirmation} />

        {/* The current roll from the GameContext queue, docked in the roll tray between the
            story and the chat box (#2252) rather than floating inside the scroll area. */}
        {currentRoll && rollRequest && (
          <RollTray>
            {isEngineTaggedRoll(currentRoll) && <RollAutoCountdown rollId={currentRoll.id} />}
            <DiceRollRequest
              key={currentRoll.id}
              request={rollRequest}
              requestId={currentRoll.id}
              pendingRollId={pendingRollId}
              rollError={rollError}
              onResult={handleManualResult}
              onRollCommit={
                // Both engine prompts are on a timer, and the popup takes ~3.5s to produce its
                // result. Committing on the click rather than on the settle is what stops a die
                // rolled near the end of the window from losing the race to the timeout — the
                // engine would roll its own d20 and the player's number would be dropped, so the
                // player sees one number and the narration uses another (#2200). A narrative
                // roll has no timer, but the next turn must still not set it aside mid-throw.
                isEngineTaggedRoll(currentRoll)
                  ? () => markPlayerRollCommitted(currentRoll.id)
                  : () => markNarrativeRollCommitted(currentRoll.id)
              }
              onCancel={handleCancelRoll}
              onRetry={handleRetryRoll}
              isRetrying={isRetrying || retryInFlight}
            />
          </RollTray>
        )}

        {/* The settled die flashes in the tray for 1.5 s after the prompt closes (#84). */}
        {!currentRoll && completedRoll && (
          <RollTray>
            <DiceRollResultFlash
              die={completedRoll.die}
              modifier={completedRoll.modifier}
              total={completedRoll.total}
              natural={completedRollNatural}
              dice={completedRoll.dice}
              engineOutcome={completedRoll.engineOutcome}
              checkSuccess={completedRoll.checkSuccess}
              awaitingEngine={Boolean(completedRoll.rollId && !completedRoll.engineOutcome)}
            />
          </RollTray>
        )}

        {rollError && !currentRoll && (
          <div role="alert" className="px-3 py-2 text-sm text-red-300">
            {rollError}
            <Button
              variant="outline"
              disabled={isRetrying || retryInFlight}
              onClick={() => void handleRetryRoll()}
            >
              {isRetrying || retryInFlight ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        )}

        {/* Loading state */}
        {!suppressEmptyState && messages?.length === 0 && failedMessages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center py-12">
            <div className="w-16 h-16 bg-gradient-to-br from-infinite-purple to-infinite-teal rounded-full flex items-center justify-center mb-6 animate-pulse">
              <span className="text-2xl">🎭</span>
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-center gap-2">
                <div className="w-2 h-2 bg-infinite-purple rounded-full animate-bounce [animation-delay:-0.3s]"></div>
                <div className="w-2 h-2 bg-infinite-purple rounded-full animate-bounce [animation-delay:-0.15s]"></div>
                <div className="w-2 h-2 bg-infinite-purple rounded-full animate-bounce"></div>
              </div>
              <h3 className="text-lg font-medium text-card-foreground [body.ir-table-look_&]:!text-[#2a1a0c]">
                Your adventure awaits...
              </h3>
              <p className="text-muted-foreground max-w-sm text-sm [body.ir-table-look_&]:!text-[#2a1a0c]">
                The Dungeon Master is crafting your opening scene and preparing your world.
              </p>
            </div>
          </div>
        )}

        {/* #88: the DM writing row, at the bottom of the stream. */}
        {isDmWriting && (
          <div data-testid="dm-writing-row" role="status" className="flex items-center gap-2">
            <span className="flex items-center gap-1" aria-hidden>
              <span className="h-1.5 w-1.5 rounded-full bg-infinite-gold animate-pulse"></span>
              <span className="h-1.5 w-1.5 rounded-full bg-infinite-teal animate-pulse [animation-delay:-0.15s]"></span>
              <span className="h-1.5 w-1.5 rounded-full bg-infinite-gold animate-pulse [animation-delay:-0.3s]"></span>
            </span>
            <span className="text-[13px] text-muted-foreground [body.ir-table-look_&]:!text-[#2a1a0c]">
              Dungeon Master is writing…
            </span>
          </div>
        )}

        {/* #88: a new message while scrolled up raises this pill instead of
            jumping the stream. It sticks to the visible bottom of the scroll
            area; tapping it scrolls to the newest message. */}
        {showNewMessagePill && (
          <div className="sticky bottom-4 z-10 flex justify-center pointer-events-none">
            <button
              type="button"
              onClick={scrollToNewest}
              className="pointer-events-auto rounded-full border border-white/10 bg-infinite-dark-lighter px-3 py-1 text-xs font-medium text-infinite-gold shadow-lg"
            >
              New message ↓
            </button>
          </div>
        )}

        {/* #2132: always in the stream, with no height. A new child would make the scroll hook
            pin the bottom again, under a player who has just scrolled up. On a phone it is a strip
            at the edge of the page: the pill lay on a line of the story (#2337). */}
        <div className="pointer-events-none sticky bottom-4 z-10 !mt-0 flex h-0 items-end justify-center max-[699px]:-bottom-4 max-[699px]:-mx-4">
          {hasMoreBelow && !showNewMessagePill && (
            // The strip ends before the timeline, so no dot lies on the button.
            <div className="contents max-[699px]:block max-[699px]:w-full max-[699px]:border-t max-[699px]:border-[#a9823f] max-[699px]:bg-[var(--ir-parchment-2)] max-[699px]:pr-11">
              <button
                type="button"
                onClick={scrollDownAPage}
                className="ir-hit-slop pointer-events-auto rounded-full border border-white/10 bg-infinite-dark-lighter px-3 py-1 text-xs font-medium text-infinite-gold shadow-lg max-[699px]:!min-h-9 max-[699px]:w-full max-[699px]:rounded-none max-[699px]:border-0 max-[699px]:bg-transparent max-[699px]:text-sm max-[699px]:text-[#2a1a0c] max-[699px]:shadow-none"
              >
                More below ↓
              </button>
            </div>
          )}
        </div>
      </>
    );
  },
);
