/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2160: the narration fails after the engine resolved the turn. The result stands, the text says
 * so, and Retry asks for the telling only. The real queue, handler, useAIResponse, resolution step
 * and AIService run; the model (`llmApiClient.generateText`) and the server are stubs. The attack
 * result has the shape of the one `combat-intent-service.ts` returns.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import { DyingComposerSlot } from '../../dying/DyingComposerSlot';
import { DM_TURN_TIMEOUT_MS, useMessageHandlerLogic } from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { useCombatLegalActions } from '@/features/game-session/hooks/use-combat-legal-actions';
import { QuotaExceededError } from '@/infrastructure/api/rest-client';
import {
  setPlayerRollHost,
  settleDeathSaveRoll,
  settlePendingPlayerRoll,
} from '@/services/combat/player-roll-bridge';
import { userDataApi } from '@/services/user-data-api';
import {
  combatEngineBlocksFromContext,
  combatMessageEndedCombat,
} from '@/utils/combat-engine-blocks';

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
const STANDS = "The result stands. The DM's story for it did not arrive.";
const swing = async () =>
  say('You swing.', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]);
const requests = () => h.generateText.mock.calls.map(([request]: any) => JSON.stringify(request));
/** The engine facts of a narration request, without the time stamps around them. */
const told = (request: string) =>
  /authoritativeCombatResults[\s\S]*?currentTurn/.exec(request)?.[0];
const attacks = () => intents.filter((intent) => intent.type === 'attack');
const engineRows = () => messages.filter((m) => m.sender === 'system' && /Ape/.test(m.text));
const playerRows = () => messages.filter((m) => m.sender === 'player');
const dmRow = () => messages.filter((m) => m.sender === 'dm').at(-1);
const send = async (words = WORDS) => {
  await act(async () => {
    await handler.handleSendMessage(words).catch(() => {});
  });
  await settle(300);
};
const retry = async (typed = '') => {
  let kept: boolean | void = undefined;
  await act(async () => {
    kept = await handler.retrySendMessage(typed);
  });
  await settle(300);
  return kept;
};
/** The declaration, then one failed telling. */
const failTelling = (error: Error = new Error('provider down')) =>
  h.generateText.mockImplementationOnce(swing).mockImplementationOnce(async () => {
    throw error;
  });

describe('#2160 the narration fails after the engine resolved the attack', () => {
  it('says the result stands, and Retry asks for the telling only', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    failTelling();
    await send();

    expect(handler.sendError).toBe(`${STANDS} Retry asks for the story only.`);
    expect(messages.map((m) => m.text).join('\n')).not.toMatch(/send(ing)? your message again/i);
    expect(engineRows()).toHaveLength(1);
    expect(engineRows()[0].context.engineCards.length).toBeGreaterThan(0);
    const line = engineRows()[0].text;
    const failed = requests().at(-1);

    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    expect(await retry()).toBe(false);

    expect(attacks()).toHaveLength(1);
    expect(requests()).toHaveLength(3);
    expect(failed).toContain('authoritativeCombatResults');
    expect(told(requests().at(-1)!)).toBe(told(failed!));
    expect(playerRows()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
    expect(dmRow().text).not.toContain(line);
    expect(engineRows()).toHaveLength(1);
    expect(handler.sendError).toBeNull();
  });

  it('a killing blow: no new fight, and the telling closes the old one', async () => {
    await mount(board('hero'));
    onIntent = (i) =>
      i.type === 'attack'
        ? (h.store.set(null), { ...KILL, combatEnded: true, endedReason: 'last_hostile_defeated' })
        : {};
    failTelling();
    await send();
    expect(handler.sendError).toContain(STANDS);
    h.generateText.mockImplementationOnce(async () => say('The ape falls.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(requests()).toHaveLength(3);
    expect(userDataApi.detectDeclaredAttack).not.toHaveBeenCalled();
    expect(dmRow().text).toContain('The ape falls.');
    expect(combatMessageEndedCombat(dmRow())).toBe(true);
  });

  it('a telling that fails again keeps the offer and one engine row', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    failTelling();
    await send();
    h.generateText.mockImplementationOnce(async () => {
      throw new Error('still down');
    });
    await retry();
    expect(handler.sendError).toContain(STANDS);
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(engineRows()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
  });

  it('a telling that times out is the same case', async () => {
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: any, ms?: number, ...a: any[]) =>
      realSetTimeout(fn, ms && ms > DM_TURN_TIMEOUT_MS - 5000 ? 1500 : ms, ...a)) as any);
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    h.generateText.mockImplementationOnce(swing).mockImplementationOnce(
      (request: any) =>
        new Promise((_, reject) => {
          request?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    await send();
    expect(handler.sendError).toContain(STANDS);
    vi.mocked(globalThis.setTimeout).mockRestore();
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
  });

  it('a lost connection: no save is tried, and the telling carries the lines', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    failTelling(new TypeError('Failed to fetch'));
    await send();
    expect(handler.sendError).toContain(STANDS);
    expect(engineRows()).toHaveLength(0);
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(dmRow().text).toMatch(/Ape[\s\S]*The staff lands\./);
    expect(combatEngineBlocksFromContext(dmRow().context)).toHaveLength(1);
  });

  it('a spent daily limit names the reason after the result', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    failTelling(new QuotaExceededError('limit', null as any));
    await send();
    expect(handler.sendError).toMatch(/^The result stands\. .*limit/i);
  });

  it('text typed before Retry is not sent and not lost', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    failTelling();
    await send();
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    expect(await retry('I step back.')).toBe(true);
    expect(playerRows()).toHaveLength(1);
  });

  it('a new action ends the offer and is resolved as itself', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    failTelling();
    await send();
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(async () => say('A second hit.'));
    await send('I hit the ape again with my quarterstaff.');
    expect(attacks()).toHaveLength(2);
    expect(handler.sendError).toBeNull();
    expect(engineRows()).toHaveLength(1);
  });

  it('a declaration that fails before the engine is still sent again whole', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    h.generateText.mockImplementationOnce(async () => {
      throw new Error('provider down');
    });
    await send();
    expect(handler.sendError).not.toContain(STANDS);
    expect(attacks()).toHaveLength(0);
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
  });
});
