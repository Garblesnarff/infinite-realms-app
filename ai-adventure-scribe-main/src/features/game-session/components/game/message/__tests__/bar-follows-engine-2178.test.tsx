/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2178, the one rule for the bar: its buttons follow the engine, never the prose. The real queue,
 * handler, useAIResponse, resolution step and `CombatActionBarLive` run; the model and the server
 * are stubs. The attack result has the shape of the one `combat-intent-service.ts` returns.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import { CombatActionBarLive } from '../../CombatActionBar';
import { useMessageHandlerLogic } from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { getEngineLinesPreview } from '@/services/combat/engine-lines-preview';
import {
  hasPendingPlayerRoll,
  setPlayerRollHost,
  settleDeathSaveRoll,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { holdUntoldTurn } from '@/services/combat/untold-turn';

const SESSION = DYING_SCHOLAR_ENCOUNTER.sessionId;
const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const refresh = { gate: undefined as any, next: undefined as any };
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
  const refreshCombatState = async () => {
    await refresh.gate;
    if (refresh.next !== undefined) store.set(refresh.next);
    return store.encounter;
  };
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
    refresh,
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
vi.mock('../../overhaul/useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    character: {
      spells: { cantrips: [], known: [], prepared: [] },
      spellcasting: null,
      inventory: [],
      attacks: [],
    },
  }),
}));
vi.mock('../../../tactical/TacticalMapProvider', () => ({ useTacticalMapContext: () => null }));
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
let messages: any[] = [];
let intents: any[] = [];
let onIntent: (intent: any) => any;
let prompts: string[] = [];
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
  return (
    <CombatActionBarLive
      turnInFlight={handler.isProcessing}
      onSendMessage={async () => {}}
      onSendText={(t) => handler.handleSendMessage(t)}
      onFightEnded={(line) =>
        void handler.handleSendMessage(line, { intent: 'combat_end_turn' } as any)
      }
      onMove={() => {}}
    />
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
  await waitFor(() => expect(live()).toBe(true));
}
const live = () => screen.queryByRole('button', { name: /^Attack/ })?.matches(':enabled') === true;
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
  Object.assign(h.refresh, { gate: undefined, next: undefined });
  prompts = [];
  onIntent = () => ({});
  setPlayerRollHost({
    present: (spec: any, s: any) => {
      if ('deathSave' in spec) prompts.push('death save');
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
const HIT = {
  ...KILL,
  finalDamage: 5,
  targetNewHp: 35,
  targetIsDead: false,
  targetIsConscious: true,
};
const WORDS = 'I hit the ape with my quarterstaff.';
const swing = async () =>
  say('You swing.', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]);
const requests = () => h.generateText.mock.calls.map(([request]: any) => JSON.stringify(request));
const attacks = () => intents.filter((intent) => intent.type === 'attack');
const dmRow = () => messages.filter((m) => m.sender === 'dm').at(-1);
const send = async (words = WORDS) => {
  await act(async () => {
    await handler.handleSendMessage(words).catch(() => {});
  });
  await settle(300);
};
describe('#2178 the bar follows the engine, never the prose', () => {
  const typedAttack = async (result: any = HIT) => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? result : {});
    let tell!: (reply: string) => void;
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(() => new Promise((resolve) => (tell = resolve)));
    return { tell: (text: string) => act(async () => tell(say(text))) };
  };
  const start = async (words = WORDS) => {
    act(() => void handler.handleSendMessage(words).catch(() => {}));
    await waitFor(() => expect(requests().length).toBeGreaterThan(0));
  };

  it('typed attack: live once the engine has decided, while the story is still written', async () => {
    const { tell } = await typedAttack();
    await start();
    await waitFor(() => expect(requests()).toHaveLength(2));
    await waitFor(() => expect(live()).toBe(true));
    expect(handler.isProcessing).toBe(true);
    await tell('The staff lands.');
    await settle(300);
    expect(live()).toBe(true);
    expect(dmRow().text).toContain('The staff lands.');
  });

  it('is off while the DM still declares the turn', async () => {
    await mount(board('hero'));
    let declare!: (reply: string) => void;
    h.generateText.mockImplementationOnce(() => new Promise((resolve) => (declare = resolve)));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    await start();
    await settle(300);
    expect(live()).toBe(false);
    await act(async () => declare(await swing()));
    await settle(300);
    expect(live()).toBe(true);
  });

  it('a turn of another game that ends now does not open the bar of this one', async () => {
    await mount(board('hero'));
    let declare!: (reply: string) => void;
    h.generateText.mockImplementationOnce(() => new Promise((resolve) => (declare = resolve)));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    await start();
    act(() =>
      holdUntoldTurn({
        sessionId: 'another-game',
        blocks: [],
        linesSaved: false,
        retell: async () => ({}),
      }),
    );
    await settle(300);
    expect(live()).toBe(false);
    expect(handler.attackWaitLabel).not.toBeNull();
    await act(async () => declare(await swing()));
    await settle(300);
    expect(live()).toBe(true);
  });

  it('a second turn is off again until the engine has decided it', async () => {
    const { tell } = await typedAttack();
    await start();
    await waitFor(() => expect(requests()).toHaveLength(2));
    await tell('The staff lands.');
    await settle(300);
    let declare!: (reply: string) => void;
    h.generateText.mockImplementationOnce(() => new Promise((resolve) => (declare = resolve)));
    act(() => void handler.handleSendMessage('I hit it again.').catch(() => {}));
    await waitFor(() => expect(requests()).toHaveLength(3));
    await settle();
    expect(live()).toBe(false);
    await act(async () => declare(await swing()));
    await settle(300);
    expect(live()).toBe(true);
  });

  it('a turn with nothing for the engine to decide: off until the reply', async () => {
    await mount(board('hero'));
    let reply!: (text: string) => void;
    h.generateText.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    await start('I look at the ape.');
    await settle(300);
    expect(live()).toBe(false);
    h.generateText.mockImplementation(async () => say('It snorts.'));
    await act(async () => reply(say('It snorts.')));
    await settle(500);
    expect(live()).toBe(true);
  });

  it('opens on the fight as the engine left it, not as it was before the action', async () => {
    const { tell } = await typedAttack();
    let read!: () => void;
    onIntent = (i) => {
      if (i.type !== 'attack') return {};
      h.refresh.gate = new Promise<void>((resolve) => (read = resolve));
      h.refresh.next = board('ape');
      return HIT;
    };
    await start();
    await waitFor(() => expect(requests()).toHaveLength(2));
    await settle(300);
    expect(live()).toBe(false);
    await act(async () => read());
    await settle(300);
    // The engine passed the turn to the creature: decided, and still not the player's turn.
    expect(live()).toBe(false);
    h.refresh.next = board('hero', standing, 4);
    await tell('The staff lands.');
    await settle(300);
    expect(live()).toBe(true);
  });

  it('a bar attack while the story is written: both are kept, and the story still comes', async () => {
    const { tell } = await typedAttack();
    await start();
    await waitFor(() => expect(live()).toBe(true));
    const shown = getEngineLinesPreview();
    expect(shown).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Attack/ }));
    await waitFor(() => expect(attacks()).toHaveLength(2));
    await settle(300);
    // The lines of the turn that is still told stay on screen until its reply takes them over.
    expect(getEngineLinesPreview()).toBe(shown);
    expect(requests()).toHaveLength(2);
    await tell('The staff lands.');
    await settle(300);
    expect(attacks()).toHaveLength(2);
    expect(requests()).toHaveLength(2);
    expect(dmRow().text).toContain('The staff lands.');
    expect(getEngineLinesPreview()).toBeNull();
    expect(live()).toBe(true);
  });

  it('a bar attack that ends the fight while the story is written: the end is told once', async () => {
    const { tell } = await typedAttack();
    await start();
    await waitFor(() => expect(live()).toBe(true));
    onIntent = (i) =>
      i.type === 'attack'
        ? (h.store.set(null), { ...KILL, combatEnded: true, endedReason: 'last_hostile_defeated' })
        : {};
    fireEvent.click(screen.getByRole('button', { name: /^Attack/ }));
    await waitFor(() => expect(attacks()).toHaveLength(2));
    await settle(300);
    expect(requests()).toHaveLength(2);
    h.generateText.mockImplementation(async () => say('The ape falls.'));
    await tell('The staff lands.');
    await settle(500);
    expect(requests()).toHaveLength(3);
    expect(dmRow().text).toContain('The ape falls.');
  });

  it('a failed story leaves the roll that the bar opened to the player', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    let fail!: (error: Error) => void;
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    await start();
    await waitFor(() => expect(live()).toBe(true));
    const dismiss = vi.fn();
    setPlayerRollHost({ present: () => ({ rollId: 'bar', dismiss }) } as any);
    fireEvent.click(screen.getByRole('button', { name: /^Attack/ }));
    await waitFor(() => expect(hasPendingPlayerRoll()).toBe(true));
    await act(async () => fail(new Error('provider down')));
    await waitFor(() => expect(handler.isProcessing).toBe(false));
    expect(hasPendingPlayerRoll()).toBe(true);
    expect(dismiss).not.toHaveBeenCalled();
    act(() => void settlePendingPlayerRoll({ d20: 15 }));
    await waitFor(() => expect(attacks()).toHaveLength(2));
    expect(attacks()[1].d20).toBe(15);
  });

  it('does not say that the attack is being resolved once the engine has decided it', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    let declare!: (reply: string) => void;
    let tell!: (reply: string) => void;
    h.generateText
      .mockImplementationOnce(() => new Promise((resolve) => (declare = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (tell = resolve)));
    await start();
    expect(handler.attackWaitLabel).not.toBeNull();
    await act(async () => declare(await swing()));
    await waitFor(() => expect(live()).toBe(true));
    expect(handler.isProcessing).toBe(true);
    expect(handler.attackWaitLabel).toBeNull();
    await act(async () => tell(say('The staff lands.')));
  });

  it('stays live while Retry asks for the story again', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    h.generateText.mockImplementationOnce(swing).mockImplementationOnce(async () => {
      throw new Error('provider down');
    });
    await send();
    let tell!: (reply: string) => void;
    h.generateText.mockImplementationOnce(() => new Promise((resolve) => (tell = resolve)));
    act(() => void handler.retrySendMessage(''));
    await waitFor(() => expect(requests()).toHaveLength(3));
    await settle(300);
    expect(handler.isProcessing).toBe(true);
    expect(live()).toBe(true);
    await act(async () => tell(say('The staff lands.')));
    await settle(300);
    expect(attacks()).toHaveLength(1);
  });
});
