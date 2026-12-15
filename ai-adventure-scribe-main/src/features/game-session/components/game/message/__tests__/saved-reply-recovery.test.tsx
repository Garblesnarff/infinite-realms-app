/**
 * #2048: a DM turn that ends without its reply on screen shows the reply the server saved under
 * the turn's reserved id, with the server's clock, instead of the error. No reload.
 *
 * The two server bodies come from `shared/test-fixtures/dm-saved-reply-2048.ts`, the same fixture
 * the server half (`dm-saved-reply-2048.real-db.test.ts`) checks against the real
 * `GET /v1/sessions/:id/messages` and `GET /v1/sessions/:id/trackers` after a cut stream.
 */
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BREATH_AFTER_TURN,
  BREATH_TURN,
  SAVED_REPLY_WINDOW,
  savedReplyPage,
} from '../../../../../../../shared/test-fixtures/dm-saved-reply-2048';
import { MessageHandler } from '../MessageHandler';
import { DM_PROCESSING_ERROR_MESSAGE, DM_TURN_TIMEOUT_MS } from '../use-message-handler-logic';

import { QuotaExceededError } from '@/infrastructure/api/rest-client';

const {
  mockGetAIResponse,
  mockSendMessage,
  mockUpdateMessage,
  mockListSessionMessages,
  mockFetchSessionTrackers,
  mockReportClientFailure,
} = vi.hoisted(() => ({
  mockGetAIResponse: vi.fn(),
  mockSendMessage: vi.fn().mockResolvedValue(undefined),
  mockUpdateMessage: vi.fn(),
  mockListSessionMessages: vi.fn(),
  mockFetchSessionTrackers: vi.fn(),
  mockReportClientFailure: vi.fn(),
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
    messagesReady: true,
    sendMessage: mockSendMessage,
    updateMessage: mockUpdateMessage,
    removeMessage: vi.fn(),
    queueStatus: 'idle' as const,
    isLoading: false,
  }),
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listSessionMessages: mockListSessionMessages,
    reportClientFailure: mockReportClientFailure,
  },
  isTerminalDefeatError: () => false,
}));
vi.mock('@/services/session-trackers', () => ({ fetchSessionTrackers: mockFetchSessionTrackers }));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({ processAiResponse: vi.fn(), state: {} }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null } }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/utils/safetyCommands', () => ({
  checkSafetyCommands: vi.fn().mockResolvedValue({ isSafetyCommand: false }),
  processSafetyCommand: vi.fn(),
}));
vi.mock('@/utils/diceCommandParser', () => ({ parseDiceCommand: vi.fn().mockReturnValue(null) }));
vi.mock('@/utils/chatSanitizer', () => ({ sanitizeDMText: (text: string) => text }));
vi.mock('@/utils/error-handler', () => ({ handleAsyncError: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn().mockResolvedValue(true),
}));

const SESSION_ID = 'session-2048';

describe('a DM turn that ends without its reply (#2048)', () => {
  let send: (text: string) => Promise<void>;
  let state: { sendError: string | null; isProcessing: boolean };

  const renderHandler = (): void => {
    render(
      <MessageHandler
        sessionId={SESSION_ID}
        campaignId="campaign-2048"
        characterId="character-2048"
        turnCount={29}
        updateGameSessionState={vi.fn().mockResolvedValue(undefined)}
      >
        {(handler) => {
          send = handler.handleSendMessage;
          state = { sendError: handler.sendError, isProcessing: handler.isProcessing };
          return null;
        }}
      </MessageHandler>,
    );
  };

  /** The id the client reserved for this turn's DM row and sent as `dmReply.messageId`. */
  const reservedId = (): string => mockGetAIResponse.mock.calls[0][5] as string;

  /** The server saved the reply under the reserved id (the newest row of the page). */
  const serverSavedTheReply = (): void => {
    mockListSessionMessages.mockImplementation(async () =>
      savedReplyPage({ sessionId: SESSION_ID, replyId: reservedId(), playerRowId: 'player-2048' }),
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockSendMessage.mockResolvedValue(undefined);
    mockFetchSessionTrackers.mockResolvedValue(BREATH_AFTER_TURN);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const expectReplyShown = (): void => {
    expect(mockListSessionMessages).toHaveBeenCalledWith(SESSION_ID, 0, SAVED_REPLY_WINDOW);
    expect(mockUpdateMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: reservedId(),
        sender: 'dm',
        text: BREATH_TURN.reply.text,
        context: expect.objectContaining({ storyTrackers: BREATH_AFTER_TURN }),
      }),
    );
    expect(state.sendError).toBe(null);
    expect(state.isProcessing).toBe(false);
    expect(mockSendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.objectContaining({ intent: 'error_recovery' }) }),
    );
    expect(mockReportClientFailure).not.toHaveBeenCalled();
  };

  it('the stream closes with no done event: the saved reply and the server clock show, with no error', async () => {
    mockGetAIResponse.mockImplementationOnce(async () => {
      serverSavedTheReply();
      throw new Error('stream ended without a final payload');
    });
    renderHandler();

    await act(async () => {
      await send(BREATH_TURN.playerInput);
    });

    expectReplyShown();
  });

  it('the client timer fires after the server saved the reply: the saved reply shows, with no error', async () => {
    vi.useFakeTimers();
    mockGetAIResponse.mockImplementationOnce(() => {
      serverSavedTheReply();
      return new Promise(() => {});
    });
    renderHandler();

    let pending!: Promise<void>;
    await act(async () => {
      pending = send(BREATH_TURN.playerInput);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DM_TURN_TIMEOUT_MS);
    });
    await act(async () => {
      await pending;
    });

    expectReplyShown();
  });

  it('no row was saved under the reserved id: the error and Retry stay', async () => {
    mockListSessionMessages.mockImplementation(async () =>
      savedReplyPage({
        sessionId: SESSION_ID,
        replyId: 'another-turn',
        playerRowId: 'player-2048',
      }),
    );
    mockGetAIResponse.mockRejectedValueOnce(new Error('stream ended without a final payload'));
    renderHandler();

    await act(async () => {
      await expect(send(BREATH_TURN.playerInput)).rejects.toThrow(
        'stream ended without a final payload',
      );
    });

    expect(mockListSessionMessages).toHaveBeenCalledTimes(1);
    expect(mockUpdateMessage).not.toHaveBeenCalled();
    expect(state.sendError).toBe(DM_PROCESSING_ERROR_MESSAGE);
  });

  it('a refusal (daily limit) produced no reply: nothing is read', async () => {
    mockGetAIResponse.mockRejectedValueOnce(new QuotaExceededError('Daily limit reached'));
    renderHandler();

    await act(async () => {
      await expect(send(BREATH_TURN.playerInput)).rejects.toThrow('Daily limit reached');
    });

    expect(mockListSessionMessages).not.toHaveBeenCalled();
    expect(mockUpdateMessage).not.toHaveBeenCalled();
  });
});
