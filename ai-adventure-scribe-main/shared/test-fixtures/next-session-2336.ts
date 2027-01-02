/**
 * #2336: the story of a session that ended, as its rows, and what `GET /v1/sessions/:id/story-before`
 * answers for the next one. The server test makes the rows and gets exactly this answer from the real
 * route; the client test gives the same answer to the opening of the next session.
 */
export const LAST_SCENE = 'Rain falls on the mill road. Captain Hale lies dead by the well.';

/** Two rows for each step: what the player typed, and what the DM told. */
export const TOLD = Array.from({ length: 8 }, (_, step) => [
  { speaker: 'player' as const, text: `Step ${step + 1}: I go on along the mill road.` },
  {
    speaker: 'dm' as const,
    text: `The road bends for the ${step + 1}. time. Mara asks: "And now?"`,
  },
]).flat();

/** The last 12 lines. */
export const STORY_BEFORE_NO_RECAP = { scene: LAST_SCENE, recap: null, lines: TOLD.slice(-12) };

export const RECAP = 'Captain Hale fell at the well, and Mara swore to bring the ledger by dawn.';
/** With a recap: the last 6 lines. */
export const STORY_BEFORE_WITH_RECAP = {
  scene: LAST_SCENE,
  recap: RECAP,
  lines: TOLD.slice(-6),
};
