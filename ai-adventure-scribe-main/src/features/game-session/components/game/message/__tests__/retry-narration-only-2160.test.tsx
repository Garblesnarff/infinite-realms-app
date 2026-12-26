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

import { COMBAT_SEATING_CONTEXT, placeOfStory } from '../../../../../../../shared/dialogue-order';
import { buildNpcEngineMessage } from '../../../../../../../shared/npc-engine-message';
import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../../../../../../../shared/test-fixtures/dying-participant-wire';
import {
  typedAttackIntentWire,
  typedSpellIntentWire,
} from '../../../../../../../shared/test-fixtures/typed-attack-intent';
import { DyingComposerSlot } from '../../dying/DyingComposerSlot';
import {
  DM_TURN_TIMEOUT_MS,
  RETRY_REFUSED_MESSAGE,
  useMessageHandlerLogic,
} from '../use-message-handler-logic';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { MessageProvider, useMessageContext } from '@/contexts/MessageContext';
import { useCombatLegalActions } from '@/features/game-session/hooks/use-combat-legal-actions';
import { QuotaExceededError } from '@/infrastructure/api/rest-client';
import { setCombatEntryConfirmationHost } from '@/services/combat/combat-entry-confirmation-bridge';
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
    toast: vi.fn(),
    rows: { list: [] as any[] },
    pendingRolls: { list: [] as any[] },
    memories: vi.fn(async () => []),
    extractMemories: vi.fn(async (_text: string) => undefined),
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
    getTacticalMapForTelling: vi.fn(async () => ({ ok: false, status: 503 })),
    enterCombat: vi.fn(),
    declinePendingCombatEntry: vi.fn(),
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
  useMemoryContext: () => ({ extractMemories: h.extractMemories }),
}));
vi.mock('@/contexts/GameContext', () => ({
  useGame: () => ({
    processAiResponse: vi.fn(),
    setGamePhase: vi.fn(),
    cancelDiceRoll: vi.fn(),
    state: { currentPhase: 'combat', diceRollQueue: { pendingRolls: h.pendingRolls.list } },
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
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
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
let bodies: any[] = [];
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
async function mount(encounter: any, savedRows?: any[]) {
  mounts += 1;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + mounts * 10_000);
  h.store.set(encounter);
  h.rows.list = savedRows ?? [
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
  if (encounter) await waitFor(() => expect(bar.actions.length).toBeGreaterThan(0));
}
const settle = (ms = 150) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  h.pendingRolls.list = [];
  h.generateText.mockReset().mockImplementation(async () => say('The dust settles.'));
  h.memories.mockReset().mockResolvedValue([] as any);
  intents = [];
  bodies = [];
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
      bodies.push(body);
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

  it('#2236 the telling states one set of hit points, one round and one turn holder', async () => {
    const block = (round: number, hp: number, heroHolds: boolean) =>
      `<turn_order round="${round}">\n` +
      `${heroHolds ? '→' : ' '} 1. the-scholar | The Scholar | 7/8 HP | action:available${heroHolds ? ' | CURRENT TURN' : ''} | role:player\n` +
      `${heroHolds ? ' ' : '→'} 2. ape | Ape | ${hp}/40 HP | action:available${heroHolds ? '' : ' | CURRENT TURN'} | role:hostile\n` +
      '</turn_order>';
    const answer = (tacticalContext: string) =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ tacticalContext, deliveryToken: null }),
      }) as any;
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue(answer(block(3, 40, true)));
    vi.mocked(userDataApi.getTacticalMapForTelling).mockResolvedValue(answer(block(4, 35, false)));
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? HIT : {});
    h.generateText.mockImplementationOnce(swing);
    await send();

    const [declaration, telling] = h.generateText.mock.calls.map(([request]: any) => {
      const envelope = /<immutable_game_state>(.*?)<\/immutable_game_state>/s.exec(request.prompt)!;
      const { tacticalContext, ...state } = JSON.parse(envelope[1]);
      return { state, tacticalContext };
    });
    // The declaration: both places are of the same moment, as before.
    expect(declaration.state).toMatchObject({ round: 3, currentTurnPlayerId: HERO.id });
    expect(declaration.state.participants.find((p: any) => p.id === APE).hp).toBe(40);
    expect(declaration.tacticalContext).toContain('Ape | 40/40 HP');
    // The telling: only the board has these facts.
    expect(telling.tacticalContext).toBe(block(4, 35, false));
    expect(telling.state).not.toHaveProperty('round');
    expect(telling.state).not.toHaveProperty('currentTurnPlayerId');
    const ape = telling.state.participants.find((p: any) => p.id === APE);
    expect(ape).toEqual({
      id: APE,
      name: 'Ape',
      type: 'monster',
      maxHp: 40,
      armorClass: expect.any(Number),
      conditions: [],
    });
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

/** What a creature's attack result adds to the player's row, as the server's drain returns it. */
const APE_STRIKES = (id: string) => ({
  id,
  text: '⚙️ Engine: Ape hits The Scholar.',
  kind: 'npc',
  actionId: id,
  sessionId: SESSION,
  context: {
    engineCards: [{ kind: 'attack', side: 'enemy', hp: { name: 'The Scholar' } }],
    combatEncounterId: DYING_SCHOLAR_ENCOUNTER.id,
    actionId: id,
  },
});
/** The server for a keyed player action: the row is saved with the result, by the real builder. */
const savedByServer = (intent: any, result: any) => {
  if (!intent.actionId) return result;
  const message = buildNpcEngineMessage(
    [HERO, ape].map((p) => ({ id: p.id, name: p.name, participantType: p.participantType })) as any,
    3,
    intent,
    result,
  );
  const row = {
    id: `row-${intent.actionId}`,
    text: message.text,
    kind: 'player',
    actionId: intent.actionId,
    sessionId: SESSION,
    sequence: h.rows.list.length + 1,
    timestamp: new Date().toISOString(),
    context: {
      ...message.context,
      combatEncounterId: DYING_SCHOLAR_ENCOUNTER.id,
      actionId: intent.actionId,
    },
  };
  h.rows.list = [
    ...h.rows.list,
    {
      id: row.id,
      message: row.text,
      speaker_type: 'system',
      context: row.context,
      session_id: SESSION,
      sequence_number: row.sequence,
      timestamp: row.timestamp,
    },
  ];
  return { ...result, actionId: intent.actionId, engineRows: [row], sessionId: SESSION };
};
const savedRows = () => h.rows.list.filter((r) => /Ape/.test(r.message ?? r.text ?? ''));
const CAST = {
  ...HIT,
  spellName: 'Fire Bolt',
  weaponResolution: undefined,
  damageType: 'fire',
};

describe('#2160 the server saves the line of a typed attack or spell', () => {
  it('posts exactly the shared bodies', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(async () => say('The staff lands.'));
    await send();
    const { dmStartedAt: _clock, ...attack } = bodies.find((b) => b.intent.type === 'attack');
    expect(attack.intent.actionId).toEqual(expect.any(String));
    expect(attack).toEqual(
      typedAttackIntentWire({
        actorId: HERO.id,
        targetId: APE,
        weaponId: 'quarterstaff',
        d20: 15,
        actionId: attack.intent.actionId,
      }),
    );

    onIntent = (i) => (i.type === 'spell' ? savedByServer(i, { results: [CAST] }) : {});
    h.generateText
      .mockImplementationOnce(async () =>
        say('You cast.', [act_('cast_spell', { target_ids: [APE], spell_id: 'fire-bolt' })]),
      )
      .mockImplementationOnce(async () => say('The bolt lands.'));
    await send('I cast Fire Bolt at the ape.');
    const { dmStartedAt: _later, ...spell } = bodies.find((b) => b.intent.type === 'spell');
    expect(spell.intent.actionId).not.toBe(attack.intent.actionId);
    expect(spell).toEqual(
      typedSpellIntentWire({
        actorId: HERO.id,
        targetIds: [APE],
        spellId: 'fire-bolt',
        spellName: 'Fire Bolt',
        d20: spell.intent.d20,
        actionId: spell.intent.actionId,
      }),
    );
  });

  it('shows the line once, saved before the telling and alone after it', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    let tell!: (reply: string) => void;
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(() => new Promise((resolve) => (tell = resolve)));
    act(() => void handler.handleSendMessage(WORDS));
    await waitFor(() => expect(requests()).toHaveLength(2));
    await settle();
    expect(savedRows()).toHaveLength(1);
    expect(engineRows()).toHaveLength(1);
    await act(async () => tell(say('The staff lands.')));
    await settle(300);
    expect(engineRows()).toHaveLength(1);
    expect(savedRows()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
    expect(dmRow().text).not.toContain('Ape');
    expect(combatEngineBlocksFromContext(dmRow().context)).toHaveLength(0);
  });

  it('the next turn reads the line as its own System entry, one time, before the telling', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(async () => say('The staff lands.'));
    await send();
    await send('I look around.');
    const { prompt } = h.generateText.mock.calls[2]![0] as { prompt: string };
    const history = prompt
      .split('<conversation_history>\n')[1]!
      .split('\n</conversation_history>')[0]!;
    // The form that bar attacks and creature turns already have. Without the saved row, the same
    // words were the first line of the "DM:" entry.
    expect(history.split('\n\n')).toEqual([
      'DM: The ape roars.',
      `Player: ${WORDS}`,
      'System: ⚙️ Engine: The Scholar rolled 15 + 5 = 20 vs AC 12 against Ape with Quarterstaff — HIT. 5 bludgeoning damage. Ape is near death.',
      'DM: The staff lands.',
    ]);
  });

  describe('#2234 a story that comes late stands with its own turn', () => {
    const STRIKE = '⚙️ Engine: Ape hits The Scholar.';
    /** The server's numbers: by save order, and a story's place from the row that it names. */
    const numberSavedRows = () =>
      vi.mocked(userDataApi.saveSessionMessages).mockImplementation(async (_s, saved: any) => {
        const old = h.rows.list.find((r) => r.id === saved.id);
        const told = h.rows.list.find((r) => r.id === saved.context?.tellsThroughRowId);
        const sequence_number = old?.sequence_number ?? h.rows.list.length + 1;
        const anchor = told?.context?.tellsThroughSequence ?? told?.sequence_number;
        const between = h.rows.list
          .filter((r) => r.sequence_number > anchor && r.sequence_number < sequence_number)
          .filter((r) => r.context?.tellsThroughSequence === undefined)
          .map((r) => ({ row: { ...r, sender: r.speaker_type }, place: r.sequence_number }));
        const row = {
          ...saved,
          sequence_number,
          context: {
            ...saved.context,
            ...(told ? { tellsThroughSequence: placeOfStory(anchor, between) } : {}),
          },
        };
        h.rows.list = [...h.rows.list.filter((r) => r.id !== saved.id), row];
        return { messages: [row] };
      });
    /** A row that the server writes while the DM still writes, as its broadcast brings it. */
    const serverWrites = (id: string, line: { text: string; context: any }) => {
      const row = {
        id,
        sessionId: SESSION,
        ...line,
        sequence: h.rows.list.length + 1,
        timestamp: new Date().toISOString(),
      };
      h.rows.list = [
        ...h.rows.list,
        {
          id,
          message: row.text,
          speaker_type: 'system',
          context: row.context,
          sequence_number: row.sequence,
          timestamp: row.timestamp,
        },
      ];
      act(() => {
        window.dispatchEvent(new CustomEvent('session-engine-rows', { detail: [row] }));
      });
    };
    const apeStrikes = (id: string) => serverWrites(id, APE_STRIKES(id));
    const historyOf = (call: number): string[] => {
      const { prompt } = h.generateText.mock.calls[call]![0] as { prompt: string };
      const text = prompt.split('<conversation_history>\n')[1]!;
      return text.split('\n</conversation_history>')[0]!.split('\n\n');
    };
    const ofTheFight = () => messages.map((m) => m.text).slice(1);
    const HIT_LINE = expect.stringContaining('The Scholar rolled 15 + 5 = 20 vs AC 12');

    it('on the screen, in the next request, and after a reload', async () => {
      numberSavedRows();
      await mount(board('hero'));
      onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
      let tell!: (reply: string) => void;
      h.generateText
        .mockImplementationOnce(swing)
        .mockImplementationOnce(() => new Promise((resolve) => (tell = resolve)));
      act(() => void handler.handleSendMessage(WORDS));
      await waitFor(() => expect(requests()).toHaveLength(2));
      await settle();
      apeStrikes('late-strike');
      await act(async () => tell(say('The staff lands.')));
      await settle(300);
      const right = [WORDS, HIT_LINE, 'The staff lands.', STRIKE];
      expect(ofTheFight()).toEqual(right);

      await send('I look around.');
      const { prompt } = h.generateText.mock.calls[2]![0] as { prompt: string };
      const history = prompt
        .split('<conversation_history>\n')[1]!
        .split('\n</conversation_history>')[0]!;
      expect(history.split('\n\n').slice(1)).toEqual([
        `Player: ${WORDS}`,
        expect.stringMatching(/^System: .*The Scholar rolled 15/),
        'DM: The staff lands.',
        `System: ${STRIKE}`,
      ]);

      const live = ofTheFight();
      cleanup();
      messages = [];
      await mount(board('hero'), h.rows.list);
      expect(ofTheFight()).toEqual(live);
    });

    const EQUIP = {
      text: '⚙️ Engine: The Scholar equips the Dagger.',
      context: { kind: 'weapon_equip', weaponName: 'Dagger' },
    };
    const DRAW = 'I draw my dagger and strike at the ape.';
    it.each([
      ['an equip', EQUIP],
      [
        'the XP of a won fight',
        {
          text: '⚙️ Engine: Victory — +50 XP.',
          context: { intent: 'combat_victory_xp', combatEncounterId: DYING_SCHOLAR_ENCOUNTER.id },
        },
      ],
      ['a line without a mark', { text: '⚙️ Engine: a line.', context: {} }],
    ])('%s in the request of an on-time turn stands above the story', async (_name, line) => {
      numberSavedRows();
      await mount(board('hero'));
      // The story is the second answer here, and its row was named before it was asked for.
      h.generateText
        .mockImplementationOnce(async () => say('You strike.'))
        .mockImplementationOnce(async () => {
          serverWrites('line', line);
          return say('You strike.');
        });
      await send(DRAW);
      const right = [DRAW, line.text, expect.stringContaining('You strike.')];
      expect(ofTheFight()).toEqual(right);
      const calls = requests().length;
      await send('I look around.');
      const story = messages.filter((m) => m.sender === 'dm')[1].text;
      expect(historyOf(calls)).toEqual([
        'DM: The ape roars.',
        `Player: ${DRAW}`,
        `System: ${line.text}`,
        ...`DM: ${story}`.split('\n\n'),
      ]);
      const live = ofTheFight();
      cleanup();
      messages = [];
      await mount(board('hero'), h.rows.list);
      expect(ofTheFight()).toEqual(live);
      expect(ofTheFight().slice(0, 3)).toEqual(right);
    });

    it('an equip stays above a late story, and the strike of the ape goes below it', async () => {
      numberSavedRows();
      await mount(board('hero'));
      h.generateText
        .mockImplementationOnce(async () => {
          serverWrites('line', EQUIP);
          return say('You strike.');
        })
        .mockImplementationOnce(async () => {
          apeStrikes('strike-after-equip');
          return say('You strike.');
        });
      await send(DRAW);
      const right = [DRAW, EQUIP.text, expect.stringContaining('You strike.'), STRIKE];
      expect(ofTheFight()).toEqual(right);
      cleanup();
      messages = [];
      await mount(board('hero'), h.rows.list);
      expect(ofTheFight()).toEqual(right);
    });

    /** The first try: the server writes `line`, then the DM fails. */
    const failAfter = async (line: { text: string; context: any }) => {
      numberSavedRows();
      await mount(board('hero'));
      h.generateText.mockImplementationOnce(async () => {
        serverWrites('line', line);
        throw new Error('provider down');
      });
      await send(DRAW);
      expect(handler.sendError).toContain('Retry to continue');
      return requests().length;
    };

    it.each([
      ['an equip', EQUIP],
      ['a line without a mark', { text: '⚙️ Engine: a line.', context: {} }],
    ])('#2236 Retry asks the DM again when %s stands behind the message', async (_name, line) => {
      const before = await failAfter(line);
      h.generateText.mockImplementation(async () => say('You strike.'));
      expect(await retry()).toBeUndefined();
      expect(requests().length).toBeGreaterThan(before);
      expect(dmRow().text).toContain('You strike.');
      expect(playerRows()).toHaveLength(1);
      expect(handler.sendError).toBeNull();
      expect(h.toast).not.toHaveBeenCalledWith(
        expect.objectContaining({ description: RETRY_REFUSED_MESSAGE }),
      );
    });

    it.each([
      ['a combatant acted', () => apeStrikes('strike-after-failure')],
      ['the DM answered', () => answer('dm')],
      ['the player spoke in another tab', () => answer('player')],
    ])('#2236 Retry is refused in plain words when %s', async (_name, newerTurn) => {
      const before = await failAfter(EQUIP);
      newerTurn();
      expect(await retry('I strike the ape')).toBe(true);
      expect(requests()).toHaveLength(before);
      expect(h.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Not sent again', description: RETRY_REFUSED_MESSAGE }),
      );
      expect(handler.isProcessing).toBe(false);
    });

    /** A saved row that this tab did not get. */
    const answer = (speaker_type: 'dm' | 'player') => {
      h.rows.list = [
        ...h.rows.list,
        {
          id: `other-${speaker_type}`,
          message: 'Another row.',
          speaker_type,
          context: {},
          sequence_number: h.rows.list.length + 1,
          timestamp: new Date().toISOString(),
        },
      ];
    };

    /** Rolls with these answers in order; `null` is the Dismiss button. */
    const playerRolls = (...answers: Array<number | null>) =>
      setPlayerRollHost({
        present: (_spec: any, settleRoll: any) => {
          const d20 = answers.shift() ?? null;
          queueMicrotask(() => settleRoll(d20 === null ? { d20, cancelled: true } : { d20 }));
          return { rollId: 'r', dismiss: () => {} };
        },
      } as any);
    const DISMISSED = expect.stringContaining('You dismissed the roll');
    /** The same order on the screen, in the DM's next request and after a reload. */
    const expectOrder = async (right: any[]) => {
      expect(ofTheFight()).toEqual(right);
      const calls = requests().length;
      const texts = ofTheFight();
      await send('I look around.');
      const history = historyOf(calls).join('\n\n');
      const places = texts.map((text) => history.indexOf(text));
      expect(places).not.toContain(-1);
      expect(places).toEqual([...places].sort((a, b) => a - b));
      const live = ofTheFight();
      cleanup();
      messages = [];
      await mount(h.store.encounter, h.rows.list);
      expect(ofTheFight()).toEqual(live);
      expect(ofTheFight().slice(0, right.length)).toEqual(right);
    };

    it('the notice of a dismissed second roll stands below the hit of the first', async () => {
      numberSavedRows();
      await mount(board('hero'));
      onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
      playerRolls(15, null);
      const attack = act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' });
      h.generateText.mockImplementationOnce(async () =>
        say('You swing twice.', [attack, { ...attack }]),
      );
      await send('I hit the ape twice.');
      expect(attacks()).toHaveLength(1);
      await expectOrder(['I hit the ape twice.', HIT_LINE, DISMISSED]);
    });

    it('the notice of a dismissed first roll stands below the seating of the fight', async () => {
      numberSavedRows();
      await mount(null);
      const SEATED = 'Combat begins. Initiative order: The Scholar 15, Ape 3.';
      setCombatEntryConfirmationHost({
        present: (_spec, settleCard) => {
          queueMicrotask(() => settleCard(true));
          return () => {};
        },
      });
      // Initiative is rolled, the attack is dismissed.
      playerRolls(12, null);
      vi.mocked(userDataApi.detectDeclaredAttack).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          pending: {
            trigger: 'declared_attack',
            detail: 'attack',
            combatants: [{ name: 'Ape', count: 1, monsterId: 'srd:ape' }],
            sceneSpec: {},
            declaredAttack: { actorName: 'Ape', attackSource: 'weapon' },
          },
        }),
      } as any);
      vi.mocked(userDataApi.enterCombat).mockImplementationOnce(async () => {
        h.rows.list.push({
          id: 'seats',
          message: SEATED,
          speaker_type: 'system',
          context: COMBAT_SEATING_CONTEXT,
          sequence_number: h.rows.list.length + 1,
          timestamp: new Date().toISOString(),
        });
        h.store.set(board('hero'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            encounter: { id: DYING_SCHOLAR_ENCOUNTER.id },
            seatingTranscript: SEATED,
            first_action: {
              type: 'attack',
              actor: HERO.id,
              target: APE,
              weaponId: 'quarterstaff',
              weaponName: 'Quarterstaff',
              targetLabel: 'Ape',
              roll_request: { modifier: 5, ac: 12, advantage: false, disadvantage: false },
            },
          }),
        } as any;
      });
      await send();
      setCombatEntryConfirmationHost(null);
      expect(userDataApi.enterCombat).toHaveBeenCalledTimes(1);
      expect(attacks()).toHaveLength(0);
      await expectOrder([WORDS, SEATED, DISMISSED]);
    });

    it('a Retry after a newer line names the same row as the first try', async () => {
      numberSavedRows();
      await mount(board('hero'));
      onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
      failTelling();
      await send();
      apeStrikes('strike-before-retry');
      h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
      await retry();
      expect(ofTheFight()).toEqual([WORDS, HIT_LINE, 'The staff lands.', STRIKE]);
    });

    it('a roll that is set aside stands above the story of its turn, as on time', async () => {
      numberSavedRows();
      h.pendingRolls.list = [
        {
          id: 'queued-1',
          requestType: 'skill_check',
          description: 'Perception check',
          status: 'pending',
          rollConfig: { dieType: 20, count: 1, modifier: 3 },
        },
      ];
      await mount(board('hero'));
      h.generateText.mockImplementation(async () => say('You see an ape.'));
      await send('I look around.');
      const right = [
        'I look around.',
        'Your Perception check roll was set aside because you took another action.',
        expect.stringContaining('You see an ape.'),
      ];
      expect(ofTheFight()).toEqual(right);
      cleanup();
      messages = [];
      await mount(board('hero'), h.rows.list);
      expect(ofTheFight()).toEqual(right);
    });

    it.each([
      ['an older line', 2, {}],
      ['the price of another reply', 9, { storyReplyId: 'another-reply' }],
    ])(
      '%s that comes during the turn is not told by its story',
      async (_name, sequence, context) => {
        numberSavedRows();
        await mount(board('hero'));
        h.rows.list.push({ ...h.rows.list[0], id: 'dm-2', sequence_number: 2 });
        const late = { id: 'late-row', sessionId: SESSION, text: 'A line.', sequence, context };
        h.generateText.mockImplementation(async () => {
          window.dispatchEvent(new CustomEvent('session-engine-rows', { detail: [late] }));
          return say('You see an ape.');
        });
        await send('I look around.');
        expect(requests()).toHaveLength(2);
        const saved = (speaker: string) => h.rows.list.filter((r) => r.speaker_type === speaker);
        expect(saved('dm').at(-1).context.tellsThroughRowId).toBe(saved('player')[0].id);
      },
    );

    it('a turn without an engine row names the player row', async () => {
      numberSavedRows();
      await mount(board('hero'));
      let tell!: (reply: string) => void;
      h.generateText
        .mockImplementationOnce(async () => say('You look.'))
        .mockImplementationOnce(() => new Promise((resolve) => (tell = resolve)));
      act(() => void handler.handleSendMessage('I look around.'));
      await waitFor(() => expect(requests()).toHaveLength(2));
      apeStrikes('strike-over-a-look');
      await act(async () => tell(say('You see an ape.')));
      await settle(300);
      expect(ofTheFight()).toEqual([
        'I look around.',
        expect.stringContaining('You see an ape.'),
        STRIKE,
      ]);
    });
  });

  it('a failed telling and Retry leave one row, with a lost connection too', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    failTelling(new TypeError('Failed to fetch'));
    await send();
    expect(handler.sendError).toContain(STANDS);
    expect(engineRows()).toHaveLength(1);
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(engineRows()).toHaveLength(1);
    expect(savedRows()).toHaveLength(1);
    expect(dmRow().text).not.toContain('Ape');
  });

  it('two clicks on Retry ask for one telling and send no words again', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    failTelling();
    await send();
    h.generateText.mockImplementation(async () => say('The staff lands.'));
    await act(async () => {
      await Promise.all([handler.retrySendMessage(''), handler.retrySendMessage('')]);
    });
    await settle(300);
    expect(requests()).toHaveLength(3);
    expect(playerRows()).toHaveLength(1);
    expect(attacks()).toHaveLength(1);
  });

  it('a retelling gives the attack words to the memory only once', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    failTelling();
    await send();
    h.extractMemories.mockClear();
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    const texts = h.extractMemories.mock.calls.map(([text]: any) => text);
    expect(texts).not.toContain(WORDS);
    expect(texts.join('\n')).toContain('The staff lands.');
  });

  it('a blank telling offers the story again, never the action', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    h.generateText.mockImplementationOnce(swing).mockImplementationOnce(async () => say(''));
    await send();
    expect(handler.sendError).toBe(`${STANDS} Retry asks for the story only.`);
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(engineRows()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
  });

  it('a blank first reply that carries the attack: Retry does not run it again', async () => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? savedByServer(i, HIT) : {});
    h.generateText
      .mockImplementationOnce(async () =>
        say('', [act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' })]),
      )
      .mockImplementationOnce(async () => say(''));
    await send();
    expect(attacks()).toHaveLength(1);
    expect(handler.sendError).toBe(`${STANDS} Retry asks for the story only.`);
    h.generateText.mockImplementationOnce(async () => say('The staff lands.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(playerRows()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
  });

  it('a blank telling of a killing blow offers the story too', async () => {
    await mount(board('hero'));
    onIntent = (i) =>
      i.type === 'attack'
        ? (h.store.set(null),
          savedByServer(i, { ...KILL, combatEnded: true, endedReason: 'last_hostile_defeated' }))
        : {};
    h.generateText.mockImplementationOnce(swing).mockImplementationOnce(async () => say(''));
    await send();
    expect(handler.sendError).toContain(STANDS);
    h.generateText.mockImplementationOnce(async () => say('The ape falls.'));
    await retry();
    expect(attacks()).toHaveLength(1);
    expect(dmRow().text).toContain('The ape falls.');
    expect(combatMessageEndedCombat(dmRow())).toBe(true);
  });

  it('the first post timed out on the client but ran on the server: one id, one line', async () => {
    await mount(board('hero'));
    let stored: any;
    onIntent = (i) => {
      if (i.type !== 'attack') return {};
      if (stored) {
        const { engineRows: _saved, sessionId: _id, ...result } = stored;
        return { ...result, engineRows: [] };
      }
      stored = savedByServer(i, HIT);
      throw new DOMException('timed out', 'AbortError');
    };
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(async () =>
        say('The staff lands. A second strike lands across your ribs.'),
      )
      .mockImplementationOnce(async () => say('The staff lands.'));
    await send();
    expect(attacks()).toHaveLength(2);
    expect(attacks()[0].actionId).toBe(attacks()[1].actionId);
    expect(engineRows()).toHaveLength(1);
    expect(savedRows()).toHaveLength(1);
    expect(dmRow().text).toContain('The staff lands.');
    expect(dmRow().text).not.toMatch(/Ape|second strike/);
  });

  it('a killing blow, a lost connection and a reload: the dead target is not attacked again', async () => {
    await mount(board('hero'));
    onIntent = (i) =>
      i.type === 'attack'
        ? (h.store.set(null),
          savedByServer(i, {
            ...KILL,
            combatEnded: true,
            endedReason: 'last_hostile_defeated',
          }))
        : {};
    failTelling(new TypeError('Failed to fetch'));
    await send();
    expect(savedRows()).toHaveLength(1);
    const saved = h.rows.list;
    cleanup();
    h.generateText.mockClear();
    vi.mocked(userDataApi.detectDeclaredAttack).mockResolvedValue({
      ok: true,
      json: async () => ({ attackDeclared: true, needsConfirmation: true, targetName: 'Ape' }),
    } as any);
    await mount(null, saved);
    await settle(400);
    expect(engineRows()).toHaveLength(1);
    expect(handler.sendError).toBeNull();
    expect(userDataApi.detectDeclaredAttack).not.toHaveBeenCalled();
    expect(h.generateText).not.toHaveBeenCalled();
  });
});

describe('#2160 an invented strike is counted from every result of the turn', () => {
  const SECOND = 'The staff lands. A second strike lands across your ribs.';
  const tell = async (result: any) => {
    await mount(board('hero'));
    onIntent = (i) => (i.type === 'attack' ? { ...savedByServer(i, HIT), ...result(i) } : {});
    h.generateText
      .mockImplementationOnce(swing)
      .mockImplementationOnce(async () => say(SECOND))
      .mockImplementationOnce(async () => say('The staff lands.'));
    await send();
  };
  const withApe = (ids: string[]) => (i: any) => {
    const rows = ids.map(APE_STRIKES);
    const own = savedByServer(i, HIT).engineRows ?? [];
    // As the route answers: the batch's rows are in the batch and again in the result.
    return { npcTurns: { results: [], engineRows: rows }, engineRows: [...own, ...rows] };
  };

  it('no engine block in the reply: a second strike is still refused', async () => {
    await tell(() => ({}));
    expect(dmRow().text).toContain('The staff lands.');
    expect(dmRow().text).not.toContain('second strike');
  });

  it('one creature hit in the rows, listed twice, is one hit: refused', async () => {
    await tell(withApe(['a']));
    expect(dmRow().text).toContain('The staff lands.');
    expect(dmRow().text).not.toContain('second strike');
  });

  it('two creature hits in the rows: the second strike is true and stays', async () => {
    await tell(withApe(['a', 'b']));
    expect(dmRow().text).toContain('second strike');
  });
});

describe('#2236 the words that the model reads in a telling', () => {
  const LINE = 'Shove: 20 (nat 15+5) vs Acrobatics 13 — success, Ape is prone';
  const SHOVE = {
    kind: 'shove',
    success: true,
    engineLine: LINE,
    dmEngineLine: LINE,
    dmFact: `The Scholar Shove: ${LINE}. Tell this result; never contradict it.`,
  };
  /** A creature's turn, as `end_turn` answers it. */
  const CREATURE_ROUND = {
    npcTurns: {
      results: [
        {
          action: act_('attack', { actor_id: APE, target_ids: [HERO.id], weapon_id: 'fist' }),
          round: 3,
          outcomes: [{ participantId: HERO.id, hit: false }],
          engineResult: {
            ...HIT,
            actorId: APE,
            targetId: HERO.id,
            actorName: 'Ape',
            targetName: 'The Scholar',
            hit: false,
            finalDamage: 0,
          },
          actorIsPlayer: false,
          transcriptLines: [],
        },
      ],
      engineRows: [],
      currentParticipant: { id: HERO.id, name: 'The Scholar', participantType: 'player' },
      round: 4,
      combatEnded: false,
      transcriptLines: [],
    },
  };
  const CASES: Array<[string, string, (intent: any) => any, string]> = [
    ['shove', 'I shove the ape.', (i) => (i.type === 'check' ? SHOVE : {}), 'Ape is prone'],
    ['attack', WORDS, (i) => (i.type === 'attack' ? HIT : {}), '5 bludgeoning damage'],
    [
      'creature round',
      'I shove the ape.',
      (i) => {
        if (i.type === 'end_turn') return CREATURE_ROUND;
        // The shove takes the action, so the turn goes on to the creature.
        h.store.set(board('hero', { ...standing, actionUsed: true }));
        return SHOVE;
      },
      'against The Scholar with',
    ],
  ];

  it.each(CASES)('%s: no "engine", no order to name the turn', async (_name, words, on, fact) => {
    await mount(board('hero'));
    onIntent = on;
    if (words === WORDS) h.generateText.mockImplementationOnce(swing);
    await send(words);
    const telling = h.generateText.mock.calls.at(-1)![0] as any;
    const read = `${telling.systemPrompt}\n${telling.prompt}`;

    expect(read).toContain('resolved-result narration pass');
    expect(read).toContain(fact);
    expect(read).toContain("never name the game's software, a dice total or whose turn it is");
    expect(read).toContain(
      'A creature with no result here stays where it is: it may speak or react, but it does not move, aim or attack.',
    );
    expect(read).not.toMatch(/and state whose turn it is/);
    // Left on purpose: the tag, the JSON keys, and the player's own lines in the history.
    const words_ = read
      .replace(/<engine_resolved_outcomes>/g, '')
      .replace(/"engine(?:Fact|Line|Result)":/g, '')
      .replace(/⚙️ Engine: /g, '');
    expect(words_.match(/.{0,40}engine.{0,40}/gi) ?? []).toEqual([]);
  });

  const STAYS = 'A creature with no result here stays where it is';
  const lastFlags = () =>
    /<turn_flags>[\s\S]*<\/turn_flags>/.exec(
      (h.generateText.mock.calls.at(-1)![0] as any).prompt,
    )![0];

  it('the creature of this round puts the hero down: the others may drag him off', async () => {
    const [hit] = CREATURE_ROUND.npcTurns.results;
    const down = {
      ...hit,
      outcomes: [{ participantId: HERO.id, hit: true, newHp: 0 }],
      engineResult: { ...hit.engineResult, hit: true, finalDamage: 7, targetNewHp: 0 },
    };
    const { currentParticipant: _holder, ...npcTurns } = CREATURE_ROUND.npcTurns;
    await mount(board('hero'));
    onIntent = (i) => {
      if (i.type === 'end_turn') return { npcTurns: { ...npcTurns, results: [down] } };
      h.store.set(board('hero', { ...standing, actionUsed: true }));
      return SHOVE;
    };
    await send('I shove the ape.');
    expect(lastFlags()).toContain("never name the game's software");
    expect(lastFlags()).not.toContain(STAYS);
  });

  it('the fight is over: the rule for creatures goes, after a retry too', async () => {
    await mount(board('hero'));
    onIntent = (i) =>
      i.type === 'attack'
        ? (h.store.set(null), { ...KILL, combatEnded: true, endedReason: 'last_hostile_defeated' })
        : {};
    failTelling();
    await send();
    expect(lastFlags()).not.toContain(STAYS);
    await retry();
    expect(lastFlags()).toContain('resolved-result narration pass');
    expect(lastFlags()).not.toContain(STAYS);
  });
});
