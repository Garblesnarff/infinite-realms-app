/**
 * The bonus-action spell rule (2014 SRD 5.1, "Casting Time"): a turn with a spell cast as a bonus
 * action has no other spell, except a cantrip with a casting time of 1 action (#2271).
 */
import type { Spell } from '../../data/spellData.js';

export interface SpellsThisTurn {
  /** A spell of any level was cast as a bonus action. */
  bonusAction: boolean;
  /** A spell that is not a one-action cantrip was cast with the action. */
  action: boolean;
}

const isOneActionCantrip = (spell: Spell): boolean =>
  spell.level === 0 && /^1 action\b/i.test(spell.castingTime.trim());

/** What this cast is for the rule, or null when it never stops another spell. */
export const spellTurnMark = (spell: Spell, asBonusAction: boolean): keyof SpellsThisTurn | null =>
  asBonusAction ? 'bonusAction' : isOneActionCantrip(spell) ? null : 'action';

/** Why the rule stops this spell now, or null. */
export function spellTurnRefusal(
  spell: Spell,
  asBonusAction: boolean,
  cast: SpellsThisTurn,
): string | null {
  if (asBonusAction && cast.action) {
    return 'you cast a spell with your action this turn, so a bonus-action spell must wait for your next turn';
  }
  if (!asBonusAction && cast.bonusAction && !isOneActionCantrip(spell)) {
    return 'you cast a bonus-action spell this turn, so your action can cast only a cantrip';
  }
  return null;
}
