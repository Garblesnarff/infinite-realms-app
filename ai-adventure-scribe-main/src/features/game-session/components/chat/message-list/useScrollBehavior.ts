import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { isEngineRow } from './engine-line-model';

import type { ChatMessage } from '@/types/game';
import type { RefObject } from 'react';

import logger from '@/lib/logger';
import { withheldDmRollReplies } from '@/utils/dm-roll-recovery';

const SCROLL_THRESHOLD = 100; // px from top to trigger load more

// #88: a player at (or within 120 px of) the bottom follows new messages;
// further up, the stream holds still and the "New message" pill appears.
const FOLLOW_THRESHOLD = 120; // px from bottom to count as at the bottom

// #2132: space kept above the newest reply's first line.
export const REPLY_MARGIN = 16;

/**
 * #2132: the scroll position that puts the newest DM reply's first line at the top of the
 * stream. The label and scene art above the text stay in view only while they are small.
 */
export const newestReplyTop = (el: HTMLElement): number | null => {
  const text = el.querySelector<HTMLElement>('[data-latest-reply]');
  if (!text) return null;
  const offset = (node: Element): number =>
    el.scrollTop + node.getBoundingClientRect().top - el.getBoundingClientRect().top;
  const textTop = offset(text);
  const blockTop = text.parentElement ? offset(text.parentElement) : textTop;
  const top = textTop - blockTop <= el.clientHeight / 3 ? blockTop : textTop;
  return Math.max(0, top - REPLY_MARGIN);
};

/** The player's own line, or the server's line for the move that he made on the board (#2402). */
const isPlayersAct = (message: ChatMessage): boolean =>
  message.sender === 'player' || message.context?.intent === 'combat_player_result';

/** A line of a fight that tells what somebody did. The line of the initiative is not one. */
const isFightAct = (message: ChatMessage): boolean => {
  const cards = message.context?.engineCards;
  return (
    message.sender === 'system' &&
    (Boolean(message.context?.combatEncounterId && message.context.actionId) ||
      (Array.isArray(cards) && cards.some((card) => card?.kind !== 'initiative')))
  );
};

// Instant: `.chat-scroll` is smooth by default, and the positions passed on the way would
// read as the player scrolling away.
const jumpTo = (el: HTMLElement, top: number): void => {
  if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: 'instant' });
  else el.scrollTop = top;
};

/**
 * Hook to manage auto-scroll behavior and pagination trigger
 * Shows a new DM reply from its first line (#2132) and follows other new lines to the bottom,
 * unless the user scrolled up
 * Triggers loadMore when user scrolls near the top
 */
export const useScrollBehavior = (
  messagesRef: RefObject<HTMLDivElement>,
  messages: ChatMessage[],
  hasMore?: boolean,
  loadMore?: () => void,
  isFetchingMore?: boolean,
  isInCombat = false,
  barActions = 0,
) => {
  const [isUserScrolledUp, setIsUserScrolledUp] = useState(false);
  const isUserScrolledUpRef = useRef(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const previousScrollHeightRef = useRef<number>(0);
  const isLoadingMoreRef = useRef(false);
  const previousCombatStateRef = useRef(isInCombat);
  // What the stream holds: its bottom, the top of the newest reply, or wherever the player went.
  const holdRef = useRef<'bottom' | 'reply' | 'player'>('bottom');
  const replyScrollTopRef = useRef(0);
  // The stream's sizes when it was last placed or scrolled, to tell a layout change from the player.
  const sizesRef = useRef({ content: 0, box: 0 });
  const lastReplyTextRef = useRef<string | null>(null);
  const shownRepliesRef = useRef<string[]>([]);
  const firstTextRef = useRef<string | null>(null);
  const lastMessageCountRef = useRef(0);

  const holdBottom = useCallback((el: HTMLElement): void => {
    holdRef.current = 'bottom';
    jumpTo(el, el.scrollHeight);
    sizesRef.current = { content: el.scrollHeight, box: el.clientHeight };
  }, []);

  const holdReply = useCallback(
    (el: HTMLElement): void => {
      const top = newestReplyTop(el);
      if (top === null) {
        holdBottom(el);
        return;
      }
      holdRef.current = 'reply';
      jumpTo(el, top);
      // Read back: a short reply cannot scroll as far as its own top.
      replyScrollTopRef.current = el.scrollTop;
      sizesRef.current = { content: el.scrollHeight, box: el.clientHeight };
    },
    [holdBottom],
  );

  // Handle scroll events for pagination and user scroll detection
  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;

    const onScroll = () => {
      // #2132: scene art above the text, or a panel that opens or closes under the stream, moves
      // the position too, and this event can come before the resize observer. Not the player.
      const resized =
        el.scrollHeight !== sizesRef.current.content || el.clientHeight !== sizesRef.current.box;
      sizesRef.current = { content: el.scrollHeight, box: el.clientHeight };
      if (resized && holdRef.current === 'reply') holdReply(el);
      // The scroll that showed the newest reply is not the player leaving.
      const onReply =
        holdRef.current === 'reply' && Math.abs(el.scrollTop - replyScrollTopRef.current) <= 2;
      const atBottom =
        onReply || el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD;
      if (!onReply) holdRef.current = atBottom ? 'bottom' : 'player';
      isUserScrolledUpRef.current = !atBottom;
      setIsUserScrolledUp(!atBottom);
      const progress = el.scrollTop / (el.scrollHeight - el.clientHeight);
      setScrollProgress(Math.max(0, Math.min(1, progress)));

      // Trigger load more when scrolling near top
      if (
        el.scrollTop < SCROLL_THRESHOLD &&
        hasMore &&
        loadMore &&
        !isFetchingMore &&
        !isLoadingMoreRef.current
      ) {
        logger.info('[useScrollBehavior] Near top, loading more messages');
        isLoadingMoreRef.current = true;
        previousScrollHeightRef.current = el.scrollHeight;
        loadMore();
      }
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [messagesRef, hasMore, loadMore, isFetchingMore, holdReply]);

  // A new DM reply is shown from its first line (#2132) and held there when engine lines follow
  // it. The player's own line goes to the bottom.
  useLayoutEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    // A reply that waits on a roll is off screen (#2280); it is new when it is revealed.
    const withheld = withheldDmRollReplies(messages);
    const isShownReply = (m: ChatMessage): boolean =>
      m.sender === 'dm' && !withheld.has(m) && !isEngineRow(m);
    let replyAt = messages.length - 1;
    while (replyAt >= 0 && !isShownReply(messages[replyAt])) replyAt -= 1;
    // By text, not id: a saved row replaces the live one and must not move the view again.
    const replyText = messages[replyAt]?.text ?? null;
    const movedOnSince = messages.slice(replyAt + 1).some((m) => isPlayersAct(m) || isFightAct(m));
    // On first view, a line the player sent after the reply is where they are, and so is a blow in
    // a fight (#2402). Later, the reply can appear behind the line that answered its roll.
    const firstView = lastMessageCountRef.current === 0;
    // #2402: the newest reply can leave the page, as the words that opened a fight did when it was
    // seated. The reply before it was read already, so it is not a new one.
    const shownReplies = messages.filter(isShownReply).map((m) => m.text);
    const replyLeft =
      replyText !== null &&
      lastReplyTextRef.current !== null &&
      !shownReplies.includes(lastReplyTextRef.current) &&
      shownRepliesRef.current.includes(replyText);
    shownRepliesRef.current = shownReplies;
    const isNewReply =
      replyText !== null &&
      !replyLeft &&
      replyText !== lastReplyTextRef.current &&
      !(firstView && movedOnSince);
    const isNewLine = messages.length > lastMessageCountRef.current;
    // Older rows load in front; they are not lines that the player just sent.
    const olderLoaded = !firstView && messages[0]?.text !== firstTextRef.current;
    const playerSent =
      isNewLine && !olderLoaded && messages.slice(lastMessageCountRef.current).some(isPlayersAct);
    firstTextRef.current = messages[0]?.text ?? null;
    lastReplyTextRef.current = replyText;
    lastMessageCountRef.current = messages.length;

    if (isUserScrolledUp) {
      // Sending a line or a roll brings the player back; anything else waits behind the pill.
      if (!playerSent) return;
      // The roll can reveal the reply that waited on it.
      if (isNewReply) holdReply(el);
      else holdBottom(el);
    } else if (isNewReply) holdReply(el);
    // A held reply keeps its first line in view; only the player's own line moves on.
    else if (!playerSent && !replyLeft && holdRef.current === 'reply') holdReply(el);
    else holdBottom(el);
  }, [messages, isUserScrolledUp, messagesRef, holdBottom, holdReply]);

  // Combat entry adds panels and engine output around the transcript. Pin to the latest line at
  // that transition even if the previous layout's scroll event briefly marked the list as away
  // from the bottom.
  useEffect(() => {
    const enteredCombat = isInCombat && !previousCombatStateRef.current;
    previousCombatStateRef.current = isInCombat;
    if (!enteredCombat) return;
    isUserScrolledUpRef.current = false;
    setIsUserScrolledUp(false);
    const el = messagesRef.current;
    if (!el) return;
    // The reply that started the fight is still read from its first line (#2132).
    if (holdRef.current === 'reply') holdReply(el);
    else holdBottom(el);
  }, [isInCombat, messagesRef, holdBottom, holdReply]);

  // An action on the combat bar counts as sending a line: it brings the player back, so the reply
  // that follows is shown from its first line (#2132).
  const barActionsRef = useRef(barActions);
  useLayoutEffect(() => {
    if (barActionsRef.current === barActions) return;
    barActionsRef.current = barActions;
    isUserScrolledUpRef.current = false;
    setIsUserScrolledUp(false);
    if (messagesRef.current) holdBottom(messagesRef.current);
  }, [barActions, messagesRef, holdBottom]);

  // Keep the newest reply's first line, or the newest line, in view when the stream's box shrinks — the roll tray opening below
  // it, for one (#2252) — or its content grows after the auto-scroll, as the combat options do
  // when they load below the DM message (#713). Neither moves the scroll position.
  useEffect(() => {
    const el = messagesRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (isUserScrolledUpRef.current) return;
      if (holdRef.current === 'reply') holdReply(el);
      else if (holdRef.current === 'bottom') jumpTo(el, el.scrollHeight);
    });
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    // A new row slides up 10 px as it fades in, so its first place was measured too low.
    const onSettled = (): void => {
      if (holdRef.current === 'reply') holdReply(el);
    };
    el.addEventListener('animationend', onSettled);

    let childObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      childObserver = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element) observer.observe(node);
          }
        }
      });
      childObserver.observe(el, { childList: true });
    }

    return () => {
      el.removeEventListener('animationend', onSettled);
      observer.disconnect();
      childObserver?.disconnect();
    };
  }, [messagesRef, holdReply]);

  // Preserve scroll position after loading more messages
  useEffect(() => {
    const el = messagesRef.current;
    if (!el || !isLoadingMoreRef.current || isFetchingMore) return;

    // After new messages are loaded, restore scroll position
    const newScrollHeight = el.scrollHeight;
    const scrollDiff = newScrollHeight - previousScrollHeightRef.current;

    if (scrollDiff > 0) {
      logger.info('[useScrollBehavior] Restoring scroll position after load more');
      el.scrollTop += scrollDiff;
    }

    isLoadingMoreRef.current = false;
  }, [messages, isFetchingMore, messagesRef]);

  return { isUserScrolledUp, scrollProgress };
};
