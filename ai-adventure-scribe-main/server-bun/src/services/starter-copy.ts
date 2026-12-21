/**
 * #1974: the one rule for "this campaign is a starter copy".
 *
 * A starter copy is a campaign with a session whose starter_campaign_id is set. Its story is the
 * template's current premise. Reads show it (CampaignService.withStarterStory) and a description
 * write is refused (PUT /v1/campaigns/:id). Both build on `hasStarterSession`, so the read and the
 * write cannot disagree about which campaigns are copies. Only the read joins the template to get
 * the story: `starter_campaign_id` is text with no foreign key, so a copy whose template row is gone
 * is still a copy for the write (refused, as it was before this helper) and shows its stored text.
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
import { and, desc, eq, inArray, isNotNull, type SQL } from 'drizzle-orm';

import { db } from '../../../db/client';
import { gameSessions, starterCampaigns } from '../../../db/schema/index';

/** The rule: a session of one of these campaigns has a starter_campaign_id. */
const hasStarterSession = (campaignIds: string[]): SQL | undefined =>
  and(inArray(gameSessions.campaignId, campaignIds), isNotNull(gameSessions.starterCampaignId));

/** Template premise for each campaign id that is a starter copy and whose template still exists. */
export async function starterPremises(campaignIds: string[]): Promise<Map<string, string>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([gameSessions.campaignId], {
      campaignId: gameSessions.campaignId,
      premise: starterCampaigns.premise,
    })
    .from(gameSessions)
    .innerJoin(starterCampaigns, eq(starterCampaigns.id, gameSessions.starterCampaignId))
    .where(hasStarterSession(campaignIds))
    .orderBy(gameSessions.campaignId, desc(gameSessions.createdAt));
  const premises = new Map<string, string>();
  for (const row of rows) {
    if (row.campaignId && row.premise) premises.set(row.campaignId, row.premise);
  }
  return premises;
}

/** The write guard: any session with a starter_campaign_id makes the campaign a copy. */
export async function isStarterCopy(campaignId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(hasStarterSession([campaignId]))
    .limit(1);
  return row !== undefined;
}
