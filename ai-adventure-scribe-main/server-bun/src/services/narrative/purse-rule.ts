/**
 * The engine's purse wins over remembered money (#2176, #2177). A memory that says what the
 * hero holds now ("short on coin", "has 4 gp") goes stale with the next payment and then sits
 * in the DM prompt beside the engine's own GOLD line. Prices, rewards and past payments are not
 * the purse and stay. Pure text in, verdict out.
 */
import { deadPersonSpellings } from '../../../../shared/dead-person-spellings.js';

const NUMBER =
  '(?:\\d[\\d,]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|hundred|a few|a handful of|several)';
/** "gold ring" and "silver dagger" are things, not money. */
const THING =
  'rings?|chains?|lockets?|keys?|idols?|statues?|cups?|necklaces?|amulets?|daggers?|dragons?|bars?';
const COIN = `(?:gp|sp|cp|(?:gold|silver|copper)(?:\\s+(?:pieces?|coins?))?(?!\\s+(?:${THING})\\b)|coins?)`;
const AMOUNT = `${NUMBER}\\s*${COIN}\\b`;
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

function patternsFor(heroNames: readonly string[]): RegExp[] {
  const names = heroNames.flatMap((name) => deadPersonSpellings(name)).map(escapeRegExp);
  const hero = `\\b(?:${['the player', 'player', 'the party', 'party', 'the hero', 'you', ...names].join('|')})`;
  const owner = `\\b(?:${['the player', 'the party', 'the hero', ...names].join('|')})['’]s|\\b(?:your|the party['’])`;
  return [
    // "The player has only 4 gp", "Brisa is down to four gold pieces".
    new RegExp(`${hero}\\s+(?:${HOW}\\s+){0,2}${HOLDS}\\s+(?:${HOW}\\s+){0,2}${AMOUNT}`, 'i'),
    // "The player is short on coin".
    new RegExp(`${hero}\\b[^.!?]{0,30}?\\b${POOR}`, 'i'),
    new RegExp(`^\\s*(?:short on|low on|out of)\\s+${MONEY}\\b`, 'i'),
    // "Brisa's purse holds 4 gp", "the player's purse is nearly empty".
    new RegExp(
      `(?:${owner})\\s+(?:coin\\s+)?(?:purse|pouch)\\b[^.!?]{0,30}?(?:${AMOUNT}|\\b(?:empty|light|thin)\\b)`,
      'i',
    ),
    // "Four gold pieces left", "4 gp to their name".
    new RegExp(
      `${AMOUNT}\\s+(?:(?:left|remaining)${CLAIM_END}|to (?:your|their|his|her) name\\b)`,
      'i',
    ),
    // A line that is only an amount reads as what is held.
    new RegExp(`^\\s*(?:only\\s+)?${AMOUNT}\\s*\\.?\\s*$`, 'i'),
  ];
}

/** The text without the sentences that state what the hero holds ('' when none is left). */
export function withoutPurseSentences(content: string, heroNames: readonly string[]): string {
  const patterns = patternsFor(heroNames);
  const sentences = content.split(/(?<=[.!?])\s+|\n+/);
  const kept = sentences.filter((sentence) => !patterns.some((pattern) => pattern.test(sentence)));
  return kept.length === sentences.length ? content : kept.join(' ').trim();
}
