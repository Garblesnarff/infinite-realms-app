/**
 * #2326: what the game page posts to `POST /v1/sessions` for the first session of a player's own hero
 * in a shipped adventure, next to `campaign_id`, `character_id` and `starter_campaign_id`. The client
 * test asserts that it is sent; the real-DB suite posts it through the real route.
 */
export const OWN_HERO_FIRST_SESSION_BODY = {
  session_number: 1,
  status: 'active',
  turn_count: 0,
  current_scene_description: 'The adventure begins...',
  session_notes: '',
};
