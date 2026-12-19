/* eslint-disable max-lines -- one scenario file for the #2048 saved-reply recovery: first read, later reads, cancels. */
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
import { SAVED_REPLY_RETRY_DELAYS_MS } from '../saved-dm-reply';
import { DM_PROCESSING_ERROR_MESSAGE, DM_TURN_TIMEOUT_MS } from '../use-message-handler-logic';

import { QuotaExceededError } from '@/infrastructure/api/rest-client';

const {
  mockGetAIResponse,
  mockSendMessage,
  mockUpdateMessage,
  mockListSessionMessages,
  mockFetchSessionTrackers,
  mockReportClientFailure,
  mockUpdateGameSessionState,
} = vi.hoisted(() => ({
  mockGetAIResponse: vi.fn(),
  mockSendMessage: vi.fn().mockResolvedValue(undefined),
  mockUpdateMessage: vi.fn(),
  mockListSessionMessages: vi.fn(),
  mockFetchSessionTrackers: vi.fn(),
  mockReportClientFailure: vi.fn(),
  mockUpdateGameSessionState: vi.fn(),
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
  let state: { sendError: string | null; isProcessing: boolean; reading: boolean };

  const renderHandler = (): (() => void) => {
    const { unmount } = render(
      <MessageHandler
        sessionId={SESSION_ID}
        campaignId="campaign-2048"
        characterId="character-2048"
        turnCount={29}
        updateGameSessionState={mockUpdateGameSessionState}
      >
        {(handler) => {
          send = handler.handleSendMessage;
          state = {
            sendError: handler.sendError,
            isProcessing: handler.isProcessing,
            reading: handler.savedReplyReading,
          };
          return null;
        }}
      </MessageHandler>,
    );
    return unmount;
  };

  /** The id the client reserved for this turn's DM row and sent as `dmReply.messageId`. */
  const reservedId = (): string => mockGetAIResponse.mock.calls[0][5] as string;

  /** The server saved the reply under the reserved id (the newest row of the page). */
  const serverSavedTheReply = (): void => {
    mockListSessionMessages.mockImplementation(async () =>
      savedReplyPage({ sessionId: SESSION_ID, replyId: reservedId(), playerRowId: 'player-2048' }),
    );
  };

  /** No row under the reserved id yet: the server is still generating. */
  const serverHasNotSavedYet = (): void => {
    mockListSessionMessages.mockImplementation(async () =>
      savedReplyPage({
        sessionId: SESSION_ID,
        replyId: 'another-turn',
        playerRowId: 'player-2048',
      }),
    );
  };

  /** Sends a turn that fails at once with a cut stream, and waits for the failure to settle. */
  const sendTurnThatFails = async (): Promise<void> => {
    mockGetAIResponse.mockRejectedValueOnce(new Error('stream ended without a final payload'));
    await act(async () => {
      await expect(send(BREATH_TURN.playerInput)).rejects.toThrow(
        'stream ended without a final payload',
      );
    });
  };

  /** The session's turn count after every turn-count update the handler sent, from 29. */
  const turnCountNow = (): number =>
    mockUpdateGameSessionState.mock.calls
      .map(([update]) => update)
      .filter(
        (update): update is (prev: { turn_count?: number }) => { turn_count?: number } =>
          typeof update === 'function',
      )
      .reduce((count, update) => update({ turn_count: count }).turn_count ?? count, 29);

  const allRetryDelaysMs = SAVED_REPLY_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);

  beforeEach(() => {
    vi.clearAllMocks();
    mockSendMessage.mockResolvedValue(undefined);
    mockUpdateGameSessionState.mockResolvedValue(undefined);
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
    expect(turnCountNow()).toBe(30);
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

  it('the client timer fires while the server is still generating: the reply saved after the first read shows, with no reload', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    mockGetAIResponse.mockImplementationOnce(() => new Promise(() => {}));
    renderHandler();

    let pending!: Promise<void>;
    await act(async () => {
      pending = send(BREATH_TURN.playerInput).catch(() => undefined);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DM_TURN_TIMEOUT_MS);
    });
    await act(async () => {
      await pending;
    });

    // The first read came too early: the error and Retry show.
    expect(mockListSessionMessages).toHaveBeenCalledTimes(1);
    expect(mockUpdateMessage).not.toHaveBeenCalled();
    expect(state.sendError).not.toBe(null);

    // The server saves the reply after that read; the next scheduled read finds it.
    serverSavedTheReply();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVED_REPLY_RETRY_DELAYS_MS[0]);
    });

    expect(mockListSessionMessages).toHaveBeenCalledTimes(2);
    expectReplyShown();
    // The failure took the turn back; the recovered reply counts it once again.
    expect(turnCountNow()).toBe(30);

    // The first hit ends the reads.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(allRetryDelaysMs);
    });
    expect(mockListSessionMessages).toHaveBeenCalledTimes(2);
  });

  it('no reply is ever saved: the reads stop at the cap and the error stays', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    renderHandler();

    await sendTurnThatFails();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(allRetryDelaysMs * 2);
    });

    expect(mockListSessionMessages).toHaveBeenCalledTimes(1 + SAVED_REPLY_RETRY_DELAYS_MS.length);
    expect(mockUpdateMessage).not.toHaveBeenCalled();
    expect(turnCountNow()).toBe(29);
    expect(state.sendError).toBe(DM_PROCESSING_ERROR_MESSAGE);
  });

  it('the player sends another turn: the reads for the failed turn stop', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    renderHandler();

    await sendTurnThatFails();
    // The next turn is refused at once, so it makes no read of its own.
    mockGetAIResponse.mockRejectedValueOnce(new QuotaExceededError('Daily limit reached'));
    await act(async () => {
      await expect(send('I look around')).rejects.toThrow('Daily limit reached');
    });
    serverSavedTheReply();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(allRetryDelaysMs * 2);
    });

    expect(mockListSessionMessages).toHaveBeenCalledTimes(1);
    expect(mockUpdateMessage).not.toHaveBeenCalled();
  });

  it('the player leaves the session: the reads for the failed turn stop', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    const leave = renderHandler();

    await sendTurnThatFails();
    leave();
    serverSavedTheReply();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(allRetryDelaysMs * 2);
    });

    expect(mockListSessionMessages).toHaveBeenCalledTimes(1);
    expect(mockUpdateMessage).not.toHaveBeenCalled();
  });

  // #2048 review: while the reads run the server may already have applied the turn, and a Retry
  // would send the same input again (a plain turn is not deduplicated: the retry reserves a new
  // reply id). The UI hides Retry while `savedReplyReading` is true.
  it('Retry is hidden while the reads run, and comes back when they end with no reply', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    renderHandler();

    expect(state.reading).toBe(false);
    await sendTurnThatFails();
    expect(state.sendError).toBe(DM_PROCESSING_ERROR_MESSAGE);
    expect(state.reading).toBe(true);

    // Part way through the schedule the reads still run.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVED_REPLY_RETRY_DELAYS_MS[0]);
    });
    expect(state.reading).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(allRetryDelaysMs);
    });
    expect(mockListSessionMessages).toHaveBeenCalledTimes(1 + SAVED_REPLY_RETRY_DELAYS_MS.length);
    expect(state.reading).toBe(false);
    expect(state.sendError).toBe(DM_PROCESSING_ERROR_MESSAGE);
  });

  it('a reply found by a later read ends the reading and the error', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    renderHandler();

    await sendTurnThatFails();
    expect(state.reading).toBe(true);
    serverSavedTheReply();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVED_REPLY_RETRY_DELAYS_MS[0]);
    });

    expect(state.reading).toBe(false);
    expect(state.sendError).toBe(null);
  });

  it('a refusal and a first-read hit never show the reading state', async () => {
    mockGetAIResponse.mockRejectedValueOnce(new QuotaExceededError('Daily limit reached'));
    renderHandler();
    await act(async () => {
      await expect(send(BREATH_TURN.playerInput)).rejects.toThrow('Daily limit reached');
    });
    expect(state.reading).toBe(false);
  });

  it('the player sends an ACCEPTED new turn: the old reads stop, and only the new turn gets a reply row', async () => {
    vi.useFakeTimers();
    serverHasNotSavedYet();
    renderHandler();

    await sendTurnThatFails();
    const failedTurnReplyId = reservedId();
    expect(state.reading).toBe(true);

    // The second turn is accepted: the server answers it.
    mockGetAIResponse.mockResolvedValueOnce({ text: 'The chapel is bare.', rollRequests: [] });
    await act(async () => {
      await send('I look around the chapel.');
    });
    const acceptedTurnReplyId = mockGetAIResponse.mock.calls[1][5] as string;
    expect(acceptedTurnReplyId).not.toBe(failedTurnReplyId);
    expect(mockGetAIResponse.mock.calls[1][0]).toEqual([
      expect.objectContaining({ sender: 'player', text: 'I look around the chapel.' }),
    ]);
    expect(state.reading).toBe(false);
    expect(state.sendError).toBe(null);

    // The failed turn's reply lands on the server late. Nothing reads for it any more.
    serverSavedTheReply();
    const readsBefore = mockListSessionMessages.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(allRetryDelaysMs * 2);
    });

    expect(mockListSessionMessages.mock.calls.length).toBe(readsBefore);
    expect(mockUpdateMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: failedTurnReplyId, sender: 'dm' }),
    );
    // The accepted turn's player row was saved once, with its own text, after the failed turn's.
    const savedPlayerTexts = mockSendMessage.mock.calls
      .map(([message]) => message as { sender?: string; text?: string })
      .filter((message) => message.sender === 'player')
      .map((message) => message.text);
    expect(savedPlayerTexts).toEqual([BREATH_TURN.playerInput, 'I look around the chapel.']);
  });
});
