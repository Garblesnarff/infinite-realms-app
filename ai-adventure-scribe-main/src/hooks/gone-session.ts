import { useSyncExternalStore } from 'react';

import { userDataApi } from '@/services/user-data-api';

/**
 * #2320: the session of the open game that this account does not have: it was deleted, or it is
 * another account's. `GameContent` shows that in place of the game.
 */
let goneSessionId: string | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = (): string | null => goneSessionId;

export function useGoneSessionId(): string | null {
  return useSyncExternalStore(subscribe, read, read);
}

export function noteGoneSession(sessionId: string): void {
  goneSessionId = sessionId;
  listeners.forEach((listener) => listener());
}

/** A game that opens reads its session again, so what an earlier link found is not true any more. */
export function forgetGoneSession(): void {
  if (goneSessionId === null) return;
  goneSessionId = null;
  listeners.forEach((listener) => listener());
}

/** The most rows that `GET /v1/sessions` gives. */
const LIST_LIMIT = 100;

/**
 * Called when the read of a session failed. `GET /v1/sessions/:id` answers 404 also when its own
 * read failed, so a 404 alone proves nothing. The list of the same campaign does: it fails with the
 * database, and a list that is not full and does not hold the session says that it is gone.
 */
export async function noteIfSessionIsGone(
  error: unknown,
  { sessionId, campaignId }: { sessionId: string; campaignId: string },
): Promise<boolean> {
  if ((error as { status?: unknown } | null)?.status !== 404) return false;
  try {
    const sessions = await userDataApi.listSessions({ campaignId, limit: LIST_LIMIT });
    if (!Array.isArray(sessions) || sessions.length >= LIST_LIMIT) return false;
    if (sessions.some((session) => session.id === sessionId)) return false;
  } catch {
    return false;
  }
  noteGoneSession(sessionId);
  return true;
}
