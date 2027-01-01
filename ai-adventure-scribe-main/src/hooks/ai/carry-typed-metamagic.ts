import { typedMetamagic } from './typed-metamagic';
import { isEngineMetamagic } from '../../../shared/metamagic-options';

import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { playerCombatSpellLabel } from '@/services/combat/player-combat-spell';
import { readTypedAttackRider } from '@/services/combat/typed-attack-rider';
import { slugify } from '@/utils/slug';

interface SeatedCreature {
  id: string;
  name?: string;
  characterId?: string | null;
}

/**
 * #2261: the Metamagic option that the player typed goes on the hero's first cast of that spell, when
 * the hero knows the option. A companion is the player's too, so the hero is found by character id.
 * A hero who does not know it casts the plain spell. The server checks everything again.
 */
export function carryTypedMetamagic(
  actions: StructuredCombatAction[],
  typed: {
    message: string | undefined;
    /** The options on the loaded sheet. */
    known: unknown;
    heroCharacterId: unknown;
    participants: readonly SeatedCreature[] | undefined;
  },
): StructuredCombatAction[] {
  const { message, known, heroCharacterId, participants = [] } = typed;
  const hero = participants.find(
    (participant) => heroCharacterId && participant.characterId === heroCharacterId,
  );
  if (!hero) return actions;
  const isHero = (actorId: string): boolean =>
    actorId === hero.id || actorId === slugify(hero.name ?? '');
  // #2261: "I recklessly attack", "I smite it": the hero's first attack carries the words.
  const rider = readTypedAttackRider(message);
  const attackAt = rider
    ? actions.findIndex((each) => each?.action_type === 'attack' && isHero(each.actor_id))
    : -1;
  if (rider && attackAt >= 0) {
    return actions.map((each, at) => (at === attackAt ? { ...each, typed_rider: rider } : each));
  }
  if (!Array.isArray(known)) return actions;
  const creatures = participants.map((participant) => participant.name ?? '');
  for (const [index, action] of actions.entries()) {
    if (action?.action_type !== 'cast_spell' || !action.spell_id || !isHero(action.actor_id)) {
      continue;
    }
    if (action.metamagic) return actions;
    const spell = playerCombatSpellLabel(action.spell_id, action.spell_id);
    const option = typedMetamagic(message, spell, creatures);
    if (!option) continue;
    if (!known.filter(isEngineMetamagic).includes(option)) return actions;
    return actions.map((each, at) => (at === index ? { ...each, metamagic: option } : each));
  }
  return actions;
}
