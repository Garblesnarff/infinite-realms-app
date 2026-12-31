/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2178: a dying hero gets the Roll control at once, whatever the DM still writes. Runs the real
 * queue, handler, useAIResponse, AIService, dying panel and action bar hook; only HTTP, the model
 * and the dice popup are stubbed. Boards come from the real mapper over the dying-hero wire
 * fixture, and saved rows from the server's own row builder.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildNpcEngineMessage } from '../../../../../../../shared/npc-engine-message';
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
/** Each test is a fight of its own: the client remembers the saves of a fight. */
let fight = 0;
const board = (holder: 'hero' | 'ape', hero: any = standing, round = 3) =>
  mapAuthoritativeCombat({
    encounter: {
      ...DYING_SCHOLAR_ENCOUNTER,
      id: `fight-${fight}`,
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

let setPanelKey: (next: (key: number) => number) => void;
const Harness = () => {
  const [panelKey, setKey] = useState(0);
  setPanelKey = setKey;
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
      key={panelKey}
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
  fight += 1;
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

const SAVE = {
  participantId: HERO.id,
  roll: 13,
  isSuccess: true,
  isCritical: false,
  successes: 1,
  failures: 0,
  isStabilized: false,
  isDead: false,
  wasRevived: false,
  newCurrentHp: 0,
};
/** The save's result as the intent route answers it: the result plus the saved player row. */
const saved = (intent: any, save: any, extra: any = {}) => {
  const result = { deathSaves: [save], ...extra };
  const message = buildNpcEngineMessage(
    [
      { id: HERO.id, name: 'The Scholar', participantType: 'player', maxHp: 7 },
      { id: APE, name: 'Ape', participantType: 'monster', maxHp: 40 },
    ],
    3,
    intent,
    result,
  );
  const row = {
    id: `row-${intent.actionId}`,
    sequence: 50,
    text: message.text,
    kind: 'player',
    actionId: intent.actionId,
    sessionId: SESSION,
    timestamp: new Date().toISOString(),
    context: message.context,
  };
  // The server keeps a player's row only for an intent with an action id (`writesEngineRow`).
  return {
    ...result,
    currentParticipant: { id: APE, name: 'Ape' },
    ...(intent.actionId ? { engineRows: [row] } : {}),
  };
};
const MISS = {
  actorId: HERO.id,
  targetId: APE,
  actorName: 'The Scholar',
  targetName: 'Ape',
  d20: 3,
  attackBonus: 5,
  totalAttackRoll: 8,
  targetAC: 12,
  hit: false,
  finalDamage: 0,
  targetNewHp: 40,
  targetIsConscious: true,
  targetIsDead: false,
  weaponResolution: { resolved: 'Quarterstaff', substituted: false },
};
const attack = () => act_('attack', { target_ids: [APE], weapon_id: 'quarterstaff' });
const saves = () => intents.filter((intent) => intent.type === 'death_save');
const rollButton = () => screen.queryByTestId('dying-panel-roll');
/** Requests after the declaration and the narration of the turn that is still being written. */
const told = () => h.generateText.mock.calls.length - 2;

/** The hero attacks, the creature drops them, and the DM's prose for that turn does not come. */
async function downedWhileTheDmWrites() {
  await mount(board('hero'));
  const prose = deferred();
  onIntent = (intent) => {
    if (intent.type === 'attack') {
      h.store.set(board('hero', HERO, 4));
      return MISS;
    }
    h.store.set(board('ape', HERO, 4));
    return saved(intent, SAVE);
  };
  h.generateText
    .mockImplementationOnce(async () => say('You swing.', [attack()]))
    .mockImplementationOnce(() => prose.promise);
  act(() => {
    void handler.handleSendMessage('I hit the ape with my quarterstaff.').catch(() => {});
  });
  await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(2));
  return prose;
}

describe('a dying hero rolls at once (#2178)', () => {
  it('the prompt opens and the save counts while the DM still writes the turn before', async () => {
    const prose = await downedWhileTheDmWrites();
    await waitFor(() => expect(prompts).toEqual(['death save']));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ actorId: HERO.id, d20: 13 });
    await waitFor(() =>
      expect(messages.map((m) => m.text)).toContain(
        '⚙️ Engine: Death saving throw: 13 — success (1/3)',
      ),
    );
    // Its telling waits its turn, comes once, and rolls nothing again.
    expect(h.generateText).toHaveBeenCalledTimes(2);
    await act(async () => {
      prose.ok(say('The ape drops you.'));
    });
    await waitFor(() => expect(told()).toBe(1));
    await settle(300);
    expect(told()).toBe(1);
    expect(saves()).toHaveLength(1);
    expect(prompts).toEqual(['death save']);
  });

  it('a DM turn that fails does not throw the open save for the player', async () => {
    const prose = await downedWhileTheDmWrites();
    await waitFor(() => expect(prompts).toEqual(['death save']));
    await act(async () => {
      prose.fail(new Error('provider down'));
    });
    await settle(500);
    expect(saves()).toHaveLength(0);
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].d20).toBe(13);
  });

  it('the panel says what the die did, and forgets it when the hero stands again (#2402)', async () => {
    const count = (successes: number, failures: number) => ({
      ...HERO,
      status: { ...HERO.status, deathSavesSuccesses: successes, deathSavesFailures: failures },
    });
    const words = () => screen.queryByTestId('dying-panel-last-save')?.textContent ?? null;
    await mount(board('ape', count(0, 1)));
    onIntent = (intent) => {
      h.store.set(board('ape', count(0, 2), 4));
      return saved(intent, { ...SAVE, roll: 7, isSuccess: false, successes: 0, failures: 2 });
    };
    expect(words()).toBe('');
    await act(async () => {
      h.store.set(board('hero', count(0, 1)));
    });
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 7 });
    });
    await waitFor(() => expect(words()).toBe('Last roll: 7. Failed. 2 of 3.'));
    // Healed, then down again with the same count: the old roll is not of this fall.
    await act(async () => h.store.set(board('ape', standing, 5)));
    await act(async () => h.store.set(board('ape', count(0, 2), 5)));
    expect(words()).toBe('');
  });

  it('the prompt does not wait for the memory recall of its own turn', async () => {
    await mount(board('ape', HERO));
    const recall = deferred();
    h.memories.mockReturnValue(recall.promise as any);
    await act(async () => {
      h.store.set(board('hero', HERO));
    });
    await waitFor(() => expect(prompts).toEqual(['death save']));
    await act(async () => {
      recall.ok([]);
    });
  });

  it('two saves in two rounds before any prose are two saves and two tellings', async () => {
    const prose = await downedWhileTheDmWrites();
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(1));
    onIntent = (intent) => {
      h.store.set(board('ape', HERO, 5));
      return saved(intent, { ...SAVE, roll: 4, isSuccess: false, failures: 1 });
    };
    await act(async () => {
      h.store.set(board('hero', HERO, 5));
    });
    await waitFor(() => expect(prompts).toHaveLength(2));
    await act(async () => {
      settlePrompt!({ d20: 4 });
    });
    await waitFor(() => expect(saves()).toHaveLength(2));
    // A real reply takes longer than the 2 s window in which AIService reads a second request
    // with the same opening words as the first one sent twice.
    h.generateText.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100));
      return say('You lie still.');
    });
    await act(async () => {
      prose.ok(say('The ape drops you.'));
    });
    await waitFor(() => expect(told()).toBe(2), { timeout: 5000 });
    await settle(300);
    expect(saves().map((save) => save.d20)).toEqual([13, 4]);
    expect(new Set(saves().map((save) => save.actionId)).size).toBe(2);
    expect(told()).toBe(2);
  }, 15000);

  it.each([
    [
      'refused 422',
      {
        status: 422,
        body: { error: 'Combat state changed', details: { reason: 'death_save_conflict' } },
      },
    ],
    ['server error 500', { status: 500, body: { error: 'boom' } }],
  ])('a save that does not count gives the Roll control back: %s', async (_n, answer) => {
    await mount(board('ape', HERO));
    onIntent = () => answer;
    await act(async () => {
      h.store.set(board('hero', HERO));
    });
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 9 });
    });
    await waitFor(() => expect(rollButton()).not.toBeNull());
    expect(screen.getByText('Your last roll did not count. Roll again.')).toBeInTheDocument();
    // A save that does not count is never told to the DM.
    await settle(300);
    expect(h.generateText).not.toHaveBeenCalled();
    expect(messages.map((m) => m.text)).toContain(
      'Your death save did not count. Roll again if it is still your turn.',
    );
    // The control rolls again, and this save counts.
    onIntent = (intent) => (h.store.set(board('ape', HERO, 4)), saved(intent, SAVE));
    await act(async () => {
      rollButton()!.click();
    });
    await waitFor(() => expect(prompts).toHaveLength(2));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(2));
    await waitFor(() => expect(rollButton()).toBeNull());
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    await settle(300);
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });
});

describe('the fight summary never waits for the prose (#2178)', () => {
  it('a save that ends the fight puts the terminal row on screen before any prose', async () => {
    const two = {
      ...HERO,
      status: { ...HERO.status, deathSavesSuccesses: 2, deathSavesFailures: 0 },
    };
    await mount(board('ape', two));
    onIntent = (intent) => (
      h.store.set(null),
      saved(
        intent,
        { ...SAVE, successes: 3, isStabilized: true },
        { combatEnded: true, endedReason: 'player_down_stable' },
      )
    );
    const prose = deferred();
    h.generateText.mockImplementation(() => prose.promise);
    await act(async () => {
      h.store.set(board('hero', two));
    });
    await waitFor(() => expect(prompts).toHaveLength(1));
    // The DM is asked nothing before the die is in.
    await settle(300);
    expect(h.generateText).not.toHaveBeenCalled();
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(messages.filter(combatMessageEndedCombat)).toHaveLength(1));
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    await act(async () => {
      prose.ok(say('You breathe.'));
    });
    await settle(300);
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });
});

/** The game state in the DM request, as the model reads it. */
const toldState = (call: number) => {
  const request = JSON.stringify(h.generateText.mock.calls[call]);
  const block = /<immutable_game_state>(.*?)<\/immutable_game_state>/.exec(request);
  let json = block![1];
  while (!json.startsWith('{"')) json = JSON.parse(`"${json}"`);
  return JSON.parse(json);
};

describe('the DM is told the save on the board as it is now (#2178)', () => {
  it('a creature that acted since the save: its round, HP and turn holder reach the DM', async () => {
    const prose = await downedWhileTheDmWrites();
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(1));
    // While the prose still waits, the ape is hurt by its own turn's end and the round moves on.
    const later = board('hero', HERO, 5);
    later.participants.find((p) => p.id === APE)!.currentHitPoints = 31;
    await act(async () => {
      h.store.set(later);
    });
    await act(async () => {
      prose.ok(say('The ape drops you.'));
    });
    await waitFor(() => expect(told()).toBe(1));
    const state = toldState(2);
    expect(state).toMatchObject({ isInCombat: true, round: 5, currentTurnPlayerId: HERO.id });
    expect(state.participants.find((p: any) => p.id === APE).hp).toBe(31);
    // The hero holds the turn again, still down: the DM must not ask what they do.
    const request = JSON.stringify(h.generateText.mock.calls[2]);
    expect(request).toContain('is unconscious and dying');
    expect(request).not.toContain('what do you do?');
  });
});

describe('a panel that mounts again makes no second save for the same turn (#2178)', () => {
  const remount = async () => {
    await act(async () => setPanelKey((n) => n + 1));
    await settle(200);
  };

  it('after the save counted, while the board has not caught up', async () => {
    await mount(board('ape', HERO));
    // The save counts, but every read of the board still answers with the turn before it.
    onIntent = (intent) => saved(intent, SAVE);
    await act(async () => {
      h.store.set(board('hero', HERO));
    });
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    await settle(300);
    await remount();
    await remount();
    expect(prompts).toEqual(['death save']);
    expect(saves()).toHaveLength(1);
    expect(h.generateText).toHaveBeenCalledTimes(1);
    expect(rollButton()).toBeNull();
  });

  it('while the save is on its way to the engine', async () => {
    await mount(board('ape', HERO));
    const answer = deferred();
    onIntent = async (intent) => {
      await answer.promise;
      h.store.set(board('ape', HERO, 4));
      return saved(intent, SAVE);
    };
    await act(async () => {
      h.store.set(board('hero', HERO));
    });
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(1));
    await remount();
    await act(async () => {
      answer.ok(null);
    });
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    await settle(300);
    expect(prompts).toEqual(['death save']);
    expect(saves()).toHaveLength(1);
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });

  it('a save whose telling still waits is told once by the panel that mounts next', async () => {
    const prose = await downedWhileTheDmWrites();
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(1));
    await remount();
    await act(async () => {
      prose.ok(say('The ape drops you.'));
    });
    await waitFor(() => expect(told()).toBe(1));
    await settle(300);
    expect(told()).toBe(1);
    expect(saves()).toHaveLength(1);
    expect(prompts).toEqual(['death save']);
  });

  it('a save that did not count: the new panel gives the Roll button, and rolls nothing itself', async () => {
    await mount(board('ape', HERO));
    onIntent = () => ({ status: 500, body: { error: 'boom' } });
    await act(async () => {
      h.store.set(board('hero', HERO));
    });
    await waitFor(() => expect(prompts).toHaveLength(1));
    await act(async () => {
      settlePrompt!({ d20: 9 });
    });
    await waitFor(() => expect(rollButton()).not.toBeNull());
    await remount();
    expect(prompts).toHaveLength(1);
    expect(rollButton()).not.toBeNull();
    onIntent = (intent) => (h.store.set(board('ape', HERO, 4)), saved(intent, SAVE));
    await act(async () => {
      rollButton()!.click();
    });
    await waitFor(() => expect(prompts).toHaveLength(2));
    await act(async () => {
      settlePrompt!({ d20: 13 });
    });
    await waitFor(() => expect(saves()).toHaveLength(2));
  });
});
