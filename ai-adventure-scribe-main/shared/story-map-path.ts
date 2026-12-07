/**
 * #1906: the path of GET /v1/story-map/:campaignId. Map progress is kept per campaign and hero,
 * so the client names the hero with `?character=`; with no hero the server uses the hero of the
 * campaign's newest starter session. The client fetch and the server's route test both build
 * the URL here, so the two cannot drift.
 */
export function storyMapPath(campaignId: string, characterId?: string | null): string {
  const path = `/v1/story-map/${encodeURIComponent(campaignId)}`;
  return characterId ? `${path}?character=${encodeURIComponent(characterId)}` : path;
}
