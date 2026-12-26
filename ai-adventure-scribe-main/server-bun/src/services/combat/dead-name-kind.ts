/**
 * #2373: a dead person stays dead, a kind of creature can come again. The ledger stores a death by
 * name only, so after one dead "Goblin" no goblin could fight for the rest of the adventure.
 *
 * `nameReadsAsPerson` cannot judge this: it calls every word it does not know a person, which is
 * right for sizing (nobody is cloned) and wrong here ("Hollow Warden", "Knife Cook" would stay
 * dead). Here the adventure's own cast decides first, and a name nobody can place is `unsure`:
 * the fight is then offered, because a fight that cannot start is the worse fault.
 */
import { monsterKeyTokens, normalizeMonsterKey } from './monster-key.js';
import { CREATURE_KIND_NOUNS, PERSON_TITLES } from '../../../../shared/creature-name-kind.js';
import { CREATURES, PERSON_ROLES } from '../../../../shared/journal-person-words.js';

export type DeadNameKind = 'person' | 'kind' | 'unsure';

/** Who the adventure names, by normalized name. */
export interface StoryNames {
  /** The main cast: each entry is one person, whatever the name looks like ("The Sour Knight"). */
  mainCast: ReadonlySet<string>;
  /** Minor cast: persons ("Mina") beside kinds ("Town Guard", "Registry Clerks"). */
  minorCast: ReadonlySet<string>;
  creatures: ReadonlySet<string>;
}

/** "Pepper King (Crime Lord)" is the Pepper King. */
export const storyNameKey = (name: string): string =>
  normalizeMonsterKey(name.replace(/\([^)]*\)/g, ' '));

const isKindNoun = (word: string): boolean =>
  CREATURE_KIND_NOUNS.has(word) || CREATURES.has(word) || PERSON_ROLES.has(word);

const isKindWord = (word: string): boolean =>
  isKindNoun(word) ||
  isKindNoun(word.replace(/s$/, '')) ||
  isKindNoun(word.replace(/es$/, '')) ||
  isKindNoun(word.replace(/ves$/, 'f'));

/** Titles that kinds carry as well: "Elder Wyrm", "Grand Cultist", "Mother Spider". */
const LOOSE_TITLES = new Set(
  'elder grand master mother father king queen judge general chef count'.split(' '),
);

export function deadNameKind(name: string, story: StoryNames): DeadNameKind {
  const key = storyNameKey(name);
  if (!key) return 'unsure';
  if (story.mainCast.has(key)) return 'person';
  // Combat numbers a kind ("Goblin 2"), never a person.
  if (/\s\d+$/.test(name.trim())) return 'kind';
  const words = monsterKeyTokens(name.replace(/\([^)]*\)/g, ' '));
  const titled = words.length > 1 && PERSON_TITLES.has(words[0]!);
  // "Captain Hale", "Snout the Tinker"
  if (titled && !LOOSE_TITLES.has(words[0]!)) return 'person';
  if (words.length > 2 && words[1] === 'the') return 'person';
  if (isKindWord(words.at(-1)!)) return 'kind';
  if (story.minorCast.has(key)) return 'person';
  if (story.creatures.has(key)) return 'kind';
  return titled ? 'person' : 'unsure';
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const COUNTED = '(?:another|one more|second|third|fourth|two|three|four|five|six|several|\\d+)';

/** The words bring in one more of this name: "a Registry Runner", "two more Clerks". */
export function proseBringsAnother(prose: string, name: string): boolean {
  const own = escapeRegExp(name.trim());
  return new RegExp(
    `(?<!\\p{L})(?:an?\\s+${own}(?!\\p{L})|${COUNTED}\\s+(?:\\p{Ll}+\\s+)?${own}|${own}e?s(?!\\p{L}))`,
    'iu',
  ).test(prose);
}

/**
 * The words use an unplaced name as one person's own name: "Mara Vell lunges", never "the Mara
 * Vell" or "a knife cook". One word alone says nothing, because any sentence starts with a capital.
 */
export function proseNamesOnePerson(prose: string, name: string): boolean {
  const own = name.trim();
  if (!/^\p{Lu}\S*(?:\s+\p{Lu}\S*)+$/u.test(own)) return false;
  const uses = new RegExp(`(?<!\\p{L})${escapeRegExp(own)}(e?s(?!\\p{L}))?(?!\\p{L})`, 'giu');
  let bare = false;
  for (const use of prose.matchAll(uses)) {
    if (use[1] || !use[0].startsWith(own)) return false;
    const before = prose.slice(0, use.index);
    if (
      /(?<!\p{L})(?:the|an?|this|that|these|those|each|every|other|another|\d+)\s+(?:\p{Ll}+\s+)?$/iu.test(
        before,
      )
    )
      return false;
    if (/^\s+\d/.test(prose.slice(use.index + use[0].length))) return false;
    bare = true;
  }
  return bare;
}

const lastWordOf = (name: string): string =>
  escapeRegExp(
    name
      .trim()
      .replace(/\s+\d+$/, '')
      .split(/\s+/)
      .at(-1) ?? '',
  );

/** The player means the body that lies there: "the dead goblin", "the goblin's corpse". */
export function speaksOfBody(words: string, name: string): boolean {
  const own = lastWordOf(name);
  if (!own) return false;
  return new RegExp(
    `(?<!\\p{L})(?:(?:dead|slain|fallen|lifeless|killed)\\s+(?:\\p{L}+\\s+)?${own}|` +
      `(?:corpse|body|remains)\\s+of\\s+(?:the\\s+|that\\s+)?(?:\\p{L}+\\s+)?${own}|` +
      `${own}(?:['’]?s?['’]?)\\s+(?:dead\\s+)?(?:corpse|body|remains))(?!\\p{L})`,
    'iu',
  ).test(words);
}

// "The goblin remains on its feet" and "throws its body at you" are a living goblin's.
const SAYS_DEAD =
  /(?<!\p{L})(?:dead|died|dies|corpse|lifeless|slain|killed|body\s+of|(?<=['’]s?\s)(?:body|remains))(?!\p{L})/iu;

/**
 * What the last DM message says of a kind that has died: `standing` when a sentence names it
 * without its death, `body` when every sentence that names it speaks of the death, else null.
 */
export function kindInNarration(narration: string, name: string): 'standing' | 'body' | null {
  const own = lastWordOf(name);
  if (!own) return null;
  const named = new RegExp(`(?<!\\p{L})${own}(?:e?s)?(?!\\p{L})`, 'iu');
  const sentences = narration.split(/(?<=[.!?])\s+|\n+/).filter((line) => named.test(line));
  if (sentences.length === 0) return null;
  return sentences.every((line) => SAYS_DEAD.test(line)) ? 'body' : 'standing';
}
