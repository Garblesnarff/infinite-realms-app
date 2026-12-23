/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2134: the DM answers a turn with nothing. The player gets one line with a Retry, and the retry asks
 * the DM again for the saved message. Real queue, handler, dice command, `useAIResponse`,
 * `AIService` and message cache; the server is a list and the model is a stub.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import { NO_DM_REPLY_MESSAGE } from '../unanswered-reply';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { userDataApi } from '@/services/user-data-api';

const SESSION = DYING_SCHOLAR_ENCOUNTER.sessionId;
const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const store = {
    encounter: null as any,
    set(next: any) {
      store.encounter = next;
      store.snap = make();
      listeners.forEach((l) => l());
    },
    snap: null as any,
    subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
  };
  const refreshCombatState = async () => store.encounter;
  const recordDeathSaveTally = () => {};
  const make = () => ({
    state: {
      isInCombat: !!store.encounter,
      activeEncounter: store.encounter,
      deathSaveTallies: {},
    },
    refreshCombatState,
    recordDeathSaveTally,
  });
  store.snap = make();
  return {
    store,
    generateText: vi.fn(),
    rows: { list: [] as any[] },
    memories: vi.fn(async () => []),
  };
});

vi.mock('@/infrastructure/api', async (o) => ({
  ...(await o<any>()),
  llmApiClient: { generateText: h.generateText },
}));
vi.mock('@/services/user-data-api', () => ({
  isTerminalDefeatError: () => false,
  userDataApi: {
    listSessionMessages: vi.fn(async () => ({
      messages: h.rows.list.map((r) => ({ ...r })),
      total: h.rows.list.length,
    })),
    saveSessionMessages: vi.fn(async (_s: string, row: any) => {
      h.rows.list = [...h.rows.list.filter((r) => r.id !== row.id), { ...row }];
      return {};
    }),
    getSessionContext: vi.fn(async () => ({
      id: 's',
      campaign_id: 'c',
      character_id: '01029f3b-1ece-4c52-bb0b-1ad7add8696b',
      campaign: { id: 'c', name: 'C' },
      character: { id: '01029f3b-1ece-4c52-bb0b-1ad7add8696b', name: 'The Scholar' },
    })),
    getTacticalMapContext: vi.fn(async () => ({
      ok: true,
      json: async () => ({ tacticalContext: 'THE FIGHT IS OVER', deliveryToken: 't' }),
    })),
    detectDeclaredAttack: vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    fetchSessionFallenState: vi.fn(async () => null),
    endTacticalMap: vi.fn(),
    applyDmTacticalActions: vi.fn(),
    applyDmHandoutActions: vi.fn(),
    reportClientFailure: vi.fn(),
  },
}));
vi.mock('@/services/narrative/scene-state-client', () => ({
  fetchSceneState: vi.fn(async () => null),
}));
vi.mock('@/services/memory-manager', () => ({
  MemoryManager: {
    getRelevantMemories: h.memories,
    saveMemories: vi.fn(),
    extractMemories: vi.fn(async () => ({ memories: [] })),
  },
}));
vi.mock('@/hooks/ai/session-logger', () => ({
  logIncomingRolls: vi.fn(async () => undefined),
  logRollRequests: vi.fn(async () => undefined),
}));
vi.mock('@/services/voice-consistency-service', () => ({
  voiceConsistencyService: { processVoiceAssignments: vi.fn(async () => undefined) },
}));
vi.mock('@/hooks/use-session-story-socket', () => ({ useSessionStorySocket: () => vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u' }, userPlan: 'pro' }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: vi.fn(async () => undefined) }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    processAiResponse: vi.fn(),
    setGamePhase: vi.fn(),
    cancelDiceRoll: vi.fn(),
    state: { currentPhase: 'combat', diceRollQueue: { pendingRolls: [] } },
  }),
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: null }, dispatch: vi.fn() }),
}));
vi.mock('@/contexts/CombatContext', async () => {
  const React = await import('react');
  const use = () => React.useSyncExternalStore(h.store.subscribe, () => h.store.snap);
  return { useCombat: use, useOptionalCombat: use };
});
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn(async () => undefined) }));
vi.mock('@/services/auth/TokenService', async (o) => ({
  ...(await o<any>()),
  getAuthHeaders: () => ({}),
  getAccessToken: () => 't',
}));
vi.mock('../saved-dm-reply', () => ({
  readSavedDmReply: vi.fn(async () => null),
  waitForSavedDmReply: vi.fn(async () => null),
}));
vi.mock('@/features/game-session/components/game/session/SessionValidator', () => ({
  useSessionValidator: () => vi.fn(async () => true),
}));

const HERO = DYING_SCHOLAR_PARTICIPANT;
const APE = '99999999-1111-4222-8333-444444444444';
const ape = {
  ...HERO,
  id: APE,
  characterId: null,
  name: 'Ape',
  participantType: 'monster',
  turnOrder: 1,
  maxHp: 40,
  vitalState: 'standing',
  status: {
    ...HERO.status,
    participantId: APE,
    currentHp: 40,
    maxHp: 40,
    isConscious: true,
    deathSavesFailures: 0,
  },
};
const standing = {
  ...HERO,
  vitalState: 'standing',
  status: { ...HERO.status, currentHp: 7, isConscious: true, deathSavesFailures: 0 },
};
const fight = () =>
  mapAuthoritativeCombat({
    encounter: { ...DYING_SCHOLAR_ENCOUNTER, currentRound: 3, currentTurnOrder: 0 },
    participants: [standing, ape],
  } as any);

const say = (text: string, combat_actions: any[] = []) =>
  JSON.stringify({
    text,
    narration_segments: [],
    options: [],
    roll_requests: [],
    combat_transition: 'none',
    combat_actions,
  });
let handler: ReturnType<typeof useMessageHandlerLogic>;
let messages: any[] = [];
const update = vi.fn(async () => undefined);

const Harness = () => {
  messages = useMessageContext().messages;
  handler = useMessageHandlerLogic({
    sessionId: SESSION,
    campaignId: 'c',
    characterId: HERO.characterId,
    turnCount: 4,
    updateGameSessionState: update,
  });
  return null;
};
const realNow = Date.now.bind(Date);
let offset = 0;
const later = (ms: number) => {
  offset += ms;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
};
async function mount(encounter: any) {
  later(10_000);
  h.store.set(encounter);
  h.rows.list = [
    {
      id: 'dm-1',
      message: 'The ape roars.',
      speaker_type: 'dm',
      context: {},
      session_id: SESSION,
      sequence_number: 1,
      timestamp: '2026-01-01T00:00:00.000Z',
    },
  ];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MessageProvider sessionId={SESSION}>
        <Harness />
      </MessageProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(messages.length).toBeGreaterThan(0));
}
const settle = (ms = 150) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  h.generateText.mockReset().mockImplementation(async () => say('The dust settles.'));
  h.memories.mockReset().mockResolvedValue([] as any);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ accepted: true, result: {} }))),
  );
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 300));
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const send = async (words: string) => {
  await act(async () => {
    await handler.handleSendMessage(words).catch(() => {});
  });
  await settle();
};
const retry = async () => {
  // `AIService` joins equal requests that start inside 2 s; no player sees a reply and retries so fast.
  later(10_000);
  await act(async () => {
    await handler.retrySendMessage('');
  });
  await settle();
};
const saved = (sender: string) => h.rows.list.filter((row) => row.speaker_type === sender);
const refusedSaves = () =>
  vi
    .mocked(userDataApi.saveSessionMessages)
    .mock.calls.filter(([, row]) => !(row as any).message?.trim());

describe('the DM answers with nothing (#2134)', () => {
  it.each([
    ['a typed message, no fight', 'I look at the door.', null],
    ['a roll, no fight', '/roll 1d100', null],
    ['a roll in a fight', '/roll 1d20', fight()],
  ])('%s: one line, and Retry asks again without a second player row', async (_n, words, state) => {
    await mount(state);
    h.generateText.mockImplementation(async () => say(''));
    await send(words);

    expect(handler.sendError).toBe(NO_DM_REPLY_MESSAGE);
    expect(handler.isProcessing).toBe(false);
    expect(messages.filter((m) => m.sender !== 'player').map((m) => m.text)).toEqual([
      'The ape roars.',
    ]);
    expect(refusedSaves()).toEqual([]);
    const asked = h.generateText.mock.calls.length;
    const said = saved('player');
    expect(said).toHaveLength(1);

    h.generateText.mockImplementation(async () => say('The dust settles.'));
    await retry();
    expect(h.generateText.mock.calls.length).toBeGreaterThan(asked);
    expect(handler.sendError).toBeNull();
    // The same roll, not a new one.
    expect(saved('player')).toEqual(said);
    expect(messages.filter((m) => m.text.includes('The dust settles.'))).toHaveLength(1);
  });

  it('a second blank answer keeps the one line', async () => {
    await mount(null);
    h.generateText.mockImplementation(async () => say(''));
    await send('/roll 1d100');
    await retry();
    expect(handler.sendError).toBe(NO_DM_REPLY_MESSAGE);
    expect(saved('player')).toHaveLength(1);
    expect(saved('system')).toHaveLength(0);
  });

  it('a normal answer shows no line', async () => {
    await mount(null);
    await send('/roll 1d100');
    expect(handler.sendError).toBeNull();
    expect(messages.filter((m) => m.text.includes('The dust settles.'))).toHaveLength(1);
  });

  it('a typed "end turn" has no DM reply on purpose, so it shows no line', async () => {
    await mount(fight());
    await send('end turn');
    expect(h.generateText).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/intent'))).toBe(true);
    expect(handler.sendError).toBeNull();
    expect(userDataApi.reportClientFailure).not.toHaveBeenCalled();
  });
});
