/**
 * Whether a spell can be cast in a fight, and what a player reads when it cannot (#2271). The engine
 * and every screen that shows a spell read this one answer.
 */
import {
  PLAYER_COMBAT_DAMAGE_SPELLS,
  PLAYER_COMBAT_HEALING_SPELLS,
  PLAYER_COMBAT_SELF_SPELLS,
} from './player-combat-spells';
import { slugForLookup } from './slug-for-lookup';
import { canonicalSpellId } from './spell-aliases';

/**
 * Spells the combat engine resolves without dealing damage of their own (#754): they spend a
 * slot, claim their action (Hex's is a bonus action), and open a lasting effect on one target.
 * Kept separate from the damage list so the damaging combat surface stays explicit.
 */
export const PLAYER_COMBAT_CURSE_SPELL_IDS = ['hex'] as const;

/**
 * Spells the combat engine resolves as a pure benefit on chosen creatures (#902): they spend
 * a slot, claim their action, and open a lasting effect on their targets — Bless's +1d4 is
 * applied by the roll paths for as long as the caster's concentration holds. Kept separate
 * from the damage list for the same reason as the curse list.
 */
export const PLAYER_COMBAT_BUFF_SPELL_IDS = ['bless'] as const;

/**
 * Utility spells the combat engine can cast without an attack, save, or damage (#715), on a named
 * character. Kept as an explicit list, like the curse and buff lists, so Haste and Fly stay refused
 * until the engine can record what they actually do.
 */
export const PLAYER_COMBAT_UTILITY_SPELL_IDS = ['mage-armor'] as const;

const FIGHT_SPELL_IDS = new Set<string>([
  ...[
    ...PLAYER_COMBAT_DAMAGE_SPELLS,
    ...PLAYER_COMBAT_HEALING_SPELLS,
    ...PLAYER_COMBAT_SELF_SPELLS,
  ].map((spell) => spell.id),
  ...PLAYER_COMBAT_CURSE_SPELL_IDS,
  ...PLAYER_COMBAT_BUFF_SPELL_IDS,
  ...PLAYER_COMBAT_UTILITY_SPELL_IDS,
]);

/** A spell that takes minutes or hours is never for a fight, with or without a rule. */
export const isTooLongForAFight = (castingTime: string): boolean => !/action/i.test(castingTime);

/**
 * One sentence for a spell that the engine refuses in a fight. Null for a spell that it casts. An
 * older hero can have a spell by its name, so the id is read as a name too.
 */
export function fightNote(spell: { id: string; castingTime?: string | null }): string | null {
  if (FIGHT_SPELL_IDS.has(canonicalSpellId(slugForLookup(spell.id)))) return null;
  return spell.castingTime && isTooLongForAFight(spell.castingTime)
    ? `It takes ${spell.castingTime} to cast, too long for a fight.`
    : 'You cannot cast it in a fight yet.';
}
