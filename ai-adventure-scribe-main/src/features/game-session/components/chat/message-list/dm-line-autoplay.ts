import { useEffect } from 'react';

import { planHasPaidFeatures } from '../../../../../../shared/plan-features';

import type { NarrationSegment } from '@/hooks/use-ai-response';
import type { ChatMessage } from '@/types/game';

import { useVoiceContext } from '@/contexts/VoiceContext';

/** Same flag use-progressive-voice stores. '0' means the player turned narration off. */
export const NARRATION_ENABLED_KEY = 'progressive-voice-enabled';

/** The Listen control. A click here is the gesture that creates the audio element. */
export const LISTEN_BUTTON_LABEL = 'Listen to this message';

export type AutoplayVoiceAction = 'wait' | 'standard' | 'premium';

/**
 * What auto-play may do for this account.
 * A paid plan (Legend, enterprise, playtest) keeps the stored mode, so a missing
 * key stays on metered premium. Every other known plan is forced to Standard
 * before play, which is the free in-browser voice. A plan that has not loaded
 * waits: writing Standard then would stick a Legend account on Kokoro, and
 * playing now would bill them.
 */
export function autoplayVoiceAction(input: {
  authPresent: boolean;
  plan: string | null;
  planLoading: boolean;
}): AutoplayVoiceAction {
  if (!input.authPresent) return 'standard';
  if (input.planLoading || input.plan == null) return 'wait';
  return planHasPaidFeatures(input.plan) ? 'premium' : 'standard';
}

/**
 * The newest DM line that was not already on screen. Older lines are left alone,
 * so a reload does not read history and a player or companion line never starts audio.
 */
export function newestDmLineToSpeak(
  messages: readonly ChatMessage[],
  seenIds: ReadonlySet<string>,
  hidden?: ReadonlySet<ChatMessage>,
): ChatMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.sender !== 'dm') continue;
    // A withheld roll reply is not on screen. Skip it and keep looking.
    if (hidden?.has(message)) continue;
    // A DM line with no id cannot be marked spoken. Do not fall through to an older line.
    if (!message.id || seenIds.has(message.id)) return null;
    return message;
  }
  return null;
}

export function rememberMessageIds(
  messages: readonly ChatMessage[],
  seenIds: Set<string>,
  hidden?: ReadonlySet<ChatMessage>,
): void {
  for (const message of messages) {
    if (!message.id || hidden?.has(message)) continue;
    seenIds.add(message.id);
  }
}

/** Click target, including a text node inside the Listen button. */
export function clickTargetElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

export function isNarrationTurnedOff(): boolean {
  try {
    return window.localStorage.getItem(NARRATION_ENABLED_KEY) === '0';
  } catch {
    return false;
  }
}

type AutoplayPlayer = (
  messageId: string,
  text: string,
  narrationSegments?: NarrationSegment[],
) => void;

let player: AutoplayPlayer | null = null;
let playerCount = 0;
let queued: Parameters<AutoplayPlayer> | null = null;

/**
 * VoiceProvider's playMessage, registered by each DM row. Rows share one function.
 * Unmounting a single row must not drop it while another row is still on screen.
 */
export function registerDmAutoplayPlayer(play: AutoplayPlayer): () => void {
  playerCount += 1;
  player = play;
  if (queued) {
    const pending = queued;
    queued = null;
    play(...pending);
  }
  return () => {
    playerCount -= 1;
    if (playerCount === 0) {
      player = null;
      // A line queued for this session must not play in the next session's first row.
      queued = null;
    }
  };
}

export function requestDmAutoplay(
  messageId: string,
  text: string,
  narrationSegments?: NarrationSegment[],
): void {
  if (player) {
    player(messageId, text, narrationSegments);
    return;
  }
  queued = [messageId, text, narrationSegments];
}

/** The chat host unmounted. Drop a line that no row has played yet. */
export function clearQueuedDmAutoplay(): void {
  queued = null;
}

export function resetDmAutoplayBridgeForTests(): void {
  player = null;
  playerCount = 0;
  queued = null;
}

/** The row under each DM message registers the one playMessage from VoiceProvider. */
export function useRegisterDmAutoplay(): void {
  const { playMessage } = useVoiceContext();
  useEffect(() => registerDmAutoplayPlayer(playMessage), [playMessage]);
}
