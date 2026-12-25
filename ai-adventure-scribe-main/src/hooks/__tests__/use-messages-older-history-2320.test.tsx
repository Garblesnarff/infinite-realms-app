/**
 * #2320 item 2: after the player loads older history, each new DM reply stopped at its first
 * words. The real history and save queue run here on a store that pages as the server does.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useMessageQueue } from '../use-message-queue';
import { useMessages } from '../use-messages';

import type { ChatMessage } from '@/types/game';

type Row = { id: string; message: string; speaker_type: string; sequence_number: number };
const store = vi.hoisted(() => ({ rows: [] as Row[], failOlder: false, failSave: false }));
const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    listSessionMessages: async (_id: string, offset: number, limit: number) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (offset > 0 && store.failOlder) throw new Error('502');
      const newestFirst = [...store.rows].reverse().slice(offset, offset + limit);
      return { messages: newestFirst.reverse(), total: store.rows.length };
    },
    saveSessionMessages: async (_id: string, row: Row) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (store.failSave) throw Object.assign(new Error('refused'), { status: 422 });
      const saved = { ...row, sequence_number: store.rows.length + 1 };
      store.rows.push(saved);
      return { messages: [saved] };
    },
  },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const seed = (count: number): void => {
  store.rows = Array.from({ length: count }, (_, index) => ({
    id: `old-${index + 1}`,
    message: `old line ${index + 1}`,
    speaker_type: index % 2 ? 'dm' : 'player',
    timestamp: new Date(1e12 + index * 1000).toISOString(),
    sequence_number: index + 1,
    context: {},
  }));
};

const row = (id: string, sender: 'dm' | 'player', text: string): ChatMessage =>
  ({ id, sender, text, timestamp: new Date().toISOString() }) as ChatMessage;

const newClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

function openStory(client = newClient()) {
  const { result, unmount } = renderHook(
    () => ({ history: useMessages('session'), queue: useMessageQueue('session') }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const texts = (): string[] => result.current.history.data.map((message) => message.text);
  return {
    unmount,
    texts,
    history: () => result.current.history,
    loadOlder: async (length: number): Promise<void> => {
      await waitFor(() => expect(result.current.history.isFetching).toBe(false));
      act(() => result.current.history.loadMore());
      await waitFor(() => expect(texts()).toHaveLength(length));
    },
    show: (message: ChatMessage): Promise<void> =>
      act(async () => {
        result.current.queue.updateMessage(message);
        await tick();
      }),
    withdraw: (id: string): Promise<void> =>
      act(async () => {
        result.current.queue.removeMessage(id);
        await tick();
      }),
    save: (message: ChatMessage): Promise<void> =>
      act(async () => {
        await result.current.queue.messageMutation.mutateAsync(message).catch(() => undefined);
        await tick(40);
      }),
  };
}

const REPLY = 'The door groans open and a cold wind puts out your torch. What do you do?';

beforeEach(() => {
  store.failOlder = false;
  store.failSave = false;
  seed(120);
});
afterEach(() => vi.restoreAllMocks());

test.each([
  ['no older page', 0],
  ['one older page', 1],
  ['all older pages', 2],
])('a reply that grows is whole after %s', async (_name, pages) => {
  const story = openStory();
  await waitFor(() => expect(story.texts()).toHaveLength(50));
  for (let page = 1; page <= pages; page += 1) await story.loadOlder(Math.min(120, 50 + page * 50));
  const before = story.texts().length;

  await story.save(row('p-new', 'player', 'I open the door'));
  await story.show(row('dm-new', 'dm', 'The'));
  await story.show(row('dm-new', 'dm', 'The door groans'));
  expect(story.texts().slice(-2)).toEqual(['I open the door', 'The door groans']);
  await story.save(row('dm-new', 'dm', REPLY));
  await story.show(row('dm-new', 'dm', REPLY));

  expect(story.texts().slice(-2)).toEqual(['I open the door', REPLY]);
  // The rows that slid out of the newest page stay under the older history.
  if (pages > 0) {
    expect(story.texts()).toHaveLength(before + 2);
    const first = 120 - before + 1;
    expect(story.texts().slice(0, -2)).toEqual(
      Array.from({ length: before }, (_, index) => `old line ${first + index}`),
    );
  }
  story.unmount();
});

test('a withdrawn preview and a refused line leave the story, with older history loaded', async () => {
  const story = openStory();
  await waitFor(() => expect(story.texts()).toHaveLength(50));
  await story.loadOlder(100);

  await story.show(row('preview', 'dm', 'You hit the'));
  expect(story.texts().at(-1)).toBe('You hit the');
  await story.withdraw('preview');
  expect(story.texts().at(-1)).toBe('old line 120');

  store.failSave = true;
  await story.save(row('refused', 'player', 'I jump'));
  expect(story.texts().at(-1)).toBe('old line 120');
  expect(story.texts()).toHaveLength(100);
  story.unmount();
});

test('the story goes on while the older page cannot be read, and a second try reads it', async () => {
  const story = openStory();
  await waitFor(() => expect(story.texts()).toHaveLength(50));
  store.failOlder = true;
  await waitFor(() => expect(story.history().isFetching).toBe(false));
  act(() => story.history().loadMore());
  await waitFor(() => expect(story.history().error).not.toBeNull());

  await story.show(row('dm-new', 'dm', 'The'));
  await story.show(row('dm-new', 'dm', REPLY));
  expect(story.texts().at(-1)).toBe(REPLY);

  store.failOlder = false;
  act(() => story.history().loadMore());
  await waitFor(() => expect(story.texts()[0]).toBe('old line 21'));
  expect(story.texts().at(-1)).toBe(REPLY);
  story.unmount();
});

test('older lines have no hole after the player left the game, and came back within the cache time', async () => {
  const client = newClient(); // the app keeps one client while the player moves between its pages
  const first = openStory(client);
  await waitFor(() => expect(first.texts()).toHaveLength(50));
  await first.loadOlder(100);
  for (let turn = 1; turn <= 5; turn += 1) {
    await first.save(row(`p-${turn}`, 'player', `I act ${turn}`));
    await first.save(row(`dm-${turn}`, 'dm', `It happens ${turn}`));
  }
  first.unmount();
  await tick(30);

  const second = openStory(client);
  await waitFor(() => expect(second.texts().at(-1)).toBe('It happens 5'));
  await second.loadOlder(100);
  await second.loadOlder(130);
  expect(second.texts()).toEqual(store.rows.map((saved) => saved.message));
  second.unmount();
});
