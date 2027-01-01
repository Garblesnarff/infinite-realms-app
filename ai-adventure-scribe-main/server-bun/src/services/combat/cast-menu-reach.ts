/**
 * What the Cast menu says about reach (#2396). `getLegalCombatActions` offers a spell for every living
 * foe, so Burning Hands was offered for a foe 30 feet away, and the engine refused the press.
 * A foe that the spell does not reach from here leaves the choice; a spell that reaches no foe stays
 * in the menu, greyed, with the reason, like a spell without a slot.
 *
 * @module server/services/combat/cast-menu-reach
 */
import { distantReachFeet } from './metamagic-cast.js';
import {
  isPlayerCombatHealingSpell,
  resolveCatalogSpell,
  type Spell,
} from '../../data/spellData.js';
import { logger } from '../../lib/logger.js';
import { checkLineOfSight, getCover, getDistance } from '../../tactical/engine.js';

import type { areaCatches } from './aoe-cast-service.js';
import type { MapEntity, TacticalMap } from '../../tactical/types.js';

type CastRow = { type: string } & Record<string, unknown>;

/**
 * How far a spell at one target reaches. The same rule as `spellReachFeet` in
 * combat-attack-service.ts, which is not exported; the real-DB test holds the two together.
 */
function reachFeet(spell: Spell, metamagic: string | undefined): number {
  const stated =
    spell.attackRangeFeet ??
    Number(
      /\d+/.exec(spell.range)?.[0] ??
        (/^touch\b/i.test(spell.range.trim()) || spell.attackType === 'melee' ? 5 : 0),
    );
  return metamagic === 'distant' ? distantReachFeet(spell.range, stated) : stated;
}

/** The distance a foe must be within, as the grey row names it. */
function namedReachFeet(spell: Spell, metamagic: string | undefined): number {
  return spell.areaOfEffect && /^self\b/i.test(spell.range.trim())
    ? spell.areaOfEffect.sizeFeet
    : reachFeet(spell, metamagic);
}

/** Greys, in place, each offered spell that reaches no foe from where the hero stands. */
export function greySpellsOutOfReach(
  actions: CastRow[],
  map: TacticalMap,
  actorId: string,
  catches: typeof areaCatches,
): void {
  const actor = map.entities.find((entity) => entity.id === actorId);
  if (!actor) return;
  // Distant Spell doubles a range, and the hero arms it after this list is read.
  const metamagic = actions.some(({ type, option }) => type === 'metamagic' && option === 'distant')
    ? 'distant'
    : undefined;
  const isReached = (spell: Spell, target: MapEntity): boolean =>
    spell.areaOfEffect
      ? catches(map, spell, actor, target, metamagic)
      : getDistance(actor, target) <= reachFeet(spell, metamagic) &&
        checkLineOfSight(map, actor.id, target.id) &&
        getCover(map, actor.id, target.id) !== 3;

  actions.forEach((action, index) => {
    const spell = resolveCatalogSpell(action.spellId as string | undefined);
    const { targetIds } = action as { targetIds?: string[] };
    if (action.type !== 'spell' || !spell || !targetIds || isPlayerCombatHealingSpell(spell))
      return;
    const foes = targetIds.map((id) => map.entities.find((entity) => entity.id === id));
    // A foe that is not on the board has no distance, so the engine does not refuse it for one.
    const reached = targetIds.filter((_, i) => !foes[i] || isReached(spell, foes[i]));
    if (reached.length) {
      action.targetIds = reached;
      return;
    }
    const feet = namedReachFeet(spell, metamagic);
    const isTooFar = foes.every((foe) => getDistance(actor, foe!) > feet);
    actions[index] = {
      type: 'spell',
      label: spell.name,
      spellId: spell.id,
      narrated: true,
      refusal: isTooFar
        ? `No foe is within ${feet} feet. Move closer first.`
        : 'You have no clear line to a foe from here. Move first.',
    };
  });
}

/** These are only words beside the engine's answer: a failed read must not take the answer away. */
export async function greyOutOfReach(
  sessionId: string | undefined,
  actorId: string,
  actions: CastRow[],
): Promise<void> {
  if (!sessionId || !actions.some(({ type, targetIds }) => type === 'spell' && targetIds)) return;
  try {
    // Imported here: route tests load this module without an application database.
    const [{ loadActiveTacticalMap }, aoe] = await Promise.all([
      import('./tactical-map-store.js'),
      import('./aoe-cast-service.js'),
    ]);
    const map = await loadActiveTacticalMap(sessionId);
    if (map) greySpellsOutOfReach(actions, map, actorId, aoe.areaCatches);
  } catch (error) {
    logger.warn({ msg: 'CAST_MENU_REACH_READ_FAILED', actorId, error });
  }
}
