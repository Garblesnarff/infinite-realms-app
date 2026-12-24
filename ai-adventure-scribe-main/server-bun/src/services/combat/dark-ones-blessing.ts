/**
 * Dark One's Blessing (#2261, 2014 SRD 5.1): a Fiend warlock who brings a hostile creature to
 * 0 hit points gains temporary hit points. `CombatHPService.applyDamage` calls this after the fall
 * is written, so weapons, spells and off-hand attacks all count.
 */
import { eq } from 'drizzle-orm';

import { isProvoked, nonHostileDisposition } from './npc-turn-runner.js';
import { db } from '../../../../db/client';
import { characterStats, combatParticipants, npcs } from '../../../../db/schema/index';
import { abilityModifier } from '../../../../shared/ability-modifier';
import {
  DARK_ONES_BLESSING,
  darkOnesBlessingHitPoints,
} from '../../../../shared/class-damage-features';
import { subclassLevelOf } from '../character/subclass-level.js';

/** The warlock who earned it and the temporary hit points, or null. */
export async function darkOnesBlessingFor(
  sourceParticipantId: string,
  targetParticipantId: string,
): Promise<{ characterId: string; name: string; hitPoints: number } | null> {
  const [source] = await db
    .select({
      name: combatParticipants.name,
      characterId: combatParticipants.characterId,
      charisma: characterStats.charisma,
    })
    .from(combatParticipants)
    .leftJoin(characterStats, eq(characterStats.characterId, combatParticipants.characterId))
    .where(eq(combatParticipants.id, sourceParticipantId))
    .limit(1);
  if (!source?.characterId) return null;
  const hitPoints = darkOnesBlessingHitPoints(
    await subclassLevelOf(source.characterId, 'Warlock', 'The Fiend'),
    abilityModifier(source.charisma ?? 10),
  );
  if (hitPoints === 0) return null;

  const [target] = await db
    .select({
      characterId: combatParticipants.characterId,
      provoked: combatParticipants.provoked,
      stats: npcs.stats,
    })
    .from(combatParticipants)
    .leftJoin(npcs, eq(npcs.id, combatParticipants.npcId))
    .where(eq(combatParticipants.id, targetParticipantId))
    .limit(1);
  if (!target || target.characterId) return null;
  if (nonHostileDisposition(target) && !isProvoked(target)) return null;
  return { characterId: source.characterId, name: source.name, hitPoints };
}

/** Temporary hit points do not add up: the line says when the hero keeps the higher number. */
export function darkOnesBlessingLine(name: string, hitPoints: number, held: number): string {
  return held >= hitPoints
    ? `${name} keeps ${held} temporary hit points (${DARK_ONES_BLESSING} gives ${hitPoints}).`
    : `${name} gains ${hitPoints} temporary hit points (${DARK_ONES_BLESSING}).`;
}
