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

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const nameWords = (name: string | null | undefined): string[] =>
  wordsOf((name ?? '').replace(/^the\s+/i, ''));

/** From "Lay on Hands" to the next action. "And lay my hand on", "and a prayer" are still this one. */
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
    if (isNext && !/^(?:an?|my|the)\b|\bhands?\b/i.test(clause)) break;
    joiners = '';
  }
  return pieces.slice(0, end).join('');
}

/** The participant the words are for: the hero when they name nobody, null when they do not say who. */
export function layOnHandsTarget<P extends { name?: string | null }>(
  playerInput: string,
  participants: readonly P[],
  hero: P,
): P | null {
  const at = playerInput.search(PHRASE);
  const isNameWord = (word: string): boolean =>
    participants.some(({ name }) => nameWords(name).includes(word.toLowerCase()));
  // The reader takes no name after "the".
  const after = restOfAction(playerInput.slice(at)).replace(
    /\bthe\s+(?:dead\s+)?(?=([\p{L}\p{N}]+))/giu,
    (article, word: string) => (isNameWord(word) ? '' : article),
  );
  const before = playerInput.slice(0, at).replace(/^[\s\S]*[.!?;]/, '');

  /**
   * The participants whose full name these words start with, and of those the longest: "the dire
   * wolf" is not the Wolf, and "Goblin 1" is not Goblin 10. Two with one name are both returned.
   */
  const named = (text: string): P[] => {
    const words = wordsOf(text.slice(0, 200));
    const lengthOf = ({ name }: P): number => {
      const own = nameWords(name);
      return own.every((word, index) => word === words[index]) ? own.length : 0;
    };
    const longest = Math.max(0, ...participants.map(lengthOf));
    return longest ? participants.filter((participant) => lengthOf(participant) === longest) : [];
  };

  // The words after "Lay on Hands" say it, and only when they do not, those before it.
  for (const text of [after, before + after]) {
    if (/\b(?:heal|on|to|upon)\s+(?:myself|me|themselves)\b/i.test(text)) return hero;
    // "To heal Mira", "I heal the orc with Lay on Hands": the reader knows only "on" and "to".
    const healed = named(/\bheal\s+(?:the\s+)?(?:dead\s+)?(.+)/is.exec(text)?.[1] ?? '');
    if (healed.length === 1) return healed[0]!;
    const declared = detectDeclaredLayOnHands(text);
    if (!declared || declared.targetIsSelf) continue;
    const place = text.search(new RegExp(String.raw`\b(?:on|to|upon)\s+${declared.target}`, 'i'));
    const byName = named(text.slice(place).replace(/^\w+\s+/, ''));
    if (byName.length === 1) return byName[0]!;
    const want = declared.target.toLowerCase();
    const matches = participants.filter(({ name }) => {
      const own = (name ?? '').toLowerCase().trim();
      return own === want || own.includes(want) || want.includes(own);
    });
    return matches.length === 1 ? matches[0]! : null;
  }
  return hero;
}
