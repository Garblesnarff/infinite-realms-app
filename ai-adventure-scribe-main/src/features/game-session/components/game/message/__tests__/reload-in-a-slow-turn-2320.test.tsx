/**
 * #2320 item 5: a reload while the DM writes said "The DM could not finish this turn", and Retry
 * then wrote a second reply. The hook, the newest-message rule and the DM wait are real; the server
 * is a list of rows.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { REPLY_MAY_STILL_COME_MS, useHeldEntryRecovery } from '../use-held-entry-recovery';

import type { ChatMessage } from '@/types/game';

import { useDmWaiting } from '@/services/ai/dm-wait';

const server = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  down: false,
  reads: 0,
  combat: { state: 'none' },
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listSessionMessages: async () => {
      server.reads += 1;
      if (server.down) throw new Error('502');
      return { messages: server.rows, total: server.rows.length };
    },
    fetchSessionCompletionState: async () => null,
    fetchSessionFallenState: async () => null,
  },
}));
vi.mock('@/contexts/combat/use-authoritative-combat-sync', () => ({
  readAuthoritativeCombat: async () => server.combat,
}));
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  checkDeclaredAttack: async () => null,
  recentNarrationFrom: () => undefined,
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const NOW = Date.parse('2026-12-25T20:00:00.000Z');
const playerLine = (
  secondsAgo: number | null,
  context: Record<string, unknown> = {},
): ChatMessage =>
  ({
    id: 'player-1',
    sender: 'player',
    text: 'I open the door.',
    context,
    ...(secondsAgo === null ? {} : { timestamp: new Date(NOW - secondsAgo * 1000).toISOString() }),
  }) as ChatMessage;

const onRead = vi.fn();
function reload(messages: ChatMessage[]) {
  const offerRetry = vi.fn();
  const view = renderHook(() => {
    useHeldEntryRecovery({
      sessionId: 'session-1',
      messages,
      messagesReady: true,
      characterRecord: { id: 'hero' },
      resumeTurn: vi.fn(),
      onOrphanedMessage: offerRetry,
      onUnansweredRoll: offerRetry,
    });
    return useDmWaiting();
  });
  return { ...view, offerRetry, isWriting: () => view.result.current };
}
const pass = (seconds: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  server.rows = [{ id: 'player-1', speaker_type: 'player', context: {} }];
  server.down = false;
  server.reads = 0;
  server.combat = { state: 'none' };
  window.addEventListener('session-engine-rows-saved', onRead);
});
afterEach(() => {
  window.removeEventListener('session-engine-rows-saved', onRead);
  vi.useRealTimers();
});

const answer = (): void => {
  server.rows = [...server.rows, { id: 'dm-1', speaker_type: 'dm', context: {} }];
};

test.each([
  ['a plain line', {}],
  ['a dice result', { intent: 'dice_roll', rollRequestId: 'r' }],
])('%s: the DM is shown at work, and the reply comes with no Retry', async (_name, context) => {
  const page = reload([playerLine(20, context)]);
  await pass(1);
  expect(page.isWriting()).toBe(true);
  expect(page.offerRetry).not.toHaveBeenCalled();

  await pass(20);
  server.down = true; // one read fails: that says nothing about the turn
  await pass(6);
  server.down = false;
  answer();
  await pass(6);

  expect(page.isWriting()).toBe(false);
  expect(onRead).toHaveBeenCalledTimes(1);
  await pass(300);
  expect(page.offerRetry).not.toHaveBeenCalled();
  page.unmount();
});

test('no reply comes: Retry is offered two minutes after the message, not after the reload', async () => {
  const page = reload([playerLine(60)]);
  await pass(50);
  expect(page.offerRetry).not.toHaveBeenCalled();
  await pass(20);
  expect(page.offerRetry).toHaveBeenCalledTimes(1);
  expect(page.isWriting()).toBe(false);
  page.unmount();
});

test.each<[string, ChatMessage[]]>([
  ['the message is older than two minutes', [playerLine(REPLY_MAY_STILL_COME_MS / 1000)]],
  ['the message has no time', [playerLine(null)]],
  [
    'the turn has already failed',
    [
      playerLine(5),
      {
        id: 'e',
        sender: 'system',
        text: 'x',
        context: { intent: 'error_recovery' },
      } as ChatMessage,
    ],
  ],
])('Retry is offered at once when %s', async (_name, messages) => {
  const page = reload(messages);
  await pass(0);
  expect(page.offerRetry).toHaveBeenCalledTimes(1);
  expect(page.isWriting()).toBe(false);
  page.unmount();
});

test('a clock that runs ahead does not make the wait longer than two minutes', async () => {
  const page = reload([playerLine(-3600)]);
  await pass(REPLY_MAY_STILL_COME_MS / 1000 + 6);
  expect(page.offerRetry).toHaveBeenCalledTimes(1);
  page.unmount();
});

test('leaving the game ends the reads and the wait', async () => {
  const page = reload([playerLine(1)]);
  await pass(6);
  page.unmount();
  const reads = server.reads;
  await pass(60);
  expect(server.reads).toBe(reads);
  const next = renderHook(() => useDmWaiting());
  expect(next.result.current).toBe(false);
  expect(page.offerRetry).not.toHaveBeenCalled();
  next.unmount();
});
