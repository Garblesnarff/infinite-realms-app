/**
 * The dead ledger wins over remembered prose (#2177).
 *
 * The engine killed Dutch and 37 seconds later the memory extraction saved "Dutch Pellam, the
 * victor of the duel, is alive", because extraction reads only the DM's prose. This is the one
 * rule that says whether a memory contradicts an engine death. A memory that does is saved
 * marked as superseded and no read returns it. Pure text in, verdict out.
 */
import { CREATURES } from '../../../../shared/journal-person-words.js';

/** Words in front of a name that are a title, so the word after is the one people use. */
const TITLES = new Set(
  `the a an old young elder sir lady lord dame captain sergeant marshal brother sister mother
  father master mistress doctor king queen prince princess`.split(/\s+/),
);

/** Single words that name a kind of creature or a job, not one person. */
const KINDS = new Set(
  `guard bandit thug cultist soldier scout knight priest mage acolyte commoner noble spy assassin
  berserker veteran pirate raider brute archer mercenary sailor villager stranger figure`.split(
    /\s+/,
  ),
);

/** A sentence that says the death, or speaks of what is left, agrees with the ledger. */
const AGREES_WITH_DEATH =
  /\b(?:died|dies|dead|death|killed|slain|body|corpse|buried|burial|grave|in the ground|fell to|funeral|mourn\w*|lifeless|no longer|not alive)\b/i;

/** What only a living creature does or is, in the present. */
const LIVING =
  /\b(?:alive|survives|survived|victor|victorious|winner|wins|won|present|missing|wounded|injured|waits|waiting|stands|standing|sits|sitting|watches|watching|says|speaks|warns|offers|asks|tells|demands|grins|grinning|smiles|smiling|laughs|laughing|nods|steps|returns|arrives|enters|dodges|attacks|strikes|swings|challenges|accepts|(?:is|remains) (?:now |still )?(?:at|in|on|here|there|near|beside))\b/i;

/** Where the sentence moves to another subject. */
const NEW_SUBJECT =
  /\b(?:[Ww]here|[Ww]hen|[Ww]hile|[Aa]s|[Aa]fter|[Bb]efore|[Uu]ntil)\b|\b(?:and|but) (?=\p{Lu})|;|, (?:and|but) /u;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isKind = (word: string): boolean => CREATURES.has(word) || KINDS.has(word);

/**
 * The spellings that mean this one person: the full name and, for a longer name, the first word
 * that is not a title. A creature or job ("goblin 2", "bandit captain", "giant rat") has none.
 */
export function deadPersonSpellings(name: string): string[] {
  const lower = name.trim().toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.some((word) => CREATURES.has(word) || /\d/.test(word))) return [];
  if (words.every((word) => TITLES.has(word) || isKind(word))) return [];
  const first = words.find((word) => !TITLES.has(word));
  if (words.length === 1 || !first || first.length < 3 || isKind(first)) return [lower];
  return [lower, first];
}

/** True when the sentence gives the dead person a living state or act. */
function sentenceRevives(sentence: string, spellings: string[]): boolean {
  if (AGREES_WITH_DEATH.test(sentence)) return false;
  for (const spelling of spellings) {
    const found = new RegExp(`(?<![\\p{L}])${escapeRegExp(spelling)}(?![\\p{L}])`, 'giu');
    for (const match of sentence.matchAll(found)) {
      // A name is written with a capital; "a thug" and "the grace" are not this person.
      if (match[0][0] !== match[0][0]!.toUpperCase()) continue;
      const after = sentence.slice(match.index + match[0].length);
      // "Aldous's warning" is about something of theirs, which outlives them.
      if (/^['’]s\b/.test(after)) continue;
      if (LIVING.test(after.split(NEW_SUBJECT)[0]!)) return true;
      const before = sentence.slice(0, match.index);
      if (/\b(?:victor|winner)\b[^,.]*\b(?:is|was)\s+$/i.test(before)) return true;
    }
  }
  return false;
}

const sentencesOf = (content: string): string[] => content.split(/(?<=[.!?])\s+|\n+/);

/** The text without the sentences that revive a ledger-dead person ('' when none is left). */
export function withoutRevivingSentences(content: string, deadNames: readonly string[]): string {
  const spellings = deadNames.flatMap(deadPersonSpellings);
  if (spellings.length === 0) return content;
  const sentences = sentencesOf(content);
  const kept = sentences.filter(
    (sentence) => !sentenceRevives(sentence.replace(/"[^"]*"|“[^”]*”/g, ' '), spellings),
  );
  return kept.length === sentences.length ? content : kept.join(' ').trim();
}

export function contradictsLedgerDeath(content: string, deadNames: readonly string[]): boolean {
  return withoutRevivingSentences(content, deadNames) !== content;
}
