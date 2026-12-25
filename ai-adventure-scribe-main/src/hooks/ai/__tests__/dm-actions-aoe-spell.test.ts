/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleDmActionsAndTransitions } from '../dm-actions-handler';

import { mapAuthoritativeCombat } from '@/contexts/combat/authoritative-combat-state';
import { buildSpellCastMessage } from '@/features/game-session/components/game/overhaul/spell-view-model';
import { AIService } from '@/services/ai-service';
import {
  executeAuthoritativeCombatIntent,
  executeStructuredCombatActionWithBoundary,
} from '@/services/combat/combat-action-executor';
import { setCombatEntryConfirmationHost } from '@/services/combat/combat-entry-confirmation-bridge';
import { repairRefusedCombatAction } from '@/services/combat/combat-repair';
import { beginSheetCast, resetSheetCastProgress } from '@/services/combat/sheet-cast-progress';
import {
  setSpellTargetSaveHost,
  settlePendingSpellTargetSave,
} from '@/services/combat/spell-target-save-bridge';
import { userDataApi } from '@/services/user-data-api';

/**
 * Run M7 round 4 (#2304), from the sheet's Cast button to the text the player reads.
 *
 * The handler, the resolution step, the area-spell executor, and the transcript formatter are
 * all real. Only the network edge is stubbed, and the tactical route's answers below are the
 * ones `server-bun/src/routes/v1/__tests__/aoe-cast-player-spell-http.test.ts` pins against the
 * real route and the real spell resolution (same board, same dice).
 */

vi.mock('@/services/ai-service', () => ({ AIService: { chatWithDM: vi.fn() } }));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeStructuredCombatActionWithBoundary: vi.fn(),
  executeAuthoritativeCombatIntent: vi.fn(),
}));
vi.mock('@/services/combat/combat-repair', () => ({ repairRefusedCombatAction: vi.fn() }));
// The spell-attack popup: the player lets the engine roll. Its own flow is covered elsewhere.
vi.mock('@/services/combat/player-spell-cast', () => ({
  askPlayerForSpellCast: vi.fn().mockResolvedValue({ autoRolled: true }),
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    endTacticalMap: vi.fn(),
    applyDmTacticalActions: vi.fn(),
    applyDmHandoutActions: vi.fn(),
    resolveAoECast: vi.fn(),
  },
}));

const APPRENTICE_ID = '1bc3932f-da2d-4525-84e5-77a31a4b3bef';
const GOLDWHISK_ID = '779792b2-aef0-4288-be43-19aba2530eba';
const PARTICIPANTS = [
  {
    id: APPRENTICE_ID,
    name: 'The Apprentice',
    participantType: 'player',
    turnOrder: 1,
    position: { x: 2, y: 4 },
  },
  {
    id: GOLDWHISK_ID,
    name: 'Headmaster Goldwhisk',
    participantType: 'monster',
    turnOrder: 2,
    position: { x: 3, y: 4 },
  },
];
const ENCOUNTER = {
  id: 'encounter-m7',
  phase: 'active',
  participants: PARTICIPANTS,
  currentRound: 4,
};

/** Exactly what the sheet's Cast button sends for Burning Hands at level 1. */
const SHEET_CAST = buildSpellCastMessage({ name: 'Burning Hands', id: 'burning-hands', level: 1 });

/** The DM's declaration in round 4: an area spell, the caster named by its digest slug. */
const DM_AOE_ACTION = {
  actor_id: 'the-apprentice',
  action_type: 'cast_spell',
  spell_id: 'burning-hands',
  origin: { x: 3, y: 4 },
  direction: null,
  slot_level: 1,
};
/** A stale targeted declaration is what the old sheet path sent for Burning Hands. */
const DM_TARGETED_BURNING_HANDS = {
  actor_id: 'the-apprentice',
  action_type: 'cast_spell',
  target_ids: [GOLDWHISK_ID],
  weapon_id: null,
  spell_id: 'burning-hands',
  slot_level: 1,
  movement_feet: 0,
};
/** Round 4's first-pass prose — the acid and the blow the player never saw happen. */
const DM_PROSE =
  'Your glob of acidic energy splashes harmlessly against the floor. The blow catches you across the ribs.';

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

/** The route's success answer for the cone that caught Goldwhisk (d20 11, 3d6 = 12). */
const RESOLVED = {
  delta: {
    type: 'aoe_cast',
    actorId: APPRENTICE_ID,
    spellId: 'burning-hands',
    targets: [{ entityId: GOLDWHISK_ID, saved: false, finalDamage: 12, newHp: 28 }],
    forcedMoves: [],
  },
  result: {
    results: [
      {
        spellName: 'Burning Hands',
        actorName: 'The Apprentice',
        targetName: 'Headmaster Goldwhisk',
        saveAbility: 'dexterity',
        saveRoll: 11,
        saveDC: 13,
        saved: false,
        hit: true,
        damageType: 'fire',
        finalDamage: 12,
        targetNewHp: 28,
      },
    ],
  },
};
/** The production refusal from round 4 (53-byte body), as the fixed route now words it. */
const REFUSED = {
  error:
    "the caster 'the-apprentice' is not on the tactical map (on the map: headmaster-goldwhisk@3,4)",
  details: { reason: 'caster_not_on_map' },
};

const invoke = (overrides: Record<string, unknown> = {}): Promise<any> =>
  handleDmActionsAndTransitions({
    sessionId: 'session-m7',
    characterRecord: { id: 'char-1' },
    activeEncounter: ENCOUNTER,
    isInCombat: true,
    refreshCombatState: vi.fn().mockResolvedValue(ENCOUNTER),
    aiContext: { gameState: {} },
    conversationHistory: [],
    playerMessage: SHEET_CAST,
    // The sheet's Cast button: this turn's player input (#2305).
    playerInputOrigin: 'sheet_cast',
    result: { text: DM_PROSE, combat_actions: [DM_AOE_ACTION] },
    ...overrides,
  } as any);

/** The narration pass: the last chatWithDM call, its payload and the setup line it was given. */
const narrationCall = () => {
  const calls = vi.mocked(AIService.chatWithDM).mock.calls;
  const [params] = calls[calls.length - 1] as any[];
  const history = params.conversationHistory as Array<{ content: string }>;
  return { payload: JSON.parse(params.message), setup: history[history.length - 1].content };
};

const playerEngineLines = (outcome: any): string[] =>
  (outcome.result.combatEngineBlocks ?? [])
    .filter((block: any) => block.source === 'player')
    .flatMap((block: any) => block.lines);

describe('the sheet-Cast Burning Hands at level 1 (#2304)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(AIService.chatWithDM).mockResolvedValue({
      text: 'Flame roars from your hands.',
    } as any);
    // The End turn body as the intent route returns it: the boundary hands the turn to Goldwhisk,
    // and the server runs Goldwhisk before answering (`npcTurns`, the drain's result shape).
    vi.mocked(executeAuthoritativeCombatIntent).mockResolvedValue({
      currentParticipant: { id: GOLDWHISK_ID, name: 'Headmaster Goldwhisk' },
      engineRows: [],
      npcTurns: {
        results: [],
        currentParticipant: {
          id: APPRENTICE_ID,
          name: 'The Apprentice',
          participantType: 'player',
        },
        round: 2,
        combatEnded: false,
        iterationCount: 1,
        iterationCap: 4,
        capReached: false,
        transcriptLines: [],
        engineRows: [],
      },
    });
    vi.mocked(repairRefusedCombatAction).mockResolvedValue(null as any);
  });

  it('gives the tab the row of a killing cast from the answer, with the socket down (#2234)', async () => {
    const engineRows = [{ id: 'kill-row', sequence: 9, sessionId: 'session-m7' }];
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(
      jsonResponse(200, { ...RESOLVED, result: { ...RESOLVED.result, engineRows } }),
    );
    const seen: unknown[] = [];
    const listen = (event: Event) => seen.push(...(event as CustomEvent<unknown[]>).detail);
    window.addEventListener('session-engine-rows', listen);
    await invoke();
    window.removeEventListener('session-engine-rows', listen);
    expect(seen).toEqual(engineRows);
  });

  it('is cast by the engine once and printed as one line: DEX save, fire damage', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(200, RESOLVED));

    const outcome = await invoke();

    expect(userDataApi.resolveAoECast).toHaveBeenCalledTimes(1);
    expect(userDataApi.resolveAoECast).toHaveBeenCalledWith('session-m7', {
      phase: 'propose',
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      direction: null,
      slotLevel: 1,
      // Forwarded to the intent gateway, which acts for the player only on player input.
      actionOrigin: 'sheet_cast',
    });
    const lines = playerEngineLines(outcome);
    expect(lines).toEqual([
      '⚙️ Engine: The Apprentice cast Burning Hands at Headmaster Goldwhisk — DEX save 11 vs DC 13 — FAIL. 12 fire damage.',
    ]);
    expect(outcome.responseText.startsWith(lines[0])).toBe(true);
    // The turn ends like any other resolved action, and the monsters take theirs: the server runs
    // them inside the keyed End turn (#2658 step 3), so that is the one call.
    expect(executeAuthoritativeCombatIntent).toHaveBeenCalledTimes(1);
    expect(executeAuthoritativeCombatIntent).toHaveBeenCalledWith(
      'encounter-m7',
      { type: 'end_turn', actorId: APPRENTICE_ID, actionId: expect.any(String) },
      'dm',
    );
    expect(outcome.responseText.trimEnd().endsWith('The Apprentice, what do you do?')).toBe(true);
    const { payload } = narrationCall();
    expect(payload.authoritativeCombatResults).toHaveLength(1);
    expect(payload.authoritativeCombatResults[0].action).toMatchObject({
      actor_id: APPRENTICE_ID,
      spell_id: 'burning-hands',
      target_ids: [GOLDWHISK_ID],
    });
    expect(payload.unresolvedPlayerAction).toBeUndefined();
    // The targeted path is not also taken: one cast, not two.
    expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
  });

  it('turns a stale targeted Burning Hands declaration into an aimed area cast', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(200, RESOLVED));

    const refreshed = mapAuthoritativeCombat({
      encounter: {
        id: ENCOUNTER.id,
        sessionId: 'session-m7',
        status: 'active',
        currentRound: 4,
        currentTurnOrder: 0,
        startedAt: '2026-10-22T00:00:00Z',
      },
      participants: PARTICIPANTS.map((participant) => ({
        ...participant,
        position: { ...participant.position, sceneId: 'map-m7' },
        initiative: 10,
        initiativeModifier: 0,
        armorClass: 12,
        maxHp: 40,
        speed: 30,
        isActive: true,
      })),
    });
    expect(refreshed.participants[1].position).toEqual({ x: 3, y: 4, sceneId: 'map-m7' });
    const outcome = await invoke({
      activeEncounter: refreshed,
      refreshCombatState: vi.fn().mockResolvedValue(refreshed),
      result: { text: DM_PROSE, combat_actions: [DM_TARGETED_BURNING_HANDS] },
    });

    expect(userDataApi.resolveAoECast).toHaveBeenCalledWith('session-m7', {
      phase: 'propose',
      actorId: 'the-apprentice',
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      direction: null,
      slotLevel: 1,
      actionOrigin: 'sheet_cast',
    });
    expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
    expect(playerEngineLines(outcome)[0]).toContain('DEX save 11 vs DC 13 — FAIL. 12 fire damage.');
  });

  it('ends a refusal in one engine line with the reason, tells the DM so, and returns the turn', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(422, REFUSED));

    const outcome = await invoke();

    const lines = playerEngineLines(outcome);
    expect(lines).toEqual([
      `⚙️ Engine: The Apprentice's spell "Burning Hands" was refused (${REFUSED.error}). No roll, no damage, no wound.`,
    ]);
    // Nothing resolved, so nothing ended the turn and no monster acted.
    expect(executeAuthoritativeCombatIntent).not.toHaveBeenCalled();
    const { payload, setup } = narrationCall();
    expect(payload.unresolvedPlayerAction).toContain(
      "The Apprentice's Burning Hands was NOT resolved by the engine",
    );
    expect(payload.unresolvedPlayerAction).toContain('Do not narrate its effect');
    expect(payload.unresolvedPlayerAction).toContain("It is still The Apprentice's turn.");
    expect(payload.currentTurn).toBe('The Apprentice');
    expect(payload.turnHandoff).toBe('End your response with: "The Apprentice, what do you do?"');
    // The acid-and-blow prose is not handed back as the setup of the narration.
    expect(setup).not.toContain('acidic');
    expect(setup).toContain('refused by the engine and is void');
    expect(outcome.responseText).toContain('it is still your turn');
    expect(outcome.responseText.trimEnd().endsWith('The Apprentice, what do you do?')).toBe(true);
  });

  // Migrated (#2658 step 3): was "keeps exactly one engine line when a retry casts it after the area was refused".
  // The client's stale-NPC recovery and its retry are gone (the server runs a creature holding the
  // turn before the player's action), so an out-of-turn refusal is cast once and reported once.
  it('keeps exactly one engine line for an area spell refused out of turn: cast once, no client retry', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValueOnce(
      jsonResponse(422, {
        error: 'Actor is not the current-turn participant',
        details: { currentParticipantId: GOLDWHISK_ID },
      }),
    );

    const outcome = await invoke();

    expect(userDataApi.resolveAoECast).toHaveBeenCalledTimes(1);
    const lines = playerEngineLines(outcome);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      `⚙️ Engine: The Apprentice's spell "Burning Hands" was refused (it is not your turn — Headmaster Goldwhisk acts now). No roll, no damage, no wound.`,
    );
    expect(narrationCall().payload.unresolvedPlayerAction).toContain(
      "The Apprentice's Burning Hands was NOT resolved",
    );
  });

  it('does not ask the repair to re-declare a refused player area spell, and keeps the refusal line', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(422, REFUSED));
    // The repair's re-declaration of a player action is withheld (#2305), so the call is not made
    // at all (#2443): it would only spend an `llm` unit.
    vi.mocked(repairRefusedCombatAction).mockResolvedValue({
      combat_actions: [{ ...DM_AOE_ACTION, actor_id: APPRENTICE_ID }],
    } as any);

    const outcome = await invoke();

    expect(repairRefusedCombatAction).not.toHaveBeenCalled();
    expect(userDataApi.resolveAoECast).toHaveBeenCalledTimes(1);
    const lines = playerEngineLines(outcome);
    expect(lines).toEqual([
      `⚙️ Engine: The Apprentice's spell "Burning Hands" was refused (${REFUSED.error}). No roll, no damage, no wound.`,
    ]);
    const { payload } = narrationCall();
    expect(payload.withheldPlayerActions).toBeUndefined();
    expect(payload.unresolvedPlayerAction).toContain(
      "The Apprentice's Burning Hands was NOT resolved",
    );
  });

  it('casts it through the area path when the DM declared no action for a sheet cast (#1058)', async () => {
    // The DM answers with prose only. The sheet's Cast is the player's own declaration, so
    // the handler asks which creature to aim the cone at and submits the cast itself; the
    // batch converts it to the area route with that creature's cell as the origin. This is
    // the refusal #1058 reported ("the DM did not declare it as a combat action") — the
    // sheet cast no longer depends on the DM declaring the spell.
    setCombatEntryConfirmationHost({
      present: (_spec, settle) => {
        settle(true, 'Headmaster Goldwhisk');
        return () => {};
      },
    });
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(200, RESOLVED));

    const outcome = await invoke({
      characterRecord: undefined,
      result: { text: DM_PROSE, combat_actions: [] },
    });

    expect(userDataApi.resolveAoECast).toHaveBeenCalledTimes(1);
    expect(userDataApi.resolveAoECast).toHaveBeenCalledWith('session-m7', {
      phase: 'propose',
      actorId: APPRENTICE_ID,
      spellId: 'burning-hands',
      origin: { x: 3, y: 4 },
      direction: null,
      // The slot the sheet's tag declared (spell_level=level 1): with no slot the engine
      // refuses a leveled spell, and an area cast has no roll popup to supply one.
      slotLevel: 1,
      actionOrigin: 'sheet_cast',
    });
    const lines = playerEngineLines(outcome);
    expect(lines).toEqual([
      '⚙️ Engine: The Apprentice cast Burning Hands at Headmaster Goldwhisk — DEX save 11 vs DC 13 — FAIL. 12 fire damage.',
    ]);
    expect(narrationCall().payload.unresolvedPlayerAction).toBeUndefined();
    expect(outcome.responseText).not.toContain('did not declare');
    // The targeted path is not also taken: one cast, not two.
    expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
  });

  it('spends nothing when the player declines to aim a sheet-cast area spell (#1058)', async () => {
    setCombatEntryConfirmationHost({
      present: (_spec, settle) => {
        settle(false);
        return () => {};
      },
    });

    const outcome = await invoke({
      characterRecord: undefined,
      result: { text: DM_PROSE, combat_actions: [] },
    });

    expect(userDataApi.resolveAoECast).not.toHaveBeenCalled();
    expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
    expect(executeAuthoritativeCombatIntent).not.toHaveBeenCalled();
    expect(outcome.localNotice).toContain('Cast cancelled');
    expect(outcome.responseText).toBe('');
  });

  it('casts the sheet spell, not the DM substitute, when the DM declares a different spell (#1058)', async () => {
    // The player pressed Cast on Burning Hands; the DM declared Chill Touch for them
    // instead. The sheet cast is the player's own declaration — the same rule #1009 gives
    // attack spells — so the handler submits Burning Hands itself (aimed by the player's
    // pick) and the substitute is never cast. Before #1058 the area spell was only named
    // in a refusal here, because the synthesis skipped area spells entirely.
    setCombatEntryConfirmationHost({
      present: (_spec, settle) => {
        settle(true, 'Headmaster Goldwhisk');
        return () => {};
      },
    });
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(200, RESOLVED));
    const chillTouch = {
      actor_id: APPRENTICE_ID,
      action_type: 'cast_spell',
      target_ids: [GOLDWHISK_ID],
      weapon_id: null,
      spell_id: 'chill_touch',
      slot_level: null,
      movement_feet: 0,
    };

    const outcome = await invoke({
      characterRecord: undefined,
      result: { text: DM_PROSE, combat_actions: [chillTouch] },
    });

    expect(userDataApi.resolveAoECast).toHaveBeenCalledTimes(1);
    expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
    const lines = playerEngineLines(outcome);
    expect(lines).toEqual([
      '⚙️ Engine: The Apprentice cast Burning Hands at Headmaster Goldwhisk — DEX save 11 vs DC 13 — FAIL. 12 fire damage.',
    ]);
    expect(narrationCall().payload.unresolvedPlayerAction).toBeUndefined();
  });

  it('names Burning Hands as not cast when the DM casts Chill Touch in its place (typed cast)', async () => {
    // The substitute branch of the refusal, kept for the shapes the sheet-cast synthesis
    // does not pre-empt: a typed cast (synthesis is sheet_cast-only) or a spell outside
    // the client scope. The substitute resolves and is reported as what it was; the
    // declared spell is named as not cast, never silently swapped (#2304).
    const chillTouch = {
      actor_id: APPRENTICE_ID,
      action_type: 'cast_spell',
      target_ids: [GOLDWHISK_ID],
      weapon_id: null,
      spell_id: 'chill_touch',
      slot_level: null,
      movement_feet: 0,
    };
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue({
      outcomes: [],
      boundary: null,
      result: {
        spellName: 'Chill Touch',
        actorName: 'The Apprentice',
        targetName: 'Headmaster Goldwhisk',
        d20: 15,
        attackBonus: 5,
        totalAttackRoll: 20,
        targetAC: 12,
        hit: true,
        finalDamage: 5,
        damageType: 'necrotic',
      },
    });

    const outcome = await invoke({
      playerInputOrigin: 'typed',
      result: { text: DM_PROSE, combat_actions: [chillTouch] },
    });

    const lines = playerEngineLines(outcome);
    expect(lines.some((line) => line.includes('cast Chill Touch'))).toBe(true);
    const refused = lines.filter((line) => line.includes('was refused'));
    expect(refused).toEqual([
      '⚙️ Engine: The Apprentice\'s spell "Burning Hands" was refused (the DM declared Chill Touch instead, so the engine never cast it — cast it again and name your target). No roll, no damage, no wound.',
    ]);
    expect(narrationCall().payload.unresolvedPlayerAction).toContain(
      "The Apprentice's Burning Hands was NOT resolved",
    );
  });

  it('counts a differently spelled id of the declared spell as that spell', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(jsonResponse(200, RESOLVED));

    const outcome = await invoke({
      result: { text: DM_PROSE, combat_actions: [{ ...DM_AOE_ACTION, spell_id: 'Burning_Hands' }] },
    });

    expect(playerEngineLines(outcome).filter((line) => line.includes('was refused'))).toEqual([]);
  });

  it('reports an area waiting for the map confirmation as waiting, not as refused', async () => {
    // A non-Self area: the route places it and answers with the preview, not a cast.
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue(
      jsonResponse(200, {
        preview: { type: 'aoe_preview', state: 'player-pending', actorId: APPRENTICE_ID },
        autoConfirm: false,
        hostile: false,
      }),
    );

    const outcome = await invoke({
      playerMessage: 'I hurl a fireball at the headmaster',
      result: { text: DM_PROSE, combat_actions: [{ ...DM_AOE_ACTION, spell_id: 'fireball' }] },
    });

    expect(playerEngineLines(outcome)).toEqual([
      "⚙️ Engine: The Apprentice's Fireball is placed on the tactical map and waits for you — confirm the spell area there to cast it. Nothing has been rolled yet.",
    ]);
    expect(repairRefusedCombatAction).not.toHaveBeenCalled();
    expect(executeAuthoritativeCombatIntent).not.toHaveBeenCalled();
    const { payload, setup } = narrationCall();
    expect(payload.refusedActions).toBeUndefined();
    expect(payload.unresolvedPlayerAction).toBeUndefined();
    expect(payload.pendingPlayerAction).toContain(
      "The Apprentice's Fireball is placed on the map but NOT cast",
    );
    expect(payload.pendingPlayerAction).toContain("It is still The Apprentice's turn.");
    expect(setup).not.toContain('acidic');
    expect(outcome.responseText).not.toContain('refused');
    expect(outcome.responseText.trimEnd().endsWith('The Apprentice, what do you do?')).toBe(true);
  });
});

describe('#1009 sheet attack spell without a DM action', () => {
  it('submits the sheet spell once against the sole hostile without asking the DM to declare it', async () => {
    vi.clearAllMocks();
    vi.mocked(AIService.chatWithDM).mockResolvedValue({ text: 'The engine resolved it.' } as any);
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue({
      outcomes: [],
      boundary: null,
      result: { results: [] },
    } as any);
    setCombatEntryConfirmationHost({
      present: (_spec, settle) => {
        settle(true, 'Headmaster Goldwhisk');
        return () => {};
      },
    });
    const outcome = await invoke({
      characterRecord: undefined,
      playerMessage: buildSpellCastMessage({ name: 'Fire Bolt', id: 'fire-bolt', level: 0 }),
      result: { text: 'You aim.', combat_actions: [] },
    });
    expect(executeStructuredCombatActionWithBoundary).toHaveBeenCalledTimes(1);
    expect(vi.mocked(executeStructuredCombatActionWithBoundary).mock.calls[0][1]).toEqual({
      actor_id: APPRENTICE_ID,
      action_type: 'cast_spell',
      target_ids: [GOLDWHISK_ID],
      spell_id: 'fire-bolt',
      weapon_id: null,
      slot_level: null,
      movement_feet: 0,
      action_id: expect.any(String),
    });
    expect(outcome.responseText).not.toContain('DM did not declare');
  });
});

it('#1009 honours the target picked from two hostiles', async () => {
  vi.clearAllMocks();
  vi.mocked(AIService.chatWithDM).mockResolvedValue({ text: 'The engine resolved it.' } as any);
  vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue({
    outcomes: [],
    boundary: null,
    result: { results: [] },
  } as any);
  const guard = { id: 'guard-2', name: 'Guard', participantType: 'monster' };
  const encounter = { ...ENCOUNTER, participants: [...PARTICIPANTS, guard] };
  setCombatEntryConfirmationHost({
    present: (spec, settle) => {
      expect(spec.targetChoices).toEqual(['Headmaster Goldwhisk', 'Guard']);
      settle(true, 'Guard');
      return () => {};
    },
  });
  await invoke({
    characterRecord: undefined,
    activeEncounter: encounter,
    playerMessage: buildSpellCastMessage({ name: 'Fire Bolt', id: 'fire-bolt', level: 0 }),
    result: { text: 'You aim.', combat_actions: [] },
  });
  expect(vi.mocked(executeStructuredCombatActionWithBoundary).mock.calls[0][1].target_ids).toEqual([
    'guard-2',
  ]);
});

it('#1009 a declined target spends no action and submits no cast', async () => {
  vi.clearAllMocks();
  setCombatEntryConfirmationHost({
    present: (_spec, settle) => {
      settle(false);
      return () => {};
    },
  });
  const outcome = await invoke({
    characterRecord: undefined,
    playerMessage: buildSpellCastMessage({ name: 'Fire Bolt', id: 'fire-bolt', level: 0 }),
    result: { text: 'The bolt strikes.', combat_actions: [] },
  });
  expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
  expect(executeAuthoritativeCombatIntent).not.toHaveBeenCalled();
  expect(outcome.localNotice).toContain('Cast cancelled');
  expect(outcome.responseText).toBe('');

  describe('an area that asks first (#2271)', () => {
    const PREVIEW = {
      autoConfirm: false,
      preview: {
        actorId: APPRENTICE_ID,
        geometry: { origin: { x: 3, y: 4 } },
        targets: [
          { id: GOLDWHISK_ID, name: 'Headmaster Goldwhisk', isFoe: true },
          { id: APPRENTICE_ID, name: 'The Apprentice', isFoe: false },
        ],
      },
    };
    const castFireball = (answer: 'continue' | 'cancel') => {
      const shown = vi.fn();
      setSpellTargetSaveHost({
        present: (spec) => {
          shown(spec.area);
          queueMicrotask(() => settlePendingSpellTargetSave(answer));
          return () => {};
        },
      });
      beginSheetCast('Fireball');
      vi.mocked(userDataApi.resolveAoECast).mockImplementation(async (_session, body) =>
        jsonResponse(200, body.phase === 'propose' ? PREVIEW : RESOLVED),
      );
      const outcome = invoke({
        playerMessage: buildSpellCastMessage({ name: 'Fireball', id: 'fireball', level: 3 }),
        result: {
          text: DM_PROSE,
          combat_actions: [{ ...DM_AOE_ACTION, spell_id: 'fireball', slot_level: 3 }],
        },
      });
      return { shown, outcome };
    };
    const phases = () =>
      vi.mocked(userDataApi.resolveAoECast).mock.calls.map(([, body]) => body.phase);
    afterEach(() => {
      setSpellTargetSaveHost(null);
      resetSheetCastProgress();
    });

    it("the sheet's cast goes on after a yes", async () => {
      const { shown, outcome } = castFireball('continue');
      expect(playerEngineLines(await outcome).join(' ')).toContain('DEX save 11 vs DC 13');
      expect(shown).toHaveBeenCalledWith({
        origin: { x: 3, y: 4 },
        foes: ['Headmaster Goldwhisk'],
        others: ['you'],
      });
      expect(phases()).toEqual(['propose', 'resolve']);
    });

    it('a no withdraws the cast: nothing is posted, and the DM tells nothing', async () => {
      const { outcome } = castFireball('cancel');
      const { responseText } = await outcome;
      expect(responseText).toMatch(/cancel/i);
      expect(responseText).not.toContain('acidic');
      expect(phases()).toEqual(['propose']);
      expect(AIService.chatWithDM).not.toHaveBeenCalled();
    });
  });
});
