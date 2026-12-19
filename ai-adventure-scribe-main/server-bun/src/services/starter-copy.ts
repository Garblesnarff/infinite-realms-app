/**
 * #1974: the one rule for "this campaign is a starter copy".
 *
 * A starter copy is a campaign with a session whose starter_campaign_id points at a template that
 * exists. Its story is that template's current premise. Reads show it (CampaignService.withStarterStory)
 * and a description write is refused (PUT /v1/campaigns/:id). Both use `starterPremises`, so the
 * read and the write cannot disagree about which campaigns are copies.
 *
 * The window: "Play as" creates the campaign first (resolveOrCreateStarterCampaign). The session
 * that carries starter_campaign_id is created later, when the player enters the game after
 * character creation. Until then the campaign has no session, so it is not yet a copy: reads show
 * the stored description (the same text the template had at that time) and a description write is
 * not refused. That window can last minutes, and for a player who never enters the game it never
 * ends. No screen writes `description`, so the write side of this is a hole only for a direct API
 * call. Closing it needs a link on the campaign row itself (a template id on `campaigns`).
 * Callers pass only campaigns the user owns.
 */
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';

import { db } from '../../../db/client';
import { gameSessions, starterCampaigns } from '../../../db/schema/index';

/** Template premise for each campaign id that is a starter copy; other ids are absent. */
export async function starterPremises(campaignIds: string[]): Promise<Map<string, string>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([gameSessions.campaignId], {
      campaignId: gameSessions.campaignId,
      premise: starterCampaigns.premise,
    })
    .from(gameSessions)
    .innerJoin(starterCampaigns, eq(starterCampaigns.id, gameSessions.starterCampaignId))
    .where(
      and(inArray(gameSessions.campaignId, campaignIds), isNotNull(gameSessions.starterCampaignId)),
    )
    .orderBy(gameSessions.campaignId, desc(gameSessions.createdAt));
  const premises = new Map<string, string>();
  for (const row of rows) {
    if (row.campaignId && row.premise) premises.set(row.campaignId, row.premise);
  }
  return premises;
}

export async function isStarterCopy(campaignId: string): Promise<boolean> {
  return (await starterPremises([campaignId])).has(campaignId);
}
