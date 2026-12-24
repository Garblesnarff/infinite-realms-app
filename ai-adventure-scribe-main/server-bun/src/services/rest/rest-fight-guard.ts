import { and, eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import {
  campaigns,
  characters,
  combatEncounters,
  combatParticipants,
  gameSessions,
} from '../../../../db/schema/index';

/**
 * Why a fight stops a rest or a slot recovery, in player words, or null (#2261). In a game only the
 * fight of that game counts: a fight that the hero left open in another game stops nothing here.
 * With no game known (the sheet), any open fight counts, and the words name its campaign.
 */
export async function restBlockedByFight(
  characterId: string,
  sessionId?: string,
): Promise<string | null> {
  const [fight] = await db
    .select({ hero: characters.name, campaign: campaigns.name })
    .from(combatParticipants)
    .innerJoin(combatEncounters, eq(combatParticipants.encounterId, combatEncounters.id))
    .innerJoin(characters, eq(combatParticipants.characterId, characters.id))
    .innerJoin(gameSessions, eq(combatEncounters.sessionId, gameSessions.id))
    .leftJoin(campaigns, eq(gameSessions.campaignId, campaigns.id))
    .where(
      and(
        eq(combatParticipants.characterId, characterId),
        eq(combatEncounters.status, 'active'),
        sessionId ? eq(combatEncounters.sessionId, sessionId) : undefined,
      ),
    )
    .limit(1);
  if (!fight) return null;
  if (sessionId) return 'You cannot rest in a fight.';
  return `${fight.hero} is in a fight in ${fight.campaign ?? 'another game'}. Finish it first.`;
}
