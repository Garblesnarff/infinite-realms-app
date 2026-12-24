/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * #2261: a typed "I quicken my fire bolt" carries the Metamagic option to the engine. The handler
 * and the resolution step are real; only the network edge and the dice popup are stubs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { carryTypedMetamagic } from '../carry-typed-metamagic';
import { handleDmActionsAndTransitions } from '../dm-actions-handler';

import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { AIService } from '@/services/ai-service';
import {
  executeAuthoritativeCombatIntent,
  executeStructuredCombatActionWithBoundary,
} from '@/services/combat/combat-action-executor';
import { askPlayerForSpellCast } from '@/services/combat/player-spell-cast';
import { userDataApi } from '@/services/user-data-api';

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
vi.mock('@/services/combat/player-spell-cast', () => ({ askPlayerForSpellCast: vi.fn() }));
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    endTacticalMap: vi.fn(),
    applyDmTacticalActions: vi.fn(),
    applyDmHandoutActions: vi.fn(),
    resolveAoECast: vi.fn(),
  },
}));

const HERO = '1bc3932f-da2d-4525-84e5-77a31a4b3bef';
const FOE = '779792b2-aef0-4288-be43-19aba2530eba';
const MERCY = '2f0f6c1e-7c3a-4a53-9a0c-0d8f5b1c2e77';
const ENCOUNTER = {
  id: 'encounter-1',
  phase: 'active',
  currentRound: 1,
  participants: [
    {
      id: HERO,
      name: 'Vex',
      characterId: 'char-1',
      participantType: 'player',
      turnOrder: 1,
      position: { x: 2, y: 4 },
    },
    // A companion is a 'player' participant too, with another character.
    { id: MERCY, name: 'Mercy', characterId: 'char-2', participantType: 'player', turnOrder: 3 },
    { id: FOE, name: 'Goblin', participantType: 'monster', turnOrder: 2, position: { x: 3, y: 4 } },
  ],
};
const cast = (spell_id: string, slot_level: number | null = null, actor_id = HERO) => ({
  actor_id,
  action_type: 'cast_spell',
  target_ids: [actor_id === FOE ? HERO : FOE],
  weapon_id: null,
  spell_id,
  slot_level,
  movement_feet: 0,
});

const play = (playerMessage: string, actions: unknown[], overrides: object = {}): Promise<any> =>
  handleDmActionsAndTransitions({
    sessionId: 'session-1',
    characterRecord: { id: 'char-1' },
    checkSheet: { metamagicOptions: ['quickened', 'empowered', 'careful'] },
    activeEncounter: ENCOUNTER,
    isInCombat: true,
    refreshCombatState: vi.fn().mockResolvedValue(ENCOUNTER),
    aiContext: { gameState: {} },
    conversationHistory: [],
    playerMessage,
    playerInputOrigin: 'typed',
    result: { text: 'You cast.', combat_actions: actions },
    ...overrides,
  } as any);

const sent = () =>
  vi
    .mocked(executeStructuredCombatActionWithBoundary)
    .mock.calls.map(([, action]) => [action.spell_id, action.metamagic]);
const turnEnded = () =>
  vi
    .mocked(executeAuthoritativeCombatIntent)
    .mock.calls.some(([, intent]) => intent.type === 'end_turn');

describe('typed Metamagic (#2261)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(AIService.chatWithDM).mockResolvedValue({ text: 'Fire.' } as any);
    vi.mocked(askPlayerForSpellCast).mockResolvedValue({ autoRolled: true, movementOnly: false });
    vi.mocked(executeStructuredCombatActionWithBoundary).mockResolvedValue({
      outcomes: [],
      result: { spellName: 'Fire Bolt', hit: true, finalDamage: 4 },
    } as any);
    vi.mocked(executeAuthoritativeCombatIntent).mockResolvedValue({
      currentParticipant: { id: FOE, name: 'Goblin' },
    });
  });

  it('goes to the proposal and the cast, and a quickened cast keeps the turn', async () => {
    await play('I quicken my fire bolt at the goblin', [cast('fire-bolt')]);
    expect(vi.mocked(askPlayerForSpellCast).mock.calls[0][0].action.metamagic).toBe('quickened');
    expect(sent()).toEqual([['fire-bolt', 'quickened']]);
    expect(turnEnded()).toBe(false);
  });

  it('goes with an area spell', async () => {
    vi.mocked(userDataApi.resolveAoECast).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        delta: {
          type: 'aoe_cast',
          actorId: HERO,
          spellId: 'burning-hands',
          targets: [],
          forcedMoves: [],
        },
        result: { results: [] },
      }),
    } as any);
    await play('I cast an empowered burning hands', [cast('burning-hands', 1)]);
    expect(vi.mocked(userDataApi.resolveAoECast).mock.calls[0][1]).toMatchObject({
      spellId: 'burning-hands',
      metamagic: 'empowered',
    });
  });

  it.each<[string, string, unknown[], object]>([
    ['the hero does not know it', 'I heighten my fire bolt', [cast('fire-bolt')], {}],
    ['the hero has no list', 'I quicken my fire bolt', [cast('fire-bolt')], { checkSheet: null }],
    [
      'the option is not in the game',
      'I cast fire bolt with Careful Spell',
      [cast('fire-bolt')],
      {},
    ],
    ['the player typed no option', 'I cast fire bolt', [cast('fire-bolt')], {}],
    [
      'the sheet cast it',
      'I quicken my fire bolt',
      [cast('fire-bolt')],
      { playerInputOrigin: 'sheet_cast' },
    ],
  ])('no option when %s', async (_name, message, actions, overrides) => {
    await play(message, actions, overrides);
    expect(sent()).toEqual([['fire-bolt', undefined]]);
  });

  it('two spells in one message: neither takes the option', async () => {
    await play('I cast fire bolt, then cast ray of frost with Quickened Spell', [
      cast('fire-bolt'),
      cast('ray-of-frost'),
    ]);
    expect(sent().every(([, option]) => option === undefined)).toBe(true);
  });

  const carry = (actions: unknown[], heroCharacterId: unknown = 'char-1') =>
    carryTypedMetamagic(actions as StructuredCombatAction[], {
      message: 'I quicken my fire bolt',
      known: ['quickened'],
      heroCharacterId,
      participants: ENCOUNTER.participants,
    }).map((action) => action.metamagic);

  it('goes on one cast of the hero, never on a companion or a foe', () => {
    const casts = [MERCY, 'mercy', FOE, HERO, HERO].map((actor) => cast('fire-bolt', null, actor));
    expect(carry(casts)).toEqual([undefined, undefined, undefined, 'quickened', undefined]);
    expect(carry([cast('fire-bolt', null, 'vex')])).toEqual(['quickened']);
    // Nobody knows which participant is the hero.
    expect(carry(casts, null).some(Boolean)).toBe(false);
  });
});
