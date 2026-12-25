/**
 * #2320 item 8: a page that was loaded during the ending turn of a one-shot showed the last page,
 * but not that the story had ended. The chat box stayed open on a closed session, and each line in
 * it cost a turn. The handler and the reload recovery are real; the server is a list of rows and
 * one completion state.
 */
import { act, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { MessageHandler } from '../MessageHandler';

import type { ChatMessage } from '@/types/game';

const server = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  ending: null as { summary: string } | null,
  endingReadsToFail: 0,
  endingReads: 0,
}));
const page = vi.hoisted(() => ({ messages: [] as unknown[], send: vi.fn(async () => {}) }));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listSessionMessages: async () => ({ messages: server.rows, total: server.rows.length }),
    fetchSessionCompletionState: async () => {
      server.endingReads += 1;
      if (server.endingReads <= server.endingReadsToFail) throw new Error('502');
      return server.ending;
    },
  },
}));
vi.mock('@/contexts/combat/use-authoritative-combat-sync', () => ({
  readAuthoritativeCombat: async () => ({ state: 'none' }),
}));
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  checkDeclaredAttack: async () => null,
  recentNarrationFrom: () => undefined,
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// The rest of the turn is not under test: the page has just been loaded and has sent nothing.
vi.mock('../use-message-handler-logic', async () => {
  const { useHeldEntryRecovery } = await import('../use-held-entry-recovery');
  return {
    useMessageHandlerLogic: ({ sessionId }: { sessionId: string }) => {
      useHeldEntryRecovery({
        sessionId,
        messages: page.messages as ChatMessage[],
        messagesReady: true,
        characterRecord: { id: 'hero' },
        resumeTurn: vi.fn(),
      });
      return {
        handleSendMessage: page.send,
        isProcessing: false,
        combatTurnUiState: {},
        terminalDeathState: null,
        campaignCompletedState: null,
      };
    },
  };
});

const NOW = Date.parse('2026-12-25T20:00:00.000Z');
const line = (id: string, sender: 'player' | 'dm', secondsAgo: number): ChatMessage =>
  ({
    id,
    sender,
    text: 'I give the crown back.',
    context: {},
    timestamp: new Date(NOW - secondsAgo * 1000).toISOString(),
  }) as ChatMessage;
const pass = (seconds: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  });
const replyIsSaved = (): void => {
  server.rows = [...server.rows, { id: 'dm-1', speaker_type: 'dm', context: {} }];
};

const onSheetRead = vi.fn();
function loadPage(): {
  ended: ReturnType<typeof vi.fn>;
  type: () => Promise<void>;
  leave: () => void;
} {
  const ended = vi.fn();
  let send: (text: string) => Promise<void> = async () => {};
  const view = render(
    <MessageHandler
      sessionId="session-1"
      campaignId="camp-1"
      characterId="hero"
      turnCount={3}
      updateGameSessionState={vi.fn(async () => {})}
      onCampaignCompletedStateChange={ended}
    >
      {(handler) => {
        send = handler.handleSendMessage;
        return null;
      }}
    </MessageHandler>,
  );
  return { ended, type: () => act(() => send('What now?')), leave: view.unmount };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  page.messages = [line('player-1', 'player', 20)];
  server.rows = [{ id: 'player-1', speaker_type: 'player', context: {} }];
  server.ending = null;
  server.endingReads = 0;
  server.endingReadsToFail = 0;
  window.addEventListener('character-state-updated', onSheetRead);
});
afterEach(() => {
  window.removeEventListener('character-state-updated', onSheetRead);
  vi.useRealTimers();
});

const ENDING = expect.objectContaining({
  sessionId: 'session-1',
  summary: 'The crown is back.',
});

test.each([
  ['the end is read at once', 0],
  ['the first reads of the end fail', 2],
])('the reply ends the story, and nothing more is sent: %s', async (_name, failures) => {
  server.endingReadsToFail = failures;
  const game = loadPage();
  await pass(6);
  expect(game.ended).not.toHaveBeenCalledWith(ENDING);

  server.ending = { summary: 'The crown is back.' };
  replyIsSaved();
  await pass(6 + failures * 5);

  expect(game.ended).toHaveBeenLastCalledWith(ENDING);
  expect(onSheetRead).toHaveBeenCalledTimes(1);
  await game.type();
  expect(page.send).not.toHaveBeenCalled();
  game.leave();
});

test('the reply was saved just before the page read its rows', async () => {
  page.messages = [line('player-1', 'player', 20), line('dm-1', 'dm', 1)];
  server.ending = { summary: 'The crown is back.' };
  const game = loadPage();
  await pass(1);
  expect(game.ended).toHaveBeenLastCalledWith(ENDING);
  game.leave();
});

test('a reply that does not end the story leaves the chat box open', async () => {
  const game = loadPage();
  replyIsSaved();
  await pass(12);
  expect(server.endingReads).toBe(1);
  expect(game.ended).not.toHaveBeenCalledWith(ENDING);
  expect(onSheetRead).not.toHaveBeenCalled();
  await game.type();
  expect(page.send).toHaveBeenCalledTimes(1);
  game.leave();
});

test('an old story asks nothing, and a game that was left stops asking', async () => {
  page.messages = [line('dm-0', 'dm', 3600)];
  const old = loadPage();
  await pass(12);
  expect(server.endingReads).toBe(0);
  old.leave();

  page.messages = [line('dm-1', 'dm', 1)];
  server.endingReadsToFail = 99;
  const left = loadPage();
  await pass(6);
  left.leave();
  const reads = server.endingReads;
  await pass(60);
  expect(server.endingReads).toBe(reads);
});
