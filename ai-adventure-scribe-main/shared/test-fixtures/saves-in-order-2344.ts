/**
 * #2344: bodies that the game page sends on `PATCH /v1/sessions/:id`. The client test asserts that
 * they are sent; the real-DB suite posts them through the real route.
 */

/** A save of the notes after a turn and a scene whose saves were refused: it carries both. */
export const SAVE_AFTER_REFUSED_SAVES = {
  turn_count: 5,
  current_scene_description: 'The yard.',
  session_notes: 'New notes.',
};

/** The save of a turn: the page's whole copy of the session, less what only the server sets. */
export function turnSaveOfSession(session: Record<string, unknown>): Record<string, unknown> {
  const notSent = ['id', 'campaign_id', 'character_id', 'created_at', 'updated_at'];
  const serverOwned = ['status', 'end_time'];
  return {
    ...Object.fromEntries(
      Object.entries(session).filter(([key]) => ![...notSent, ...serverOwned].includes(key)),
    ),
    turn_count: Number(session.turn_count ?? 0) + 1,
  };
}
