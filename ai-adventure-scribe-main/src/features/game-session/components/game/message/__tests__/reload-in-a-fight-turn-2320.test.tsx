/**
 * #2320: a reload during a turn in a fight showed the player's line and nothing else. The hook, the
 * newest-message rule and the DM wait are real; the server is a list of rows.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useHeldEntryRecovery } from '../use-held-entry-recovery';

import type { ChatMessage } from '@/types/game';

import { useDmWaiting } from '@/services/ai/dm-wait';

const server = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listSessionMessages: async () => ({ messages: server.rows, total: server.rows.length }),
    fetchSessionCompletionState: async () => null,
    fetchSessionFallenState: async () => null,
  },
}));
vi.mock('@/contexts/combat/use-authoritative-combat-sync', () => ({
  readAuthoritativeCombat: async () => ({ state: 'combat', combat: { encounter: { id: 'e' } } }),
}));
const checkDeclaredAttack = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  checkDeclaredAttack,
  recentNarrationFrom: () => undefined,
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const NOW = Date.parse('2026-12-26T20:00:00.000Z');
const FAILED = { id: 'x', sender: 'system', text: 'x', context: { intent: 'error_recovery' } };

function reload(secondsAgo: number, behind: unknown[] = []) {
  const line = {
    id: 'player-1',
    sender: 'player',
    text: 'I swing at the goblin.',
    context: {},
    timestamp: new Date(NOW - secondsAgo * 1000).toISOString(),
  };
  const messages = [line, ...behind] as ChatMessage[];
  const offerRetry = vi.fn();
  const resumeTurn = vi.fn();
  const view = renderHook(() => {
    useHeldEntryRecovery({
      sessionId: 'session-1',
      messages,
      messagesReady: true,
      characterRecord: { id: 'hero' },
      resumeTurn,
      onOrphanedMessage: offerRetry,
      onUnansweredRoll: offerRetry,
    });
    return useDmWaiting();
  });
  return { ...view, offerRetry, resumeTurn, isWriting: () => view.result.current };
}
const pass = (seconds: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  });
const readAgain = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  server.rows = [{ id: 'player-1', speaker_type: 'player', context: {} }];
  window.addEventListener('session-engine-rows-saved', readAgain);
});
afterEach(() => {
  window.removeEventListener('session-engine-rows-saved', readAgain);
  vi.useRealTimers();
});

test.each<[string, Record<string, unknown>]>([
  [
    'an engine line',
    { id: 'e-1', speaker_type: 'system', context: { combatEncounterId: 'e', actionId: 'a' } },
  ],
  ['the DM', { id: 'dm-1', speaker_type: 'dm', context: {} }],
])('the turn is shown at work until %s comes, and no Retry follows', async (_name, row) => {
  const page = reload(20);
  await pass(1);
  expect(page.isWriting()).toBe(true);

  server.rows = [...server.rows, row];
  await pass(6);
  expect(page.isWriting()).toBe(false);
  expect(readAgain).toHaveBeenCalled();
  await pass(300);
  expect(page.offerRetry).not.toHaveBeenCalled();
  page.unmount();
});

test('nothing came of the message: Retry after two minutes, and never by itself', async () => {
  const page = reload(20);
  await pass(95);
  expect(page.isWriting()).toBe(true);
  expect(page.offerRetry).not.toHaveBeenCalled();
  await pass(12);
  expect(page.isWriting()).toBe(false);
  expect(page.offerRetry).toHaveBeenCalledTimes(1);
  // The fight owns its turns: an attack is not declared again on its own.
  expect(page.resumeTurn).not.toHaveBeenCalled();
  expect(checkDeclaredAttack).not.toHaveBeenCalled();
  page.unmount();
});

test.each<[string, number, unknown[]]>([
  ['the message is old', 600, []],
  ['the turn has failed already', 5, [FAILED]],
])('nothing is shown at work when %s', async (_name, secondsAgo, behind) => {
  const page = reload(secondsAgo, behind);
  await pass(1);
  expect(page.isWriting()).toBe(false);
  expect(page.offerRetry).not.toHaveBeenCalled();
  page.unmount();
});
