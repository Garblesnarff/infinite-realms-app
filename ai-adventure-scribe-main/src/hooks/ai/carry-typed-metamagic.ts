import { typedMetamagic } from './typed-metamagic';
import { isEngineMetamagic } from '../../../shared/metamagic-options';

import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { playerCombatSpellLabel } from '@/services/combat/player-combat-spell';

/**
 * #2261: the Metamagic option that the player typed goes on the first cast of that spell in the
 * batch, when the hero knows it. A hero who does not know it casts the plain spell. The server
 * checks the option, the spell and the points again.
 */
export function carryTypedMetamagic<T extends StructuredCombatAction>(
  actions: T[],
  typed: {
    message: string | undefined;
    /** The options on the loaded sheet. */
    known: unknown;
    isPlayer: (actorId: string) => boolean;
  },
): T[] {
  const known = Array.isArray(typed.known) ? typed.known.filter(isEngineMetamagic) : [];
  if (known.length === 0) return actions;
  const carried = new Set<string>();
  return actions.map((action) => {
    if (action?.action_type !== 'cast_spell' || !action.spell_id || action.metamagic) return action;
    if (!typed.isPlayer(action.actor_id)) return action;
    const spell = playerCombatSpellLabel(action.spell_id, action.spell_id);
    const option = typedMetamagic(typed.message, spell);
    if (!option || !known.includes(option) || carried.has(spell)) return action;
    carried.add(spell);
    return { ...action, metamagic: option };
  });
}
