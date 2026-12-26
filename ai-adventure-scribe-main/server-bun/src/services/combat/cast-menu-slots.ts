/**
 * What the Cast menu says about spell slots (#2373): how many are left for a spell that can be cast,
 * and why a spell without a slot cannot. The offer itself is `getLegalCombatActions`; it leaves a
 * spell without a slot out.
 *
 * @module server/services/combat/cast-menu-slots
 */
import { slotOrdinal } from '../../../../shared/slot-ordinal';
import { chooseSpellSlotLevel } from '../../../../shared/spell-slot-choice';
import {
  isPlayerCombatHealingSpell,
  isPlayerCombatSpell,
  isSelfCastSpell,
  resolveCatalogSpell,
} from '../../data/spellData.js';
import { logger } from '../../lib/logger.js';

type CastRow = { type: string } & Record<string, unknown>;

/** Greyed rows, as for a spell that is not prepared: the reason shows, and a click does nothing. */
export function noSlotRows(
  spellIds: readonly string[],
  remaining: ReadonlyMap<number, number>,
): CastRow[] {
  const seen = new Set<string>();
  return spellIds.flatMap((id) => {
    const spell = resolveCatalogSpell(id);
    if (!spell || spell.level < 1 || seen.has(spell.id)) return [];
    seen.add(spell.id);
    if (
      !isPlayerCombatSpell(spell) &&
      !isPlayerCombatHealingSpell(spell) &&
      !isSelfCastSpell(spell)
    )
      return [];
    if (chooseSpellSlotLevel(spell.level, { remaining }) !== null) return [];
    const lowerLeft = [...remaining.values()].some((left) => left > 0);
    return [
      {
        type: 'spell',
        label: spell.name,
        spellId: spell.id,
        narrated: true,
        refusal: lowerLeft
          ? `It needs a slot of ${slotOrdinal(spell.level)} level or higher, and you have none left.`
          : 'You have no spell slot left.',
      },
    ];
  });
}

/**
 * Writes the slots that are left on each spell that names its slot, and returns the greyed rows.
 * These are only words beside the engine's answer: a failed read must not take the answer away.
 */
export async function castMenuSlots(actorId: string, actions: CastRow[]): Promise<CastRow[]> {
  try {
    // Database imports stay inside: route tests load this module without an application database.
    const { eq } = await import('drizzle-orm');
    const { db } = await import('../../../../db/client');
    const { combatParticipants } = await import('../../../../db/schema/index');
    const { getParticipantAbilityProfile, remainingSpellSlots } = await import('./data-access.js');
    const [actor] = await db
      .select({ characterId: combatParticipants.characterId })
      .from(combatParticipants)
      .where(eq(combatParticipants.id, actorId));
    const remaining = actor?.characterId ? await remainingSpellSlots(actor.characterId) : null;
    if (!remaining) return [];
    for (const action of actions) {
      if (action.type === 'spell' && typeof action.slotLevel === 'number') {
        action.slotsLeft = remaining.get(action.slotLevel) ?? 0;
      }
    }
    return noSlotRows((await getParticipantAbilityProfile(actor)).spellIds, remaining);
  } catch (error) {
    logger.warn({ msg: 'CAST_MENU_SLOTS_READ_FAILED', actorId, error });
    return [];
  }
}
