/**
 * #2320 item 8: a page that was loaded during the ending turn of a one-shot showed the last page,
 * but not that the story had ended. The chat box stayed open on a closed session, and each line in
 * it cost a turn. The handler and the reload recovery are real; the server is a list of rows and
 * one completion state.
 */
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { MessageHandler } from '../MessageHandler';

import type { ChatMessage } from '@/types/game';

const server = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  ending: null as { summary: string } | null,
  fallen: false,
  combat: 'none',
  declaredAttack: false,
  endingReadsToFail: 0,
  endingReads: 0,
}));
const page = vi.hoisted(() => ({
  messages: [] as unknown[],
  send: vi.fn(async () => {}),
  offerRetry: vi.fn(),
  writing: false,
}));

vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listSessionMessages: async () => ({ messages: server.rows, total: server.rows.length }),
    fetchSessionCompletionState: async () => {
      server.endingReads += 1;
      if (server.endingReads <= server.endingReadsToFail) throw new Error('502');
      return server.ending;
    },
    fetchSessionFallenState: async () => (server.fallen ? { characterId: 'hero' } : null),
  },
}));
vi.mock('@/contexts/combat/use-authoritative-combat-sync', () => ({
  readAuthoritativeCombat: async () => ({ state: server.combat }),
}));
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  checkDeclaredAttack: async () => (server.declaredAttack ? {} : null),
  recentNarrationFrom: () => undefined,
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// The rest of the turn is not under test: the page has just been loaded and has sent nothing.
vi.mock('../use-message-handler-logic', async () => {
  const { useDmWaiting } = await import('@/services/ai/dm-wait');
  const { useHeldEntryRecovery } = await import('../use-held-entry-recovery');
  return {
    useMessageHandlerLogic: ({ sessionId }: { sessionId: string }) => {
      useHeldEntryRecovery({
        sessionId,
        messages: page.messages as ChatMessage[],
        messagesReady: true,
        characterRecord: { id: 'hero' },
        resumeTurn: vi.fn(),
        onOrphanedMessage: page.offerRetry,
        onUnansweredRoll: page.offerRetry,
      });
      page.writing = useDmWaiting();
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
/** How many saved rows each read of the story found. */
const storyReads: number[] = [];
const onStoryRead = (): void => void storyReads.push(server.rows.length);
function loadPage(): {
  ended: ReturnType<typeof vi.fn>;
  fell: ReturnType<typeof vi.fn>;
  type: () => Promise<void>;
  leave: () => void;
} {
  const ended = vi.fn();
  const fell = vi.fn();
  let send: (text: string) => Promise<void> = async () => {};
  const view = render(
    <MessageHandler
      sessionId="session-1"
      campaignId="camp-1"
      characterId="hero"
      turnCount={3}
      updateGameSessionState={vi.fn(async () => {})}
      onCampaignCompletedStateChange={ended}
      onTerminalDeathStateChange={fell}
    >
      {(handler) => {
        send = handler.handleSendMessage;
        return null;
      }}
    </MessageHandler>,
  );
  return { ended, fell, type: () => act(() => send('What now?')), leave: view.unmount };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  page.messages = [line('player-1', 'player', 20)];
  server.rows = [{ id: 'player-1', speaker_type: 'player', context: {} }];
  server.ending = null;
  server.endingReads = 0;
  server.endingReadsToFail = 0;
  server.fallen = false;
  server.combat = 'none';
  server.declaredAttack = false;
  storyReads.length = 0;
  window.addEventListener('session-engine-rows-saved', onStoryRead);
  window.addEventListener('character-state-updated', onSheetRead);
});
afterEach(() => {
  window.removeEventListener('session-engine-rows-saved', onStoryRead);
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

/** The engine's own line of the ending: it is saved with the ending, before the DM's reply. */
const endingLineIsSaved = (): void => {
  server.rows = [
    ...server.rows,
    { id: 'end', speaker_type: 'system', context: { intent: 'campaign_ending' } },
  ];
};
const FORCED = 'The Doom Clock reached 6 of 6 — the adventure ends.';

test.each([
  ['the DM declared the ending', 'The crown is back.'],
  ['the engine forced the ending', FORCED],
])('the server withholds the last page: %s', async (_name, summary) => {
  const game = loadPage();
  await pass(6);
  expect(page.writing).toBe(true);

  server.ending = { summary };
  endingLineIsSaved();
  await pass(6);

  expect(game.ended).toHaveBeenLastCalledWith(
    expect.objectContaining({ sessionId: 'session-1', summary }),
  );
  expect(page.writing).toBe(false);
  expect(onSheetRead).toHaveBeenCalledTimes(1);
  await game.type();
  expect(page.send).not.toHaveBeenCalled();
  const reads = server.endingReads;
  await pass(300);
  expect(page.offerRetry).not.toHaveBeenCalled();
  expect(server.endingReads).toBe(reads);
  game.leave();
});

test('the last page that is saved a moment after the ending is read too', async () => {
  const game = loadPage();
  server.ending = { summary: 'The crown is back.' };
  endingLineIsSaved();
  await pass(6);
  expect(game.ended).toHaveBeenLastCalledWith(ENDING);
  replyIsSaved();
  await pass(6);
  expect(storyReads).toEqual([2, 3]);
  game.leave();
});

test.each([
  ['before the reply, which is withheld', []],
  ['and its own reply is saved first', [{ id: 'dm-2', speaker_type: 'dm', context: {} }]],
])('the player types a new line %s', async (_name, laterRows) => {
  const game = loadPage();
  server.rows = [
    ...server.rows,
    { id: 'player-2', speaker_type: 'player', context: {} },
    ...laterRows,
  ];
  await pass(12);
  expect(page.writing).toBe(false);
  expect(game.ended).not.toHaveBeenCalledWith(ENDING);

  server.ending = { summary: 'The crown is back.' };
  await pass(6);
  expect(game.ended).toHaveBeenLastCalledWith(ENDING);
  await game.type();
  expect(page.send).not.toHaveBeenCalled();
  game.leave();
});

test('an engine result of the turn is saved long before the ending', async () => {
  const game = loadPage();
  server.rows = [
    ...server.rows,
    { id: 'burn', speaker_type: 'system', context: { engineCards: [{ kind: 'damage' }] } },
  ];
  await pass(12);
  server.ending = { summary: FORCED };
  await pass(6);
  expect(game.ended).toHaveBeenLastCalledWith(expect.objectContaining({ summary: FORCED }));
  game.leave();
});

test.each([
  ['the line reads as an attack and is sent again', { declaredAttack: true }],
  ['the fight cannot be read', { combat: 'unknown' }],
])('the ending is seen when %s', async (_name, state) => {
  Object.assign(server, state);
  const game = loadPage();
  await pass(6);
  server.ending = { summary: 'The crown is back.' };
  await pass(6);
  expect(game.ended).toHaveBeenLastCalledWith(ENDING);
  game.leave();
});

const FALLEN = expect.objectContaining({ state: 'party_defeated' });

test.each([
  ['and the one-shot is complete, no reply', { summary: 'The crown is lost.' }, false],
  ['and the one-shot is complete, with a reply', { summary: 'The crown is lost.' }, true],
  ['and the story has no ending, no reply', null, false],
])('the hero dies in that turn %s', async (_name, ending, reply) => {
  const game = loadPage();
  await pass(6);
  server.fallen = true;
  server.ending = ending;
  if (reply) replyIsSaved();
  await pass(6);
  // The same screen as after a second reload: the fall, not the completion.
  expect(game.fell).toHaveBeenLastCalledWith(FALLEN);
  expect(game.ended).not.toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1' }));
  expect(page.writing).toBe(false);
  await pass(300);
  expect(page.offerRetry).not.toHaveBeenCalled();
  game.leave();
});

test.each([
  ['no reply comes', false, 1],
  ['the player types a new line', true, 0],
])(
  'a turn that is not an ending, %s: the reads stop with the time',
  async (_name, typed, retries) => {
    const game = loadPage();
    if (typed) {
      server.rows = [...server.rows, { id: 'player-2', speaker_type: 'player', context: {} }];
    }
    await pass(110);
    expect(page.offerRetry).toHaveBeenCalledTimes(retries);
    const reads = server.endingReads;
    await pass(600);
    expect(server.endingReads).toBe(reads);
    expect(game.ended).not.toHaveBeenCalledWith(ENDING);
    expect(game.fell).not.toHaveBeenCalledWith(FALLEN);
    expect(onSheetRead).not.toHaveBeenCalled();
    await game.type();
    expect(page.send).toHaveBeenCalledTimes(1);
    game.leave();
  },
);
