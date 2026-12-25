/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #46: every storyteller candidate failed and the server answered 200 with a degraded envelope.
 * The real queue, handler, useAIResponse, resolution step, AIService and LlmApiClient run; only
 * the network (`fetch`) and the saved rows are stubs. The envelopes are the ones the route's own
 * tests assert.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEGRADED_KEY_LIMIT,
  DEGRADED_UNAVAILABLE,
  DEGRADED_UNAVAILABLE_COUNTED,
} from '../../../../../../../shared/test-fixtures/dm-degraded-envelope';
import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import {
  DM_KEY_LIMIT_MESSAGE,
  UNTOLD_TURN_MESSAGE,
  useMessageHandlerLogic,
} from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { useOpeningFailure } from '@/hooks/opening-failure';
import { combatEndFactsPending } from '@/hooks/use-ai-response';
import { useInitialGreeting } from '@/hooks/use-initial-greeting';
import logger from '@/lib/logger';
import { setPlayerRollHost, settlePendingPlayerRoll } from '@/services/combat/player-roll-bridge';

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
    rows: { list: [] as any[] },
    memories: vi.fn(async () => []),
    extractMemories: vi.fn(async (_text: string) => undefined),
  };
});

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
    getCharacter: vi.fn(async () => ({ id: 'hero', name: 'The Scholar', level: 1 })),
    getCampaign: vi.fn(async () => ({ id: 'c', name: 'C' })),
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
// Off unless VITE_ENABLE_SAFETY_GUARDS is set; test mode turns it on, and "pauses" in the outage
// text would then pause the game before the text is saved.
vi.mock('@/features/safety/types', async (o) => ({ ...(await o<any>()), SAFETY_ENABLED: false }));
vi.mock('@/hooks/use-session-story-socket', () => ({ useSessionStorySocket: () => vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u' }, userPlan: 'pro' }),
}));
vi.mock('@/contexts/MemoryContext', () => ({
  useMemoryContext: () => ({ extractMemories: h.extractMemories }),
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
vi.mock('@/features/game-session/contexts/inspiration-armed-context', () => ({
  useInspirationArmed: () => ({ armed: false, arm: vi.fn(), disarm: vi.fn() }),
}));
vi.mock('@/services/combat/player-movement-remaining', () => ({
  actorMovementRemaining: vi.fn(async () => 30),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn(async () => undefined) }));
vi.mock('@/services/auth/TokenService', async (o) => ({
  ...(await o<any>()),
  getAuthHeaders: () => ({}),
  getAccessToken: () => 't',
  loadCachedSession: () => ({ access_token: 't', refresh_token: 'r' }),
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
const board = (holder: 'hero' | 'ape', hero: any = standing, round = 3) =>
  mapAuthoritativeCombat({
    encounter: {
      ...DYING_SCHOLAR_ENCOUNTER,
      currentRound: round,
      currentTurnOrder: holder === 'hero' ? 0 : 1,
    },
    participants: [hero, ape],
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
const act_ = (action_type: string, extra = {}) => ({
  actor_id: HERO.id,
  action_type,
  target_ids: [],
  weapon_id: null,
  spell_id: null,
  slot_level: null,
  movement_feet: 0,
  ...extra,
});

let handler: ReturnType<typeof useMessageHandlerLogic>;
let messages: any[] = [];
let intents: any[] = [];
let onIntent: (intent: any) => any;
/** What the route answers, one entry for each generate call, and the bodies it was sent. */
let replies: Array<Record<string, unknown> | { deltas: string[]; done: Record<string, unknown> }> =
  [];
let requests: any[] = [];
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
/** The two wire forms of POST /v1/llm/generate: JSON, and SSE when the body asks for a stream. */
const answerGenerate = (body: any): Response => {
  requests.push(body);
  const reply = replies.shift() ?? { text: say('The dust settles.') };
  const { deltas, done } = 'done' in reply ? (reply as any) : { deltas: [], done: reply };
  if (!body.stream) return Response.json(done);
  const events = [
    ...deltas.map((text: string) => ({ type: 'delta', text })),
    { type: 'done', payload: done },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
};
let mounts = 0;
const realNow = Date.now.bind(Date);
async function mount(encounter: any) {
  mounts += 1;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + mounts * 10_000);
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
  replies = [];
  requests = [];
  h.memories.mockReset().mockResolvedValue([] as any);
  intents = [];
  onIntent = () => ({});
  setPlayerRollHost({
    present: (_spec: any, s: any) => {
      queueMicrotask(() => s({ d20: 15 }));
      return { rollId: 'r', dismiss: () => {} };
    },
  } as any);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: any) => {
      const p = String(url);
      if (p.includes('/v1/llm/generate')) return answerGenerate(JSON.parse(String(init?.body)));
      if (p.includes('/status')) return new Response(JSON.stringify({ encounter: { version: 1 } }));
      if (!p.includes('/intent')) return new Response('{}');
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.phase === 'propose')
        return new Response(
          JSON.stringify({
            proposal: {
              movementOnly: false,
              legal: true,
              weaponName: 'Quarterstaff',
              attackBonus: 5,
              targetAc: 12,
              advantage: false,
              disadvantage: false,
              targetLabel: 'Ape',
            },
          }),
        );
      intents.push(body.intent);
      const out = await onIntent(body.intent);
      return new Response(JSON.stringify({ accepted: true, result: out }));
    }),
  );
});
afterEach(async () => {
  settlePendingPlayerRoll({ d20: null });
  await new Promise((r) => setTimeout(r, 300));
  cleanup();
  setPlayerRollHost(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const HIT = {
  actorId: HERO.id,
  targetId: APE,
  actorName: 'The Scholar',
  targetName: 'Ape',
  d20: 15,
  attackBonus: 5,
  totalAttackRoll: 20,
  targetAC: 12,
  hit: true,
  finalDamage: 5,
  damageType: 'bludgeoning',
  targetNewHp: 35,
  targetIsConscious: true,
  targetIsDead: false,
  targetCondition: 'near death',
  weaponResolution: { resolved: 'Quarterstaff', substituted: false },
};
const WORDS = 'I hit the ape with my quarterstaff.';
const LOOK = 'I look around the hall.';
const SWING = {
  text: say('You swing.', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]),
};
const attacks = () => intents.filter((intent) => intent.type === 'attack');
const rowsOf = (sender: string) => messages.filter((m) => m.sender === sender);
const savedRows = (speaker: string) => h.rows.list.filter((r) => r.speaker_type === speaker);
/** Every text a reader of the story can get: the screen, the saved rows, memory, the DM. */
const storyTexts = () =>
  JSON.stringify([
    rowsOf('dm').map((m) => m.text),
    savedRows('dm'),
    h.extractMemories.mock.calls,
    requests.map((request) => request.prompt),
  ]);
const send = async (words: string, context?: any) => {
  await act(async () => {
    await handler.handleSendMessage(words, context).catch(() => {});
  });
  await settle(300);
};
const retry = async () => {
  await act(async () => {
    await handler.retrySendMessage('').catch(() => {});
  });
  await settle(300);
};

const SILENT = 'The storyteller did not answer. Your message is still here.';

describe('#46 a degraded envelope is a failed turn', () => {
  it.each([
    [DEGRADED_UNAVAILABLE, SILENT],
    [DEGRADED_UNAVAILABLE_COUNTED, `${SILENT} This try counted as one of today's messages.`],
    [DEGRADED_KEY_LIMIT, DM_KEY_LIMIT_MESSAGE],
  ])('a story turn: $reason', async (envelope, words) => {
    await mount(null);
    replies = [{ deltas: ['The hall is '], done: envelope }];
    await send(LOOK);

    expect(requests[0].stream).toBe(true);
    expect(handler.sendError).toBe(words);
    expect(handler.savedReplyReading).toBe(false);
    expect(rowsOf('player').map((m) => m.text)).toEqual([LOOK]);
    expect(rowsOf('dm').map((m) => m.text)).toEqual(['The ape roars.']);
    expect(savedRows('dm')).toHaveLength(1);
    expect(rowsOf('system').map((m) => m.text)).toEqual([words]);
    expect(h.extractMemories).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      'LLM_GENERATE_DEGRADED',
      expect.objectContaining({ reason: envelope.reason }),
    );

    replies = [{ text: say('Dust hangs in the light.') }];
    await retry();
    expect(handler.sendError).toBeNull();
    expect(rowsOf('player')).toHaveLength(1);
    expect(rowsOf('dm').at(-1).text).toContain('Dust hangs in the light.');
    expect(storyTexts()).not.toContain(DEGRADED_UNAVAILABLE.text);
    expect(storyTexts()).not.toContain('The hall is ');
  });

  it('the answer to a roll: the roll stays, and Retry sends it once', async () => {
    await mount(null);
    replies = [DEGRADED_UNAVAILABLE];
    const roll = 'I rolled 17 for Perception.';
    await send(roll, { intent: 'dice_roll', rollRequestId: 'roll-1' });
    expect(handler.sendError).toBe(SILENT);
    expect(savedRows('dm')).toHaveLength(1);

    replies = [{ text: say('You see the trap.') }];
    await retry();
    expect(rowsOf('player').map((m) => m.text)).toEqual([roll]);
    expect(rowsOf('dm').at(-1).text).toContain('You see the trap.');
    expect(storyTexts()).not.toContain(DEGRADED_UNAVAILABLE.text);
  });

  it('a fight turn: the result stands, and Retry asks for the telling only', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    replies = [SWING, DEGRADED_UNAVAILABLE];
    await send(WORDS);

    expect(handler.sendError).toBe(`${UNTOLD_TURN_MESSAGE} ${SILENT}`);
    expect(attacks()).toHaveLength(1);
    expect(savedRows('dm')).toHaveLength(1);
    expect(rowsOf('system').filter((m) => /Ape/.test(m.text))).toHaveLength(1);

    replies = [{ text: say('The staff lands.') }];
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(requests).toHaveLength(3);
    expect(rowsOf('player')).toHaveLength(1);
    expect(rowsOf('dm').at(-1).text).toContain('The staff lands.');
    expect(storyTexts()).not.toContain(DEGRADED_UNAVAILABLE.text);
  });

  it('a fight turn that fails before the engine acts: the words stay and nothing is struck', async () => {
    await mount(board('hero'));
    replies = [DEGRADED_UNAVAILABLE];
    await send(WORDS);
    expect(handler.sendError).toBe(SILENT);
    expect(attacks()).toHaveLength(0);
    expect(rowsOf('player').map((m) => m.text)).toEqual([WORDS]);
    expect(savedRows('dm')).toHaveLength(1);
  });

  it('the telling of a fight the action bar ended: no row, and the next turn tells the end', async () => {
    await mount(null);
    window.sessionStorage.setItem(`ir:combat-end-facts-pending:${SESSION}`, '1');
    replies = [DEGRADED_UNAVAILABLE];
    await send('The fight is over.', { intent: 'combat_end_turn' });
    expect(requests).toHaveLength(1);
    expect(handler.sendError).toBeNull();
    expect(savedRows('dm')).toHaveLength(1);
    expect(combatEndFactsPending(SESSION)).toBe(true);
  });

  // #2320: a stand-in was saved here, and no later visit asked for the real scene.
  it('the opening scene: nothing goes into the story, and the outage text is not shown', async () => {
    h.rows.list = [];
    replies = [DEGRADED_UNAVAILABLE];
    const onGreetingGenerated = vi.fn(async (_message: any) => undefined);
    const { result } = renderHook(() => ({
      opening: useInitialGreeting({
        sessionId: SESSION,
        sessionData: { turn_count: 0 } as any,
        characterId: 'hero',
        campaignId: 'c',
        messages: [],
        messagesLoading: false,
        onGreetingGenerated,
      }),
      reason: useOpeningFailure(),
    }));
    await waitFor(() => expect(result.current.reason).not.toBeNull());
    expect(requests).toHaveLength(1);
    expect(onGreetingGenerated).not.toHaveBeenCalled();
    expect(result.current.reason).toContain('The storyteller did not answer.');
    expect(result.current.reason).not.toContain('storyteller service');
  });
});
