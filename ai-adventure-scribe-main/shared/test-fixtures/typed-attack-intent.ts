/**
 * The bodies the client posts to `POST /v1/combat/:encounterId/intent` for the player's own typed
 * attack and typed spell (#2160), shared by the client test that asserts the client sends exactly
 * them and the server tests that post them through the real route schema and the real engine.
 *
 * `actionId` keys the action's saved row: the server saves the engine's line with the result, and
 * a repeat post returns the stored result. `dmStartedAt` is a clock reading, so the fixture leaves
 * it out and the tests compare everything else.
 *
 * Built from the real producer's arguments: `executeStructuredCombatActionWithBoundary` with the
 * declared action, the die from the roll prompt, and origin `typed`.
 */
export function typedAttackIntentWire(params: {
  actorId: string;
  targetId: string;
  weaponId: string;
  d20: number;
  actionId: string;
}) {
  return { intent: { type: 'attack' as const, ...params }, source: 'dm', origin: 'typed' };
}

export function typedSpellIntentWire(params: {
  actorId: string;
  targetIds: string[];
  spellId: string;
  spellName: string;
  slotLevel?: number;
  d20?: number;
  actionId: string;
}) {
  return { intent: { type: 'spell' as const, ...params }, source: 'dm', origin: 'typed' };
}
