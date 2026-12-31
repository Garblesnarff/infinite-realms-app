import { renderPlayerCombatWording } from '../../../shared/player-combat-wording';

import { isNetworkError } from '@/infrastructure/api/rest-client';

const TRY_AGAIN = 'The game could not do that. Try again.';
/** The request did not reach the game, or its answer did not come back (#2396). */
export const CONNECTION_LOST = 'The connection was lost. Check it, then try again.';
export const FIGHT_OVER = 'The fight is already over.';

/** Messages of the engine that are written for a developer, in words for the player (#2396). */
const WORDS_BY_MESSAGE = new Map(
  Object.entries({
    'Action already used this turn': 'You have already used your action this turn.',
    'Bonus action already used this turn': 'You have already used your bonus action this turn.',
    'Actor is not the current-turn participant': 'It is not your turn now.',
    'That action was declared in a turn that has already ended': 'That turn is over.',
    'Combat state changed; refresh and retry': 'The fight has moved on. Look again, then choose.',
    'Combat intent already in flight — retry with the same x-request-id':
      'The game is still busy with your last action. Wait a moment.',
    'Combat participant not found': 'That creature is not in the fight now.',
    'Target participant not found': 'That creature is not in the fight now.',
    'Inventory item not found': 'You do not have that item now.',
    'Encounter not found': FIGHT_OVER,
    'Movement refused': 'You cannot move there.',
    'Combat action failed': TRY_AGAIN,
    'AoE cast failed': TRY_AGAIN,
  }),
);

/** What the client writes when the answer had no words: "Combat action rejected (422)". */
const NO_WORDS =
  /^(?:Combat action|Attack proposal|Spell proposal|AoE cast) (?:rejected|refused) \(/;

const asSentence = (part: string): string => {
  const text = part.charAt(0).toUpperCase() + part.slice(1);
  return /[.!?]$/.test(text) ? text : `${text}.`;
};

/** An engine message as short sentences: "Spell refused: X: no — move; no slot was spent" (#2396). */
export function plainRefusal(message: string | undefined): string {
  const text = message?.trim();
  if (!text || NO_WORDS.test(text)) return TRY_AGAIN;
  const known = WORDS_BY_MESSAGE.get(text.replace(/\.$/, ''));
  if (known) return known;
  return renderPlayerCombatWording(text.replace(/^(?:Spell|Attack|Divine Smite) refused: /, ''))
    .split(/ — |; /)
    .filter(Boolean)
    .map(asSentence)
    .join(' ');
}

/** Why a press in a fight did nothing, as one plain text for the player. Never empty. */
export function barRefusalText(failure: unknown): string {
  if (isNetworkError(failure)) return CONNECTION_LOST;
  // A browser's DOMException is not always an `Error`.
  if ((failure as { name?: unknown } | null | undefined)?.name === 'AbortError')
    return 'The game took too long to answer. Try again.';
  if (!(failure instanceof Error)) return TRY_AGAIN;
  if (failure.name === 'SpellAreaCancelledError') return failure.message;
  // By name: many suites mock the executor module without its classes.
  if (failure.name !== 'CombatIntentRefusedError') return TRY_AGAIN;
  const { status, details } = failure as Error & {
    status?: number;
    details?: { reason?: string };
  };
  if (details?.reason === 'encounter_ended') return FIGHT_OVER;
  if ((status ?? 0) >= 500 || details?.reason === 'COMBAT_INTENT_SCHEMA_REJECTED') return TRY_AGAIN;
  // Its message has the id of the caster and the list of the board.
  if (details?.reason === 'caster_not_on_map')
    return 'The board does not show you now. Reload the page, then cast it again.';
  return plainRefusal(failure.message);
}
