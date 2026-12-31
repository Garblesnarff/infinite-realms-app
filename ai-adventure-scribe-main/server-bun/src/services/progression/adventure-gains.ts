/**
 * #2373: what one adventure gave a hero, for its end screen. The sheet has only totals; the rows that
 * the engine writes for each award say where it came from.
 */
import { and, eq, inArray, ne, or } from 'drizzle-orm';

import { db } from '../../../../db/client';
import {
  characters,
  experienceEvents,
  gameSessions,
  storyItemEvents,
} from '../../../../db/schema/index';
import { NotFoundError } from '../../lib/errors.js';
import { GOLD_EVENTS, GOLD_REFUSED } from '../dm/story-gold.js';

export interface AdventureGains {
  /** XP from the fights and the story. */
  xp: number;
  /** Gold that came in. What the hero paid is not taken off. */
  gold: number;
  /** Items that came in and did not go again. */
  items: { name: string; quantity: number }[];
}

/** Sums the hero's sessions in the campaign of `sessionId`, because an adventure can take several. */
export async function readAdventureGains(
  sessionId: string,
  userId: string,
): Promise<AdventureGains> {
  const [session] = await db
    .select({ characterId: characters.id, campaignId: gameSessions.campaignId })
    .from(gameSessions)
    .innerJoin(characters, eq(gameSessions.characterId, characters.id))
    .where(
      and(
        eq(gameSessions.id, sessionId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    );
  if (!session) throw new NotFoundError('Session', sessionId);

  const { characterId, campaignId } = session;
  const sessions = campaignId
    ? db
        .select({ id: gameSessions.id })
        .from(gameSessions)
        .where(
          and(eq(gameSessions.characterId, characterId), eq(gameSessions.campaignId, campaignId)),
        )
    : [sessionId];
  const awards = await db
    .select({ xp: experienceEvents.xpGained })
    .from(experienceEvents)
    .where(
      and(
        eq(experienceEvents.characterId, characterId),
        inArray(experienceEvents.sessionId, sessions),
      ),
    );
  const moves = await db
    .select({
      name: storyItemEvents.itemName,
      change: storyItemEvents.change,
      quantity: storyItemEvents.quantity,
    })
    .from(storyItemEvents)
    .where(
      and(
        eq(storyItemEvents.characterId, characterId),
        inArray(storyItemEvents.sessionId, sessions),
        ne(storyItemEvents.itemName, GOLD_REFUSED),
      ),
    )
    .orderBy(storyItemEvents.createdAt);

  let gold = 0;
  const items = new Map<string, { name: string; quantity: number }>();
  for (const move of moves) {
    const gain = move.change === 'gain';
    if (GOLD_EVENTS.includes(move.name)) {
      if (gain) gold += move.quantity;
      continue;
    }
    const key = move.name.toLowerCase();
    const item = items.get(key) ?? { name: move.name, quantity: 0 };
    // A loss can take an item that he brought along: it does not eat a later find.
    item.quantity = Math.max(0, item.quantity + (gain ? move.quantity : -move.quantity));
    items.set(key, item);
  }
  return {
    xp: awards.reduce((sum, award) => sum + award.xp, 0),
    gold,
    items: [...items.values()].filter((item) => item.quantity > 0),
  };
}
