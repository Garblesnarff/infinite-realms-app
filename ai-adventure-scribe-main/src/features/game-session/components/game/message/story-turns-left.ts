import { useCallback, useEffect, useRef, useState } from 'react';

import { quotaExceededMessage } from './use-message-handler-logic';
import { STORY_TURN_SETTLED_EVENT } from './use-message-send-queue';

import { useOptionalAuth } from '@/contexts/AuthContext';
import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';

/** #2321: what the server says is left of the player's daily story turns. */
export interface StoryTurnsLeft {
  plan: 'free' | 'pro';
  remaining: number;
  resetAt: string;
}

/** The game speaks about the limit from this many turns on. */
const FIRST_NOTICE_AT = 3;
/**
 * The server counts this read in the same per-minute limit as the DM's turns (10 for a free
 * player), so a player who changes tabs often must not use it up.
 */
export const FOCUS_READ_GAP_MS = 20_000;
/** After the reset time, when the server's clock is behind this one. */
const RESET_RETRY_MS = 60_000;

/** The `GET /v1/llm/quota` body. Null for a tester or enterprise plan, and for a body with no count. */
export function storyTurnsFromQuota(body: unknown): StoryTurnsLeft | null {
  const { plan, remaining, resetAt } = (body ?? {}) as Record<string, unknown>;
  const name = typeof plan === 'string' ? plan.toLowerCase() : '';
  if (name !== 'free' && name !== 'pro') return null;
  if (typeof remaining !== 'number' || !Number.isInteger(remaining) || remaining < 0) return null;
  if (typeof resetAt !== 'string') return null;
  return { plan: name, remaining, resetAt };
}

/**
 * The one line by the message box; null while there is nothing to say.
 *
 * One request to the DM is one unit. A roll that the DM asks for is answered in a second request.
 * A written action in a fight is read by the DM, resolved by the engine, and then told in a second
 * request; a die that the engine asks for costs nothing by itself.
 */
export function storyTurnsLine(
  turns: StoryTurnsLeft | null,
  now: { inFight: boolean; rollWaiting: boolean },
): string | null {
  if (!turns || turns.remaining > FIRST_NOTICE_AT) return null;
  if (turns.remaining > 1) return `${turns.remaining} story turns left today`;
  if (turns.remaining === 1) {
    if (now.rollWaiting) return '1 story turn left today';
    return now.inFight
      ? '1 story turn left today. A written action can need 2.'
      : '1 story turn left today. If the DM asks for a roll, you need 2.';
  }
  const limit = quotaExceededMessage(turns.resetAt);
  // Short in a fight: the action bar stands there too, and a small phone has no room for both.
  if (now.inFight) {
    const [reached] = limit.split(' Send your message');
    return now.rollWaiting ? reached : `${reached} Attack, Move and End turn still work.`;
  }
  return turns.plan === 'free'
    ? limit
    : limit.replace(', or upgrade to Legend on your Account page for higher limits', '');
}

/** What the refusal by the message box says while the line at 0 stands above it. */
export const NO_TURN_LEFT_MESSAGE = 'No story turn was left for this message.';

/**
 * The refusal of a turn has the words of the line at 0. The line knows the player's plan and the
 * fight, so it keeps them, and the refusal by the Retry button gets short.
 */
export function refusalUnderLine(
  sendError: string | null,
  turns: StoryTurnsLeft | null,
): string | null {
  if (!sendError || turns?.remaining !== 0) return sendError;
  return sendError.replace(quotaExceededMessage(turns.resetAt), NO_TURN_LEFT_MESSAGE);
}

/**
 * Reads the count when the game opens, when a turn is over (answered, refused or failed), when the
 * player comes back to this tab, and at the reset. Null while the count is not known.
 */
export function useStoryTurnsLeft(openingScene: boolean): StoryTurnsLeft | null {
  const auth = useOptionalAuth();
  const userId = auth?.user?.id;
  const [turns, setTurns] = useState<StoryTurnsLeft | null>(null);
  const lastRead = useRef({ number: 0, at: 0 });
  const authNow = useRef(auth);
  authNow.current = auth;

  const read = useCallback(async (): Promise<void> => {
    const number = lastRead.current.number + 1;
    lastRead.current = { number, at: Date.now() };
    let next: StoryTurnsLeft | null = null;
    let plan: unknown;
    try {
      const response = await fetchWithAuth('/v1/llm/quota', { retryBudgetMs: 0 });
      if (response.ok) {
        const body = await response.json();
        next = storyTurnsFromQuota(body);
        plan = body?.plan;
      }
    } catch (error) {
      logger.warn('STORY_TURNS_LEFT_READ_FAILED', { error });
    }
    // An older answer can come after a newer one.
    if (lastRead.current.number !== number) return;
    setTurns(next);
    // #2393: he paid on another device, or Legend ended. The voice and the gates follow the plan of
    // the sign-in, so that one is read again, only when it is another one.
    const known = authNow.current?.userPlan;
    if (plan && known && plan !== known) void authNow.current?.refreshUserPlan();
  }, []);

  useEffect(() => {
    // The opening scene is a unit too: its end is the first read.
    if (!userId || openingScene) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readNow = (): void => {
      clearTimeout(timer);
      void read();
    };
    // Coming back to a tab fires both events; the timer makes them one read.
    const readOnReturn = (): void => {
      if (document.visibilityState === 'hidden') return;
      clearTimeout(timer);
      timer = setTimeout(
        () => void read(),
        Math.max(0, lastRead.current.at + FOCUS_READ_GAP_MS - Date.now()),
      );
    };
    readNow();
    window.addEventListener(STORY_TURN_SETTLED_EVENT, readNow);
    window.addEventListener('focus', readOnReturn);
    document.addEventListener('visibilitychange', readOnReturn);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(STORY_TURN_SETTLED_EVENT, readNow);
      window.removeEventListener('focus', readOnReturn);
      document.removeEventListener('visibilitychange', readOnReturn);
      // An answer for this player must not land for the next one.
      lastRead.current.number += 1;
      setTurns(null);
    };
  }, [userId, openingScene, read]);

  useEffect(() => {
    if (!turns || turns.remaining > FIRST_NOTICE_AT) return;
    const untilReset = new Date(turns.resetAt).getTime() - Date.now();
    if (Number.isNaN(untilReset)) return;
    const timer = setTimeout(
      () => void read(),
      untilReset > 0 ? untilReset + 1000 : RESET_RETRY_MS,
    );
    return () => clearTimeout(timer);
  }, [turns, read]);

  return turns;
}
