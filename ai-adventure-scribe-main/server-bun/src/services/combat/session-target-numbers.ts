import { showTargetNumbersFor } from '../../../../shared/show-target-numbers.js';
import { logger } from '../../lib/logger.js';

/**
 * Whether the engine may word this session's spell outcomes against their target
 * numbers ("vs AC 12", "vs DC 13") in the facts it hands the DM.
 *
 * The client gates those numbers behind the player's "Show target numbers" choice,
 * but the server cannot see that local toggle. It follows the campaign's
 * rules_config.show_target_numbers when present, falling back to the difficulty
 * default through the one shared rule the client also uses — so on a Hard campaign
 * (or one with the flag off) the DM is never told the number it would otherwise say
 * out loud.
 *
 * Never throws: narration must not fail because the setting could not be read. An
 * unreadable setting falls back to the shared rule for an unknown difficulty
 * (numbers shown), which is the behavior every campaign had before this gate.
 * Database imports stay inside the function so this module loads without opening
 * the application database.
 */
export async function showTargetNumbersForSession(sessionId: string): Promise<boolean> {
  try {
    const [{ db }, { campaigns, gameSessions, starterCampaigns }, { eq }] = await Promise.all([
      import('../../../../db/client.js'),
      import('../../../../db/schema/index.js'),
      import('drizzle-orm'),
    ]);
    const [session] = await db
      .select({
        campaignId: gameSessions.campaignId,
        starterCampaignId: gameSessions.starterCampaignId,
      })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId))
      .limit(1);
    if (session?.campaignId) {
      const [campaign] = await db
        .select({ difficultyLevel: campaigns.difficultyLevel, rulesConfig: campaigns.rulesConfig })
        .from(campaigns)
        .where(eq(campaigns.id, session.campaignId))
        .limit(1);
      return showTargetNumbersFor(campaign?.rulesConfig, campaign?.difficultyLevel);
    }
    if (session?.starterCampaignId) {
      const [starter] = await db
        .select({ difficulty: starterCampaigns.difficulty })
        .from(starterCampaigns)
        .where(eq(starterCampaigns.id, session.starterCampaignId))
        .limit(1);
      return showTargetNumbersFor(undefined, starter?.difficulty);
    }
    return showTargetNumbersFor(undefined, undefined);
  } catch (error) {
    logger.warn({ msg: 'SESSION_TARGET_NUMBERS_UNAVAILABLE', sessionId, error });
    return true;
  }
}

/**
 * The same answer for a write with no session: the character's campaign, or else the session the
 * character played last. Owner-scoped, and never throws.
 */
export async function showTargetNumbersForCharacter(
  characterId: string,
  userId: string,
): Promise<boolean> {
  try {
    const [{ db }, { campaigns, characters, gameSessions }, { and, desc, eq, or }] =
      await Promise.all([
        import('../../../../db/client.js'),
        import('../../../../db/schema/index.js'),
        import('drizzle-orm'),
      ]);
    const [character] = await db
      .select({ campaignId: characters.campaignId })
      .from(characters)
      .where(
        and(
          eq(characters.id, characterId),
          or(eq(characters.userId, userId), eq(characters.ownerId, userId)),
        ),
      )
      .limit(1);
    if (!character) return true;
    if (character.campaignId) {
      const [campaign] = await db
        .select({ difficultyLevel: campaigns.difficultyLevel, rulesConfig: campaigns.rulesConfig })
        .from(campaigns)
        .where(eq(campaigns.id, character.campaignId))
        .limit(1);
      return showTargetNumbersFor(campaign?.rulesConfig, campaign?.difficultyLevel);
    }
    const [session] = await db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(eq(gameSessions.characterId, characterId))
      .orderBy(desc(gameSessions.createdAt))
      .limit(1);
    return session ? showTargetNumbersForSession(session.id) : true;
  } catch (error) {
    logger.warn({ msg: 'CHARACTER_TARGET_NUMBERS_UNAVAILABLE', characterId, error });
    return true;
  }
}
