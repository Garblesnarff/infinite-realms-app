/**
 * #2341 — a reload while the combat-entry popup holds a turn must not strand the player.
 *
 * The hold is client-only: the player's message is saved, no DM has been called, and nothing on
 * the server remembers the popup. On the first ready page the handler re-runs that turn, once,
 * without saving the message a second time.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const {
  mockGetAIResponse,
  mockReadCombat,
  mockListSessionMessages,
  mockSendMessage,
  mockCheckDeclaredAttack,
  mockLogger,
  contextState,
  character,
} = vi.hoisted(() => ({
  mockGetAIResponse: vi.fn(),
  mockReadCombat: vi.fn(),
  mockListSessionMessages: vi.fn(),
  mockSendMessage: vi.fn().mockResolvedValue(undefined),
  mockCheckDeclaredAttack: vi.fn(),
  mockLogger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  contextState: {
    messages: [] as Array<Record<string, unknown>>,
    messagesReady: true,
  },
  character: { id: 'char-1', name: 'The Scholar' },
}));

vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('@/hooks/use-ai-response', () => ({
  useAIResponse: () => ({ getAIResponse: mockGetAIResponse }),
}));
vi.mock('@/contexts/combat/use-authoritative-combat-sync', () => ({
  readAuthoritativeCombat: mockReadCombat,
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listSessionMessages: mockListSessionMessages,
    reportClientFailure: vi.fn(),
  },
  isTerminalDefeatError: () => false,
}));
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => ({
    messages: contextState.messages,
    messagesReady: contextState.messagesReady,
    sendMessage: mockSendMessage,
    updateMessage: vi.fn(),
    queueStatus: 'idle' as const,
    isLoading: false,
    isFetchingMore: false,
    hasMore: false,
    loadMore: vi.fn(),
  }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({ processAiResponse: vi.fn(), state: {} }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character } }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/utils/safetyCommands', () => ({
  checkSafetyCommands: vi.fn().mockResolvedValue({ isSafetyCommand: false }),
  processSafetyCommand: vi.fn(),
}));
vi.mock('@/utils/diceCommandParser', async (importOriginal) => ({
  ...(await importOriginal<typeof DiceCommandParser>()),
  parseDiceCommand: vi.fn().mockReturnValue(null),
}));
vi.mock('@/utils/chatSanitizer', () => ({ sanitizeDMText: (text: string) => text }));
vi.mock('@/utils/error-handler', () => ({ handleAsyncError: vi.fn() }));
vi.mock('@/lib/logger', () => ({ default: mockLogger }));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn().mockResolvedValue(true),
}));
vi.mock('@/hooks/ai/combat-entry-hold', () => ({
  checkDeclaredAttack: mockCheckDeclaredAttack,
  recentNarrationFrom: (messages: Array<{ sender?: string; text?: string }>) =>
    [...messages].reverse().find((message) => message.sender === 'dm')?.text,
}));

import {
  LONG_SESSION_ROW_COUNT,
  ORPHANED_PLAYER_TEXT,
  longSessionRows,
  routePage,
} from '../../../../../../../shared/test-fixtures/newest-message-2057';
import {
  STORY_SAVE_ROLL,
  storyDmBody,
  storySaveAnswerBody,
} from '../../../../../../../shared/test-fixtures/story-rolls';
import { MessageHandler } from '../MessageHandler';
import { DM_TURN_TIMEOUT_MS } from '../use-message-handler-logic';

import type * as DiceCommandParser from '@/utils/diceCommandParser';

import { ChatInput } from '@/features/game-session/components/chat/ChatInput';

const SESSION_ID = 'd3d075ef-fec7-4442-b684-c5c35084f41e';
const dmScene = { id: 'dm-1', sender: 'dm', text: 'Valerius hangs from the ceiling.' };
const attack = {
  id: 'player-1',
  sender: 'player',
  text: 'I cast Chill Touch at Valerius.',
  context: { intent: 'query' },
};

const pending = { trigger: 'player_intent', combatants: [{ name: 'Valerius', count: 1 }] };

function renderHandler(updateGameSessionState = vi.fn().mockResolvedValue(undefined)) {
  // A fresh element each time: React skips re-rendering an identical one.
  const tree = (): React.ReactElement => (
    <MessageHandler
      sessionId={SESSION_ID}
      campaignId="campaign-1"
      characterId="char-1"
      turnCount={4}
      updateGameSessionState={updateGameSessionState}
    >
      {({ sendError, onRetry, handleSendMessage, retryInFlight }) => (
        <>
          <button
            onClick={() =>
              void handleSendMessage(
                'Wisdom save against Charm Person: 8 fail',
                storySaveAnswerBody('player-1', '2026-01-01T00:00:01.000Z').context as any,
              ).catch(() => {})
            }
          >
            Resolve save
          </button>
          <button
            disabled={retryInFlight}
            onClick={() =>
              void handleSendMessage(
                'Wisdom save against Charm Person: 8 fail',
                storySaveAnswerBody('player-1', '2026-01-01T00:00:01.000Z').context as any,
              ).catch(() => {})
            }
          >
            Roll Retry
          </button>
          <ChatInput
            isDisabled={false}
            onSendMessage={handleSendMessage}
            sendError={sendError ?? undefined}
            onRetry={onRetry}
            retryInFlight={retryInFlight}
          />
        </>
      )}
    </MessageHandler>
  );
  const view = render(tree());
  return { view, tree, updateGameSessionState };
}

/**
 * The server's history: `rows` oldest first. A page read returns what the real route returns
 * (#2057: offset counts from the newest row; `newest-message-2057.real-db.test.ts` checks this
 * model against the route).
 */
function serverNewest<Row extends { id: string; speaker_type: string }>(
  rows: readonly Row[],
): void {
  mockListSessionMessages.mockImplementation(
    async (_sessionId: string, offset = 0, limit = 50) => ({
      ...routePage(rows, offset, limit),
      hasMore: false,
    }),
  );
}

describe('resuming a turn the combat-entry popup was holding when the page reloaded', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendMessage.mockReset().mockResolvedValue(undefined);
    contextState.messages = [dmScene, attack];
    contextState.messagesReady = true;
    mockGetAIResponse.mockResolvedValue({ text: 'Frost takes Valerius.', rollRequests: [] });
    mockCheckDeclaredAttack.mockResolvedValue({ kind: 'pending', pending });
    // No encounter, and the server's newest message is still the player's.
    mockReadCombat.mockResolvedValue({ state: 'none' });
    serverNewest([{ id: 'player-1', speaker_type: 'player' }]);
  });

  afterEach(() => vi.useRealTimers());

  it('a never-settling roll turn and cleanup end at the fixed deadline with Retry', async () => {
    vi.useFakeTimers();
    contextState.messages = [dmScene];
    mockGetAIResponse.mockImplementation(() => new Promise(() => {}));
    const update = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementation(() => new Promise(() => {}));
    renderHandler(update);
    fireEvent.click(screen.getByRole('button', { name: 'Resolve save' }));
    await vi.waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DM_TURN_TIMEOUT_MS);
    });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Roll Retry' })).toBeEnabled();
    expect(screen.queryByText('Rolling…')).not.toBeInTheDocument();
  });

  it('a rejected roll exposes Retry while stalled rollback remains observed in the background', async () => {
    vi.useFakeTimers();
    contextState.messages = [dmScene];
    mockGetAIResponse.mockRejectedValue(new Error('Request failed (500)'));
    let rejectRollback!: (error: Error) => void;
    const rollback = new Promise<void>((_resolve, reject) => {
      rejectRollback = reject;
    });
    const update = vi.fn().mockResolvedValueOnce(undefined).mockReturnValue(rollback);
    renderHandler(update);
    fireEvent.click(screen.getByRole('button', { name: 'Resolve save' }));
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Roll Retry' })).toBeEnabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DM_TURN_TIMEOUT_MS);
    });
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[MessageHandler] Deferred failed turn count rollback failed:',
      expect.any(Error),
    );
    await act(async () => {
      rejectRollback(new Error('Late rollback failure'));
    });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.queryByText('Rolling…')).not.toBeInTheDocument();
  });

  it('reload in combat keeps a narrative save gated until engine ownership can be proved', async () => {
    const dm = storyDmBody(STORY_SAVE_ROLL);
    const answer = storySaveAnswerBody('player-1', '2026-01-01T00:00:01.000Z');
    contextState.messages = [
      { id: dm.id, sender: 'dm', text: dm.message, context: dm.context },
      { id: answer.id, sender: 'player', text: answer.message, context: answer.context },
    ];
    mockReadCombat.mockResolvedValue({ state: 'combat', encounter: { id: 'encounter-1' } });
    renderHandler();
    await waitFor(() => expect(mockReadCombat).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
  });

  it('resumes a saved narrative spell-save answer without another player save or turn increment', async () => {
    const dm = storyDmBody(STORY_SAVE_ROLL);
    const answer = storySaveAnswerBody('player-1', '2026-01-01T00:00:01.000Z');
    const save = { id: answer.id, sender: 'player', text: answer.message, context: answer.context };
    contextState.messages = [
      { id: dm.id, sender: 'dm', text: dm.message, context: dm.context },
      save,
    ];
    const { updateGameSessionState } = renderHandler();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(mockGetAIResponse).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
    expect(mockGetAIResponse.mock.calls[0][0].at(-1)).toStrictEqual(save);
    expect(mockCheckDeclaredAttack).not.toHaveBeenCalled();
    expect(
      mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
    ).toHaveLength(0);
    for (const [updater] of updateGameSessionState.mock.calls) {
      const next = typeof updater === 'function' ? updater({ turn_count: 4 }) : updater;
      expect(next.turn_count ?? 4).toBe(4);
    }
  });

  it('does not retry a saved roll when a DM answer arrived after recovery was offered', async () => {
    contextState.messages = [
      dmScene,
      { ...attack, context: { intent: 'dice_roll', rollRequestId: 'dm-test:roll:0' } },
    ];
    renderHandler();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    serverNewest([
      { id: 'player-1', speaker_type: 'player' },
      { id: 'dm-2', speaker_type: 'dm' },
    ]);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(mockGetAIResponse).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
  });

  for (const retryControl of ['Retry', 'Resolve save']) {
    it(`retries a failed saved roll via ${retryControl} despite its system error notice, without another player save`, async () => {
      contextState.messages = [dmScene];
      mockGetAIResponse.mockRejectedValueOnce(new Error('Request failed (500)'));
      const rows: Array<{ id: string; speaker_type: string; context?: unknown }> = [];
      mockSendMessage.mockImplementation(async (message) => {
        const saved = { ...message, id: message.id ?? `saved-${rows.length}` };
        contextState.messages = [...contextState.messages, saved];
        rows.push({ id: saved.id, speaker_type: saved.sender, context: saved.context });
        serverNewest(rows);
      });
      const { view, tree } = renderHandler();
      fireEvent.click(screen.getByRole('button', { name: 'Resolve save' }));
      await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
      const retry = await screen.findByRole('button', { name: 'Retry' });
      expect(rows.at(-1)?.speaker_type).toBe('system');
      view.rerender(tree());
      fireEvent.click(
        retryControl === 'Retry' ? retry : screen.getByRole('button', { name: retryControl }),
      );
      await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(2));
      expect(
        mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
      ).toHaveLength(1);
      expect(mockGetAIResponse.mock.calls[1][0].at(-1).context.intent).toBe('dice_roll');
    });
  }

  it('clicking both Retry controls starts only one retry send for the saved roll', async () => {
    contextState.messages = [dmScene];
    mockGetAIResponse.mockRejectedValueOnce(new Error('Request failed (500)'));
    const rows: Array<{ id: string; speaker_type: string; context?: unknown }> = [];
    mockSendMessage.mockImplementation(async (message) => {
      if (message.sender === 'dm') throw new Error('Reply save failed (500)');
      const saved = { ...message, id: message.id ?? `saved-${rows.length}` };
      contextState.messages = [...contextState.messages, saved];
      rows.push({ id: saved.id, speaker_type: saved.sender, context: saved.context });
      serverNewest(rows);
    });
    const { view, tree } = renderHandler();
    fireEvent.click(screen.getByRole('button', { name: 'Resolve save' }));
    const composerRetry = await screen.findByRole('button', { name: /^Retry$/ });
    view.rerender(tree());
    const rollRetry = screen.getByRole('button', { name: 'Roll Retry' });
    let finish!: (reply: unknown) => void;
    mockGetAIResponse.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      fireEvent.click(composerRetry);
      fireEvent.click(rollRetry);
    });
    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(2));
    const disabledDuringSend = rollRetry.hasAttribute('disabled');
    await act(async () => {
      finish({ text: 'The charm fails.', rollRequests: [] });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Roll Retry' })).toBeEnabled());
    expect(mockGetAIResponse).toHaveBeenCalledTimes(2);
    expect(disabledDuringSend).toBe(true);
    expect(
      mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
    ).toHaveLength(1);
  });

  it('re-runs the unanswered turn without saving the player message or counting the turn again', async () => {
    const { updateGameSessionState } = renderHandler();

    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));

    expect(mockCheckDeclaredAttack).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        message: attack.text,
        characterRecord: character,
        recentNarration: dmScene.text,
      }),
    );
    // The saved message goes back to the DM flow as the last message, not as a copy after it.
    const sentMessages = mockGetAIResponse.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[1]).toBe(attack);
    // Nothing was saved as a player row, and no updater moved the turn counter.
    expect(
      mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
    ).toHaveLength(0);
    for (const [updater] of updateGameSessionState.mock.calls) {
      const next = typeof updater === 'function' ? updater({ turn_count: 4 }) : updater;
      expect(next.turn_count ?? 4).toBe(4);
    }
    expect(mockLogger.info).toHaveBeenCalledWith('COMBAT_ENTRY_HOLD_RESUMED', {
      sessionId: SESSION_ID,
    });
  });

  it('does not resume in an encounter: the engine may already have acted on the message', async () => {
    mockReadCombat.mockResolvedValue({ state: 'combat', combat: { encounter: { id: 'enc-1' } } });
    renderHandler();

    await waitFor(() => expect(mockReadCombat).toHaveBeenCalledWith(SESSION_ID));
    await Promise.resolve();
    expect(mockCheckDeclaredAttack).not.toHaveBeenCalled();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith('COMBAT_ENTRY_HOLD_RESUME_SKIPPED', {
      sessionId: SESSION_ID,
      reason: 'encounter_active',
    });
  });

  it('does not resume when the encounter read failed: unknown is not "no encounter"', async () => {
    mockReadCombat.mockResolvedValue({ state: 'unknown' });
    renderHandler();

    await waitFor(() =>
      expect(mockLogger.info).toHaveBeenCalledWith('COMBAT_ENTRY_HOLD_RESUME_SKIPPED', {
        sessionId: SESSION_ID,
        reason: 'encounter_unknown',
      }),
    );
    expect(mockCheckDeclaredAttack).not.toHaveBeenCalled();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('does not resume when a DM reply landed after the page loaded (a call in flight at reload)', async () => {
    // The loaded page ends on the player's message; the server has since saved the reply.
    serverNewest([
      { id: 'dm-1', speaker_type: 'dm' },
      { id: 'player-1', speaker_type: 'player' },
      { id: 'dm-late', speaker_type: 'dm' },
    ]);
    renderHandler();

    await waitFor(() => expect(mockCheckDeclaredAttack).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(mockLogger.info).toHaveBeenCalledWith('COMBAT_ENTRY_HOLD_RESUME_SKIPPED', {
        sessionId: SESSION_ID,
        reason: 'answered_or_superseded',
      }),
    );
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('does not resume when the newest message is a different player message', async () => {
    serverNewest([
      { id: 'player-1', speaker_type: 'player' },
      { id: 'player-2', speaker_type: 'player' },
    ]);
    renderHandler();

    await waitFor(() =>
      expect(mockLogger.info).toHaveBeenCalledWith(
        'COMBAT_ENTRY_HOLD_RESUME_SKIPPED',
        expect.objectContaining({ reason: 'answered_or_superseded' }),
      ),
    );
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('does not resume when the history cannot be read again', async () => {
    mockListSessionMessages.mockRejectedValue(new Error('offline'));
    renderHandler();

    await waitFor(() =>
      expect(mockLogger.warn).toHaveBeenCalledWith(
        'COMBAT_ENTRY_HOLD_RESUME_FAILED',
        expect.objectContaining({ sessionId: SESSION_ID }),
      ),
    );
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('reads the history immediately before resuming, after the attack check', async () => {
    const order: string[] = [];
    mockCheckDeclaredAttack.mockImplementation(async () => {
      order.push('check');
      return { kind: 'pending', pending };
    });
    mockListSessionMessages.mockImplementation(async (_s: string, offset = 0) => {
      order.push('history');
      return {
        messages: [{ id: 'player-1', speaker_type: 'player' }],
        total: 1,
        hasMore: false,
        offset,
      };
    });
    mockGetAIResponse.mockImplementation(async () => {
      order.push('turn');
      return { text: 'Frost takes Valerius.', rollRequests: [] };
    });
    renderHandler();

    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
    // The recovery-time newest re-read plus the send-time guard re-read, one history read each
    // (#2057: the newest page carries the total, so no separate count read) — the turn is only
    // sent while the player's row is still newest.
    expect(order).toEqual(['check', 'history', 'history', 'turn']);
  });

  it('leaves a session alone whose last message is the DM reply', async () => {
    contextState.messages = [attack, { id: 'dm-2', sender: 'dm', text: 'The spell fades.' }];
    renderHandler();

    await Promise.resolve();
    expect(mockCheckDeclaredAttack).not.toHaveBeenCalled();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('leaves a message alone that the server no longer reads as an attack', async () => {
    mockCheckDeclaredAttack.mockResolvedValue(null);
    renderHandler();

    await waitFor(() => expect(mockCheckDeclaredAttack).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('waits for the messages to load, then resumes once', async () => {
    contextState.messagesReady = false;
    const { view, tree } = renderHandler();
    await Promise.resolve();
    expect(mockCheckDeclaredAttack).not.toHaveBeenCalled();

    contextState.messagesReady = true;
    view.rerender(tree());
    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));

    // A live turn later adds messages; the session is not checked again.
    contextState.messages = [...contextState.messages, { id: 'dm-3', sender: 'dm', text: 'x' }];
    view.rerender(tree());
    contextState.messages = [...contextState.messages, { ...attack, id: 'player-2' }];
    view.rerender(tree());
    await Promise.resolve();
    expect(mockCheckDeclaredAttack).toHaveBeenCalledTimes(1);
    expect(mockGetAIResponse).toHaveBeenCalledTimes(1);
  });
});

describe('offering Retry for a plain player message orphaned by a dropped turn (#265)', () => {
  // A deploy mid-turn kills the in-flight DM reply; after a reload this line sits with no reply
  // under it. Not an attack declaration, not a dice roll: the plain-message path.
  const orphaned = {
    id: 'player-1',
    sender: 'player',
    text: 'I look around the tavern.',
    context: { intent: 'query' },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockSendMessage.mockReset().mockResolvedValue(undefined);
    contextState.messages = [dmScene, orphaned];
    contextState.messagesReady = true;
    mockGetAIResponse.mockResolvedValue({ text: 'The tavern is quiet.', rollRequests: [] });
    mockCheckDeclaredAttack.mockResolvedValue(null);
    mockReadCombat.mockResolvedValue({ state: 'none' });
    serverNewest([{ id: 'player-1', speaker_type: 'player' }]);
  });

  it('offers Retry on load when the last message is an unanswered player message', async () => {
    renderHandler();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(retry).toBeTruthy();
    // Offered, not auto-resumed: the player may have moved on.
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  it('retry re-sends the same saved row once, without a duplicate player save or turn increment', async () => {
    const { updateGameSessionState } = renderHandler();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
    expect(
      mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
    ).toHaveLength(0);
    // No turn-count increment: the retry re-sends the already-saved row, it is not a new turn.
    for (const [updater] of updateGameSessionState.mock.calls) {
      const next = typeof updater === 'function' ? updater({ turn_count: 4 }) : updater;
      expect(next.turn_count ?? 4).toBe(4);
    }
  });

  it('does not answer the turn twice when a DM reply lands between the offer and the Retry click', async () => {
    renderHandler();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const readsBefore = mockListSessionMessages.mock.calls.length;
    // A DM reply lands server-side after the offer was shown (another tab, another device).
    serverNewest([
      { id: 'player-1', speaker_type: 'player' },
      { id: 'dm-2', speaker_type: 'dm' },
    ]);
    fireEvent.click(retry);
    // The send-time guard re-reads the server's newest message before calling the DM.
    await waitFor(() =>
      expect(mockListSessionMessages.mock.calls.length).toBeGreaterThan(readsBefore),
    );
    await act(async () => {});
    expect(mockGetAIResponse).not.toHaveBeenCalled();
    expect(
      mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
    ).toHaveLength(0);
  });

  it('offers nothing when the server already has a DM reply after the player message', async () => {
    serverNewest([
      { id: 'player-1', speaker_type: 'player' },
      { id: 'dm-2', speaker_type: 'dm' },
    ]);
    renderHandler();
    // The newest-message re-read runs after the attack check; wait for both.
    await waitFor(() => expect(mockCheckDeclaredAttack).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockListSessionMessages).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  describe(`on a long session (${LONG_SESSION_ROW_COUNT} rows, #2057)`, () => {
    const rows = longSessionRows();

    beforeEach(() => {
      contextState.messages = rows.map((row) => ({
        id: row.id,
        sender: row.speaker_type,
        text: row.message,
        context: row.context ?? undefined,
      }));
      serverNewest(rows);
    });

    it('offers Retry when the unanswered player message is the newest turn', async () => {
      renderHandler();
      const retry = await screen.findByRole('button', { name: 'Retry' });
      expect(retry).toBeTruthy();
      // The check read the newest page, not the oldest rows.
      expect(mockListSessionMessages).toHaveBeenCalledWith(SESSION_ID, 0, 50);
      expect(mockGetAIResponse).not.toHaveBeenCalled();
    });

    it('Retry answers that message once, without a duplicate player save', async () => {
      renderHandler();
      fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
      expect(mockGetAIResponse.mock.calls[0][0]).toEqual(
        expect.arrayContaining([expect.objectContaining({ text: ORPHANED_PLAYER_TEXT })]),
      );
      expect(
        mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
      ).toHaveLength(0);
    });

    it('offers nothing when the server already has a DM reply after it', async () => {
      serverNewest([
        ...rows,
        {
          id: 'dm-after-orphan',
          speaker_type: 'dm',
          message: 'The door opens.',
          timestamp: '2026-10-14T20:30:00.000Z',
          context: null,
        },
      ]);
      renderHandler();
      await waitFor(() => expect(mockListSessionMessages).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });
  });

  /** The tab and the server hold the same rows. */
  const savedRows = (...lines: Array<Record<string, unknown>>): void => {
    contextState.messages = [
      dmScene,
      orphaned,
      ...lines.map((line, index) => ({ id: `line-${index}`, sender: 'system', ...line })),
    ];
    serverNewest(
      contextState.messages.map((row) => ({
        id: String(row.id),
        speaker_type: String(row.sender),
        context: row.context,
      })),
    );
  };
  const EQUIP = {
    text: '⚙️ Engine: The Scholar equips the Dagger.',
    context: { kind: 'weapon_equip', weaponName: 'Dagger' },
  };
  const FAILED = { text: 'Something went wrong.', context: { intent: 'error_recovery' } };
  const RESULT = {
    text: '⚙️ Engine: The Scholar rolled 15 — HIT.',
    context: { intent: 'combat_pending_intent', engineCards: [{ kind: 'attack', line: '15' }] },
  };
  const NOTICE = {
    text: 'Your Athletics roll was set aside because you took another action.',
    context: { intent: 'combat_pending_intent' },
  };

  it.each([
    ['an equip line', [EQUIP]],
    ['an equip line and the notice of the failed turn', [EQUIP, FAILED]],
    ['a notice on the way, and then the turn failed', [NOTICE, FAILED]],
    [
      'a declined fight, and then the turn failed',
      [{ text: 'No fight.', context: { intent: 'combat_entry_declined' } }, FAILED],
    ],
    ['a price', [{ text: '⚙️ Engine: Gold — 5 gp paid.', context: { intent: 'story_gold' } }]],
  ])('#2236 offers Retry when %s stands behind the message', async (_name, lines) => {
    savedRows(...lines);
    renderHandler();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
    expect(mockGetAIResponse.mock.calls[0][0].at(-1).text).toBe(orphaned.text);
    expect(
      mockSendMessage.mock.calls.filter(([message]) => message.sender === 'player'),
    ).toHaveLength(0);
  });

  it.each<[string, Array<Record<string, unknown>>]>([
    ['a refusal of the engine', [{ text: 'You cannot rest in a fight.', context: NOTICE.context }]],
    ['a refusal behind an equip line', [EQUIP, { text: 'No.', context: NOTICE.context }]],
    ['a result with a card, and then the turn failed', [RESULT, FAILED]],
    ['a safety command', [{ text: 'GAME PAUSED', context: { intent: 'safety_pause' } }]],
    ['a wrong dice command', [{ text: 'Invalid', context: { intent: 'dice_command_error' } }]],
    [
      'a death save',
      [{ text: '⚙️ Engine: 12', context: { engineCards: [{ kind: 'death_save', line: '12' }] } }],
    ],
    ['the seating of a fight', [{ text: '⚙️ Engine', context: { kind: 'combat_seating' } }]],
    [
      'the row of a combatant',
      [{ text: '⚙️ Engine', context: { combatEncounterId: 'e', actionId: 'a' } }, EQUIP],
    ],
  ])('#2236 offers nothing when %s is the answer', async (_name, lines) => {
    savedRows(...lines);
    renderHandler();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(mockGetAIResponse).not.toHaveBeenCalled();
  });

  describe.each<[string, Record<string, unknown>]>([
    [
      'the XP of a won fight',
      {
        text: '⚙️ Engine: Victory! The party gains 50 XP.',
        context: { intent: 'combat_victory_xp', combatEncounterId: 'e', combatEngineBlocks: [] },
      },
    ],
    [
      'the arrows found again',
      {
        text: 'Recovered 2 arrows after combat.',
        context: { intent: 'ammunition_recovery', combatEncounterId: 'e' },
      },
    ],
    [
      'the summary of the fight',
      { text: 'Combat has ended.', context: { combatData: { type: 'summary', summary: {} } } },
    ],
  ])('#2236 %s stands behind the message', (_name, line) => {
    it.each([
      ['a plain message', null, [line]],
      ['a declared attack', { kind: 'pending', pending }, [line]],
      ['a declared attack, and the telling failed', { kind: 'pending', pending }, [line, FAILED]],
    ])('no offer and no second turn for %s', async (_kind, declared, lines) => {
      savedRows(...lines);
      mockCheckDeclaredAttack.mockResolvedValue(declared);
      renderHandler();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(mockGetAIResponse).not.toHaveBeenCalled();
    });
  });

  it('#2236 a held attack with an equip line behind it opens again', async () => {
    savedRows(EQUIP);
    mockCheckDeclaredAttack.mockResolvedValue({ kind: 'pending', pending });
    renderHandler();
    await waitFor(() => expect(mockGetAIResponse).toHaveBeenCalledTimes(1));
    expect(mockCheckDeclaredAttack).toHaveBeenCalledWith(
      expect.objectContaining({ message: orphaned.text, recentNarration: dmScene.text }),
    );
  });

  it('offers nothing when the orphaned line is not the last message', async () => {
    contextState.messages = [orphaned, { id: 'dm-2', sender: 'dm', text: 'The tavern is quiet.' }];
    renderHandler();
    await Promise.resolve();
    expect(mockCheckDeclaredAttack).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});
