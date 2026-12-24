import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatInput } from '../../../chat/ChatInput';
import { MessageHandler } from '../MessageHandler';
import { DM_NETWORK_ERROR_MESSAGE } from '../use-message-handler-logic';

import {
  clearSessionEnded,
  isSessionEnded,
  loadCachedSession,
  persistSession,
} from '@/services/auth/TokenService';

/**
 * #1113 item 2, on the real chain: composer, send handler, session validator, user-data API,
 * rest client and TokenService. Only the network and the DM are fakes.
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
const oldPair = { access_token: 'old-access', refresh_token: 'old-refresh' };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('a refresh that fails while the player sends (#1113)', () => {
  let answerRefresh: () => Promise<Response>;

  beforeEach(() => {
    vi.clearAllMocks();
    clearSessionEnded();
    window.localStorage.clear();
    window.sessionStorage.clear();
    persistSession(oldPair);
    mockSendMessage.mockResolvedValue(undefined);
    mockGetAIResponse.mockResolvedValue({ text: 'The door groans open.', rollRequests: [] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('/v1/auth/refresh')) return answerRefresh();
        const sent = new Headers(init?.headers).get('Authorization');
        if (sent !== 'Bearer new-access') return json(401, { error: 'expired' });
        if (String(url).endsWith('/v1/sessions/session-1'))
          return json(200, { campaign_id: 'campaign-1', character_id: 'character-1' });
        return json(200, {});
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const renderGame = (): void => {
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
  };

  const box = (): HTMLTextAreaElement =>
    screen.getByLabelText<HTMLTextAreaElement>('Describe what your character would like to do');

  it.each([
    ['a 503', async (): Promise<Response> => json(503, { error: 'unavailable' })],
    ['an invalid payload', async (): Promise<Response> => json(200, { nope: true })],
    [
      'an unreachable endpoint',
      async (): Promise<Response> => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('tells the player, keeps the text, and a retry sends it once: %s', async (_name, failure) => {
    answerRefresh = failure;
    renderGame();

    fireEvent.change(box(), { target: { value: TEXT } });
    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => expect(box()).toBeEnabled());
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    expect(box()).toHaveValue(TEXT);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert')).toHaveTextContent(DM_NETWORK_ERROR_MESSAGE);
    // One toast: two of them cover the message and Retry on a phone.
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(box()).toHaveValue(TEXT);
    expect(box()).toBeEnabled();
    // Nothing went into the story, and the player is still signed in.
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
    expect(isSessionEnded()).toBe(false);
    expect(loadCachedSession()).toEqual(oldPair);

    answerRefresh = async () =>
      json(200, { accessToken: 'new-access', refreshToken: 'new-refresh' });
    fireEvent.click(retry);

    await waitFor(() => expect(box()).toHaveValue(''));
    expect(screen.queryByRole('alert')).toBeNull();
    const playerRows = mockSendMessage.mock.calls.filter(([row]) => row.sender === 'player');
    expect(playerRows).toHaveLength(1);
    expect(playerRows[0][0]).toMatchObject({ text: TEXT });
    expect(mockGetAIResponse).toHaveBeenCalledTimes(1);
  });
});
