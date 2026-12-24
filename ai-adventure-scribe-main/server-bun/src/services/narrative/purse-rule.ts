/**
 * The engine's purse wins over remembered money (#2176, #2177). A memory that says what the
 * hero holds now ("short on coin", "has 4 gp") goes stale with the next payment and then sits
 * in the DM prompt beside the engine's own GOLD line. Prices, rewards and past payments are not
 * the purse and stay. Pure text in, verdict out.
 */
import { deadPersonSpellings } from '../../../../shared/dead-person-spellings.js';

const UNITS = 'one|two|three|four|five|six|seven|eight|nine';
const TENS = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const TEENS = 'ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen';
const SMALL = `(?:(?:${TENS})(?:[- ](?:${UNITS}))?|${TEENS}|${UNITS})`;
/** "two dozen", "four hundred and fifty", "half a dozen". */
const LARGE = `(?:(?:half a|a few|a|${SMALL}) )?(?:hundred|dozen|thousand)(?: and ${SMALL})?`;
const NUMBER = `(?:\\d[\\d,]*|${LARGE}|${SMALL}|a few|a handful of|several)`;
/** "gold ring" and "silver dagger" are things, not money. */
const THING =
  'rings?|chains?|lockets?|keys?|idols?|statues?|cups?|necklaces?|amulets?|daggers?|dragons?|bars?';
const COIN = `(?:gp|sp|cp|(?:gold|silver|copper)(?:\\s+(?:pieces?|coins?))?(?!\\s+(?:${THING})\\b)|coins?)`;
/** Money that is owed, promised or offered is not in the purse. */
const NOT_IN_HAND =
  '(?:owed|due|promised|offered|on offer|unpaid|(?:of|in) (?:debts?|credit|rewards?|bount(?:y|ies)))';
const AMOUNT = `${NUMBER}\\s*${COIN}\\b(?!\\s+${NOT_IN_HAND}\\b)`;
const MONEY = '(?:coins?|gold|money|funds|silver)';
const HOLDS =
  '(?:has|have|holds|holding|carries|carrying|possesses|owns|is down to|are down to|is left with|are left with)';
const POOR = `(?:(?:short (?:on|of)|low on|out of|running low on)\\s+${MONEY}|(?:has|have)\\s+no\\s+${MONEY}|penniless|cannot afford|can['’]t afford)`;

/** Words that may sit around HOLDS. Any other word changes what is held or who holds it. */
const HOW =
  '(?:only|just|now|still|barely|currently|exactly|about|a mere|a total of|(?:her|his|their|your|the) last|last)';
/** "left" counts at the end of a claim: "50 gp left unpaid" is a debt. */
const CLAIM_END = '(?=\\s*(?:$|[.!?,;]|in (?:the |your |her |his |their )?(?:purse|pouch|pocket)))';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Read only against a whole sentence: a line that is nothing but what is held. */
const WHOLE_LINE = [
  // "Four gold pieces left".
  new RegExp(`^\\s*(?:only\\s+)?${AMOUNT}\\s+(?:left|remaining)${CLAIM_END}`, 'i'),
  new RegExp(`^\\s*(?:only\\s+)?${AMOUNT}\\s*\\.?\\s*$`, 'i'),
  new RegExp(`^\\s*(?:short on|low on|out of)\\s+${MONEY}\\b`, 'i'),
];

function patternsFor(heroNames: readonly string[]): RegExp[] {
  const names = heroNames.flatMap((name) => deadPersonSpellings(name)).map(escapeRegExp);
  const hero = `\\b(?:${['the player', 'player', 'the party', 'party', 'the hero', 'you', ...names].join('|')})`;
  const owner = `\\b(?:${['the player', 'the party', 'the hero', ...names].join('|')})['’]s|\\b(?:your|the party['’])`;
  return [
    // "The player has only 4 gp", "Brisa is down to four gold pieces".
    new RegExp(`${hero}\\s+(?:${HOW}\\s+){0,2}${HOLDS}\\s+(?:${HOW}\\s+){0,2}${AMOUNT}`, 'i'),
    // "The player is short on coin".
    new RegExp(`${hero}\\b[^.!?]{0,30}?\\b${POOR}`, 'i'),
    // "Brisa's purse holds 4 gp", "the player's purse is nearly empty".
    new RegExp(
      `(?:${owner})\\s+(?:coin\\s+)?(?:purse|pouch)\\b[^.!?]{0,30}?(?:${AMOUNT}|\\b(?:empty|light|thin)\\b)`,
      'i',
    ),
    // "4 gp to their name".
    new RegExp(`${AMOUNT}\\s+to (?:your|their|his|her) name\\b`, 'i'),
  ];
}

/** Where one sentence starts a second claim: ", and Brisa has 2 gp". */
const CLAUSE_BREAK = /(?:,|;)?\s+(?:and|but)\s+(?=\p{Lu}|the |you |your )|;\s+/u;

/** The sentence without its purse clauses, so a price beside them stays. */
function withoutPurseClauses(sentence: string, patterns: RegExp[]): string {
  if (WHOLE_LINE.some((pattern) => pattern.test(sentence))) return '';
  const clauses = sentence.split(CLAUSE_BREAK);
  const kept = clauses.filter((clause) => !patterns.some((pattern) => pattern.test(clause)));
  if (kept.length === clauses.length) return sentence;
  const rest = kept.join('; ').replace(/[,;.!?\s]+$/, '');
  return rest && `${rest}.`;
}

/** The text without the claims about what the hero holds ('' when none is left). */
export function withoutPurseSentences(content: string, heroNames: readonly string[]): string {
  const patterns = patternsFor(heroNames);
  const sentences = content.split(/(?<=[.!?])\s+|\n+/);
  const kept = sentences.map((sentence) => withoutPurseClauses(sentence, patterns));
  return kept.every((sentence, i) => sentence === sentences[i])
    ? content
    : kept.filter(Boolean).join(' ').trim();
}
