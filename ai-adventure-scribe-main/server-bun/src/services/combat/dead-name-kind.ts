/**
 * #2373: a dead person stays dead, a kind of creature can come again. The ledger stores a death by
 * name only, so after one dead "Goblin" no goblin could fight for the rest of the adventure.
 *
 * What the adventure says decides first: its main cast, its bestiary, its minor cast. For a name
 * that is still open, the story's own words decide: "Anna Smith draws a knife" is one person, "the
 * knife cook" is a kind. When nothing decides, the fight is offered: a fight that cannot start is
 * the worse fault. (`nameReadsAsPerson` calls each word it does not know a person. That is right
 * for sizing, where nobody may be cloned, and wrong here.)
 */
import { monsterKeyTokens, normalizeMonsterKey } from './monster-key.js';
import { CREATURE_KIND_NOUNS, PERSON_TITLES } from '../../../../shared/creature-name-kind.js';
import { CREATURES, PERSON_ROLES } from '../../../../shared/journal-person-words.js';

/** Who the adventure names, by `storyNameKey`. */
export interface StoryNames {
  /** Each entry is one person, whatever the name looks like ("The Sour Knight"). */
  mainCast: ReadonlySet<string>;
  /** Persons ("Anna Smith") beside kinds ("Town Guard", "Registry Clerks"). */
  minorCast: ReadonlySet<string>;
  creatures: ReadonlySet<string>;
}

const withoutBrackets = (name: string): string => name.replace(/\([^)]*\)/g, ' ');

/** "Pepper King (Crime Lord)" is the Pepper King. */
export const storyNameKey = (name: string): string => normalizeMonsterKey(withoutBrackets(name));

/** Titles that kinds carry as well: "Elder Wyrm", "Grand Cultist", "Mother Spider". */
const LOOSE_TITLES = new Set(
  'elder grand master mother father king queen judge general chef count'.split(' '),
);

const isCreature = (word: string): boolean =>
  CREATURES.has(word) || (CREATURE_KIND_NOUNS.has(word) && !PERSON_ROLES.has(word));
const singularOf = (word: string): string =>
  [word.replace(/ves$/, 'f'), word.replace(/es$/, ''), word.replace(/s$/, '')].find(
    (base) => base !== word && (isCreature(base) || PERSON_ROLES.has(base)),
  ) ?? word;

/** Whether the death of this name ends it for the story. `words` is what the story said of it. */
export function isGoneForGood(name: string, story: StoryNames, words: string): boolean {
  const key = storyNameKey(name);
  if (story.mainCast.has(key)) return true;
  const parts = monsterKeyTokens(withoutBrackets(name));
  const [first = '', last = ''] = [parts[0], parts.at(-1)];
  const titled = parts.length > 1 && PERSON_TITLES.has(first);
  // "Captain Hale", "Snout the Tinker"
  if ((titled && !LOOSE_TITLES.has(first)) || (parts.length > 2 && parts[1] === 'the')) return true;

  // "Goblin 2" (combat numbers a kind), "Chrono-Hound", "Registry Clerks", "Guard"
  const isJob = PERSON_ROLES.has(last);
  const isKind = isCreature(singularOf(last)) || singularOf(last) !== last;
  if (/\s\d+$/.test(name.trim()) || isKind || (isJob && parts.length === 1)) return false;
  if (story.creatures.has(key)) return false;

  const usage = usageOf(name, words);
  if (usage) return usage === 'person';
  return story.minorCast.has(key) || (titled && !isJob);
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ONE_MORE =
  '(?:another|one more|new|second|third|fourth|two|three|four|five|six|several|more|\\d+)';

/**
 * How the words use the name: with an article, a number or a plural it is a kind ("the knife cook",
 * "two Registry Runners"), bare it is a person's own name ("Then Jory draws", "attack Jory").
 * "A wounded Jory" says neither. A kind wins, because a person is never "another Jory".
 */
export function usageOf(name: string, words: string): 'person' | 'kind' | null {
  const own = name.trim();
  if (!own) return null;
  const uses = words.matchAll(
    new RegExp(`(?<!\\p{L})${escapeRegExp(own)}((?:e?s)?)(?!\\p{L})(\\s+\\d)?`, 'giu'),
  );
  // Without a capital, "attack knife cook" can be a player in a hurry.
  const isJob = PERSON_ROLES.has(monsterKeyTokens(own).at(-1) ?? '');
  let person = false;
  for (const use of uses) {
    const before = words.slice(Math.max(0, use.index - 60), use.index);
    const isOneOfMany =
      use[1] !== '' ||
      use[2] !== undefined ||
      new RegExp(`(?<!\\p{L})(?:an?|the|this|that|each|every)\\s+$`, 'iu').test(before) ||
      new RegExp(`(?<!\\p{L})${ONE_MORE}\\s+(?:\\p{Ll}+\\s+)?$`, 'iu').test(before);
    if (isOneOfMany) return 'kind';
    const isDescribed = /(?<!\p{L})(?:an?|the)\s+\p{L}+\s+$/iu.test(before);
    if (!isDescribed && (!isJob || use[0].startsWith(own))) person = true;
  }
  return person ? 'person' : null;
}

const lastWordOf = (name: string): string =>
  escapeRegExp(
    name
      .trim()
      .replace(/\s+\d+$/, '')
      .split(/\s+/)
      .at(-1) ?? '',
  );

const DEAD = '(?:dead|slain|fallen|lifeless|killed)';

/** The player means the body that lies there: "the dead goblin", "the goblin's corpse". */
export function speaksOfBody(words: string, name: string): boolean {
  const own = lastWordOf(name);
  if (!own) return false;
  return new RegExp(
    `(?<!\\p{L})(?:${DEAD}\\s+(?:\\p{L}+\\s+)?${own}|` +
      `(?:corpse|body|remains)\\s+of\\s+(?:the\\s+|that\\s+)?(?:\\p{L}+\\s+)?${own}|` +
      `${own}(?:['’]?s?['’]?)\\s+(?:dead\\s+)?(?:corpse|body|remains))(?!\\p{L})`,
    'iu',
  ).test(words);
}

// "The goblin remains on its feet" and "throws its body at you" are a living goblin's.
const SAYS_DEAD =
  /(?<!\p{L})(?:dead|died|dies|corpse|lifeless|slain|killed|body\s+of|(?<=['’]s?\s)(?:body|remains))(?!\p{L})/iu;

/**
 * What the last DM message says of a kind that has died. `standing`: a sentence names it without
 * its death, or brings one more ("The goblin is dead, but another goblin steps out"). `body`: every
 * sentence that names it speaks of the death. Else null.
 */
export function kindInNarration(narration: string, name: string): 'standing' | 'body' | null {
  const own = lastWordOf(name);
  if (!own) return null;
  const named = new RegExp(`(?<!\\p{L})${own}(?:e?s)?(?!\\p{L})`, 'iu');
  const sentences = narration.split(/(?<=[.!?])\s+|\n+/).filter((line) => named.test(line));
  if (sentences.length === 0) return null;
  const oneMore = new RegExp(
    `(?<!\\p{L})(?:an?|${ONE_MORE})\\s+(?!${DEAD}\\s)(?:\\p{L}+\\s+)?${own}(?:e?s)?(?!\\p{L})`,
    'iu',
  );
  return sentences.every((line) => SAYS_DEAD.test(line) && !oneMore.test(line))
    ? 'body'
    : 'standing';
}
