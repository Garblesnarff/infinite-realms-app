/**
 * #2356: the save of a typed message fails three times, and the player presses Retry. The real send
 * handler, message provider and message queue; the server is a list of rows that keeps the first
 * row of an id, as `POST /v1/sessions/:id/messages` does.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useMessageHandlerLogic } from '../use-message-handler-logic';

import type { ChatMessage } from '@/types/game';

import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';

interface Row {
  id: string;
  message: string;
  speaker_type: string;
  context?: Record<string, unknown>;
  sequence_number?: number;
}

const server = vi.hoisted(() => ({
  rows: [] as unknown[],
  /** Saves that fail from now on. */
  failures: 0,
  /** The failed save was stored, and only its answer was lost. */
  storesFirst: false,
}));
const toast = vi.hoisted(() => vi.fn());

vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    listSessionMessages: vi.fn(async () => ({
      messages: (server.rows as Row[]).map((row) => ({ ...row })),
      total: server.rows.length,
    })),
    saveSessionMessages: vi.fn(async (_session: string, body: Row | Row[]) => {
      const rows = server.rows as Row[];
      const sent = Array.isArray(body) ? body : [body];
      const fails = server.failures > 0;
      if (fails) server.failures -= 1;
      if (!fails || server.storesFirst) {
        for (const row of sent) {
          if (!rows.some(({ id }) => id === row.id))
            rows.push({ ...row, sequence_number: rows.length + 1 });
        }
      }
      if (fails) throw Object.assign(new Error('Service unavailable'), { status: 503 });
      return { messages: rows.filter((row) => sent.some(({ id }) => id === row.id)) };
    }),
    getSessionContext: vi.fn(async () => ({})),
    fetchSessionFallenState: vi.fn(async () => null),
    reportClientFailure: vi.fn(),
  },
}));
vi.mock('@/hooks/use-ai-response', () => ({
  combatEndFactsPending: () => false,
  useAIResponse: () => ({
    getAIResponse: vi.fn(async () => ({ text: 'The door groans open.', rollRequests: [] })),
  }),
}));
vi.mock('@/hooks/use-session-story-socket', () => ({ useSessionStorySocket: () => vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u' } }) }));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn(async () => undefined) }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({ processAiResponse: vi.fn(), state: {} }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }), toast }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn(async () => true),
}));

const WORDS = 'I attack the ape';

let handler: ReturnType<typeof useMessageHandlerLogic>;
let onScreen: ChatMessage[];
let notSent: ChatMessage[];
const updateGameSessionState = vi.fn(async () => undefined);
const Game = (): null => {
  const context = useMessageContext();
  onScreen = context.messages;
  notSent = context.failedSends;
  handler = useMessageHandlerLogic({
    sessionId: 's1',
    campaignId: 'c1',
    characterId: 'h1',
    turnCount: 1,
    updateGameSessionState,
  });
  return null;
};
/** Opens the page, or opens it again: nothing of the old page is kept. */
const open = async (): Promise<void> => {
  cleanup();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MessageProvider sessionId="s1">
        <Game />
      </MessageProvider>
    </QueryClientProvider>,
  );
  await wait();
};
/** Longer than the two waits of the queue. */
const wait = (): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
const send = async (text: string): Promise<void> => {
  void handler.handleSendMessage(text).catch(() => undefined);
  await wait();
};
const pressRetry = async (text = WORDS): Promise<void> => {
  void handler.retrySendMessage(text).catch(() => undefined);
  await wait();
};
const story = (messages: ChatMessage[]): string[] =>
  messages.filter(({ sender }) => sender !== 'system').map(({ text }) => text);
const TOLD = 'The door groans open.';

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  // The safety settings are read with it.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({})),
  );
  Object.assign(server, { rows: [], failures: 0, storesFirst: false });
  await open();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['the server is back for the error line', 3, false],
  ['the server is back for Retry only', 6, false],
  ['the words were stored and only the answer was lost', 3, true],
])('Retry leaves the words once, before their reply: %s', async (_name, failures, storesFirst) => {
  Object.assign(server, { failures, storesFirst });
  await send(WORDS);
  expect(notSent.map(({ text }) => text)).toEqual([WORDS]);

  await pressRetry();
  expect(story(onScreen)).toEqual([WORDS, TOLD]);
  expect(notSent).toEqual([]);

  // The next turn is the next good save.
  await send('I look around');
  await open();
  expect(story(onScreen)).toEqual([WORDS, TOLD, 'I look around', TOLD]);
});

it('Retry that fails again and then works leaves the words once', async () => {
  server.failures = 6;
  await send(WORDS);
  server.failures = 6;
  await pressRetry();
  expect(notSent.map(({ text }) => text)).toEqual([WORDS]);
  await pressRetry();
  await open();
  expect(story(onScreen)).toEqual([WORDS, TOLD]);
});

it('words that he changed before he sent them again do not come back', async () => {
  server.failures = 6;
  await send(WORDS);
  await send('I run from the ape');
  await send('I look around');
  await open();
  expect(story(onScreen)).toEqual(['I run from the ape', TOLD, 'I look around', TOLD]);
});

it('the same words in a later turn are a new message', async () => {
  server.failures = 3;
  await send(WORDS);
  await pressRetry();
  await send(WORDS);
  await open();
  expect(story(onScreen)).toEqual([WORDS, TOLD, WORDS, TOLD]);
});

it('promises no automatic retry for the words of the player', async () => {
  server.failures = 6;
  await send(WORDS);
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({
      description: 'Your message was not saved. You can send it again.',
    }),
  );
});
