/**
 * #2261: a class feature or a bonus action that the player types in a fight ("I rage", "I use Cunning
 * Action to hide"). The storyteller's action list has none of them, so the words are read here and
 * resolve through the intent that the button under More sends.
 *
 * The whole message has to be the declaration. Rage alone may stand before something else ("I rage
 * and attack the goblin"): it takes only the bonus action, and the rest stays the storyteller's.
 */
import { looksLikeCombatIntent } from '../../../../shared/combat-intent-prefilter.js';

export type TypedFeatureIntent =
  | { type: 'rage' | 'action_surge' | 'divine_sense' | 'dash' | 'disengage' }
  | { type: 'cunning_action'; mode: 'dash' | 'disengage' | 'hide' }
  | { type: 'flexible_casting'; direction: 'create' | 'convert'; slotLevel: number };

export interface TypedFeature {
  intent: TypedFeatureIntent;
  /** The message says more than the feature. */
  more: boolean;
}

/** No declaration of one feature is longer. */
const MAX_LENGTH = 160;

/** "I rage, if he moves", "I want to rage, but I hold it back", "I rage. No, wait": nothing is declared. */
const TAKEN_BACK =
  /\b(?:not|never|no|but|if|when|unless|until|before|after|once|soon|next|later|kidding|joking|instead|would|could|should|might|almost|hold|wait)\b|n't\b|["“”?]/;

const LEAD = /^i(?:'ll| will|'m going to| am going to| want to| try to)? /;
const RAGE =
  /^(?:rage|start raging|start to rage|use (?:my )?rage|(?:enter|fly into|go into) (?:a |my )?rage)$/;
const NAMED = /^(?:use (?:my )?)?(action surge|divine sense)$/;
/** Movement words after Dash or Disengage: the turn stays open, and the player moves. */
const PLACE =
  "(?:back|away|forward|ahead|onward|off|(?:to|towards?|behind|past) [a-z0-9' -]{1,60})";
const MOVE_ACTION = new RegExp(
  `^(?:(?:take|use) (?:the |my )?)?(dash|disengage)(?: action)?(?: ${PLACE})?$`,
);
const BONUS_FIRST = /^use (?:my )?(?:cunning|bonus) action to /;
const BONUS_LAST = / (?:as a|with a|with my|using my) (?:bonus|cunning) action$/;
const BONUS_MODE = new RegExp(`^(dash|disengage|hide)(?: ${PLACE})?$`);
const THEN_MOVES = new RegExp(`^(?:step|move|walk|run|back|go) ${PLACE}$`);

const SLOT =
  '(?:a |an |my |one )?(\\d(?:st|nd|rd|th)|first|second|third|fourth|fifth)[ -]level (?:spell )?slot';
const CREATE = [
  new RegExp(`^(?:use (?:my )?flexible casting to )?(?:make|create) ${SLOT}$`),
  new RegExp(`^(?:turn|convert) (?:my )?sorcery points into ${SLOT}$`),
];
const CONVERT = new RegExp(
  `^(?:use (?:my )?flexible casting to )?(?:turn|convert) ${SLOT} into (?:sorcery )?points$`,
);
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth'];
const levelOf = (word: string): number => ORDINALS.indexOf(word) + 1 || Number.parseInt(word, 10);

function readIntent(said: string): TypedFeatureIntent | null {
  const clause = said.replace(BONUS_FIRST, '').replace(BONUS_LAST, '');
  if (RAGE.test(clause)) return { type: 'rage' };
  if (clause !== said) {
    const mode = BONUS_MODE.exec(clause)?.[1];
    return mode ? { type: 'cunning_action', mode: mode as 'dash' | 'disengage' | 'hide' } : null;
  }
  const named = NAMED.exec(clause)?.[1];
  if (named) return { type: named === 'action surge' ? 'action_surge' : 'divine_sense' };
  const moveAction = MOVE_ACTION.exec(clause)?.[1];
  if (moveAction) return { type: moveAction as 'dash' | 'disengage' };
  for (const pattern of CREATE) {
    const level = pattern.exec(clause)?.[1];
    if (level) return { type: 'flexible_casting', direction: 'create', slotLevel: levelOf(level) };
  }
  const spent = CONVERT.exec(clause)?.[1];
  return spent
    ? { type: 'flexible_casting', direction: 'convert', slotLevel: levelOf(spent) }
    : null;
}

export function readTypedFeature(playerInput: string): TypedFeature | null {
  const text = playerInput.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (!text || text.length > MAX_LENGTH || TAKEN_BACK.test(text)) return null;
  // "Rage, Mira!" is an order to a friend.
  if (!/^i\b/.test(text) && text.includes(',')) return null;
  const [first] = text.split(/[.!;,]| and | then /);
  const intent = readIntent(first.replace(LEAD, '').trim());
  if (!intent) return null;
  const rest = text
    .slice(first.length)
    .replace(/^(?:[.!;, ]|and |then |i )+/, '')
    .replace(/[.! ]+$/, '');
  if (!rest) return looksLikeCombatIntent(first) ? null : { intent, more: false };
  if (intent.type === 'rage') return { intent, more: true };
  const onlyMoves = MOVE_ACTION.test(first.replace(LEAD, '').trim()) && THEN_MOVES.test(rest);
  return onlyMoves && !looksLikeCombatIntent(text) ? { intent, more: false } : null;
}
