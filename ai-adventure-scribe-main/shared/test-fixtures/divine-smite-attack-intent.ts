/**
 * The attack intent the combat action bar sends when a Paladin chooses Divine Smite for a
 * melee attack (#1362). Shared so the client test asserts it sends exactly this, and the server
 * test posts exactly this body through the real intent route.
 *
 * The player selects a server-provided Divine Smite option in CombatActionBar.
 * useCombatLegalActions commits the attack with the selected slot level and the
 * encounter version via the authoritative combat intent endpoint.
 */
export const DIVINE_SMITE_ACTOR_ID = 'paladin-1';
export const DIVINE_SMITE_TARGET_ID = 'orc-1';

export const DIVINE_SMITE_ATTACK_INTENT = {
  type: 'attack' as const,
  actorId: DIVINE_SMITE_ACTOR_ID,
  targetId: DIVINE_SMITE_TARGET_ID,
  advantage: false,
  disadvantage: false,
  divineSmiteSlotLevel: 1,
};

/**
 * The wire body the executor posts for the Smite attack, given the encounter version it read and
 * the slot level the player picked (1st by default; the picker offers each level with a slot left).
 */
export function divineSmiteAttackBody(expectedVersion: number, divineSmiteSlotLevel = 1) {
  return {
    intent: { ...DIVINE_SMITE_ATTACK_INTENT, divineSmiteSlotLevel, expectedVersion },
    source: 'player' as const,
  };
}
