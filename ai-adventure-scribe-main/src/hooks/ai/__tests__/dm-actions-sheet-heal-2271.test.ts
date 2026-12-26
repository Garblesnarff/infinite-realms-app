import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handleDmActionsAndTransitions } from '../dm-actions-handler';

import { buildSpellCastMessage } from '@/features/game-session/components/game/overhaul/spell-view-model';
import { AIService } from '@/services/ai-service';
import {
  executeAuthoritativeCombatIntent,
  executeStructuredCombatActionWithBoundary,
} from '@/services/combat/combat-action-executor';
import { requestCombatEntryAnswer } from '@/services/combat/combat-entry-confirmation-bridge';

/**
 * #2271: the sheet's Cast button on a healing spell. The spell goes to a hurt party member and never
 * to a foe, whatever target the DM's reply names. A self spell goes to the hero. The handler and the resolution step are real.
 */
vi.mock('@/services/ai-service', () => ({
  AIService: { chatWithDM: vi.fn(), lastRequestId: vi.fn() },
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/combat/combat-entry-confirmation-bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestCombatEntryAnswer: vi.fn(),
}));
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeStructuredCombatActionWithBoundary: vi.fn(),
  executeAuthoritativeCombatIntent: vi.fn(),
}));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    endTacticalMap: vi.fn(),
    applyDmTacticalActions: vi.fn(),
    applyDmHandoutActions: vi.fn(),
  },
}));

const person = (
  id: string,
  name: string,
  currentHitPoints: number,
  participantType = 'player',
) => ({
  id,
  name,
  participantType,
  currentHitPoints,
  maxHitPoints: 20,
});
const GOBLIN = person('goblin-1', 'Goblin', 5, 'monster');

const outcomeFor = (targetId: string, spellName: string) => ({
  outcomes: [{ participantId: targetId, hit: true, finalDamage: 0, newHp: 12 }],
  boundary: null,
  result: {
    results: [
      {
        hit: true,
        finalDamage: 0,
        targetNewHp: 12,
        spellName,
        healing: { dice: '1d4', modifier: 3, rolled: 5, restored: 5 },
      },
    ],
  },
});

const pressCast = (
  party: ReturnType<typeof person>[],
  spell = { name: 'Healing Word', id: 'healing-word', level: 1 },
  combat_actions: unknown[] = [],
): Promise<any> =>
  handleDmActionsAndTransitions({
    sessionId: 'session-2271',
    characterRecord: { id: 'char-1' },
    activeEncounter: {
      id: 'enc-2271',
      phase: 'active',
      participants: [{ ...party[0], characterId: 'char-1' }, ...party.slice(1), GOBLIN],
      currentRound: 1,
      currentTurnParticipantId: party[0].id,
    },
    isInCombat: true,
    refreshCombatState: vi.fn(),
    aiContext: { gameState: {} },
    conversationHistory: [],
    playerMessage: buildSpellCastMessage(spell),
    playerInputOrigin: 'sheet_cast',
    result: {
      text: 'A warm light.',
      combat_actions,
      roll_requests: [],
      combat_transition: 'none',
      map_actions: [],
      handout_actions: [],
    },
  } as any);

const sentActions = () =>
  vi.mocked(executeStructuredCombatActionWithBoundary).mock.calls.map(([, action]) => action);

describe("the sheet's Cast on a healing spell (#2271)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(AIService.chatWithDM).mockResolvedValue({ text: 'The wound closes.' } as any);
  });

  it('heals the hero alone in the party without a question, and the turn stays open', async () => {
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue(
      outcomeFor('adda-1', 'Healing Word') as any,
    );
    const outcome = await pressCast([person('adda-1', 'Adda', 7)]);
    expect(requestCombatEntryAnswer).not.toHaveBeenCalled();
    expect(sentActions()).toEqual([
      expect.objectContaining({ spell_id: 'healing-word', target_ids: ['adda-1'], slot_level: 1 }),
    ]);
    expect(outcome.responseText).toContain(
      '⚙️ Engine: Adda cast Healing Word — HEALS. Adda regains 5 hit points (1d4 + 3 = 5) and is now at 12 HP.',
    );
    // A bonus action: no End turn is sent.
    expect(executeAuthoritativeCombatIntent).not.toHaveBeenCalled();
  });

  it("asks who, with hurt party members only, and drops the DM's own target", async () => {
    vi.mocked(requestCombatEntryAnswer).mockResolvedValue({
      confirmed: true,
      target: 'Bram',
    } as any);
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue(
      outcomeFor('bram-1', 'Healing Word') as any,
    );
    await pressCast(
      [person('adda-1', 'Adda', 7), person('bram-1', 'Bram', 0), person('cato-1', 'Cato', 20)],
      undefined,
      [
        {
          actor_id: 'adda',
          action_type: 'cast_spell',
          spell_id: 'healing-word',
          target_ids: ['goblin-1'],
          weapon_id: null,
          slot_level: 1,
          movement_feet: 0,
        },
      ],
    );
    expect(vi.mocked(requestCombatEntryAnswer).mock.calls[0][0]).toMatchObject({
      targetChoices: ['Bram', 'Adda'],
      spellLabel: 'Healing Word',
    });
    expect(sentActions().map((action) => action.target_ids)).toEqual([['bram-1']]);
  });

  it('Mass Healing Word heals every hurt party member with one cast, the lowest first', async () => {
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue(
      outcomeFor('bram-1', 'Mass Healing Word') as any,
    );
    const hurt = ['c', 'd', 'e', 'f', 'g'].map((id, index) =>
      person(id, `Member ${id}`, 8 + index),
    );
    await pressCast(
      [
        person('adda-1', 'Adda', 7),
        person('bram-1', 'Bram', 0),
        person('cato-1', 'Cato', 20),
        ...hurt,
      ],
      { name: 'Mass Healing Word', id: 'mass-healing-word', level: 3 },
    );
    expect(requestCombatEntryAnswer).not.toHaveBeenCalled();
    // Seven are hurt, and one cast heals six.
    expect(sentActions().map((action) => action.target_ids)).toEqual([
      ['bram-1', 'adda-1', 'c', 'd', 'e', 'f'],
    ]);
  });

  it('casts nothing when nobody in the party is hurt', async () => {
    await pressCast([person('adda-1', 'Adda', 20)]);
    expect(executeStructuredCombatActionWithBoundary).not.toHaveBeenCalled();
    expect(requestCombatEntryAnswer).not.toHaveBeenCalled();
  });

  it('a self spell goes to the hero without a question, whoever the DM names', async () => {
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue({
      outcomes: [],
      boundary: null,
      result: {
        results: [{ hit: true, utilityCast: true, spellName: 'Blur', spellNote: 'Note.' }],
      },
    } as any);
    const outcome = await pressCast(
      [person('adda-1', 'Adda', 20), person('bram-1', 'Bram', 3)],
      { name: 'Blur', id: 'blur', level: 2 },
      [
        {
          actor_id: 'adda-1',
          action_type: 'cast_spell',
          spell_id: 'blur',
          target_ids: ['goblin-1'],
          weapon_id: null,
          slot_level: 2,
          movement_feet: 0,
        },
      ],
    );
    expect(requestCombatEntryAnswer).not.toHaveBeenCalled();
    expect(sentActions()).toEqual([
      expect.objectContaining({ spell_id: 'blur', target_ids: ['adda-1'], slot_level: 2 }),
    ]);
    expect(outcome.responseText).toContain(
      '⚙️ Engine: Adda casts Blur. The action is spent. No roll, no damage, no wound. Note.',
    );
  });

  it('a help goes to the hero alone in the party, and else the player picks (Shield of Faith)', async () => {
    const shield = { name: 'Shield of Faith', id: 'shield-of-faith', level: 1 };
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue({
      outcomes: [],
      boundary: null,
      result: { results: [{ hit: true, spellName: 'Shield of Faith', spellNote: 'Note.' }] },
    } as any);
    await pressCast([person('adda-1', 'Adda', 20)], shield);
    expect(requestCombatEntryAnswer).not.toHaveBeenCalled();
    expect(sentActions().map((action) => action.target_ids)).toEqual([['adda-1']]);

    vi.mocked(requestCombatEntryAnswer).mockResolvedValue({
      confirmed: true,
      target: 'Bram',
    } as any);
    await pressCast([person('adda-1', 'Adda', 20), person('bram-1', 'Bram', 20)], shield);
    expect(vi.mocked(requestCombatEntryAnswer).mock.calls[0][0]).toMatchObject({
      targetChoices: ['Adda', 'Bram'],
    });
    expect(sentActions().map((action) => action.target_ids)).toEqual([['adda-1'], ['bram-1']]);
  });
});
