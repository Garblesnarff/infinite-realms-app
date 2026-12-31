/**
 * #1239, #2314: Free keeps the story, Legend keeps the hero. On the Free plan a hero plays in one
 * adventure: his own campaign. A campaign where he already has a session also stays open. A hero
 * without any campaign yet starts his first one.
 */
export interface HeroAdventures {
  /** The campaign that the hero was made for, while it exists. */
  homeCampaignId: string | null | undefined;
  /** The campaigns of his sessions. */
  playedCampaignIds: ReadonlyArray<string | null | undefined>;
}

export function isAnotherAdventure(hero: HeroAdventures, campaignId: string): boolean {
  const known = [hero.homeCampaignId, ...hero.playedCampaignIds].filter(Boolean);
  return known.length > 0 && !known.includes(campaignId);
}
