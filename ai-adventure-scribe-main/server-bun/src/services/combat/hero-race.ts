/** #2327: what the race of a stored hero gives him, read when a roll needs it. */
import { eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { characters, combatParticipants } from '../../../../db/schema/index';
import { racialTraitsOf, type HeroRace } from '../../../../shared/racial-traits';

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
