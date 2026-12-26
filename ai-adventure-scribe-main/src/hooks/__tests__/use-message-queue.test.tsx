/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act } from '@testing-library/react';
import React from 'react';
import { v4 as uuidv4 } from 'uuid';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Use hoisted to define mocks that can be used in vi.mock
const { mockInsert, mockSaveSessionMessages } = vi.hoisted(() => {
  const insert = vi.fn().mockResolvedValue({ error: null });
  return {
    mockInsert: insert,
    mockSaveSessionMessages: vi.fn(
      async (
        _sessionId: string,
        payload: unknown,
      ): Promise<{
        messages: Array<{
          id: string;
          speaker_type: string;
          message: string;
          timestamp: string;
          context?: Record<string, unknown>;
        }>;
      }> => {
        const result = await insert(payload);
        if (result.error) throw result.error;
        return { messages: [] };
      },
    ),
  };
});

// Mock dependencies BEFORE importing module under test
vi.mock('@/services/user-data-api', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    // The real refusal predicate, so this suite pins the queue layer
    // against the same check the send handler uses (#2517).
    isTerminalDefeatError: actual.isTerminalDefeatError,
    userDataApi: {
      saveSessionMessages: mockSaveSessionMessages,
    },
  };
});

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: vi.fn(() => ({
    toast: vi.fn(),
  })),
}));

vi.mock('uuid', () => ({
  v4: vi.fn(() => 'test-uuid'),
}));

import {
  ABILITY_CHECK_ROW_FAIL,
  ABILITY_CHECK_ROW_SUCCESS,
  ABILITY_CHECK_SAVE_BODY,
} from '../../../shared/test-fixtures/ability-check-saves';
import {
  PREVIOUSLY_ON_IDS,
  previouslyOnMessage,
  previouslyOnWireBody,
} from '../../../shared/test-fixtures/continuation-session-init-save';
import { DM_OPTIONS_RELOAD } from '../../../shared/test-fixtures/dm-options-reload';
import {
  DECLINED_ROLL_BODY,
  DECLINED_ROLL_LINE,
  DM_ROLL_REPLY_TURNS,
  RUN_11_INSIGHT,
} from '../../../shared/test-fixtures/dm-roll-reply-saves';
import {
  INITIAL_GREETING_IDS,
  initialGreetingMessage,
  initialGreetingWireBody,
} from '../../../shared/test-fixtures/initial-greeting-save';
import { LATE_STORY, lateStoryWireBody } from '../../../shared/test-fixtures/late-story-2234';
import { useMessageQueue } from '../use-message-queue';

import { rollReplyMessage } from '@/features/game-session/components/game/message/use-message-handler-logic';
import { useToast } from '@/hooks/use-toast';
import { declinedRollMessage } from '@/utils/dm-roll-recovery';

const createQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

describe('useMessageQueue', () => {
  let queryClient: QueryClient;
  const mockToast = vi.fn();
  const sessionId = 'test-session-id';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    queryClient = createQueryClient();
    (useToast as any).mockReturnValue({ toast: mockToast });
    (uuidv4 as any).mockReturnValue('test-uuid');
    mockInsert.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  it('uses the first stored roll answer id and text when the server deduplicates a retry', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const rollRequestId = '22222222-2222-4222-8222-222222222222:roll:0';
    mockSaveSessionMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 'first-answer',
          speaker_type: 'player',
          message: 'Wisdom save: 8 fail',
          timestamp: '2026-01-01T00:00:00.000Z',
          context: { intent: 'dice_roll', rollRequestId },
        },
      ],
    });
    let saved;
    await act(async () => {
      saved = await result.current.messageMutation.mutateAsync({
        id: 'retry-answer',
        sender: 'player',
        text: 'Wisdom save: 8 fail',
        context: { intent: 'dice_roll', rollRequestId },
      } as any);
    });
    expect(saved).toEqual(
      expect.objectContaining({ id: 'first-answer', text: 'Wisdom save: 8 fail' }),
    );
  });

  // #1477: the save response is the server's rows (`mapMessage` in server-bun/src/routes/v1/session-messages.ts).
  const saveResponseRow = (row: {
    id: string;
    text: string;
    timestamp: string;
    context: Record<string, unknown>;
  }) => ({
    id: row.id,
    session_id: sessionId,
    speaker_type: 'player',
    speaker_id: null,
    message: row.text,
    context: row.context,
    images: null,
    sequence_number: 1,
    timestamp: row.timestamp,
    created_at: row.timestamp,
    updated_at: row.timestamp,
  });
  const checkSave = (text: string) =>
    ({
      id: ABILITY_CHECK_SAVE_BODY.id,
      sender: 'player',
      text,
      context: ABILITY_CHECK_SAVE_BODY.context,
    }) as any;

  it('#1477: the live check row takes the server card from the save response, with no reload', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    mockSaveSessionMessages.mockResolvedValueOnce({
      messages: [saveResponseRow(ABILITY_CHECK_ROW_SUCCESS)],
    });
    let saved: any;
    await act(async () => {
      saved = await result.current.messageMutation.mutateAsync(
        checkSave(ABILITY_CHECK_SAVE_BODY.message),
      );
    });
    expect(saved.text).toBe(ABILITY_CHECK_ROW_SUCCESS.text);
    expect(saved.context.engineCards).toEqual(ABILITY_CHECK_ROW_SUCCESS.context.engineCards);
    expect(saved.context.engineCards[0].badge).toEqual({
      word: 'SUCCESS',
      tone: 'gold',
      icon: 'check',
    });
  });

  it('#1477: the server verdict wins over the client word, and its card is the one shown', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    mockSaveSessionMessages.mockResolvedValueOnce({
      messages: [saveResponseRow(ABILITY_CHECK_ROW_FAIL)],
    });
    let saved: any;
    await act(async () => {
      // The client wrote "success" on a total below the DC; the server stored "fail".
      saved = await result.current.messageMutation.mutateAsync(
        checkSave('Athletics check: 9 (nat 4+5) success'),
      );
    });
    expect(saved.text).toBe('Athletics check: 9 (nat 4+5) fail');
    expect(saved.context.engineCards).toEqual(ABILITY_CHECK_ROW_FAIL.context.engineCards);
    expect(saved.context.engineCards[0].badge.word).toBe('FAIL');
  });

  it('#1477: a save response with no server card adds no card on the client', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    mockSaveSessionMessages.mockResolvedValueOnce({
      messages: [
        saveResponseRow({
          id: ABILITY_CHECK_SAVE_BODY.id,
          text: ABILITY_CHECK_SAVE_BODY.message,
          timestamp: ABILITY_CHECK_SAVE_BODY.timestamp,
          context: ABILITY_CHECK_SAVE_BODY.context,
        }),
      ],
    });
    let saved: any;
    await act(async () => {
      saved = await result.current.messageMutation.mutateAsync(
        checkSave(ABILITY_CHECK_SAVE_BODY.message),
      );
    });
    expect(saved.context.engineCards).toBeUndefined();
  });

  it('should successfully persist a message', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const message: any = {
      text: 'Hello',
      sender: 'player',
      context: {
        location: 'Tavern',
        emotion: 'happy',
        intent: 'greeting',
        combat_transition: 'start',
        scene_spec: { width: 10, height: 10 },
      },
    };

    let persistedMessage: any;
    await act(async () => {
      persistedMessage = await result.current.messageMutation.mutateAsync(message);
    });

    expect(mockSaveSessionMessages).toHaveBeenCalledWith(sessionId, expect.any(Object));
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'test-uuid',
        message: 'Hello',
        speaker_type: 'player',
        context: expect.objectContaining({
          location: 'Tavern',
          emotion: 'happy',
          intent: 'greeting',
          handouts: null,
          combat_transition: 'start',
          scene_spec: true,
        }),
        timestamp: expect.any(String),
      }),
    );
    expect(persistedMessage.id).toBe('test-uuid');
    expect(result.current.queueStatus).toBe('idle');
  });

  it('updates an existing cached message without adding a second row', () => {
    queryClient.setQueryData(['messages', sessionId, 0], {
      messages: [{ id: 'dm-1', text: 'Early text', sender: 'dm' }],
      hasMore: false,
    });
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

    act(() => {
      result.current.updateMessage({ id: 'dm-1', text: 'Final text', sender: 'dm' });
    });

    expect(queryClient.getQueryData(['messages', sessionId, 0])).toEqual({
      messages: [{ id: 'dm-1', text: 'Final text', sender: 'dm' }],
      hasMore: false,
    });
  });

  it('persists narration_segments with the session message', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const narrationSegments = [
      { type: 'dm', text: 'The captain steps forward.', voice_category: 'narrator' },
      {
        type: 'character',
        text: 'Hold the line.',
        character: 'Captain Sarah Reeves',
        voice_category: 'guard',
      },
    ];
    const message: any = {
      text: 'The captain steps forward. "Hold the line," she says.',
      sender: 'dm',
      context: { location: 'Deck', emotion: 'tense', intent: 'response' },
      narrationSegments,
    };

    await act(async () => {
      await result.current.messageMutation.mutateAsync(message);
    });

    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        speaker_type: 'dm',
        context: expect.objectContaining({
          narration_segments: narrationSegments,
        }),
      }),
    );
  });

  it('persists structured pending roll requests in message context', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const rollRequests = [
      { type: 'skill_check', formula: '1d20+5', purpose: 'Stealth check', dc: 13 },
    ] as any;

    await act(async () => {
      await result.current.messageMutation.mutateAsync({
        text: '',
        sender: 'dm',
        context: { intent: 'pending_roll_request', rollRequests },
      });
    });

    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        speaker_type: 'dm',
        message: '',
        context: expect.objectContaining({
          intent: 'pending_roll_request',
          rollRequests,
        }),
      }),
    );
  });

  it('#570: persists combatData with the session message so the Combat Summary card survives refetch', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const combatData = {
      type: 'summary',
      summary: {
        rounds: 2,
        totalDamage: 15,
        participants: [
          { name: 'Hero', damageDealt: 15, damageTaken: 3, status: 'ok' },
          { name: 'Goblin', damageDealt: 3, damageTaken: 15, status: 'dead' },
        ],
        outcome: 'Combat concluded',
      },
    };

    await act(async () => {
      await result.current.messageMutation.mutateAsync({
        text: 'Combat has ended.',
        sender: 'system',
        context: { combatData },
      } as any);
    });

    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        speaker_type: 'system',
        message: 'Combat has ended.',
        context: expect.objectContaining({
          combatData,
        }),
      }),
    );
  });

  it('does not persist an already-persisted seating transcript', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const seatingTranscript = '⚙️ Engine: Initiative — You: 16 + 2 = 18 (you rolled).';

    await act(async () => {
      await result.current.messageMutation.mutateAsync({
        text: seatingTranscript,
        sender: 'system',
        persist: false,
      });
    });

    expect(mockSaveSessionMessages).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(result.current.queueStatus).toBe('idle');
  });

  it('should retry on failure with exponential backoff', async () => {
    mockInsert
      .mockResolvedValueOnce({ error: { message: 'Failed 1' } })
      .mockResolvedValueOnce({ error: { message: 'Failed 2' } })
      .mockResolvedValueOnce({ error: null });

    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const message: any = { text: 'Retry me', sender: 'player' };

    let persistedMessage: any;
    await act(async () => {
      const mutationPromise = result.current.messageMutation.mutateAsync(message);

      // Advance for first retry
      await vi.advanceTimersByTimeAsync(1000);
      // Advance for second retry
      await vi.advanceTimersByTimeAsync(2000);

      persistedMessage = await mutationPromise;
    });

    expect(mockInsert).toHaveBeenCalledTimes(3);
    expect(persistedMessage.id).toBe('test-uuid');
    expect(result.current.queueStatus).toBe('idle');
  });

  it('does not retry a session-expired persistence failure', async () => {
    mockInsert.mockResolvedValue({ error: { status: 401, message: 'Unauthorized' } });

    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

    await act(async () => {
      await expect(
        result.current.messageMutation.mutateAsync({ text: 'Expired', sender: 'player' } as any),
      ).rejects.toMatchObject({ status: 401 });
    });

    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(result.current.queueStatus).toBe('error');
  });

  it('does not retry a network failure after the REST retry budget is spent', async () => {
    mockInsert.mockResolvedValue({ error: new TypeError('Failed to fetch') });

    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

    await act(async () => {
      await expect(
        result.current.messageMutation.mutateAsync({
          text: 'Keep this turn',
          sender: 'player',
        } as any),
      ).rejects.toThrow('Failed to fetch');
    });

    expect(mockSaveSessionMessages).toHaveBeenCalledTimes(1);
    expect(result.current.queueStatus).toBe('error');
  });

  it('should add to queue and set error status after max retries', async () => {
    mockInsert.mockResolvedValue({ error: { message: 'Persistent failure' } });

    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const message: any = { text: 'Fail me', sender: 'player' };

    await act(async () => {
      const mutationPromise = result.current.messageMutation.mutateAsync(message);
      const handledPromise = mutationPromise.catch(() => undefined);

      // Max retries is 3
      for (let i = 0; i < 3; i++) {
        await vi.runAllTimersAsync();
      }

      await handledPromise;
    });

    expect(mockInsert).toHaveBeenCalledTimes(3);
    expect(result.current.queueStatus).toBe('error');
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
      }),
    );
  });

  it('should process batch of queued messages when a new message succeeds', async () => {
    mockInsert
      // Initial failures to get message into queue (3 attempts)
      .mockResolvedValueOnce({ error: { message: 'Fail' } })
      .mockResolvedValueOnce({ error: { message: 'Fail' } })
      .mockResolvedValueOnce({ error: { message: 'Fail' } })
      // Next attempt (new message) succeeds
      .mockResolvedValueOnce({ error: null }) // Individual insert
      .mockResolvedValueOnce({ error: null }); // Batch insert

    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

    // 1. Get a message into the queue
    await act(async () => {
      const p = result.current.messageMutation.mutateAsync({
        text: 'Queued',
        sender: 'system',
        context: {
          location: 'Cave',
          combat_transition: 'start',
          scene_spec: { width: 10, height: 10 },
        },
      } as any);
      const handled = p.catch(() => undefined);
      await vi.runAllTimersAsync();
      await handled;
    });

    // 2. Send a new message that succeeds
    (uuidv4 as any).mockReturnValue('new-uuid');
    await act(async () => {
      await result.current.messageMutation.mutateAsync({
        text: 'Success',
        sender: 'player',
      } as any);
    });

    // 5 calls: 3 for failed message, 1 for successful message, 1 for batch
    expect(mockInsert).toHaveBeenCalledTimes(5);
    // Verify batch insert had the context
    expect(mockInsert).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'Queued',
          context: expect.objectContaining({
            location: 'Cave',
            combat_transition: 'start',
            scene_spec: true,
          }),
        }),
      ]),
    );
  });

  describe('opening scene (#2379)', () => {
    it('marks the greeting so the server keeps one per session, and sends exactly the body the route tests post', async () => {
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await result.current.messageMutation.mutateAsync(
          initialGreetingMessage(INITIAL_GREETING_IDS[0]) as any,
        );
      });

      expect(mockSaveSessionMessages).toHaveBeenCalledTimes(1);
      expect(mockSaveSessionMessages).toHaveBeenCalledWith(
        sessionId,
        initialGreetingWireBody(INITIAL_GREETING_IDS[0]),
      );
    });
  });

  describe('"Previously On" recap (#2386)', () => {
    it('marks the recap so the server keeps one per session, and sends exactly the body the route tests post', async () => {
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await result.current.messageMutation.mutateAsync(
          previouslyOnMessage(PREVIOUSLY_ON_IDS[0]) as any,
        );
      });

      expect(mockSaveSessionMessages).toHaveBeenCalledTimes(1);
      expect(mockSaveSessionMessages).toHaveBeenCalledWith(
        sessionId,
        previouslyOnWireBody(PREVIOUSLY_ON_IDS[0]),
      );
    });

    it('keeps the mark when the recap is saved again from the retry queue', async () => {
      mockInsert
        .mockResolvedValueOnce({ error: { message: 'Fail' } })
        .mockResolvedValueOnce({ error: { message: 'Fail' } })
        .mockResolvedValueOnce({ error: { message: 'Fail' } })
        .mockResolvedValue({ error: null });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        const saved = result.current.messageMutation.mutateAsync(
          previouslyOnMessage(PREVIOUSLY_ON_IDS[0]) as any,
        );
        const handled = saved.catch(() => undefined);
        await vi.runAllTimersAsync();
        await handled;
      });
      // A later successful save flushes the retry queue (the manual
      // retryQueuedMessages trigger was deleted in #2664 step 1; the queue
      // now flushes only on the next success).
      await act(async () => {
        await result.current.messageMutation.mutateAsync({
          text: 'After',
          sender: 'player',
        } as any);
      });

      expect(mockSaveSessionMessages).toHaveBeenLastCalledWith(sessionId, [
        previouslyOnWireBody(PREVIOUSLY_ON_IDS[0]),
      ]);
    });
  });

  it('saves separate choices with exactly the body the real route accepts (#868)', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    await act(async () => {
      await result.current.messageMutation.mutateAsync({
        id: DM_OPTIONS_RELOAD.id,
        text: DM_OPTIONS_RELOAD.message,
        sender: 'dm',
        timestamp: DM_OPTIONS_RELOAD.timestamp,
        context: DM_OPTIONS_RELOAD.context,
      });
    });
    expect(mockSaveSessionMessages).toHaveBeenCalledWith(sessionId, DM_OPTIONS_RELOAD);
  });

  describe('the saved context has one key list (#2234)', () => {
    /** Every optional key of the saved context. */
    const full = {
      id: lateStoryWireBody.id,
      text: LATE_STORY.text,
      sender: 'dm',
      timestamp: LATE_STORY.timestamp,
      rollRequests: [{ type: 'check', formula: '1d20', purpose: 'Look' }],
      narrationSegments: [{ type: 'dm', text: LATE_STORY.text }],
      context: {
        ...LATE_STORY.context,
        location: 'the hall',
        rollRequestId: 'roll-1',
        handouts: [{ title: 'Note' }],
        actionOptions: ['Look', 'Leave'],
        scene_spec: true,
        combatEngineBlocks: [{ sequence: 0, round: 1, source: 'player', lines: ['line'] }],
        combatEnded: true,
        initialGreeting: true,
        previouslyOn: true,
        engineCards: [{ kind: 'attack' }],
        combatData: { rounds: 2 },
        storyTrackers: [{ name: 'Clock', value: 1 }],
      },
    };

    it('sends exactly the body the route test posts for a late story', async () => {
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
      await act(async () => {
        await result.current.messageMutation.mutateAsync({
          id: lateStoryWireBody.id,
          sender: 'dm',
          ...LATE_STORY,
        } as any);
      });
      expect(mockSaveSessionMessages).toHaveBeenCalledWith(sessionId, lateStoryWireBody);
    });

    it('the flush of a queued message sends the same body as the first save', async () => {
      const failed = { error: { message: 'Fail' } };
      mockInsert
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce(failed)
        .mockResolvedValue({ error: null });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
      await act(async () => {
        const handled = result.current.messageMutation
          .mutateAsync(full as any)
          .catch(() => undefined);
        await vi.runAllTimersAsync();
        await handled;
      });
      await act(async () => {
        await result.current.messageMutation.mutateAsync({
          text: 'After',
          sender: 'player',
        } as any);
      });
      const [first] = mockSaveSessionMessages.mock.calls.map(([, body]) => body);
      expect(first).toMatchObject({
        context: { tellsThroughRowId: LATE_STORY.context.tellsThroughRowId },
      });
      expect(mockSaveSessionMessages).toHaveBeenLastCalledWith(sessionId, [first]);
    });
  });

  describe('narrative roll replies (#2280)', () => {
    const refusal = (): Error & { status: number } =>
      Object.assign(new Error('Validation failed (422): /message Expected string length'), {
        status: 422,
      });

    for (const turn of DM_ROLL_REPLY_TURNS) {
      it(`sends exactly the body the route test posts: ${turn.name}`, async () => {
        const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
        const message = rollReplyMessage(
          { ...turn.reply, sender: 'dm', timestamp: turn.timestamp } as any,
          turn.dmMessageId,
          turn.rollRequests as any,
        );

        await act(async () => {
          await result.current.messageMutation.mutateAsync(message);
        });

        expect(mockSaveSessionMessages).toHaveBeenCalledTimes(1);
        expect(mockSaveSessionMessages).toHaveBeenCalledWith(sessionId, turn.wireBody);
      });
    }

    it('run M5: a save the server refused is not queued, so the roll that follows still saves', async () => {
      mockInsert.mockImplementation(async (payload: any) => {
        if (!Array.isArray(payload) && payload.message === '') throw refusal();
        return { error: null };
      });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        const refused = result.current.messageMutation
          .mutateAsync({ id: 'dm-1', text: '', sender: 'dm' } as any)
          .catch((error: unknown) => error);
        await vi.runAllTimersAsync();
        expect(await refused).toMatchObject({ status: 422 });
      });
      // A 4xx is the same answer every time: one attempt, nothing parked for later.
      expect(mockInsert).toHaveBeenCalledTimes(1);

      await act(async () => {
        await result.current.messageMutation.mutateAsync({
          text: 'Perception check: 7 (nat 6+1)',
          sender: 'player',
        } as any);
      });
      expect(mockInsert).toHaveBeenCalledTimes(2);
      expect(result.current.queueStatus).toBe('idle');
    });

    it('a queued failure never fails a later, unrelated save', async () => {
      mockInsert
        .mockResolvedValueOnce({ error: { message: 'Fail' } })
        .mockResolvedValueOnce({ error: { message: 'Fail' } })
        .mockResolvedValueOnce({ error: { message: 'Fail' } })
        // The next message's own save works...
        .mockResolvedValueOnce({ error: null })
        // ...and the flush of the earlier failure fails again.
        .mockResolvedValueOnce({ error: { message: 'Still failing' } });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        const p = result.current.messageMutation
          .mutateAsync({ text: 'Queued', sender: 'system' } as any)
          .catch(() => undefined);
        await vi.runAllTimersAsync();
        await p;
      });

      (uuidv4 as any).mockReturnValue('roll-uuid');
      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({
            text: 'Perception check: 7 (nat 6+1)',
            sender: 'player',
          } as any),
        ).resolves.toMatchObject({ id: 'roll-uuid' });
        await vi.runAllTimersAsync();
      });
      expect(mockInsert).toHaveBeenCalledTimes(5);
    });
  });

  it('#2291: sends the declined-roll line exactly as the route test posts it', async () => {
    const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });
    const line = {
      ...declinedRollMessage(RUN_11_INSIGHT.rollRequests[0]?.purpose),
      id: DECLINED_ROLL_LINE.id,
      timestamp: DECLINED_ROLL_LINE.timestamp,
    };

    await act(async () => {
      await result.current.messageMutation.mutateAsync(line);
    });

    expect(mockSaveSessionMessages).toHaveBeenCalledWith(sessionId, DECLINED_ROLL_BODY);
  });

  describe('#2517 fallen-character refusal', () => {
    // The exact error shape the REST client throws for the session-messages
    // 409 (UserDataApiRequestError: status + JSON payload).
    const fallenRefusal = (): Error & { status: number; payload: Record<string, unknown> } =>
      Object.assign(new Error('This character has fallen and the tale has ended. (409)'), {
        status: 409,
        payload: {
          error:
            'This character has fallen and the tale has ended. No further messages can be sent in this session.',
          terminalState: 'party_defeated',
        },
      });

    it('shows no error toast when the save is refused because the character has fallen', async () => {
      mockSaveSessionMessages.mockRejectedValue(fallenRefusal());
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({ text: 'Hello?', sender: 'player' } as any),
        ).rejects.toMatchObject({ status: 409 });
      });

      // The end state replaces the game; a "server refused" toast on top of
      // it is the generic error the round-1 FIX review forbade.
      expect(mockToast).not.toHaveBeenCalled();
      // A refusal is never parked for a later flush either.
    });

    it('still toasts for a refusal that is not the fallen-character one', async () => {
      mockSaveSessionMessages.mockRejectedValue(
        Object.assign(new Error('Conflict (409)'), { status: 409, payload: { error: 'conflict' } }),
      );
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({ text: 'Hello?', sender: 'player' } as any),
        ).rejects.toMatchObject({ status: 409 });
      });

      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });
  });

  describe('failed sends (#88)', () => {
    // The #2517 block above sets mockRejectedValue on the wrapper; the outer
    // beforeEach's clearAllMocks clears calls, not implementations — so a
    // stale 409 would swallow these mockInsert-driven failures. Restore the
    // wrapper (same shape as the hoisted factory) before each case here.
    beforeEach(() => {
      mockSaveSessionMessages.mockImplementation(async (_sessionId: string, payload: unknown) => {
        const result = await mockInsert(payload);
        if (result.error) throw result.error;
        return { messages: [] };
      });
    });

    it('keeps a retryable player failure visible as a failed row', async () => {
      mockInsert.mockResolvedValue({ error: new TypeError('Failed to fetch') });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({ text: 'Hello?', sender: 'player' } as any),
        ).rejects.toThrow('Failed to fetch');
      });

      expect(result.current.failedSends).toHaveLength(1);
      expect(result.current.failedSends[0]).toMatchObject({
        text: 'Hello?',
        sender: 'player',
        context: { sendFailed: true },
      });
      // The bubble is the retry UI now, but the toast stays (existing tests pin it).
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });

    it('adds no failed row for a refused save (retrying it verbatim fails again)', async () => {
      mockSaveSessionMessages.mockRejectedValue(
        Object.assign(new Error('Conflict (409)'), { status: 409, payload: { error: 'conflict' } }),
      );
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({ text: 'Hello?', sender: 'player' } as any),
        ).rejects.toMatchObject({ status: 409 });
      });

      expect(result.current.failedSends).toHaveLength(0);
    });

    it('adds no failed row for the fallen-character refusal', async () => {
      mockSaveSessionMessages.mockRejectedValue(
        Object.assign(new Error('This character has fallen and the tale has ended. (409)'), {
          status: 409,
          payload: {
            error:
              'This character has fallen and the tale has ended. No further messages can be sent in this session.',
            terminalState: 'party_defeated',
          },
        }),
      );
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({ text: 'Hello?', sender: 'player' } as any),
        ).rejects.toMatchObject({ status: 409 });
      });

      expect(result.current.failedSends).toHaveLength(0);
      expect(mockToast).not.toHaveBeenCalled();
    });

    it('adds no failed row for a non-player send', async () => {
      mockInsert.mockResolvedValue({ error: new TypeError('Failed to fetch') });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({
            text: 'Engine note',
            sender: 'system',
          } as any),
        ).rejects.toThrow('Failed to fetch');
      });

      expect(result.current.failedSends).toHaveLength(0);
    });

    it('clearFailedSend drops the row', async () => {
      mockInsert.mockResolvedValue({ error: new TypeError('Failed to fetch') });
      const { result } = renderHook(() => useMessageQueue(sessionId), { wrapper });

      await act(async () => {
        await expect(
          result.current.messageMutation.mutateAsync({ text: 'Hello?', sender: 'player' } as any),
        ).rejects.toThrow('Failed to fetch');
      });
      expect(result.current.failedSends).toHaveLength(1);

      act(() => {
        result.current.clearFailedSend(result.current.failedSends[0]);
      });
      expect(result.current.failedSends).toHaveLength(0);
    });
  });
});
