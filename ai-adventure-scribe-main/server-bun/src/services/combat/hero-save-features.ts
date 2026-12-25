/**
 * The class features that change a hero's saving throw in a fight (#2261, 2014 SRD 5.1):
 * Aura of Protection (Paladin 6) and Danger Sense (Barbarian 2). Creatures never get them.
 */
import { and, desc, eq } from 'drizzle-orm';

import { getActiveConditionNames } from './data-access.js';
import { loadActiveTacticalMap } from './tactical-map-store.js';
import { db } from '../../../../db/client';
import {
  characterStats,
  characters,
  combatEncounters,
  combatParticipants,
  combatParticipantStatus,
} from '../../../../db/schema/index';
import { abilityModifier } from '../../../../shared/ability-modifier';
import { classLevelOf } from '../../../../shared/class-level';
import {
  DANGER_SENSE,
  auraOfProtectionBonus,
  auraOfProtectionFeet,
  auraOfProtectionWords,
  dangerSenseApplies,
} from '../../../../shared/class-roll-features';
import { getDistance } from '../../tactical/engine.js';

/** Danger Sense: advantage on this participant's Dexterity save. False for a creature. */
async function hasDangerSense(participantId: string): Promise<boolean> {
  const [hero] = await db
    .select({
      class: characters.class,
      level: characters.level,
      classLevels: characters.classLevels,
    })
    .from(combatParticipants)
    .innerJoin(characters, eq(combatParticipants.characterId, characters.id))
    .where(eq(combatParticipants.id, participantId))
    .limit(1);
  const barbarianLevel = hero ? classLevelOf(hero, 'Barbarian') : 0;
  return (
    dangerSenseApplies(barbarianLevel) &&
    dangerSenseApplies(barbarianLevel, await getActiveConditionNames(participantId))
  );
}

/**
 * The best Aura of Protection that covers this hero: his own, or that of a conscious Paladin of the
 * party in reach. Auras do not add up. With no board there is no distance, so only his own counts.
 */
export async function auraOfProtectionFor(
  encounterId: string,
  participantId: string,
): Promise<number> {
  const heroes = await db
    .select({
      id: combatParticipants.id,
      sessionId: combatEncounters.sessionId,
      class: characters.class,
      level: characters.level,
      classLevels: characters.classLevels,
      charisma: characterStats.charisma,
      currentHp: combatParticipantStatus.currentHp,
    })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .innerJoin(characters, eq(combatParticipants.characterId, characters.id))
    .leftJoin(characterStats, eq(characterStats.characterId, characters.id))
    .leftJoin(
      combatParticipantStatus,
      eq(combatParticipantStatus.participantId, combatParticipants.id),
    )
    .where(
      and(eq(combatParticipants.encounterId, encounterId), eq(combatParticipants.isActive, true)),
    );
  if (!heroes.some((hero) => hero.id === participantId)) return 0;

  let best = 0;
  for (const paladin of heroes) {
    const level = classLevelOf(paladin, 'Paladin');
    const bonus = auraOfProtectionBonus(level, abilityModifier(paladin.charisma ?? 10));
    if (bonus <= best || (paladin.currentHp ?? 1) <= 0) continue;
    if (paladin.id !== participantId) {
      const map = await loadActiveTacticalMap(paladin.sessionId);
      const from = map?.entities.find((entity) => entity.id === paladin.id);
      const to = map?.entities.find((entity) => entity.id === participantId);
      if (!from || !to || getDistance(from, to) > auraOfProtectionFeet(level)) continue;
    }
    if ((await getActiveConditionNames(paladin.id)).includes('unconscious')) continue;
    best = bonus;
  }
  return best;
}

/** The aura for a character: in his live fight, or his own outside a fight. */
export async function auraOfProtectionForCharacter(characterId: string): Promise<number> {
  const [seat] = await db
    .select({ id: combatParticipants.id, encounterId: combatParticipants.encounterId })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .where(
      and(
        eq(combatParticipants.characterId, characterId),
        eq(combatParticipants.isActive, true),
        eq(combatEncounters.status, 'active'),
      ),
    )
    .orderBy(desc(combatParticipants.createdAt))
    .limit(1);
  if (seat) return auraOfProtectionFor(seat.encounterId, seat.id);
  const [hero] = await db
    .select({
      class: characters.class,
      level: characters.level,
      classLevels: characters.classLevels,
      charisma: characterStats.charisma,
    })
    .from(characters)
    .leftJoin(characterStats, eq(characterStats.characterId, characters.id))
    .where(eq(characters.id, characterId))
    .limit(1);
  return hero
    ? auraOfProtectionBonus(classLevelOf(hero, 'Paladin'), abilityModifier(hero.charisma ?? 10))
    : 0;
}

/**
 * What this participant's class features do to one save, and the words for the save line:
 * "+3 Aura of Protection; advantage: Danger Sense".
 */
export async function heroSaveFeatures(
  encounterId: string,
  participantId: string,
  ability: string,
): Promise<{ bonus: number; advantage: boolean; words?: string }> {
  const bonus = await auraOfProtectionFor(encounterId, participantId);
  const advantage = ability.startsWith('dex') && (await hasDangerSense(participantId));
  const words = [
    ...(bonus > 0 ? [auraOfProtectionWords(bonus)] : []),
    ...(advantage ? [`advantage: ${DANGER_SENSE}`] : []),
  ].join('; ');
  return { bonus, advantage, ...(words ? { words } : {}) };
}
