import { useSyncExternalStore } from 'react';

import {
  DmProviderKeyLimitError,
  isNetworkError,
  QuotaExceededError,
  SESSION_EXPIRED_MESSAGE,
  SessionExpiredError,
} from '@/infrastructure/api/rest-client';

/**
 * #2320: why the opening scene did not come, in the player's words. The start screen
 * (`GameMainContent`) shows it with "Try again". Null while there is nothing to say.
 */
let reason: string | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = (): string | null => reason;

export function setOpeningFailure(next: string | null): void {
  if (reason === next) return;
  reason = next;
  listeners.forEach((listener) => listener());
}

export function useOpeningFailure(): string | null {
  return useSyncExternalStore(subscribe, read, read);
}

/** The limit names its end in the player's own time zone; the time is the server's. */
function limitReason(resetAt?: string): string {
  const reset = resetAt ? new Date(resetAt) : null;
  if (!reset || Number.isNaN(reset.getTime())) return "You've reached today's story turn limit.";
  const when = reset.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  return `You've reached today's story turn limit. It resets ${when}. Open this adventure again after that, and your story starts.`;
}

export function openingFailureReason(error: unknown): string {
  if (error instanceof QuotaExceededError) return limitReason(error.resetAt);
  if (error instanceof SessionExpiredError) return `${SESSION_EXPIRED_MESSAGE}.`;
  if (error instanceof DmProviderKeyLimitError)
    return 'The storyteller did not answer. Your hero is saved.';
  if (isNetworkError(error)) return 'The connection was lost. Your hero is saved.';
  return 'The storyteller could not write the opening scene. Your hero is saved.';
}
