/* eslint-disable @typescript-eslint/no-explicit-any */
/** Step 1 reproduction for #2178, #2160 and #2134. Not for merge: 9 tests are red on main 43aab5d9 on purpose. Runs the real queue, handler, useAIResponse, AIService, dying slot, action bar hook. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import { DyingComposerSlot } from '../../dying/DyingComposerSlot';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { useCombatLegalActions } from '@/features/game-session/hooks/use-combat-legal-actions';
import {
  setPlayerRollHost,
  settleDeathSaveRoll,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { combatMessageEndedCombat } from '@/utils/combat-engine-blocks';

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

const deferred = () => {
  let ok!: (v: unknown) => void, fail!: (e: Error) => void;
  const promise = new Promise((a, b) => {
    ok = a;
    fail = b;
  });
  return { promise, ok, fail };
};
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
let prompts: string[] = [];
let settlePrompt: ((o: any) => void) | null = null;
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
  return (
    <DyingComposerSlot
      onSendMessage={handler.handleSendMessage}
      isProcessing={handler.isProcessing}
      promptOpen={false}
    >
      <div data-testid="composer" />
    </DyingComposerSlot>
  );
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
  prompts = [];
  settlePrompt = null;
  onIntent = () => ({});
  setPlayerRollHost({
    present: (spec: any, s: any) => {
      if ('deathSave' in spec) prompts.push('death save');
      if ('deathSave' in spec) settlePrompt = s;
      else queueMicrotask(() => s({ d20: 15 }));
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
  settleDeathSaveRoll({ d20: 1 });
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

describe('(b) end-of-fight narration requests', () => {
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

  it("typed End turn: the creature's turn ends the fight", async () => {
    await mount(board('hero'));
    endsWith('end_turn', {
      npcTurns: { results: [], combatEnded: true, endedReason: 'player_down_stable' },
    });
    await act(async () => {
      await handler.handleSendMessage('I end my turn.');
    });
    await settle();
    expect(intents.map((i) => i.type)).toEqual(['end_turn']);
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });

  it('death save that ends the fight stable', async () => {
    await mount(
      board('ape', {
        ...HERO,
        status: { ...HERO.status, deathSavesSuccesses: 2, deathSavesFailures: 0 },
      }),
    );
    endsWith('death_save', {
      deathSaves: [
        {
          participantId: HERO.id,
          roll: 13,
          success: true,
          successes: 3,
          failures: 0,
          isStabilized: true,
        },
      ],
      combatEnded: true,
      endedReason: 'player_down_stable',
    });
    await act(async () => {
      h.store.set(
        board('hero', {
          ...HERO,
          status: { ...HERO.status, deathSavesSuccesses: 2, deathSavesFailures: 0 },
        }),
      );
    });
    await waitFor(() => expect(prompts).toEqual(['death save']));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await settle();
    expect(intents.map((i) => i.type)).toEqual(['death_save']);
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });
});

describe('(a) the death save prompt', () => {
  const panel = () => ({
    text: screen.queryByTestId('dying-panel')?.textContent ?? null,
    buttons: screen.queryAllByRole('button').map((b) => b.textContent),
  });

  it('waits for the prose of the turn before', async () => {
    await mount(board('hero'));
    const prose = deferred();
    onIntent = (i) => {
      if (i.type === 'attack') {
        h.store.set(board('hero', HERO, 4));
        return {
          ...KILL,
          hit: false,
          finalDamage: 0,
          targetNewHp: 40,
          targetIsDead: false,
          targetIsConscious: true,
        };
      }
      return {};
    };
    h.generateText
      .mockImplementationOnce(async () =>
        say('You swing.', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]),
      )
      .mockImplementationOnce(() => prose.promise);
    act(() => {
      void handler.handleSendMessage('I hit the ape with my quarterstaff.').catch(() => {});
    });
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(2));
    await settle(500);
    const before = [...prompts];
    await act(async () => {
      prose.ok(say('The ape drops you.'));
    });
    await waitFor(() => expect(prompts).toEqual(['death save']));
    expect(before).toEqual(['death save']); // fails on main: []
  });

  it('waits for the memory recall of its own turn', async () => {
    await mount(board('ape', HERO));
    const recall = deferred();
    h.memories.mockReturnValue(recall.promise as any);
    await act(async () => {
      h.store.set(board('hero', HERO));
    });
    await settle(500);
    const before = [...prompts];
    await act(async () => {
      recall.ok([]);
    });
    await waitFor(() => expect(prompts).toEqual(['death save']));
    expect(before).toEqual(['death save']); // fails on main: []
  });

  it.each([
    [
      'refused 422',
      () => ({
        status: 422,
        body: {
          error: 'Combat state changed; refresh and retry',
          details: { reason: 'death_save_conflict' },
        },
      }),
    ],
    ['server error 500', () => ({ status: 500, body: { error: 'boom' } })],
  ])(
    'a save that does not count leaves a way to roll: %s',
    async (_n, answer) => {
      await mount(board('ape', HERO));
      onIntent = answer;
      await act(async () => {
        h.store.set(board('hero', HERO));
      });
      await waitFor(() => expect(prompts).toEqual(['death save']));
      await act(async () => {
        settlePrompt!({ d20: 9 });
      });
      await settle(6000);
      expect(prompts.length > 1 || panel().buttons.length > 0).toBe(true);
    },
    15000,
  );
});

describe('(a) summary gate', () => {
  it('a fight ended by a stable death save: is there a terminal row before the prose?', async () => {
    const two = {
      ...HERO,
      status: { ...HERO.status, deathSavesSuccesses: 2, deathSavesFailures: 0 },
    };
    await mount(board('ape', two));
    endsWith('death_save', {
      deathSaves: [
        {
          participantId: HERO.id,
          roll: 13,
          success: true,
          successes: 3,
          failures: 0,
          isStabilized: true,
        },
      ],
      combatEnded: true,
      endedReason: 'player_down_stable',
    });
    const prose = deferred();
    h.generateText.mockImplementation(() => prose.promise);
    await act(async () => {
      h.store.set(board('hero', two));
    });
    await waitFor(() => expect(prompts).toEqual(['death save']));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    await settle(300);
    const pending = messages.filter((m) => combatMessageEndedCombat(m)).length;
    await act(async () => {
      prose.ok(say('You breathe.'));
    });
    await settle(300);
    expect(messages.filter((m) => combatMessageEndedCombat(m))).toHaveLength(1);
    expect(pending).toBe(1); // fails on main: 0, so the summary waits for the prose
  });
});

describe('(c) bar state while a narration is pending', () => {
  it('typed attack against bar attack', async () => {
    const live = () => bar.isPlayerTurn && !handler.isProcessing && !bar.isRefreshing;
    await mount(board('hero'));
    const miss = {
      ...KILL,
      hit: false,
      finalDamage: 0,
      targetNewHp: 40,
      targetIsDead: false,
      targetIsConscious: true,
    };
    onIntent = () => miss;
    await act(async () => {
      await bar.runAction({
        type: 'attack',
        label: 'Quarterstaff',
        weaponId: 'quarterstaff',
        targetIds: [APE],
      } as any);
    });
    await settle();
    const afterBar = { live: live(), dmCalls: h.generateText.mock.calls.length };
    const prose = deferred();
    h.generateText
      .mockImplementationOnce(async () =>
        say('You swing.', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]),
      )
      .mockImplementationOnce(() => prose.promise);
    act(() => {
      void handler.handleSendMessage('I hit the ape with my quarterstaff.').catch(() => {});
    });
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(2));
    await settle(300);
    const typedPending = {
      live: live(),
      playerTurn: bar.isPlayerTurn,
      processing: handler.isProcessing,
    };
    await act(async () => {
      prose.ok(say('You miss.'));
    });
    await settle(300);
    expect(afterBar).toEqual({ live: true, dmCalls: 0 });
    expect(live()).toBe(true);
    expect(typedPending).toEqual({ live: true, playerTurn: true, processing: true }); // fails on main: live false
  });
});

describe('#2160 the narration fails after the engine resolved the attack', () => {
  it('the retry asks for the narration only', async () => {
    await mount(board('hero'));
    onIntent = (i) =>
      i.type === 'attack'
        ? { ...KILL, finalDamage: 5, targetNewHp: 35, targetIsDead: false, targetIsConscious: true }
        : {};
    const declare = async () =>
      say('You swing.', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]);
    let calls = 0;
    h.generateText.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return declare();
      if (intents.filter((i) => i.type === 'attack').length === 1 && !retrying)
        throw new Error('provider down');
      return calls % 2 ? declare() : say('The staff lands.');
    });
    let retrying = false;
    await act(async () => {
      await handler.handleSendMessage('I hit the ape with my quarterstaff.').catch(() => {});
    });
    await settle(300);
    retrying = true;
    calls = 2;
    await act(async () => {
      await Promise.resolve(handler.retrySendMessage('I hit the ape with my quarterstaff.')).catch(
        () => {},
      );
    });
    await settle(500);
    expect(intents.filter((i) => i.type === 'attack')).toHaveLength(1);
  });
});

describe('#2134 a blank DM reply with no engine notice', () => {
  it.each(['I look at the ape.', '/roll 1d20'])('shows one line: %s', async (words) => {
    await mount(board('hero'));
    h.generateText.mockImplementation(async () => say(''));
    await act(async () => {
      await handler.handleSendMessage(words).catch(() => {});
    });
    await settle(500);
    expect(
      handler.sendError !== null ||
        messages.filter((m) => m.sender !== 'player' && m.text.trim()).length > 1,
    ).toBe(true);
  });
});
