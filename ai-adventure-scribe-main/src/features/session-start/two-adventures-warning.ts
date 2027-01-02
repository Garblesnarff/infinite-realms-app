import type { SessionListApiRow } from '../../../shared/session-list-contract';

/**
 * Active sessions belonging to a hero in a different adventure than `targetCampaignId` (#2328).
 */
export function otherActiveAdventures(
  sessions: ReadonlyArray<SessionListApiRow> | undefined,
  targetCampaignId: string | null | undefined,
): SessionListApiRow[] {
  if (!sessions?.length) return [];
  return sessions.filter(
    (session) =>
      session.status === 'active' &&
      Boolean(session.campaign_id) &&
      session.campaign_id !== targetCampaignId,
  );
}

/**
 * Plain warning shown before a hero who is already in another running adventure starts a second
 * one (#2328): wounds, spent spells, and death count in both, and starting will not heal them.
 */
export function sharedHeroWarning(heroName: string, otherAdventureName?: string | null): string {
  const where = otherAdventureName?.trim() || 'another running adventure';
  return `${heroName} is already in ${where}. Wounds, spent spells, and death count in both adventures, and starting this one will not heal ${heroName}.`;
}
