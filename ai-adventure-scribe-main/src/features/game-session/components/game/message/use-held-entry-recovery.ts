import { useEffect, useRef } from 'react';

import {
  isPlayerMessageNewest,
  newestTurnRow,
} from '../../../../../../shared/newest-session-message';

import type { SessionMessageRow } from '../../../../../../shared/newest-session-message';
import type { ChatMessage } from '@/types/game';

import { readAuthoritativeCombat } from '@/contexts/combat/use-authoritative-combat-sync';
import { checkDeclaredAttack, recentNarrationFrom } from '@/hooks/ai/combat-entry-hold';
import logger from '@/lib/logger';
import { trackDmWait } from '@/services/ai/dm-wait';
import { userDataApi } from '@/services/user-data-api';
import { latestUnansweredDmRollRequest } from '@/utils/dm-roll-recovery';

interface UseHeldEntryRecoveryProps {
  sessionId?: string | null;
  messages: readonly ChatMessage[];
  messagesReady: boolean;
  characterRecord: Record<string, unknown> | null | undefined;
  /** Re-run the turn for the last player message, which is already saved. */
  resumeTurn: (playerInput: string) => Promise<void>;
  onUnansweredRoll?: (message: ChatMessage) => void;
  /**
   * #265: a plain player message orphaned by a dropped turn (e.g. a deploy mid-turn killed the
   * in-flight DM reply). Offered, not auto-resumed — the player may have moved on.
   */
  onOrphanedMessage?: (message: ChatMessage) => void;
}

/**
 * Resume a turn the combat-entry popup was holding when the page reloaded (#2341).
 *
 * The hold is client-only: the player message is saved, no DM has been called, and nothing on
 * the server remembers the popup. After a reload that message would sit with no reply and the
 * player would have no way forward. Once per session, on the first ready page, if the last
 * message is the player's and still declares an attack, the turn runs again and the popup
 * reopens. A message the server no longer reads as an attack is left alone: its turn may have
 * an answer in flight, and asking the DM again would answer it twice.
 *
 * Two more guards, both because resuming must never answer a turn a second time:
 * - An open encounter means the engine may already have acted on that message, so nothing is
 *   resumed; the combat path owns those turns. Only a read that says there is none counts: a
 *   read that failed (`unknown`) says nothing, and the local encounter is empty after a reload,
 *   so anything looser resumes a turn in a fight whenever the read hiccups.
 * - The loaded messages can be stale by the time the check returns (a DM call in flight at
 *   reload saves its reply under the turn's id). The newest saved message is read again from
 *   the server immediately before resuming, and the turn is skipped unless it is still the
 *   player's own. A read that fails skips too: a retyped message costs less than an answer twice.
 *
 * #265 extends this to a plain player message orphaned by a dropped turn: a deploy mid-turn
 * kills the in-flight DM reply, and after a reload the player's line sits with no reply under
 * it. That message is offered a Retry (not auto-resumed): the retry re-sends the already-saved
 * row once, with no duplicate player save.
 */
/** Whether the server's newest message for the session is still this player message. */
export async function playerMessageIsStillNewest(
  sessionId: string,
  messageId: string,
  options?: { turnFailed?: boolean },
): Promise<boolean> {
  // #2057: offset 0 is the newest page (see isPlayerMessageNewest).
  return isPlayerMessageNewest(
    (offset, limit) => userDataApi.listSessionMessages(sessionId, offset, limit),
    messageId,
    options,
  );
}

/**
 * #2320: how long after the player's message the server may still be writing its reply. A page that
 * is loaded in that time shows the DM at work, not a failed turn: a Retry then would write a second
 * reply and pay for it.
 */
export const REPLY_MAY_STILL_COME_MS = 120_000;
const REPLY_READ_INTERVAL_MS = 5_000;

/** What is left of that time. A clock that runs ahead cannot make it longer than the whole. */
function replyTimeLeft(sentAt: string | undefined): number {
  const age = Date.now() - Date.parse(sentAt ?? '');
  return Number.isNaN(age) ? 0 : REPLY_MAY_STILL_COME_MS - Math.max(0, age);
}

/** The server saves a row without a push to the tab, so the story is read again. */
const readStoryAgain = (): boolean =>
  window.dispatchEvent(new CustomEvent('session-engine-rows-saved'));

/** Says that the open story is over. `MessageHandler` hears it. */
export const STORY_ENDED_EVENT = 'session-story-ended';
/** `summary` is the ending of a one-shot; null when the hero fell. */
export interface StoryEndedDetail {
  sessionId: string;
  summary: string | null;
}

/**
 * Asks the server whether the story is over, and says so. A hero who fell sees the fallen screen,
 * also when the one-shot is complete: the same order as a page load (`useSessionVitalGate`).
 * With `ownTurn` this tab has sent a line after that turn. The server refuses a line of a fallen
 * hero, and that turn shows the fall itself, so only a stored ending counts.
 */
async function tellIfStoryEnded(
  sessionId: string,
  isOpen: () => boolean,
  ownTurn = false,
): Promise<boolean> {
  const completion = await userDataApi.fetchSessionCompletionState(sessionId);
  if (!completion && ownTurn) return false;
  const fallen = await userDataApi.fetchSessionFallenState(sessionId);
  if (!isOpen() || (!completion && !fallen)) return false;
  const detail: StoryEndedDetail = {
    sessionId,
    summary: fallen || !completion ? null : completion.summary,
  };
  window.dispatchEvent(new CustomEvent(STORY_ENDED_EVENT, { detail }));
  // The end screen shows the XP of a sheet that was read after the ending (#1161).
  window.dispatchEvent(
    new CustomEvent('character-state-updated', {
      detail: { type: 'character_state_updated', reason: 'campaign_ending' },
    }),
  );
  readStoryAgain();
  // The server ends the story a moment before it saves the last page.
  setTimeout(readStoryAgain, REPLY_READ_INTERVAL_MS);
  return true;
}

/**
 * The turn that ends a story tells only the tab that sent it, so a page that was loaded during that
 * turn asks the server (#2320). A read that fails is tried again: without the answer the chat box
 * stays open on a closed story, and each line in it costs a turn.
 * `untilOver`: the turn may still run, so "not ended" is asked again too, until `timeLeft` is over.
 */
async function watchForTheEnd(
  sessionId: string,
  isOpen: () => boolean,
  { timeLeft = REPLY_MAY_STILL_COME_MS, untilOver = false } = {},
): Promise<void> {
  const deadline = Date.now() + timeLeft;
  while (isOpen() && Date.now() < deadline) {
    try {
      if ((await tellIfStoryEnded(sessionId, isOpen, untilOver)) || !untilOver) return;
    } catch (error) {
      logger.warn('STORY_END_READ_FAILED', { sessionId, error: String(error) });
    }
    await new Promise((resolve) => setTimeout(resolve, REPLY_READ_INTERVAL_MS));
  }
}

/**
 * What a turn that another page load sent has come to:
 * - `answered`: the DM's reply is saved, and no newer line of the player is;
 * - `moved_on`: a newer line or an engine result stands after the message. The turn may still run;
 * - `ended`: the story is over and no reply is saved yet. The server withholds some last pages;
 * - `silent`: the time is over, or the game was left.
 */
type AwaitedTurn = 'answered' | 'moved_on' | 'ended' | 'silent';

async function awaitTurn(
  sessionId: string,
  messageId: string,
  deadline: number,
  isOpen: () => boolean,
): Promise<AwaitedTurn> {
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, REPLY_READ_INTERVAL_MS));
    if (!isOpen()) return 'silent';
    // A read that fails says nothing: the next one asks again.
    let newestRows: readonly SessionMessageRow[] = [];
    const unanswered = await isPlayerMessageNewest(async (offset, limit) => {
      const page = await userDataApi.listSessionMessages(sessionId, offset, limit);
      if (offset === 0) newestRows = [...page.messages].reverse();
      return page;
    }, messageId).catch(() => true);
    if (!unanswered) {
      const newest = newestRows.find((row) => row.speaker_type !== 'system');
      const newestLine = newestRows.find((row) => row.speaker_type === 'player');
      return newest?.speaker_type === 'dm' && (!newestLine || newestLine.id === messageId)
        ? 'answered'
        : 'moved_on';
    }
    if (await tellIfStoryEnded(sessionId, isOpen).catch(() => false)) return 'ended';
  }
  return 'silent';
}

export function useHeldEntryRecovery({
  sessionId,
  messages,
  messagesReady,
  characterRecord,
  resumeTurn,
  onUnansweredRoll,
  onOrphanedMessage,
}: UseHeldEntryRecoveryProps): void {
  const checkedSessionId = useRef<string | null>(null);
  const openSessionId = useRef<string | null>(null);
  useEffect(() => {
    openSessionId.current = sessionId ?? null;
    return () => {
      openSessionId.current = null;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || !messagesReady || !characterRecord) return;
    if (checkedSessionId.current === sessionId) return;
    // Set before the async check so StrictMode's repeated effect setup cannot start it twice.
    checkedSessionId.current = sessionId;

    // #2236: the same rule as the server's check, so an equip line does not hide the message.
    const { row: last, turnFailed } = newestTurnRow([...messages].reverse());
    const isOpen = (): boolean => openSessionId.current === sessionId;
    if (!last || last.sender !== 'player' || !last.text) {
      // The reply can land after the page asked if the story had ended and before it read the rows.
      if (last?.sender === 'dm' && replyTimeLeft(last.timestamp) > 0) {
        void watchForTheEnd(sessionId, isOpen);
      }
      return;
    }

    if (last.context?.intent === 'dice_roll' && latestUnansweredDmRollRequest(messages)) return;

    const skip = (reason: string): void =>
      logger.info('COMBAT_ENTRY_HOLD_RESUME_SKIPPED', { sessionId, reason });

    /** For a turn that is not awaited here: only its ending is of interest. */
    const watchTurnForTheEnd = (): void =>
      void watchForTheEnd(sessionId, isOpen, {
        timeLeft: replyTimeLeft(last.timestamp),
        untilOver: true,
      });

    /** False when nothing is to be offered: the reply came, the story ended, or the game was left. */
    const noReplyComes = async (): Promise<boolean> => {
      const timeLeft = turnFailed || !last.id ? 0 : replyTimeLeft(last.timestamp);
      if (turnFailed) watchTurnForTheEnd();
      if (timeLeft <= 0) return true;
      logger.info('PLAYER_MESSAGE_REPLY_AWAITED', { sessionId, timeLeft });
      // The stream's writing row shows while this runs.
      const turn = await trackDmWait(awaitTurn(sessionId, last.id!, Date.now() + timeLeft, isOpen));
      if (turn === 'silent') return isOpen();
      if (turn === 'ended') return false;
      readStoryAgain();
      if (turn === 'answered') void watchForTheEnd(sessionId, isOpen);
      else watchTurnForTheEnd();
      return false;
    };

    void (async () => {
      const combat = await readAuthoritativeCombat(sessionId);
      if (
        combat.state === 'combat' &&
        !turnFailed &&
        last.id &&
        replyTimeLeft(last.timestamp) > 0
      ) {
        // #2320: the server can still be at work on this turn. A line of the engine or the DM ends
        // the wait. With neither, nothing came of the message, so it gets the Retry of a story turn.
        if ((await noReplyComes()) && (await playerMessageIsStillNewest(sessionId, last.id))) {
          onOrphanedMessage?.(last);
        }
        return skip('encounter_active');
      }
      if (combat.state !== 'none') {
        if (combat.state === 'unknown') {
          if (last.context?.intent !== 'dice_roll') watchTurnForTheEnd();
          else if (await noReplyComes()) onUnansweredRoll?.(last);
        }
        return skip(combat.state === 'combat' ? 'encounter_active' : 'encounter_unknown');
      }
      const held =
        last.context?.intent === 'dice_roll' ||
        (await checkDeclaredAttack({
          sessionId,
          message: last.text,
          characterRecord,
          recentNarration: recentNarrationFrom(messages.slice(0, messages.indexOf(last))),
        }));
      if (!held) {
        // #265: a plain player message the drop orphaned (not an attack, not a roll). Offer
        // Retry rather than resuming: the player may have moved on. The offer-time
        // newest check below only guards the offer decision; the send-time guard in
        // actualSendMessage re-verifies before the retry fires, so a reply that
        // lands in between can never be answered a second time.
        if (
          last.id &&
          (await noReplyComes()) &&
          (await playerMessageIsStillNewest(sessionId, last.id))
        ) {
          logger.info('ORPHANED_PLAYER_MESSAGE_OFFERED', { sessionId });
          onOrphanedMessage?.(last);
        } else {
          logger.debug('ORPHANED_PLAYER_MESSAGE_OFFER_SKIPPED', {
            sessionId,
            reason: !last.id ? 'missing_id' : 'no_longer_newest',
          });
        }
        return;
      }
      if (last.context?.intent === 'dice_roll' && !(await noReplyComes())) {
        return skip('answered_or_superseded');
      }
      if (!last.id || !(await playerMessageIsStillNewest(sessionId, last.id))) {
        return skip('answered_or_superseded');
      }
      if (last.context?.intent === 'dice_roll' && onUnansweredRoll) {
        onUnansweredRoll(last);
        return;
      }
      logger.info('COMBAT_ENTRY_HOLD_RESUMED', { sessionId });
      watchTurnForTheEnd();
      await resumeTurn(last.text);
    })().catch((error) => {
      logger.warn('COMBAT_ENTRY_HOLD_RESUME_FAILED', { sessionId, error });
      if (last.context?.intent === 'dice_roll') onUnansweredRoll?.(last);
    });
  }, [
    sessionId,
    messagesReady,
    messages,
    characterRecord,
    resumeTurn,
    onUnansweredRoll,
    onOrphanedMessage,
  ]);
}
