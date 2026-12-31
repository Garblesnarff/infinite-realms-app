import { beforeEach, describe, expect, it, vi } from 'vitest';

import { askPlayerForSpellCast } from '../player-spell-cast';

import { SessionExpiredError } from '@/infrastructure/api/rest-client';
import { proposeAuthoritativeSpell } from '@/services/combat/combat-attack-proposal';
import { requestPlayerAttackRoll } from '@/services/combat/player-roll-bridge';
import { requestSpellTargetSave } from '@/services/combat/spell-target-save-bridge';

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/services/combat/player-roll-bridge', () => ({
  requestPlayerAttackRoll: vi.fn(),
}));
vi.mock('@/services/combat/combat-attack-proposal', () => ({
  proposeAuthoritativeSpell: vi.fn(),
}));
vi.mock('@/services/combat/spell-target-save-bridge', () => ({
  requestSpellTargetSave: vi.fn(),
}));

const action = (spellId: string) => ({
  actor_id: 'rook-id',
  action_type: 'cast_spell' as const,
  target_ids: ['professor-id'],
  weapon_id: null,
  spell_id: spellId,
  slot_level: null,
  movement_feet: 0,
});

const PARTICIPANTS = [
  { id: 'rook-id', name: 'Rook' },
  { id: 'professor-id', name: 'Professor Umeboshi' },
];

const ask = (spellId: string) =>
  askPlayerForSpellCast({
    action: action(spellId),
    actorLabel: 'Rook',
    participants: PARTICIPANTS,
  });

describe('askPlayerForSpellCast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requestPlayerAttackRoll).mockResolvedValue({ d20: 17 });
    vi.mocked(requestSpellTargetSave).mockResolvedValue('continue');
  });

  it('opens a spell-attack roll popup for Fire Bolt', async () => {
    await expect(ask('fire-bolt')).resolves.toEqual({
      d20: 17,
      autoRolled: false,
      movementOnly: false,
    });
    expect(requestPlayerAttackRoll).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'spell-attack',
        weaponName: 'Fire Bolt',
        targetLabel: 'Professor Umeboshi',
      }),
    );
    expect(requestSpellTargetSave).not.toHaveBeenCalled();
  });

  it('surfaces an expired session instead of hiding it behind an engine roll', async () => {
    vi.mocked(requestPlayerAttackRoll).mockRejectedValue(new SessionExpiredError());

    await expect(ask('fire-bolt')).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('an armed Inspiration names itself in the sources but does not change the proposal advantage (round 2, B1)', async () => {
    vi.mocked(proposeAuthoritativeSpell).mockResolvedValue({
      movementOnly: false,
      spellId: 'fire-bolt',
      spellName: 'Fire Bolt',
      kind: 'attack',
      attackBonus: 5,
      saveDC: 13,
      targetAc: 11,
      advantage: false,
      disadvantage: false,
      targetLabel: 'Professor Umeboshi',
    } as any);

    await expect(
      askPlayerForSpellCast({
        encounterId: 'enc-1',
        action: action('fire-bolt'),
        actorLabel: 'Rook',
        participants: PARTICIPANTS,
        inspirationArmed: true,
      }),
    ).resolves.toEqual({ d20: 17, autoRolled: false, movementOnly: false });
    // Same as the weapon dialog: the proposal stays the rules' own, only the sources
    // name Inspiration — the popup adds the armed advantage from its own context.
    expect(requestPlayerAttackRoll).toHaveBeenCalledWith(
      expect.objectContaining({
        advantage: false,
        disadvantage: false,
        advantageSources: ['Inspiration'],
      }),
    );
  });

  it('opens a spell-attack roll popup for Acid Arrow (#1185)', async () => {
    await expect(ask('acid-arrow')).resolves.toEqual({
      d20: 17,
      autoRolled: false,
      movementOnly: false,
    });
    expect(requestPlayerAttackRoll).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'spell-attack',
        weaponName: 'Acid Arrow',
        targetLabel: 'Professor Umeboshi',
      }),
    );
    expect(requestSpellTargetSave).not.toHaveBeenCalled();
  });

  it('carries the spell popup’s dropped die with the kept one (#263 CB-028)', async () => {
    vi.mocked(requestPlayerAttackRoll).mockResolvedValue({ d20: 8, d20Rolls: [8, 14] });

    await expect(ask('fire-bolt')).resolves.toEqual({
      d20: 8,
      d20Rolls: [8, 14],
      autoRolled: false,
      movementOnly: false,
    });
  });

  it('opens a target-saves card for Acid Splash and does not ask for a player die', async () => {
    await expect(ask('acid-splash')).resolves.toEqual({ autoRolled: true, movementOnly: false });
    expect(requestSpellTargetSave).toHaveBeenCalledWith({
      actorLabel: 'Rook',
      targetLabel: 'Professor Umeboshi',
      spellName: 'Acid Splash',
      saveAbility: 'DEX',
    });
    expect(requestPlayerAttackRoll).not.toHaveBeenCalled();
  });

  it('withdraws the cast when the player cancels on the card: no engine call may follow (#2418)', async () => {
    vi.mocked(requestSpellTargetSave).mockResolvedValue('cancel');

    await expect(ask('acid-splash')).resolves.toEqual({
      autoRolled: false,
      movementOnly: false,
      cancelled: true,
    });
    expect(requestPlayerAttackRoll).not.toHaveBeenCalled();
  });

  it('marks the bridge timer so the action bar lets the engine roll (#566)', async () => {
    // The bridge's 45 s timer settles exactly this shape:
    // settlePendingPlayerRoll({ d20: null, timedOut: true }).
    vi.mocked(requestPlayerAttackRoll).mockResolvedValue({ d20: null, timedOut: true });

    await expect(ask('fire-bolt')).resolves.toEqual({
      autoRolled: true,
      movementOnly: false,
      timedOut: true,
    });
  });

  it('opens no popup for Magic Missile', async () => {
    await expect(ask('magic-missile')).resolves.toEqual({ autoRolled: true, movementOnly: false });
    expect(requestPlayerAttackRoll).not.toHaveBeenCalled();
    expect(requestSpellTargetSave).not.toHaveBeenCalled();
  });

  it.each(['fireball', 'burning-hands'])(
    'opens no card for one target when the spell is an area: %s (#2271)',
    async (spellId) => {
      await expect(ask(spellId)).resolves.toEqual({ autoRolled: true, movementOnly: false });
      expect(requestSpellTargetSave).not.toHaveBeenCalled();
    },
  );

  it('opens no popup for an unknown spell', async () => {
    await expect(ask('meteor-swarm')).resolves.toEqual({ autoRolled: true, movementOnly: false });
    expect(requestPlayerAttackRoll).not.toHaveBeenCalled();
    expect(requestSpellTargetSave).not.toHaveBeenCalled();
  });
});
