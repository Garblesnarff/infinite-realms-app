/**
 * #1974: a starter copy is a campaign with a session whose starter_campaign_id is set. Its story
 * belongs to the template. The caller has already checked that the user owns the campaign.
 */
import { and, eq, isNotNull } from 'drizzle-orm';

import { db } from '../../../db/client';
import { gameSessions } from '../../../db/schema/index';

export async function isStarterCopy(campaignId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(and(eq(gameSessions.campaignId, campaignId), isNotNull(gameSessions.starterCampaignId)))
    .limit(1);
  return row !== undefined;
}
