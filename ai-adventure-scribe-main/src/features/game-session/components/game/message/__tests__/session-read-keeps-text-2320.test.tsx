import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ChatInput } from '../../../chat/ChatInput';
import { MessageHandler } from '../MessageHandler';
import { DM_NETWORK_ERROR_MESSAGE } from '../use-message-handler-logic';

import { clearSessionEnded, persistSession } from '@/services/auth/TokenService';

/**
 * #2320: a send whose session read fails, on the real chain: composer, send handler, session
 * validator, user-data API, rest client and TokenService. Only the network and the DM are fakes.
 */
const { mockGetAIResponse, mockSendMessage, mockToast } = vi.hoisted(() => ({
  mockGetAIResponse: vi.fn(),
  mockSendMessage: vi.fn(),
  mockToast: vi.fn(),
}));

vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@/hooks/use-ai-response', () => ({
  useAIResponse: () => ({ getAIResponse: mockGetAIResponse }),
}));
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({
    messages: [],
    sendMessage: mockSendMessage,
    updateMessage: vi.fn(),
    queueStatus: 'idle' as const,
    isLoading: false,
  }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({ processAiResponse: vi.fn(), state: {} }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn().mockResolvedValue(undefined) }));

const TEXT = 'I open the iron door';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

let readSession: (init?: RequestInit) => Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  clearSessionEnded();
  window.localStorage.clear();
  window.sessionStorage.clear();
  persistSession({ access_token: 'access', refresh_token: 'refresh' });
  mockSendMessage.mockResolvedValue(undefined);
  mockGetAIResponse.mockResolvedValue({ text: 'The door groans open.', rollRequests: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) =>
      String(url).endsWith('/v1/sessions/session-1') ? readSession(init) : json(200, {}),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const box = (): HTMLTextAreaElement =>
  screen.getByLabelText<HTMLTextAreaElement>('Describe what your character would like to do');

/** Longer than the 20 s network retry and the 10 s limit of one attempt. */
const settle = (): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(35_000);
  });

test.each<[string, (init?: RequestInit) => Promise<Response>]>([
  ['a 500', async () => json(500, { error: 'x' })],
  ['a 502 page of the gateway', async () => new Response('<html>', { status: 502 })],
  ['a 404, which the server also sends when its own read fails', async () => json(404, {})],
  [
    'no network',
    async () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  [
    'no answer at all',
    (init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  ],
])('the text stays and Retry sends it once: %s', async (_name, failure) => {
  readSession = failure;
  render(
    <MessageHandler
      sessionId="session-1"
      campaignId="campaign-1"
      characterId="character-1"
      turnCount={0}
      updateGameSessionState={vi.fn().mockResolvedValue(undefined)}
    >
      {(handler) => (
        <ChatInput
          onSendMessage={handler.handleSendMessage}
          isDisabled={handler.isProcessing}
          sendError={handler.sendError ?? undefined}
          onRetry={handler.onRetry}
        />
      )}
    </MessageHandler>,
  );

  fireEvent.change(box(), { target: { value: TEXT } });
  fireEvent.click(screen.getByLabelText('Send message'));
  await settle();

  expect(box()).toHaveValue(TEXT);
  expect(box()).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent(DM_NETWORK_ERROR_MESSAGE);
  // One toast: two of them cover the message and Retry on a phone.
  expect(mockToast).toHaveBeenCalledTimes(1);
  expect(mockSendMessage).not.toHaveBeenCalled();

  readSession = async () => json(200, { campaign_id: 'campaign-1', character_id: 'character-1' });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await settle();

  expect(box()).toHaveValue('');
  expect(screen.queryByRole('alert')).toBeNull();
  const playerRows = mockSendMessage.mock.calls.filter(([row]) => row.sender === 'player');
  expect(playerRows).toHaveLength(1);
  expect(playerRows[0][0]).toMatchObject({ text: TEXT });
});
