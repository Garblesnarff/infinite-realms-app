/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2178: every way a fight can end asks the DM for its telling once, and a lost fight, which has
 * its own end screen, not at all. Runs the real queue, handler, useAIResponse, AIService and
 * action bar hook; only HTTP, the model and the dice popup are stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { useCombatLegalActions } from '@/features/game-session/hooks/use-combat-legal-actions';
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
let bar: ReturnType<typeof useCombatLegalActions>;
let messages: any[] = [];
let intents: any[] = [];
let onIntent: (intent: any) => any;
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
  bar = useCombatLegalActions({
    enabled: !!h.store.encounter,
    onSendMessage: async () => {},
    onSendText: (t) => handler.handleSendMessage(t),
    onFightEnded: (line) =>
      void handler.handleSendMessage(line, { intent: 'combat_end_turn' } as any),
  });
  return null;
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
  await waitFor(() => expect(bar.actions.length).toBeGreaterThan(0));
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
      if (p.includes('/legal-actions'))
        return new Response(
          JSON.stringify({
            actorId: HERO.id,
            actions: [
              { type: 'attack', label: 'Quarterstaff', weaponId: 'quarterstaff', targetIds: [APE] },
            ],
          }),
        );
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
      if (out?.status) return new Response(JSON.stringify(out.body), { status: out.status });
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

const KILL = {
  actorId: HERO.id,
  targetId: APE,
  actorName: 'The Scholar',
  targetName: 'Ape',
  d20: 15,
  attackBonus: 5,
  totalAttackRoll: 20,
  targetAC: 12,
  hit: true,
  finalDamage: 40,
  damageType: 'bludgeoning',
  targetNewHp: 0,
  targetIsConscious: false,
  targetIsDead: true,
  targetCondition: 'near death',
  weaponResolution: { resolved: 'Quarterstaff', substituted: false },
};
const WON = { combatEnded: true, endedReason: 'last_hostile_defeated' };
const endsWith = (type: string, result: any) => {
  onIntent = (i) => (i.type === type ? (h.store.set(null), result) : {});
};

describe('every way a fight ends asks the DM for one telling (#2178)', () => {
  const barCases: Array<[string, any, any, number]> = [
    [
      'last blow',
      { type: 'attack', label: 'Quarterstaff', weaponId: 'quarterstaff', targetIds: [APE] },
      { ...KILL, ...WON },
      1,
    ],
    [
      'flee',
      { type: 'flee', label: 'Flee' },
      { exit: 'fled', combatEnded: true, endedReason: 'abandoned' },
      1,
    ],
    [
      'yield',
      { type: 'yield', label: 'Yield' },
      { exit: 'surrendered', combatEnded: true, endedReason: 'player_surrendered' },
      1,
    ],
    [
      "creature's turn, stable",
      { type: 'end_turn', label: 'End turn' },
      { npcTurns: { results: [], combatEnded: true, endedReason: 'player_down_stable' } },
      1,
    ],
    [
      'lost fight',
      { type: 'end_turn', label: 'End turn' },
      { npcTurns: { results: [], combatEnded: true, endedReason: 'party_defeated' } },
      0,
    ],
  ];
  it.each(barCases)('bar: %s', async (_n, action, result, want) => {
    await mount(board('hero'));
    endsWith(action.type, result);
    await act(async () => {
      await bar.runAction(action, { exitConfirmed: true });
    });
    await settle();
    expect(intents.map((i) => i.type)).toEqual([action.type]);
    expect(h.generateText).toHaveBeenCalledTimes(want);
  });

  it.each([
    [
      'last blow',
      act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' }),
      'I hit the ape with my quarterstaff.',
      { ...KILL, ...WON },
    ],
    [
      'flee',
      act_('flee'),
      'I flee from the fight.',
      { exit: 'fled', combatEnded: true, endedReason: 'abandoned' },
    ],
    [
      'yield',
      act_('yield'),
      'I surrender.',
      { exit: 'surrendered', combatEnded: true, endedReason: 'player_surrendered' },
    ],
  ])('typed: %s = one declaration + one narration', async (_n, action, words, result) => {
    await mount(board('hero'));
    endsWith(action.action_type, result);
    h.generateText.mockImplementationOnce(async () => say('You act.', [action]));
    await act(async () => {
      await handler.handleSendMessage(words);
    });
    await settle();
    expect(intents.map((i) => i.type)).toContain(action.action_type);
    expect(h.generateText).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['player_down_stable', 1],
    // A lost fight has its own end screen.
    ['party_defeated', 0],
    ['death_save_failed', 0],
  ])("typed End turn, the creature's turn ends it (%s): %i", async (endedReason, want) => {
    await mount(board('hero'));
    endsWith('end_turn', { npcTurns: { results: [], combatEnded: true, endedReason } });
    await act(async () => {
      await handler.handleSendMessage('I end my turn.');
    });
    await settle();
    expect(intents.map((i) => i.type)).toEqual(['end_turn']);
    expect(h.generateText).toHaveBeenCalledTimes(want);
  });

  it('typed End turn while the fight goes on asks the DM nothing', async () => {
    await mount(board('hero'));
    onIntent = () => ({ npcTurns: { results: [], currentParticipant: { id: HERO.id } } });
    await act(async () => {
      await handler.handleSendMessage('I end my turn.');
    });
    await settle();
    expect(intents.map((i) => i.type)).toEqual(['end_turn']);
    expect(h.generateText).not.toHaveBeenCalled();
  });
});
