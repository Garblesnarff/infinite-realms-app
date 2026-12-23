/**
 * #2134: the player's popup damage roll (2d6+3, both faces 6) and the exact body the client
 * posts to `POST /v1/sessions/:id/messages` for it.
 *
 * The roll's faces live in `context.diceRoll` in the browser. The save queue sends a fixed list
 * of context fields and `diceRoll` is not one of them, so the faces are not in the body.
 *
 * The client test asserts the save queue sends exactly this; the server test posts it through
 * the real route.
 */
export const DAMAGE_ROLL_PLAYER_SAVE = {
  id: '21340000-0000-4000-8000-000000000001',
  message: 'Greatsword damage: 15',
  speaker_type: 'player' as const,
  context: {
    location: null,
    emotion: null,
    intent: 'dice_roll',
    rollRequestId: '21340000-0000-4000-8000-000000000000:roll:0',
    handouts: null,
    combat_transition: null,
    scene_spec: false,
    combat_engine_blocks: null,
    combat_ended: false,
    narration_segments: null,
  },
  timestamp: '2026-12-22T00:00:00.000Z',
};
