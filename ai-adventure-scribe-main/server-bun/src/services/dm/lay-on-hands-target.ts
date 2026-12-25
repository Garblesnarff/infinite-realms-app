/**
 * Whom a typed Lay on Hands is for (#2306): the reader of #712, stopped at the start of the next
 * action. "I use Lay on Hands and run to Orc" is for the hero, "Lay on Hands for 5 on Mira" for Mira.
 *
 * @module server/services/dm/lay-on-hands-target
 */
import { isPlainMove } from '../../tactical/declared-heal.js';
import { startsStrike } from '../../tactical/player-attack-input.js';
import { detectDeclaredLayOnHands } from '../combat/combat-intent-gate.js';

const PHRASE = /\blay\s+on\s+hands\b/i;
/** "Give the orc a kick" is no healing, "give the orc 5 points" is. */
const HEALING = String.raw`(?:heal|cure|restore|(?:give|transfer)(?=[^.!?;,]{0,80}(?:\b|\d)(?:points?|hp|health|healing)\b))`;
/** What a clause starts with that tells more of the healing, and is no next action. */
const SAME_ACTION = new RegExp(
  String.raw`^(?:an?|my|the)\b|^(?:i\s+)?${HEALING}\b|\bhands?\b`,
  'i',
);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const nameWords = (name: string | null | undefined): string[] =>
  wordsOf((name ?? '').replace(/^the\s+/i, ''));

/** From "Lay on Hands" to the next action. "And restore 5 hp to", "and a prayer" are still this one. */
function restOfAction(text: string): string {
  const pieces = text.split(/([.!?;,]|\s(?:and|then)\b)/i);
  let end = 1;
  let joiners = '';
  for (; end < pieces.length; end += 2) {
    const clause = (pieces[end + 1] ?? '').trim();
    joiners += pieces[end]!.toLowerCase();
    if (/[.!?;]/.test(joiners)) break;
    // ", then": the clause comes after the second one.
    if (!clause) continue;
    // "Run to Orc" is a move, whoever stands there.
    const isNext =
      joiners !== ',' ||
      /^(?:i|we)\b/i.test(clause) ||
      startsStrike(clause) ||
      isPlainMove(clause.replace(/\s(?:on|to|upon)\s[\s\S]*/i, ''));
    if (isNext && !SAME_ACTION.test(clause)) break;
    joiners = '';
  }
  return pieces.slice(0, end).join('');
}

/** The participant the words are for: the hero when they name nobody, null when they do not say who. */
export function layOnHandsTarget<P extends { name?: string | null; participantType: string }>(
  playerInput: string,
  participants: readonly P[],
  hero: P,
): P | null {
  const at = playerInput.search(PHRASE);
  const withWord = (word: string): P[] =>
    participants.filter(({ name }) => nameWords(name).includes(word.toLowerCase()));
  // The reader takes no name after "the".
  const after = restOfAction(playerInput.slice(at)).replace(
    /\bthe\s+(?:dead\s+)?(?=([\p{L}\p{N}]+))/giu,
    (article, word: string) => (withWord(word).length ? '' : article),
  );
  const before = playerInput.slice(0, at).replace(/^[\s\S]*[.!?;]/, '');

  /**
   * The participants whose full name these words start with, and of those the longest: "the dire
   * wolf" is not the Wolf, and "Goblin 1" is not Goblin 10. Two with one name are both returned.
   */
  const named = (words: readonly string[]): P[] => {
    const lengthOf = ({ name }: P): number => {
      const own = nameWords(name);
      return own.every((word, index) => word === words[index]) ? own.length : 0;
    };
    const longest = Math.max(0, ...participants.map(lengthOf));
    return longest ? participants.filter((participant) => lengthOf(participant) === longest) : [];
  };

  /** "I run to Mira and use Lay on Hands on her": the one ally named before, by name or a part of it. */
  const allyBefore = (): P | null => {
    const words = wordsOf(before);
    const found = new Set<P>();
    for (let index = 0; index < words.length; index += 1) {
      const inFull = named(words.slice(index, index + 9));
      const ones = inFull.length || words[index]!.length < 4 ? inFull : withWord(words[index]!);
      for (const one of ones) if (one !== hero && one.participantType === 'player') found.add(one);
      // "Dire Wolf" does not name the Wolf too.
      if (inFull.length) index += nameWords(inFull[0]!.name).length - 1;
    }
    return found.size === 1 ? [...found][0]! : null;
  };

  // The words after "Lay on Hands" say it, and only when they do not, those before it.
  let isUnclear = false;
  for (const text of [after, before + after]) {
    if (/\b(?:heal|on|to|upon)\s+(?:myself|me|themselves)\b/i.test(text)) return hero;
    const declared = detectDeclaredLayOnHands(text);
    const target = declared?.targetIsSelf ? '' : (declared?.target ?? '').toLowerCase();
    // "Give Orc a shove and use Lay on Hands" is another action, "I heal the orc with" is not.
    const verb = text === after ? HEALING : '(?:heal|cure)';
    const places = new RegExp(
      String.raw`\b(?:(on|to|upon)|${verb}(?:\s+the)?(?:\s+dead)?)\s+(?=\S)`,
      'gi',
    );
    let isRead = false;
    for (const place of text.matchAll(places)) {
      const rest = text.slice(place.index + place[0].length, place.index + place[0].length + 200);
      if (/^(?:him|her|them)\b/i.test(rest)) return allyBefore();
      const byName = named(wordsOf(rest));
      if (byName.length === 1) return byName[0]!;
      if (!target || isRead || !place[1] || !rest.toLowerCase().startsWith(target)) continue;
      isRead = true;
      const matches = participants.filter(({ name }) => {
        const own = (name ?? '').toLowerCase().trim();
        return own === target || own.includes(target) || target.includes(own);
      });
      if (matches.length) return matches.length === 1 ? matches[0]! : null;
      isUnclear = true;
    }
  }
  return isUnclear ? null : hero;
}
