/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** #157: the narration request of a resolved attack follows "Show target numbers". */
const chatWithDM = vi.fn();
const executeStructuredCombatActionWithBoundary = vi.fn();
const executeAuthoritativeCombatIntent = vi.fn();
const repairRefusedCombatAction = vi.fn();
const askPlayerForAttackDie = vi.fn();
const askPlayerForSpellCast = vi.fn();
const appendRollEvent = vi.fn();

vi.mock('@/services/ai-service', () => ({
  AIService: { chatWithDM: (...args: any[]) => chatWithDM(...args) },
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/combat/combat-repair', () => ({
  repairRefusedCombatAction: (...args: any[]) => repairRefusedCombatAction(...args),
}));
vi.mock('@/services/combat/combat-action-executor', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  executeStructuredCombatActionWithBoundary: (...args: any[]) =>
    executeStructuredCombatActionWithBoundary(...args),
  executeAuthoritativeCombatIntent: (...args: any[]) => executeAuthoritativeCombatIntent(...args),
}));
vi.mock('@/services/combat/player-attack-roll', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  askPlayerForAttackDie: (...args: any[]) => askPlayerForAttackDie(...args),
}));
vi.mock('@/services/combat/player-spell-cast', () => ({
  askPlayerForSpellCast: (...args: any[]) => askPlayerForSpellCast(...args),
}));
vi.mock('@/services/session-state-service', () => ({
  SessionStateService: {
    appendRollEvent: (...args: any[]) => appendRollEvent(...args),
  },
}));

const { resolveDeclaredCombatActions } = await import('../combat-resolution-step');

const APPRENTICE_ID = '1bc3932f-da2d-4525-84e5-77a31a4b3bef';
const SERVER_ID = '5d1e0a44-1111-4222-8333-444444444444';
const APPRENTICE = { id: APPRENTICE_ID, name: 'The Apprentice', participantType: 'player' };
const SERVER = { id: SERVER_ID, name: 'Mechanical Server', participantType: 'monster' };
const { setSessionShowTargetNumbers } =
  await import('@/services/combat/session-target-numbers-store');

const resolvedMessage = async (resolvedPlayerCheck?: object): Promise<string> => {
  await resolveDeclaredCombatActions({
    encounterId: 'enc-157',
    sessionId: 'session-157',
    combatActions: [
      {
        actor_id: APPRENTICE_ID,
        action_type: 'attack',
        target_ids: [SERVER_ID],
        weapon_id: 'longsword',
        spell_id: null,
        slot_level: 0,
        movement_feet: 0,
      },
    ],
    declarationText: 'I swing at the mechanical server.',
    aiContext: {},
    conversationHistory: [],
    participants: [APPRENTICE, SERVER],
    playerInputOrigin: 'action_bar',
    ...(resolvedPlayerCheck ? { resolvedPlayerCheck: resolvedPlayerCheck as never } : {}),
  });
  return chatWithDM.mock.calls[0]![0].message as string;
};

describe('resolution narration target numbers (#157)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatWithDM.mockResolvedValue({ text: 'The blade lands.', narrationSegments: [] });
    repairRefusedCombatAction.mockResolvedValue(null);
    executeAuthoritativeCombatIntent.mockResolvedValue({
      currentParticipant: { id: SERVER_ID, name: 'Mechanical Server' },
    });
    askPlayerForAttackDie.mockResolvedValue({ d20: 15, autoRolled: false });
    executeStructuredCombatActionWithBoundary.mockResolvedValue({
      outcomes: [],
      result: {
        hit: true,
        d20: 15,
        attackBonus: 7,
        totalAttackRoll: 22,
        targetAC: 15,
        actorName: 'The Apprentice',
        targetName: 'Mechanical Server',
        weaponResolution: { resolved: 'Longsword' },
        finalDamage: 9,
        damageType: 'slashing',
      },
      boundary: null,
    });
  });
  afterEach(() => setSessionShowTargetNumbers('session-157', true));

  it('sends the AC with the setting on', async () => {
    const message = await resolvedMessage();
    expect(message).toContain('= 22 vs AC 15');
    expect(message).toContain('"targetAC":15');
  });

  it('sends no AC with the setting off', async () => {
    setSessionShowTargetNumbers('session-157', false);
    const message = await resolvedMessage();
    expect(message).toContain('= 22 against Mechanical Server');
    expect(message).not.toMatch(/vs AC|targetAC/);
  });

  // The strings below are what main sends: the server words them, the client passes them on.
  it.each([
    [
      'check',
      'Hide: 16 (nat 14+2) vs passive Perception 13 — success, Rook is hidden',
      'Rook Hide: Hide: 16 (nat 14+2) vs passive Perception 13 — success, Rook is hidden. Restate the engine numbers exactly; never contradict the outcome.',
    ],
    [
      'parley',
      'Persuasion: 15 (nat 14+1) vs DC 13 — success',
      'Rook Persuasion check 15 against DC 13: success. Restate the engine line; never invent a surrender or a recruitment.',
    ],
  ])('sends the %s fact as main does with the setting on', async (_kind, engineLine, dmFact) => {
    const message = await resolvedMessage({ actorId: APPRENTICE_ID, engineLine, dmFact });
    expect(JSON.parse(message).authoritativeCheckResult).toEqual({ engineLine, fact: dmFact });
  });
});
