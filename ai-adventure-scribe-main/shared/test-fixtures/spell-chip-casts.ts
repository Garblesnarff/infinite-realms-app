/**
 * #1227: the exact bodies the ActionBar sends when a save, auto-hit or area spell chip is
 * pressed. The chip commits to the engine with its slot and target instead of sending its
 * label to the DM. The client test asserts the hook sends exactly these; the server test posts
 * them through the real routes and checks the named slot is spent.
 */

/** Magic Missile at 1st level on the chip's target: the intent route commit (no player die). */
export const magicMissileChipIntent = (actorId: string, targetId: string) => ({
  type: 'spell' as const,
  actorId,
  targetIds: [targetId],
  spellId: 'magic-missile',
  spellName: 'Magic Missile',
  slotLevel: 1,
});

/**
 * Burning Hands upcast with a 2nd-level slot, aimed at the chip's target cell: the area route
 * body `executeAoECombatAction` posts (phase 'propose'; the route resolves a Self-range player
 * cast at once).
 */
export const burningHandsChipAoECast = (
  actorId: string,
  aim: { x: number; y: number },
  /** #2261: the Metamagic option armed for this cast. */
  metamagic?: string,
) => ({
  phase: 'propose' as const,
  actorId,
  spellId: 'burning-hands',
  origin: aim,
  direction: null,
  slotLevel: 2,
  ...(metamagic ? { metamagic } : {}),
  actionOrigin: 'action_bar' as const,
});

/**
 * #2271: a burst at a distance, aimed at the square of the chip's target. The bar posts it with
 * `propose`, shows who stands in the area, and posts the same body with `resolve` after a yes or with
 * `cancel` after a no.
 */
export const fireballChipAoECast = (
  actorId: string,
  aim: { x: number; y: number },
  phase: 'propose' | 'resolve' | 'cancel',
) => ({
  phase,
  actorId,
  spellId: 'fireball',
  origin: aim,
  direction: null,
  slotLevel: 3,
  actionOrigin: 'action_bar' as const,
});

/** #2271: the chip of a self spell. The hero is the target, and no die or card is asked for. */
export const selfSpellChipIntent = (
  actorId: string,
  spell: { id: string; name: string },
  /** 0 for a cantrip, which sends no slot. */
  slotLevel: number,
) => ({
  type: 'spell' as const,
  actorId,
  targetIds: [actorId],
  spellId: spell.id,
  spellName: spell.name,
  ...(slotLevel ? { slotLevel } : {}),
});

/**
 * #2271: a healing chip on one party member, or on the group of a Mass Healing Word: the intent
 * route commit. No player die, and the chip's slot.
 */
export const healingChipIntent = (
  actorId: string,
  targetIds: string[],
  spell: { id: string; name: string } = { id: 'cure-wounds', name: 'Cure Wounds' },
  slotLevel = 1,
) => ({
  type: 'spell' as const,
  actorId,
  targetIds,
  spellId: spell.id,
  spellName: spell.name,
  slotLevel,
});
