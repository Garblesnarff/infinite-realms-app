/**
 * The dead ledger wins over remembered prose (#2177).
 *
 * The engine killed Dutch and 37 seconds later the memory extraction saved "Dutch Pellam, the
 * victor of the duel, is alive", because extraction reads only the DM's prose. This is the one
 * rule that says whether a memory contradicts an engine death. A memory that does is saved
 * marked as superseded and no read returns it. Pure text in, verdict out.
 */
import { deadPersonSpellings } from '../../../../shared/dead-person-spellings.js';

/** A sentence that says the death, or speaks of what is left, agrees with the ledger. */
const AGREES_WITH_DEATH =
  /\b(?:died|dies|dead|death|killed|slain|body|corpse|buried|burial|grave|in the ground|fell to|funeral|mourn\w*|lifeless|no longer|not alive)\b/i;

/** What only a living creature does or is, in the present. */
const LIVING =
  /\b(?:alive|survives|survived|victor|victorious|winner|wins|won|present|missing|wounded|injured|waits|waiting|stands|standing|sits|sitting|watches|watching|says|speaks|warns|offers|asks|tells|demands|grins|grinning|smiles|smiling|laughs|laughing|nods|steps|returns|arrives|enters|dodges|attacks|strikes|swings|challenges|accepts|(?:is|remains) (?:now |still )?(?:at|in|on|here|there|near|beside))\b/i;

/** Where the sentence moves to another subject. "bloodied and alive" stays one subject. */
const NEW_SUBJECT =
  /\b(?:[Ww]here|[Ww]hen|[Ww]hile|[Aa]s|[Aa]fter|[Bb]efore|[Uu]ntil)\b|\b(?:and|but) (?=\p{Lu}|(?:the|a|an|he|she|they|his|her|their|its) )|\bthat (?=(?:his|her|their) )|;|, (?:and|but) /u;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when the sentence gives the dead person a living state or act. */
function sentenceRevives(sentence: string, spellings: string[]): boolean {
  if (AGREES_WITH_DEATH.test(sentence)) return false;
  for (const spelling of spellings) {
    const found = new RegExp(`(?<![\\p{L}])${escapeRegExp(spelling)}(?![\\p{L}])`, 'giu');
    for (const match of sentence.matchAll(found)) {
      // A name is written with a capital; "a thug" and "the grace" are not this person.
      if (match[0][0] !== match[0][0]!.toUpperCase()) continue;
      const after = sentence.slice(match.index + match[0].length);
      // "Aldous Vane" is not the first name of "Aldous Crane", known to the game or not.
      if (!spelling.includes(' ') && /^ \p{Lu}\p{Ll}/u.test(after)) continue;
      // "Dutch Pellam is gone" says it of this name; "the lantern is gone" does not.
      if (/^\s+(?:is|has) gone\b/i.test(after)) continue;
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
export function withoutRevivingSentences(
  content: string,
  deadNames: readonly string[],
  knownNames: readonly string[] = [],
): string {
  const spellings = deadNames.flatMap((name) => deadPersonSpellings(name, knownNames));
  if (spellings.length === 0) return content;
  const sentences = sentencesOf(content);
  const kept = sentences.filter(
    (sentence) => !sentenceRevives(sentence.replace(/"[^"]*"|“[^”]*”/g, ' '), spellings),
  );
  return kept.length === sentences.length ? content : kept.join(' ').trim();
}
