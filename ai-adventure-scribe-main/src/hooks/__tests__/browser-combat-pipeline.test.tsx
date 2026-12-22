/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The browser combat pipeline, end to end, against the real wiring.
 *
 * Everything below the seam is real: CombatProvider, combatReducer, useAuthoritativeCombatSync,
 * mapAuthoritativeCombat and useAIResponse. Only the edges are stubbed — `fetch` (so the
 * `/v1/combat/sessions/:id/active` read can be scripted), the DM service, and the sibling
 * contexts useAIResponse happens to consume. A test that mocked CombatContext would prove
 * nothing here, because CombatContext is the thing that was switched off.
 */
import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import postCombatContext from '../../../shared/test-fixtures/post-combat-context-2133.json';

import { CombatProvider, useCombat } from '@/contexts/CombatContext';
import { useAIResponse } from '@/hooks/use-ai-response';
import { AIService } from '@/services/ai-service';
import { userDataApi } from '@/services/user-data-api';

vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: vi.fn(() => ({ state: { character: null } })),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({ user: { id: 'user-1' }, userPlan: 'pro' })),
}));

vi.mock('@/contexts/GameContext', () => ({
  useGame: vi.fn(() => ({
    state: { currentPhase: 'exploration', diceRollQueue: { pendingRolls: [] } },
    setGamePhase: vi.fn(),
  })),
}));

vi.mock('@/services/auth/TokenService', async (importOriginal) =>
  (await import('@/test/token-service-mock')).createTokenServiceMock(importOriginal, {
    getAuthHeaders: vi.fn(() => ({ Authorization: 'Bearer test' })),
    getAccessToken: vi.fn(() => 'test'),
  }),
);

vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    getSessionContext: vi.fn(),
    getTacticalMapContext: vi.fn(),
    endTacticalMap: vi.fn(),
    applyDmTacticalActions: vi.fn(),
    applyDmHandoutActions: vi.fn(),
    resolveAoECast: vi.fn(),
  },
}));

vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM: vi.fn() } }));
vi.mock('@/services/memory-manager', () => ({
  MemoryManager: { getRelevantMemories: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@/services/voice-consistency-service', () => ({
  voiceConsistencyService: {
    processVoiceAssignments: vi.fn().mockResolvedValue(undefined),
  },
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
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const SESSION_ID = 'session-abc';

const narrativeResponse = {
  text:
    'The goblin snarls.\n\nA. **Take in your surroundings**, study the scene for details.\n' +
    'B. **Speak up**, address whoever is present.\n' +
    'C. **Act on instinct**, follow your gut and make a bold move.',
  narrationSegments: [],
  roll_requests: [],
  combat_transition: 'none',
  scene_spec: null,
  map_actions: [],
  handout_actions: [],
  combat_actions: [],
};

/** The `combat` envelope the server returns from `/active` and broadcasts as combat_state_updated. */
const combatPayload = (status: 'active' | 'completed') => ({
  encounter: {
    id: 'enc-1',
    sessionId: SESSION_ID,
    status,
    currentRound: 2,
    currentTurnOrder: 0,
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: status === 'completed' ? '2026-01-01T00:10:00.000Z' : null,
  },
  participants: [
    {
      id: 'pc-1',
      characterId: 'char-1',
      name: 'Rook',
      participantType: 'player',
      initiative: 18,
      initiativeModifier: 2,
      armorClass: 16,
      maxHp: 24,
      speed: 30,
      isActive: true,
      status: { currentHp: 24, maxHp: 24, tempHp: 0, isConscious: true },
    },
    {
      id: 'npc-1',
      name: 'Goblin',
      participantType: 'monster',
      initiative: 11,
      initiativeModifier: 1,
      armorClass: 15,
      maxHp: 7,
      speed: 30,
      isActive: true,
      status: { currentHp: 7, maxHp: 7, tempHp: 0, isConscious: true },
    },
  ],
});

/** Scripts `/v1/combat/sessions/:id/active` for the whole suite. */
let activeResponse: { status: 'active' | 'completed' } | null = null;
let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <CombatProvider sessionId={SESSION_ID}>{children}</CombatProvider>
);

const broadcastCombatState = (status: 'active' | 'completed') =>
  act(() => {
    window.dispatchEvent(
      new CustomEvent('combat-state-updated', { detail: { combat: combatPayload(status) } }),
    );
  });

beforeEach(() => {
  vi.clearAllMocks();
  activeResponse = null;
  fetchCalls = [];
  // #919: the post-combat fetch mark lives in sessionStorage; each scenario here
  // is its own session story, so no mark may leak from one test into the next.
  window.sessionStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      fetchCalls.push({ url: String(url), init });
      if (!String(url).includes('/active')) throw new Error(`unexpected fetch: ${url}`);
      if (!activeResponse) return { ok: false, status: 404, json: async () => ({}) };
      const status = activeResponse.status;
      return {
        ok: true,
        status: 200,
        json: async () => ({ combat: combatPayload(status) }),
      };
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('browser combat state follows server truth', () => {
  it('reports in-combat once a structured start is broadcast, without any client dispatch', async () => {
    const { result } = renderHook(() => useCombat(), { wrapper });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(result.current.state.isInCombat).toBe(false);

    // This is exactly the frame publishCombatState emits on 'combat_started'.
    broadcastCombatState('active');

    expect(result.current.state.isInCombat).toBe(true);
    expect(result.current.state.activeEncounter?.id).toBe('enc-1');
    expect(result.current.state.activeEncounter?.currentTurnParticipantId).toBe('pc-1');
    expect(result.current.state.activeEncounter?.participants).toHaveLength(2);
  });

  it('hydrates from /active when the page loads mid-fight', async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => useCombat(), { wrapper });
    await waitFor(() => expect(result.current.state.isInCombat).toBe(true));
    expect(result.current.state.activeEncounter?.currentRound).toBe(2);
  });

  it('clears combat when the server ends the fight with no client action', async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => useCombat(), { wrapper });
    await waitFor(() => expect(result.current.state.isInCombat).toBe(true));

    // endCombatIfResolved fires server-side on a killing blow; the browser is only told.
    broadcastCombatState('completed');

    expect(result.current.state.isInCombat).toBe(false);
    expect(result.current.state.activeEncounter).toBeNull();
  });

  it('clears combat when a refresh finds the encounter gone', async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => useCombat(), { wrapper });
    await waitFor(() => expect(result.current.state.isInCombat).toBe(true));

    activeResponse = null; // server now 404s: no active encounter
    await act(async () => {
      await result.current.refreshCombatState();
    });

    expect(result.current.state.isInCombat).toBe(false);
    expect(result.current.state.activeEncounter).toBeNull();
  });

  it('keeps combat running when the server is unreachable', async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => useCombat(), { wrapper });
    await waitFor(() => expect(result.current.state.isInCombat).toBe(true));

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    await act(async () => {
      await result.current.refreshCombatState();
    });

    expect(result.current.state.isInCombat).toBe(true);
  });
});

describe('the DM turn reads server combat truth', () => {
  beforeEach(() => {
    vi.mocked(userDataApi.getSessionContext).mockResolvedValue({
      id: SESSION_ID,
      campaign_id: 'c',
      character_id: 'ch',
      campaign: { id: 'c' },
      character: { id: 'ch', name: 'Rook' },
    } as any);
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({
      ok: true,
      json: async () => ({ tacticalContext: 'ASCII map + ACTIVE line' }),
    } as any);
    vi.mocked(AIService.chatWithDM).mockResolvedValue(narrativeResponse as any);
  });

  it('fetches tactical context and tells the DM it is in combat', async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.combat.state.isInCombat).toBe(true));

    await act(async () => {
      await result.current.ai.getAIResponse(
        [{ text: 'I attack', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });

    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, 'pc-1');
    expect(AIService.chatWithDM).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          gameState: expect.objectContaining({
            isInCombat: true,
            encounterId: 'enc-1',
            round: 2,
            tacticalContext: 'ASCII map + ACTIVE line',
          }),
        }),
      }),
    );
  });

  it("carries the fight's ending facts into the first post-combat turn (#919)", async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.combat.state.isInCombat).toBe(true));

    // The killing turn: in combat, the context is fetched for the current participant.
    await act(async () => {
      await result.current.ai.getAIResponse(
        [
          {
            text: 'I strike the goblin down',
            sender: 'player',
            timestamp: new Date().toISOString(),
          },
        ] as any,
        SESSION_ID,
      );
    });
    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, 'pc-1');

    // The engine ends the fight server-side. The board is gone, but the context GET
    // now serves the ending facts the board left behind — the shape the server
    // returns from its real producer (concludeEncounter's recorded facts, wrapped
    // by the context route in <engine_resolved_outcomes>).
    activeResponse = { status: 'completed' };
    const endingFacts =
      '<engine_resolved_outcomes>\n' +
      'THE FIGHT IS OVER: the last hostile has fallen and the party is victorious.\n' +
      'Goblin is DEAD. Do not narrate it as alive or merely wounded, do not let it ' +
      'act or speak, and do not offer attacks, spells, or any other action against it.\n' +
      '</engine_resolved_outcomes>';
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({
      ok: true,
      json: async () => ({ tacticalContext: endingFacts, deliveryToken: 'tok-end' }),
    } as any);
    vi.mocked(AIService.chatWithDM).mockClear();

    await act(async () => {
      await result.current.ai.getAIResponse(
        [
          {
            text: 'I search the room',
            sender: 'player',
            timestamp: new Date().toISOString(),
          },
        ] as any,
        SESSION_ID,
      );
    });

    // No live participant exists to centre a digest on, so the placeholder goes —
    // and the ending facts land in the context the DM is actually called with.
    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, '-');
    expect(AIService.chatWithDM).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          gameState: expect.objectContaining({
            isInCombat: false,
            tacticalContext: endingFacts,
          }),
        }),
      }),
    );

    // The facts are one-shot: the turn after that does not fetch again.
    vi.mocked(userDataApi.getTacticalMapContext).mockClear();
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({ ok: false } as any);
    await act(async () => {
      await result.current.ai.getAIResponse(
        [{ text: 'I move on', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });
    expect(userDataApi.getTacticalMapContext).not.toHaveBeenCalled();
  });

  /**
   * #2133: the fixture is the reply of the real `GET /tactical-map/context/-` route after a stubbed
   * fight in which every turn went through the action bar's intents and no message was typed. Its
   * random delivery token is replaced here.
   */
  it('tells the DM how a fight ended when every turn was played from the action bar (#2133)', async () => {
    const { result } = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    broadcastCombatState('active');
    broadcastCombatState('completed');
    expect(result.current.combat.state.isInCombat).toBe(false);
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({
      ok: true,
      json: async () => ({ ...postCombatContext, deliveryToken: 'tok-2133' }),
    } as any);

    const type = (text: string): Promise<void> =>
      act(async () => {
        await result.current.ai.getAIResponse(
          [{ text, sender: 'player', timestamp: new Date().toISOString() }] as any,
          SESSION_ID,
        );
      });
    await type('I catch my breath and look around');

    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, '-');
    const sent = vi.mocked(AIService.chatWithDM).mock.calls[0][0].context.gameState as any;
    expect(sent.tacticalContext).toBe(postCombatContext.tacticalContext);
    expect(sent.tacticalContext).toContain('Hero attacked Ape with Greataxe: HIT for 15 damage.');
    expect(sent.tacticalContext).toContain('THE FIGHT IS OVER');
    expect(sent.tacticalDeliveryToken).toBe('tok-2133');

    // One-shot: the next message does not ask again.
    vi.mocked(userDataApi.getTacticalMapContext).mockClear();
    await type('I move on');
    expect(userDataApi.getTacticalMapContext).not.toHaveBeenCalled();
  });

  it('keeps asking after an empty post-combat answer until the ending facts land (#919)', async () => {
    activeResponse = { status: 'active' };
    const { result } = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.combat.state.isInCombat).toBe(true));
    await act(async () => {
      await result.current.ai.getAIResponse(
        [{ text: 'I attack', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });

    // The fight is over, but the first post-combat fetch finds the board still
    // standing with nothing pending on it: an ok answer that carries neither
    // context nor a delivery token delivered nothing, so the mark must survive.
    activeResponse = { status: 'completed' };
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({
      ok: true,
      json: async () => ({}),
    } as any);
    await act(async () => {
      await result.current.ai.getAIResponse(
        [{ text: 'I look around', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });
    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, '-');

    // The ending facts are recorded against the board in the meantime; the next
    // turn still fetches, and they land.
    const endingFacts = 'Goblin is DEAD. Do not narrate it as alive.';
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({
      ok: true,
      json: async () => ({ tacticalContext: endingFacts, deliveryToken: 'tok-late' }),
    } as any);
    vi.mocked(AIService.chatWithDM).mockClear();
    await act(async () => {
      await result.current.ai.getAIResponse(
        [
          { text: 'I search the room', sender: 'player', timestamp: new Date().toISOString() },
        ] as any,
        SESSION_ID,
      );
    });
    expect(
      vi.mocked(userDataApi.getTacticalMapContext).mock.calls.filter((call) => call[1] === '-'),
    ).toHaveLength(2);
    expect(AIService.chatWithDM).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          gameState: expect.objectContaining({ tacticalContext: endingFacts }),
        }),
      }),
    );
  });

  it('still fetches the ending facts when the game tree remounted after the fight (#919)', async () => {
    activeResponse = { status: 'active' };
    const first = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(first.result.current.combat.state.isInCombat).toBe(true));
    await act(async () => {
      await first.result.current.ai.getAIResponse(
        [{ text: 'I attack', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });
    first.unmount();

    // The fight ended while the tree was down; a fresh mount of the same session
    // must still make the post-combat fetch — the mark outlives the hook.
    activeResponse = { status: 'completed' };
    const endingFacts = 'Goblin is DEAD. Do not narrate it as alive.';
    vi.mocked(userDataApi.getTacticalMapContext).mockResolvedValue({
      ok: true,
      json: async () => ({ tacticalContext: endingFacts, deliveryToken: 'tok-remount' }),
    } as any);
    const second = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await act(async () => {
      await second.result.current.ai.getAIResponse(
        [
          { text: 'I search the room', sender: 'player', timestamp: new Date().toISOString() },
        ] as any,
        SESSION_ID,
      );
    });
    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, '-');
    expect(AIService.chatWithDM).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          gameState: expect.objectContaining({ tacticalContext: endingFacts }),
        }),
      }),
    );
  });

  it('sees a fight that started after the hook was rendered out of combat', async () => {
    const { result } = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(result.current.combat.state.isInCombat).toBe(false);

    // Combat began between renders; only the server knows yet.
    activeResponse = { status: 'active' };

    await act(async () => {
      await result.current.ai.getAIResponse(
        [{ text: 'I attack', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });

    expect(userDataApi.getTacticalMapContext).toHaveBeenCalledWith(SESSION_ID, 'pc-1');
    expect(AIService.chatWithDM).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          gameState: expect.objectContaining({ isInCombat: true }),
        }),
      }),
    );
    expect(result.current.combat.state.isInCombat).toBe(true);
  });

  it('does not fetch tactical context out of combat', async () => {
    const { result } = renderHook(() => ({ combat: useCombat(), ai: useAIResponse() }), {
      wrapper,
    });
    await waitFor(() => expect(fetch).toHaveBeenCalled());

    await act(async () => {
      await result.current.ai.getAIResponse(
        [{ text: 'I look around', sender: 'player', timestamp: new Date().toISOString() }] as any,
        SESSION_ID,
      );
    });

    expect(userDataApi.getTacticalMapContext).not.toHaveBeenCalled();
    expect(AIService.chatWithDM).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          gameState: expect.objectContaining({ isInCombat: false }),
        }),
      }),
    );
  });
});
