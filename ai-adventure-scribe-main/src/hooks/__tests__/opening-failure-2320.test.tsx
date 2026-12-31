/**
 * #2320: the first DM call of a new game fails. The real history, save queue and opening hook run
 * here on a store that keeps what the client sends, as the server does.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useOpeningFailure } from '../opening-failure';
import { useInitialGreeting } from '../use-initial-greeting';
import { useMessageQueue } from '../use-message-queue';
import { useMessages } from '../use-messages';

import {
  DmProviderKeyLimitError,
  QuotaExceededError,
  SessionExpiredError,
} from '@/infrastructure/api/rest-client';

type Row = Record<string, unknown> & { id: string; message: string };
const fake = vi.hoisted(() => ({
  rows: [] as Row[],
  opening: (): unknown => null,
  asked: 0,
}));

vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    listSessionMessages: async (_id: string, offset: number, limit: number) => ({
      messages: [...fake.rows]
        .reverse()
        .slice(offset, offset + limit)
        .reverse(),
      total: fake.rows.length,
    }),
    saveSessionMessages: async (_id: string, row: Row) => {
      fake.rows.push({ ...row, sequence_number: fake.rows.length + 1 });
      return { messages: [row] };
    },
    listMemories: async () => [],
    getCharacter: async () => ({ id: 'hero', name: 'Brannoc' }),
    getCampaign: async () => ({ id: 'campaign', name: "The Gardener's Heir" }),
  },
}));
vi.mock('@/services/ai-service', () => ({
  AIService: {
    generateOpeningMessage: async () => {
      fake.asked += 1;
      return fake.opening();
    },
  },
}));
vi.mock('@/services/session-trackers', () => ({ fetchSessionTrackers: async () => [] }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const SCENE =
  'Rain runs down the glass of the greenhouse as the old gardener puts a key in your hand.';
const FORMER_TEXT =
  'You find yourself standing at the threshold of adventure. The world stretches before you, full of mysteries waiting to be uncovered. What do you do?';
const scene = (): unknown => ({ text: SCENE, options: [] });

function openGame() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(
    () => {
      const history = useMessages('session');
      const queue = useMessageQueue('session');
      const opening = useInitialGreeting({
        sessionId: 'session',
        sessionData: { turn_count: 0, starter_campaign_id: 'gardener', session_number: 1 },
        characterId: 'hero',
        campaignId: 'campaign',
        messages: history.data,
        messagesLoading: history.isLoading,
        onGreetingGenerated: async (message) => {
          await queue.messageMutation.mutateAsync(message);
        },
      });
      return { story: history.data.map((row) => row.text), opening, reason: useOpeningFailure() };
    },
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

beforeEach(() => {
  fake.rows = [];
  fake.asked = 0;
  fake.opening = scene;
});
afterEach(() => vi.restoreAllMocks());

const RESET = '2026-12-26T00:00:00.000Z';
const resetText = new Date(RESET).toLocaleString(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

test.each<[string, () => Error, string]>([
  ['the daily limit', () => new QuotaExceededError('API 402', RESET), `It resets ${resetText}.`],
  ['a limit without a time', () => new QuotaExceededError('API 402'), "today's story turn limit"],
  [
    'an outage',
    () => new DmProviderKeyLimitError('llm_generate_unavailable'),
    'The storyteller did not answer.',
  ],
  ['no network', () => new TypeError('Failed to fetch'), 'The connection was lost.'],
  ['an expired sign-in', () => new SessionExpiredError(), 'sign in again'],
  ['anything else', () => new Error('x is undefined'), 'could not write the opening scene'],
])('says why, saves nothing, and Try again brings the scene: %s', async (_name, error, words) => {
  fake.opening = () => {
    throw error();
  };
  const game = openGame();

  await waitFor(() => expect(game.result.current.reason).toContain(words));
  expect(game.result.current.reason).not.toMatch(/undefined|API|402/);
  // The start screen stays up: it holds the reason and the button.
  expect(game.result.current.opening.isGenerating).toBe(true);
  expect(fake.rows).toEqual([]);

  fake.opening = scene;
  act(() => game.result.current.opening.retry());
  await waitFor(() => expect(game.result.current.story).toEqual([SCENE]));
  await waitFor(() => expect(game.result.current.opening.isGenerating).toBe(false));
  expect(game.result.current.reason).toBeNull();
  game.unmount();
});

test('a later visit asks for the scene again, and does not open with the old reason', async () => {
  fake.opening = () => {
    throw new DmProviderKeyLimitError('llm_generate_unavailable');
  };
  const first = openGame();
  await waitFor(() => expect(first.result.current.reason).not.toBeNull());
  first.unmount();

  fake.opening = scene;
  const later = openGame();
  expect(later.result.current.reason).toBeNull();
  await waitFor(() => expect(later.result.current.story).toEqual([SCENE]));
  expect(fake.asked).toBe(2);
  later.unmount();
});

const stored = (id: string, speaker_type: string, message: string): Row => ({
  id,
  speaker_type,
  message,
  timestamp: '2026-12-24T00:00:00.000Z',
  sequence_number: 1,
  context: { location: null, intent: null },
});

test('a story that holds only the former fixed text gets its opening', async () => {
  fake.rows = [stored('old', 'dm', FORMER_TEXT)];
  const game = openGame();

  await waitFor(() => expect(game.result.current.story).toContain(SCENE));
  expect(fake.asked).toBe(1);
  game.unmount();
});

test.each([
  ['the player has answered the fixed text', [FORMER_TEXT, 'I look around.']],
  ['it has a scene of its own', [SCENE]],
])('no second opening when %s', async (_name, texts) => {
  fake.rows = texts.map((text, index) => stored(`row-${index}`, index ? 'player' : 'dm', text));
  const game = openGame();

  await waitFor(() => expect(game.result.current.story).toHaveLength(texts.length));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(fake.asked).toBe(0);
  game.unmount();
});
