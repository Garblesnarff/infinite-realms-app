/**
 * #352: a DM turn's generate body with the scene-lore cache prefix. The client test asserts
 * `llmApiClient.generateText` sends exactly this; the server test posts it through the route.
 */
export const DM_SCENE_PREFIX = '<starter_campaign_lore>scene cards</starter_campaign_lore>';

export const DM_SCENE_CACHE_BODY = {
  prompt: `${DM_SCENE_PREFIX}\n\n<player_input>\nI look around\n</player_input>`,
  systemPrompt: '<persona>stable system block</persona>',
  promptCachePrefixChars: DM_SCENE_PREFIX.length,
  player_input: 'I look around',
  maxTokens: 8192,
  temperature: 0.9,
  provider: 'openrouter' as const,
  requestType: 'user' as const,
};
