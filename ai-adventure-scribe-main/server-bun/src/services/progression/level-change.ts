/**
 * What Level Up and the level choices share (#2213, #2232): who may change a hero's level state,
 * and the hit point formula for one hero.
 *
 * @module server/services/progression/level-change
 */
import { and, eq, or, sql } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { characters, combatEncounters, combatParticipants } from '../../../../db/schema/index';
import { isDraconicBloodline } from '../../../../shared/class-feature-choices';
import { computeMaxHitPointsForLevel, hasToughFeat } from '../../../../shared/level-1-hit-points';
import { BusinessLogicError, NotFoundError } from '../../lib/errors.js';
import { hasDraconicBloodlineSubclass } from '../character/character-armor-class.js';
import { parseClassLevels } from '../spell-slots/spell-slot-mechanics.js';

import type { Character } from '../../../../db/schema/index';

/**
 * The lock of a hero's spells, which every writer of them takes (CharacterSpellService). It comes
 * before the hero row: the spell writers take the two in that order, and the other order is a
 * deadlock.
 */
export async function lockHeroSpells(characterId: string): Promise<void> {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${characterId}::text, 0))`);
}

/**
 * Lock the owner's hero row until the transaction ends. Refuses a hero in an active fight (the
 * fight holds its own copy of the hit points and AC) and a hero with two classes.
 * Call it inside a transaction.
 */
export async function lockHeroForLevelChange(
  characterId: string,
  userId: string,
  messages: { inCombat: string; multiclass: string },
): Promise<Character> {
  // A new level and a level choice can both write spells.
  await lockHeroSpells(characterId);
  const [character] = await db
    .select()
    .from(characters)
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1)
    .for('update');
  if (!character) {
    throw new NotFoundError('Character', characterId);
  }

  if (await heroInFight(characterId)) {
    throw new BusinessLogicError(messages.inCombat, { reason: 'in_combat' });
  }
  if (parseClassLevels(character.classLevels).length > 1) {
    throw new BusinessLogicError(messages.multiclass, { reason: 'multiclass' });
  }
  return character;
}

/** Whether the hero is in an active fight. */
export async function heroInFight(characterId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: combatParticipants.id })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .where(
      and(eq(combatParticipants.characterId, characterId), eq(combatEncounters.status, 'active')),
    )
    .limit(1);
  return row !== undefined;
}

/** The hero's formula maximum hit points at a level and a Constitution score. */
export async function heroMaxHitPoints(
  character: Pick<Character, 'id' | 'class' | 'subrace' | 'classFeatures'>,
): Promise<(level: number, constitution: number) => number> {
  const options = {
    draconicBloodline:
      isDraconicBloodline(character.classFeatures) ||
      (await hasDraconicBloodlineSubclass(character.id)),
    tough: hasToughFeat(undefined, character.classFeatures),
  };
  return (level, constitution) =>
    computeMaxHitPointsForLevel(character.class, constitution, character.subrace, level, options);
}
