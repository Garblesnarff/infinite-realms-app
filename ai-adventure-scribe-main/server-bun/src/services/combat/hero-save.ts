/**
 * A hero's saving throw (#2281): ability, proficiency, and the class features that need no choice,
 * Aura of Protection (Paladin 6) and Danger Sense (Barbarian 2) (#2261, 2014 SRD 5.1).
 */
import { and, desc, eq } from 'drizzle-orm';

import { getActiveConditionNames, getParticipantAbilityProfile } from './data-access.js';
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
import { saveBonusOf } from '../../../../shared/save-bonus';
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
async function auraOfProtectionFor(encounterId: string, participantId: string): Promise<number> {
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

/** The character's seat in a live fight, or undefined. */
export async function liveSeat(characterId: string): Promise<Seat | undefined> {
  const [seat] = await db
    .select({
      participantId: combatParticipants.id,
      encounterId: combatParticipants.encounterId,
    })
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
  return seat;
}

/** Outside a fight nobody stands beside him, so only his own aura counts. */
async function ownAura(characterId: string, charisma: number): Promise<number> {
  const [hero] = await db
    .select({
      class: characters.class,
      level: characters.level,
      classLevels: characters.classLevels,
    })
    .from(characters)
    .where(eq(characters.id, characterId))
    .limit(1);
  return hero ? auraOfProtectionBonus(classLevelOf(hero, 'Paladin'), abilityModifier(charisma)) : 0;
}

interface Seat {
  encounterId: string;
  participantId: string;
}

export interface HeroSave {
  /** Everything he adds to the d20: ability, proficiency and Aura of Protection. */
  bonus: number;
  /** The part of `bonus` that is Aura of Protection. */
  auraBonus: number;
  advantage: boolean;
  /** The class features for the save line: "+3 Aura of Protection; advantage: Danger Sense". */
  words?: string;
}

/**
 * One saving throw of a hero (#2281). Every save that the engine rolls for him reads it here: a
 * spell, an area, a Boss Move and concentration. `seat` is his place in the fight; without it the
 * live fight is looked up.
 */
export async function heroSave(
  characterId: string,
  ability: string,
  seat?: Seat,
): Promise<HeroSave> {
  const profile = await getParticipantAbilityProfile({ characterId });
  const place = seat ?? (await liveSeat(characterId));
  const auraBonus = place
    ? await auraOfProtectionFor(place.encounterId, place.participantId)
    : await ownAura(characterId, profile.scores.cha ?? 10);
  const advantage =
    !!place && ability.startsWith('dex') && (await hasDangerSense(place.participantId));
  const words = [
    ...(auraBonus > 0 ? [auraOfProtectionWords(auraBonus)] : []),
    ...(advantage ? [`advantage: ${DANGER_SENSE}`] : []),
  ].join('; ');
  return {
    bonus: saveBonusOf(profile, ability) + auraBonus,
    auraBonus,
    advantage,
    ...(words ? { words } : {}),
  };
}
