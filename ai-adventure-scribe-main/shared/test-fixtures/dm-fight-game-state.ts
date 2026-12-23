/**
 * #352: a fight turn's game state as `use-ai-response` hands it to `AIService.chatWithDM`, and
 * the `<immutable_game_state>` JSON the client must put in the prompt for it. The client test
 * asserts the client sends exactly this; the server test posts it through the real route.
 */
export const DM_FIGHT_GAME_STATE = {
  isInCombat: true,
  encounterId: '11111111-2222-4333-8444-555555555555',
  round: 2,
} as const;

/** What `use-ai-response` adds in a fight, on top of the state above. */
export const DM_FIGHT_DELIVERY_TOKEN = '00000000-0000-4000-8000-000000000006';

export const DM_FIGHT_ENVELOPE =
  '{"isInCombat":true,"encounterId":"11111111-2222-4333-8444-555555555555","round":2}';
