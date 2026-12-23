/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2134: the same quick roll twice. Real command handler, real `useAIResponse`, real message
 * history and save queue; the server and the DM are stubs.
 *
 * Production (2026-12-22): "Rolled 1d100" was answered once, then twice not at all. The turn was
 * taken for a repeat, made no DM request, and its empty reply was refused by the save route (422).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMessageCommandHandler } from '../use-message-command-handler';

import { useAIResponse } from '@/hooks/use-ai-response';
import { useMessageQueue } from '@/hooks/use-message-queue';
import { useMessages } from '@/hooks/use-messages';
import { userDataApi } from '@/services/user-data-api';

const SESSION = 'session-repeat-roll';

vi.mock('@/hooks/ai/dm-actions-handler', () => ({
  handleDmActionsAndTransitions: vi.fn(async (params: any) => ({
    result: params.result,
    responseText: params.result.text,
    narrationSegments: [],
    deliveredHandouts: undefined,
    isInCombat: false,
    activeEncounter: null,
  })),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn() }),
}));
vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => {
    const { data } = useMessages(SESSION);
    const { messageMutation } = useMessageQueue(SESSION);
    return { messages: data, sendMessage: messageMutation.mutateAsync };
  },
}));

// Mock dependencies
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({ userPlan: 'pro' })),
}));

// Combat truth now arrives through refreshCombatState(), which re-reads the server. The
// default here is "no combat"; see browser-combat-pipeline.test.tsx for the same pipeline
// running against the real provider, reducer and sync hook rather than this stub.
vi.mock('@/contexts/CombatContext', () => ({
  useCombat: vi.fn(() => ({
    state: { isInCombat: false, activeEncounter: null },
    refreshCombatState: vi.fn(async () => null),
  })),
}));

vi.mock('@/contexts/GameContext', () => ({
  useGame: vi.fn(() => ({
    state: {
      currentPhase: 'exploration',
      diceRollQueue: { pendingRolls: [] },
    },
    setGamePhase: vi.fn(),
  })),
}));

// fetchGameContext() (see src/hooks/use-ai-response.ts) now fetches session/campaign/character
// data via userDataApi.getSessionContext() (a single Bun server REST call) instead of a
// supabase.from('game_sessions').select(...).single() join, so the mock target was updated
// to match. The real payload shape uses singular `campaign`/`character` keys (not the old
// `campaigns`/`characters` join aliases).
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    saveSessionMessages: vi.fn(),
    listSessionMessages: vi.fn(),
    getSessionContext: vi.fn(),
    getTacticalMapContext: vi.fn(),
    endTacticalMap: vi.fn(),
    applyDmTacticalActions: vi.fn(),
    clearPendingCombatIntent: vi.fn(),
  },
}));

vi.mock('@/services/ai-service', () => ({
  AIService: {
    chatWithDM: vi.fn(),
  },
}));

vi.mock('@/services/memory-manager', () => ({
  MemoryManager: {
    getRelevantMemories: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('@/services/voice-consistency-service', () => ({
  voiceConsistencyService: {
    processVoiceAssignments: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/hooks/ai/game-phase-updater', () => ({
  updateGamePhase: vi.fn(),
  clampCombatIntentFlags: vi.fn((start, end) => ({
    shouldStartCombat: start,
    shouldEndCombat: end,
  })),
}));

vi.mock('@/hooks/ai/roll-processor', () => ({
  processRollRequests: vi.fn().mockResolvedValue({
    playerRollRequests: [],
    npcRollResults: [],
    npcRollContinuationText: '',
  }),
}));

vi.mock('@/hooks/ai/session-logger', () => ({
  logIncomingRolls: vi.fn().mockResolvedValue(undefined),
  logRollRequests: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/utils/combatDetection', () => ({
  detectCombatFromText: vi.fn(() => ({
    isCombat: false,
    confidence: 0,
    shouldStartCombat: false,
    shouldEndCombat: false,
    enemies: [],
    combatActions: [],
  })),
}));

// ensure-action-options repairs option-less DM turns via llmApiClient; keep it
// deterministic and offline in unit tests.
vi.mock('@/infrastructure/api', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    llmApiClient: {
      generateText: vi
        .fn()
        .mockResolvedValue(
          'A. **Look around**, survey your surroundings.\nB. **Press on**, continue toward your goal.\nC. **Call out**, announce your presence.',
        ),
    },
  };
});
vi.mock('@/contexts/CharacterContext', () => ({
  // #400: the owned sheet for the suggestion filter; null keeps the filter a no-op here.
  useCharacter: () => ({ state: { character: null } }),
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

/** Stored rows, as the server keeps them. The client loads the newest 50. */
let rows: any[] = [];
const store = (message: string, speaker_type: string, extra: Record<string, unknown> = {}) =>
  rows.push({
    id: `row-${rows.length + 1}`,
    sequence_number: rows.length + 1,
    timestamp: new Date(1_000_000 + rows.length).toISOString(),
    message,
    speaker_type,
    context: {},
    ...extra,
  });

describe('a repeated quick roll (#2134)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    rows = [];
    for (let index = 0; index < 60; index += 1) store(`Earlier line ${index}`, 'dm');
    vi.mocked(userDataApi.listSessionMessages).mockImplementation(
      // The reload arrives after the save answers, as over a network.
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ messages: rows.slice(-50), total: rows.length } as any), 20),
        ),
    );
    vi.mocked(userDataApi.saveSessionMessages).mockImplementation(
      async (_session, payload: any) => {
        // A save takes a round trip, so the chat redraws with the unsaved row before it answers.
        await new Promise((resolve) => setTimeout(resolve, 10));
        store(payload.message, payload.speaker_type, { id: payload.id, context: payload.context });
        return { messages: [] };
      },
    );
    vi.mocked(userDataApi.getSessionContext).mockResolvedValue({
      id: SESSION,
      campaign_id: 'camp-1',
      character_id: 'char-1',
      campaign: { id: 'camp-1', name: 'Camp' },
      character: { id: 'char-1', name: 'Char' },
    } as any);
    const { AIService } = await import('@/services/ai-service');
    vi.mocked(AIService.chatWithDM).mockResolvedValue({
      text: 'The die settles.',
      narrationSegments: [],
      dice_rolls: [],
      roll_requests: [],
      combatDetection: { isCombat: false },
    } as any);
  });

  afterEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });

  const table = () => {
    const client = new QueryClient();
    return renderHook(
      () => ({
        messages: useMessages(SESSION).data,
        handler: useMessageCommandHandler({
          sessionId: SESSION,
          updateGameSessionState: vi.fn(),
        }),
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
  };

  const savedByDm = () =>
    vi
      .mocked(userDataApi.saveSessionMessages)
      .mock.calls.map((call) => call[1] as any)
      .filter((row) => row.speaker_type === 'dm');

  it('gives two different rolls their own turns, even over the same history', async () => {
    const { AIService } = await import('@/services/ai-service');
    const { result } = renderHook(() => useAIResponse());
    const before = { id: 'row-1', text: 'Earlier.', sender: 'dm' };
    const roll = (id: string) =>
      [before, { id, text: 'Rolled 1d100', sender: 'player', context: {} }] as any;

    await result.current.getAIResponse(roll('roll-a'), SESSION);
    await result.current.getAIResponse(roll('roll-b'), SESSION);
    expect(AIService.chatWithDM).toHaveBeenCalledTimes(2);

    // The guard still stops one message from being answered twice.
    const again = await result.current.getAIResponse(roll('roll-b'), SESSION);
    expect(AIService.chatWithDM).toHaveBeenCalledTimes(2);
    expect(again.text).toBe('');
  });

  it('asks the DM every time and saves every answer', async () => {
    const { AIService } = await import('@/services/ai-service');
    const { result } = table();

    for (const turn of [1, 2, 3]) {
      await waitFor(() => expect(result.current.messages).toHaveLength(50));
      // Outside `act`, which would hold every redraw until the whole turn had finished.
      await result.current.handler.handleDiceCommand('/roll 1d100');
      expect(AIService.chatWithDM).toHaveBeenCalledTimes(turn);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }

    expect(savedByDm().map((row) => row.message)).toEqual([
      'The die settles.',
      'The die settles.',
      'The die settles.',
    ]);
  });
});
