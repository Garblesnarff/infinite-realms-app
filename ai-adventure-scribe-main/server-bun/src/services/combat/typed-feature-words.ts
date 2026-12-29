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

const LEAD = /^i(?:'ll| will|'m going to| am going to| want to| try to)? /;
const RAGE =
  /^(?:rage|start raging|start to rage|use (?:my )?rage|(?:enter|fly into|go into) (?:a |my )?rage)$/;
const NAMED = /^(?:use (?:my )?)?(action surge|divine sense)$/;
const CUNNING = [
  /^use (?:my )?(?:cunning|bonus) action to (dash|disengage|hide)$/,
  /^(dash|disengage|hide) (?:as a|with my|using my) (?:bonus|cunning) action$/,
];
/** Movement words after Dash or Disengage: the turn stays open, and the player moves. */
const PLACE = "(?:back|away|forward|ahead|onward|off|(?:to|towards?|behind|past) [a-z0-9' -]+)";
const MOVE_ACTION = new RegExp(`^(dash|disengage)(?: ${PLACE})?$`);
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

function readIntent(clause: string): TypedFeatureIntent | null {
  if (RAGE.test(clause)) return { type: 'rage' };
  const named = NAMED.exec(clause)?.[1];
  if (named) return { type: named === 'action surge' ? 'action_surge' : 'divine_sense' };
  for (const pattern of CUNNING) {
    const mode = pattern.exec(clause)?.[1];
    if (mode) return { type: 'cunning_action', mode: mode as 'dash' | 'disengage' | 'hide' };
  }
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
  if (!text || text.length > MAX_LENGTH || /["“”?]/.test(text)) return null;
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
