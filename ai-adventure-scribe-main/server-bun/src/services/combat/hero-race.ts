/** #2327: what the race of a stored hero gives him, read when a roll needs it. */
import { eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { characters, combatParticipants } from '../../../../db/schema/index';
import { racialTraitsOf, type HeroRace } from '../../../../shared/racial-traits';
import { hasNaturalOne, withLuck, type D20Dice } from '../../lib/dice.js';

export async function heroRace(
  characterId: string,
  reader: Pick<typeof db, 'select'> = db,
): Promise<HeroRace> {
  const [hero] = await reader
    .select({ race: characters.race, subrace: characters.subrace })
    .from(characters)
    .where(eq(characters.id, characterId))
    .limit(1);
  return racialTraitsOf(hero?.race, hero?.subrace);
}

/** Whether a seat in a fight is a hero with Lucky. A creature never is. */
export async function isLuckySeat(participantId: string): Promise<boolean> {
  const [seat] = await db
    .select({ characterId: combatParticipants.characterId })
    .from(combatParticipants)
    .where(eq(combatParticipants.id, participantId))
    .limit(1);
  return !!seat?.characterId && (await heroRace(seat.characterId)).lucky;
}

/** The same d20s after Lucky, for a hero who has it. Only a natural 1 asks for his race. */
export async function withHeroLuck(
  characterId: string,
  dice: D20Dice,
  advantage = false,
): Promise<D20Dice> {
  return hasNaturalOne(dice) && (await heroRace(characterId)).lucky
    ? withLuck(dice, advantage)
    : dice;
}
