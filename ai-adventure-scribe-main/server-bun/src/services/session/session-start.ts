/**
 * #2326: what the server decides when a hero starts a session in a campaign, for `POST /v1/sessions`
 * and `SessionService.createSession`. Every read is limited to the caller's rows.
 */
import { and, asc, desc, eq, isNotNull, or, sql } from 'drizzle-orm';

import { getOwnershipCondition } from './session-authorization.js';
import { db } from '../../../../db/client';
import {
  campaigns,
  characterConcentration,
  characterConditions,
  characters,
  characterStats,
  gameSessions,
  starterCampaigns,
  type GameSession,
} from '../../../../db/schema/index';
import { isStoryOfAdventure } from '../../../../shared/adventure-copy.js';

/**
 * The hero's running story in this campaign. It is opened, never replaced, however old it is. No index
 * forbids two of them, so the one that was played last is taken.
 */
export async function activeSessionOfPair(
  campaignId: string,
  characterId: string,
  userId: string,
): Promise<GameSession | null> {
  const [active] = await db
    .select()
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.campaignId, campaignId),
        eq(gameSessions.characterId, characterId),
        eq(gameSessions.status, 'active'),
        getOwnershipCondition(userId),
      ),
    )
    .orderBy(sql`${gameSessions.updatedAt} DESC NULLS LAST`, desc(gameSessions.createdAt))
    .limit(1);
  return active ?? null;
}

/** True only for this person's own hero, so another person's hero stays a 404. */
export async function heroIsDead(characterId: string, userId: string): Promise<boolean> {
  const [hero] = await db
    .select({ vitalState: characterStats.vitalState })
    .from(characters)
    .innerJoin(characterStats, eq(characterStats.characterId, characters.id))
    .where(
      and(
        eq(characters.id, characterId),
        or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
      ),
    )
    .limit(1);
  return hero?.vitalState === 'dead';
}

/**
 * The first session of the campaign was a self-made hero's and had no link, and the campaign does not
 * tell the story of the adventure that a later session names.
 */
async function beganAsOwnStory(
  campaignId: string,
  userId: string,
  linkedId: string | null | undefined,
): Promise<boolean> {
  const [first] = await db
    .select({
      link: gameSessions.starterCampaignId,
      template: characters.starterTemplateId,
      story: campaigns.description,
      premise: starterCampaigns.premise,
    })
    .from(gameSessions)
    .innerJoin(campaigns, eq(campaigns.id, gameSessions.campaignId))
    .leftJoin(characters, eq(characters.id, gameSessions.characterId))
    .leftJoin(starterCampaigns, eq(starterCampaigns.id, linkedId ?? ''))
    .where(and(eq(gameSessions.campaignId, campaignId), getOwnershipCondition(userId)))
    .orderBy(asc(gameSessions.createdAt), asc(gameSessions.id))
    .limit(1);
  if (!first || first.link || first.template) return false;
  return !isStoryOfAdventure(first.story, first.premise);
}

/**
 * The shipped adventure that a campaign is a copy of. Map, lore, creatures, clocks and handouts are
 * read through this link, so it does not depend on who the hero is or on what the client sent.
 *
 * Any session of the campaign says it, newest first. A new copy has no session yet. It has the title
 * of a published adventure, and either that adventure's own premise (`resolveOrCreateStarterCampaign`
 * copies both) or the id that the client sent. The title alone is not enough: a player can give his own
 * campaign any name. Last, a premade that was made for this campaign says it. In doubt there is no link.
 *
 * A campaign that began as the player's own story (`beganAsOwnStory`) has a link only when the client
 * asks for it: a premade that was started there later does not make the other heroes' story shipped.
 * A hero who has played in the adventure keeps it: a premise can change, so the text alone cannot say
 * that his copy is not one.
 */
export async function starterLinkOfCampaign(
  campaignId: string,
  userId: string,
  sent?: string | null,
  characterId: string | null = null,
): Promise<string | null> {
  const [linked] = await db
    .select({ id: gameSessions.starterCampaignId, characterId: gameSessions.characterId })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.campaignId, campaignId),
        isNotNull(gameSessions.starterCampaignId),
        getOwnershipCondition(userId),
      ),
    )
    // His own sessions first, then the newest.
    .orderBy(
      desc(sql`coalesce(${gameSessions.characterId} = ${characterId}::uuid, false)`),
      desc(gameSessions.createdAt),
      desc(gameSessions.id),
    )
    .limit(1);
  if (linked?.id && characterId && linked.characterId === characterId) return linked.id;
  const ownStory = await beganAsOwnStory(campaignId, userId, linked?.id);
  if (linked?.id && !ownStory) return linked.id;

  const titled = await db
    .select({
      id: starterCampaigns.id,
      premise: starterCampaigns.premise,
      story: campaigns.description,
    })
    .from(campaigns)
    .innerJoin(starterCampaigns, eq(starterCampaigns.title, campaigns.name))
    .where(
      and(
        eq(campaigns.id, campaignId),
        eq(campaigns.userId, userId),
        eq(starterCampaigns.isPublished, true),
        eq(starterCampaigns.isComplete, true),
      ),
    );
  const asked = titled.find((starter) => starter.id === sent);
  if (asked) return asked.id;
  const copied = titled.filter(({ story, premise }) => isStoryOfAdventure(story, premise));
  if (copied.length === 1) return copied[0].id;
  if (ownStory) return null;

  const [premade] = await db.execute<{ id: string }>(sql`
    SELECT t.starter_campaign_id AS id FROM characters c
    JOIN starter_character_templates t ON t.id = c.starter_template_id
    WHERE c.campaign_id = ${campaignId} AND (c.user_id = ${userId} OR c.owner_id = ${userId})
    ORDER BY c.created_at DESC LIMIT 1`);
  return premade?.id ?? null;
}

/**
 * What the old adventure did to a hero ends with the rest at his first session in a new one (#1239):
 * every condition, and the spell he concentrates on. Called after that rest, for the caller's hero.
 */
export async function endOldAdventureState(characterId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(characterConditions)
      .set({ isActive: false })
      .where(
        and(
          eq(characterConditions.characterId, characterId),
          eq(characterConditions.isActive, true),
        ),
      );
    await tx
      .delete(characterConcentration)
      .where(eq(characterConcentration.characterId, characterId));
  });
}
