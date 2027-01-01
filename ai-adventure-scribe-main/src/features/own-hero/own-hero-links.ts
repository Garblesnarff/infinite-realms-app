/** #2326: the way of a player's own hero into a shipped adventure, from page to page. */

/** The list of adventures, for a hero who has none to go on with. */
export const chooseAdventureHref = (heroId?: string | null): string =>
  heroId ? `/explore?hero=${encodeURIComponent(heroId)}` : '/explore';

/** One adventure, with this hero chosen. */
export const adventureWithHeroHref = (slug: string, heroId: string): string =>
  `/explore/${encodeURIComponent(slug)}?hero=${encodeURIComponent(heroId)}#heroes`;

/** The same place, with "Play with your own hero" open; the hero is not chosen yet when it is empty. */
export const ownHeroHref = (
  slug: string,
  heroId: string | null,
  campaignId: string | null,
): string => {
  const query = new URLSearchParams({ hero: heroId ?? '', ...(campaignId ? { campaignId } : {}) });
  return `/explore/${encodeURIComponent(slug)}?${query}#heroes`;
};

/** The wizard comes back to the adventure that it was opened from. */
export const newHeroHref = (slug: string): string =>
  `/app/characters/create?adventure=${encodeURIComponent(slug)}`;
