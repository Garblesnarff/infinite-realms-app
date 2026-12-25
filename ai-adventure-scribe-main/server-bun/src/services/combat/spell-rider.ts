/**
 * What an attack spell does beside its damage (#2271, 2014 SRD 5.1). Which spell has which rider
 * stands in the spell data. Each one uses a store that the fight already has.
 */
import { eq } from 'drizzle-orm';

import { markNextAttack } from './next-attack-store.js';
import { combatParticipants } from '../../../../db/schema/index';
import { CombatHPService } from '../combat-hp-service.js';

import type { Spell } from '../../data/spellData.js';
import type { AttackResult } from '../../types/combat.js';

/** Run the rider of a spell that landed. Returns the sentence for the player and the DM, or null. */
export async function applySpellRider(input: {
  spell: Spell;
  result: AttackResult & { hexDamage?: number };
  encounterId: string;
  casterId: string;
  casterName: string;
  targetId: string;
  targetName: string;
  userId: string;
}): Promise<string | null> {
  const { spell, result, encounterId, casterId, casterName, targetId, targetName } = input;
  const landed = spell.saveAbility ? result.saved === false : result.hit;
  if (!spell.rider || !landed) return null;
  if (spell.rider === 'drain-half') {
    const drained = Math.floor((result.finalDamage - (result.hexDamage ?? 0)) / 2);
    if (drained <= 0) return null;
    const { healingApplied } = await CombatHPService.healDamage(
      casterId,
      encounterId,
      drained,
      spell.name,
      input.userId,
    );
    return healingApplied > 0
      ? `${casterName} regains ${healingApplied} hit point${healingApplied === 1 ? '' : 's'}.`
      : null;
  }
  if (result.targetIsDead || result.targetIsConscious === false) return null;
  switch (spell.rider) {
    case 'next-attack-against-advantage':
      await markNextAttack({
        encounterId,
        side: 'against',
        participantId: targetId,
        spellName: spell.name,
        untilTurnOf: casterId,
      });
      return `The next attack against ${targetName} has advantage.`;
    case 'next-attack-by-disadvantage':
      await markNextAttack({
        encounterId,
        side: 'by',
        participantId: targetId,
        spellName: spell.name,
        untilTurnOf: targetId,
      });
      return `${targetName} has disadvantage on its next attack.`;
    case 'no-reactions': {
      // The start of the creature's own turn gives the reaction back (`resetTurnResources`).
      const { db } = await import('../../../../db/client');
      await db
        .update(combatParticipants)
        .set({ reactionUsed: true, updatedAt: new Date() })
        .where(eq(combatParticipants.id, targetId));
      return `${targetName} cannot take reactions until its next turn starts.`;
    }
  }
}
