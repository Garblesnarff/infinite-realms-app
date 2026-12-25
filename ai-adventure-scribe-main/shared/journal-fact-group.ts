/**
 * Which journal group a memory belongs in, and how a long bullet is cut (#1974).
 *
 * The Journal labels server memory type `npc` as "People". The extractor used to
 * be shown a type menu that starts with `npc`, and the first segment of that
 * menu was stored, so an action such as "Fire at the gaunt figure…" was filed
 * as a person. Grouping looks at the words as well as the stored type, so a
 * row already saved that way leaves People without a rewrite of the memories
 * table.
 */

import {
  CREATURES,
  LEADING_NOT_A_NAME,
  NOT_A_PERSON_SUBJECT,
  PERSON_ROLES,
  PERSON_VERBS,
} from './journal-person-words';
import {
  CLAUSE_WORDS,
  DIRECTION_WORDS,
  LOCATION_STATEMENT_START,
  NOT_A_PLACE_LEAD,
  NOUN_PHRASE_BOUNDARY,
  PLACE_NOUNS,
  PLACE_STATEMENT_VERBS,
} from './journal-place-words';

// A capitalised word, a hyphenated one, or one with an inner capital ("McBracken", "O'Neil").
const NAME_WORD = /^(?=.{2})[\p{Lu}][\p{Ll}]*(?:['\u2019-]?[\p{Lu}][\p{Ll}]+)*$/u;

/** Leading words that may sit in front of a role noun: "the", "Old Mother Cairn". */
const DETERMINERS = new Set(['the', 'a', 'an']);
const ADJECTIVES_BEFORE_TITLE = new Set(['old', 'young', 'elder']);

type Token = { text: string; lower: string; isWord: boolean };

function tokensOf(content: string): Token[] {
  const matches =
    content
      .trim()
      .replace(/^[\u201C"']+/, '')
      .match(/[\p{L}\p{M}][\p{L}\p{M}'\u2019-]*|\d+|[,;:\u2014\u2013]|(?<=\s)-(?=\s)/gu) ?? [];
  return matches.map((text) => ({
    text,
    lower: text.toLowerCase(),
    isWord: /^[\p{L}\p{M}]/u.test(text),
  }));
}

function isPossessive(token: Token | undefined): boolean {
  return !!token && /['\u2019]s?$/u.test(token.text);
}

/** A capitalised word that is not a possessive ("Mira's ring" names the ring). */
function isName(token: Token | undefined): boolean {
  return !!token && NAME_WORD.test(token.text) && !isPossessive(token);
}

function bareLower(token: Token): string {
  return token.lower.replace(/['\u2019]s?$/u, '');
}

/** "Black Pine Inn", "Hobart Farm": a name that ends on a place noun names a place. */
function endsOnPlaceNoun(token: Token | undefined): boolean {
  return !!token && PLACE_NOUNS.has(bareLower(token));
}

function isRole(token: Token | undefined): boolean {
  if (!token) return false;
  const word = bareLower(token);
  return PERSON_ROLES.has(word) || CREATURES.has(word);
}

/** The index of a role noun in the next few words of this clause, or -1. */
function roleIndex(tokens: Token[], from: number, within: number): number {
  for (let i = from; i < tokens.length && i < from + within; i += 1) {
    const token = tokens[i];
    if (!token?.isWord) return -1;
    if (isRole(token)) return i;
  }
  return -1;
}

function endsClause(token: Token | undefined): boolean {
  return !token || !token.isWord;
}

/**
 * After the subject ("Sergeant Vance", "The cook here", "The dragon Vorlath"):
 * the line ends, the clause ends, a person's verb follows, or "is <Name>".
 * "The Guard Tower stands empty." and "The Merchant Quarter is closed." stop here.
 */
function personPredicate(tokens: Token[], from: number): boolean {
  let i = from;
  if (tokens[i]?.lower === 'here' || tokens[i]?.lower === 'there') i += 1;
  const next = tokens[i];
  if (!next || !next.isWord) return i === from;
  if (PERSON_VERBS.has(next.lower)) return true;
  return (next.lower === 'is' || next.lower === 'was') && isName(tokens[i + 1]);
}

/** "Old Mother Cairn", "the Harbormaster", "The cook here", "The dragon Vorlath". */
function titleOrRoleAsSubject(tokens: Token[]): boolean {
  let i = 0;
  const hasDeterminer = DETERMINERS.has(tokens[i]?.lower ?? '');
  if (hasDeterminer) i += 1;
  if (ADJECTIVES_BEFORE_TITLE.has(tokens[i]?.lower ?? '')) i += 1;
  // One plain adjective after "the": "The gruff harbormaster".
  const plain = tokens[i];
  if (
    hasDeterminer &&
    plain &&
    !isRole(plain) &&
    plain.text === plain.lower &&
    isRole(tokens[i + 1])
  ) {
    i += 1;
  }
  const head = tokens[i];
  // "Hunter's Mark", "The King's Road": a possessive head names a thing.
  if (!head || !isRole(head) || isPossessive(head)) return false;
  let end = i + 1;
  while (isName(tokens[end])) end += 1;
  const named = end > i + 1;
  // "The Guard Tower", "The Dragon Gate": a capitalised head with more capitals is a place.
  if (hasDeterminer && named && head.text !== head.lower) return false;
  if (CREATURES.has(head.lower) && !named) return false;
  if (!hasDeterminer && !named) return false;
  return personPredicate(tokens, end);
}

/**
 * "Quillon Varr-Hesk, a cook.", "Bram, the cook.", "Mira is a smuggler.",
 * "Vola leads the choir." A capitalised first word followed by "the" is an
 * action ("Killed the bandit chief."), not a name.
 */
function nameAsSubject(tokens: Token[]): boolean {
  const first = tokens[0];
  if (!first || !isName(first)) return false;
  if (LEADING_NOT_A_NAME.has(first.lower) || NOT_A_PERSON_SUBJECT.has(first.lower)) return false;
  let i = 1;
  while (isName(tokens[i])) i += 1;
  const next = tokens[i];
  if (!next) return false;
  const comma = !next.isWord && !/^\d/.test(next.text);
  const copula = next.lower === 'is' || next.lower === 'was';
  if (comma || copula) {
    const article = tokens[i + 1]?.lower;
    // "Orville Bracken, who seems to know more than he says." A place is never "who".
    // A full name only: one capitalised word is how any sentence starts ("Afterwards, who…").
    // A name that ends on a place noun is a place: "Black Pine Inn, owner Mara Cole".
    const fullName = i >= 2 && !endsOnPlaceNoun(tokens[i - 1]);
    if (comma && fullName && (article === 'who' || article === 'whose')) return true;
    // "Cora Vance, editor of the Leeds Point Ledger." A full name, then a role with no article.
    if (comma && fullName && isRole(tokens[i + 1]) && !isPossessive(tokens[i + 1])) return true;
    if (article === 'a' || article === 'an') return roleIndex(tokens, i + 2, 3) >= 0;
    // "Bram, the cook." but not "Afterwards, the guard let them pass."
    if (comma && article === 'the') {
      const role = roleIndex(tokens, i + 2, 3);
      return role >= 0 && endsClause(tokens[role + 1]);
    }
    return false;
  }
  return PERSON_VERBS.has(next.lower);
}

/** "The innkeeper's name is Bram." */
function nameIsGiven(tokens: Token[]): boolean {
  return tokens.some(
    (token, i) =>
      token.lower === 'name' &&
      (tokens[i + 1]?.lower === 'is' || tokens[i + 1]?.lower === 'was') &&
      isName(tokens[i + 2]),
  );
}

/**
 * A full personal name that opens the line, whatever follows it: "Josiah Leeds",
 * "Orville Bracken sets down the rag." Two or more capitalised words, the first not an order
 * verb, an article or a time word, the last not a place noun ("Hollow Keep stands empty."). For
 * a line the producer typed as a person (#2079).
 */
function leadingPersonalName(tokens: Token[]): string | null {
  const first = tokens[0];
  if (!first || LEADING_NOT_A_NAME.has(first.lower) || NOT_A_PERSON_SUBJECT.has(first.lower)) {
    return null;
  }
  let n = 0;
  while (isName(tokens[n])) n += 1;
  if (n < 2 || n > 5 || endsOnPlaceNoun(tokens[n - 1])) return null;
  return tokens
    .slice(0, n)
    .map((token) => token.text)
    .join(' ');
}

/**
 * A memory is about a person only when it has a person pattern: a name with a
 * role, a title or role noun as the subject, or a name as the subject of a
 * person's verb. The capital on a sentence's first word proves nothing, a
 * capital after a preposition or in a possessive ("for Mira's ring", "over the
 * Hollow Keep") is not a person, and "The Gates of Basalt are sealed." is a
 * place. A line that is not clear is not a person, so it stays in Plot.
 */
export function readsAsPerson(content: string): boolean {
  const tokens = tokensOf(content);
  if (tokens.length === 0) return false;
  return (
    markedAsNpc(content) ||
    leadingPersonalName(tokens) !== null ||
    titleOrRoleAsSubject(tokens) ||
    nameAsSubject(tokens) ||
    nameIsGiven(tokens)
  );
}

/**
 * "Emma Leeds (NPC) — A heavily pregnant woman…": a name marked " (NPC)" is a person
 * (#1974 Retest X), whatever the words after it.
 */
function markedAsNpc(content: string): boolean {
  const name = journalPersonName(content);
  if (name === null) return false;
  const rest = content
    .trim()
    .replace(/^[\u201C"']+/, '')
    .slice(name.length);
  if (!/^\s*\(\s*NPC\s*\)/u.test(rest)) return false;
  return name.split(' ').every((word) => /^[\p{Lu}]/u.test(word));
}

/** Leading words of LEADING_NOT_A_NAME that start a description, not the player's action. */
const DESCRIPTION_LEADS = new Set([
  'a',
  'an',
  'the',
  'he',
  'she',
  'they',
  'we',
  'it',
  'you',
  'his',
  'her',
  'their',
  'its',
  'our',
]);

/**
 * "I search the barn.", "Fire at the gaunt figure, loose a bolt…": the player's own action,
 * which the extractor sees in the exchange and can copy as a memory. It is not a place or a
 * thing (#1974).
 */
function readsAsPlayerAction(content: string): boolean {
  const [first, second] = tokensOf(content);
  if (!first?.isWord) return false;
  if (first.lower === 'i') return true;
  if (!LEADING_NOT_A_NAME.has(first.lower) || DESCRIPTION_LEADS.has(first.lower)) return false;
  // An order goes on to its object or its way: "Fire at…", "Open the box". "Fire pit",
  // "Light crossbow" and "Hide armor" name a place or a thing.
  return !!second && ORDER_FOLLOWERS.has(second.lower);
}

/** Words that follow an order verb: an article, a pronoun, a preposition or an adverb of way. */
const ORDER_FOLLOWERS = new Set(
  `the a an my his her their our its it them him me us this that these those at to into onto on
  upon in through toward towards from with for off out up down over under around behind across
  along past back away inside outside`.split(/\s+/),
);

/**
 * "Agatha Winter — An elderly woman…", "Emma Leeds is a young woman…", "Emma Leeds (NPC) — …":
 * a named person leads the line. Stricter than readsAsPerson, for lines the model typed as a
 * place or a thing: the role noun must come right after the article, with at most two words
 * before it, so "Crow Amulet is a charm the witch wore." stays an item.
 */
function leadsWithNamedPerson(content: string): boolean {
  if (markedAsNpc(content)) return true;
  const name = journalPersonName(content);
  if (name === null) return false;
  const tokens = tokensOf(content);
  let i = tokensOf(name).length;
  const separator = tokens[i];
  if (!separator) return false;
  if (separator.isWord && separator.lower !== 'is' && separator.lower !== 'was') return false;
  i += 1;
  // "Orville Bracken, who seems to know more": a place is never "who" (#2079). Full names only.
  const fullName = separator.text === ',' && i >= 3 && !endsOnPlaceNoun(tokens[i - 2]);
  if (fullName && (tokens[i]?.lower === 'who' || tokens[i]?.lower === 'whose')) return true;
  // "Cora Vance, editor of the Leeds Point Ledger": a full name, then a role with no article.
  if (fullName && isRole(tokens[i]) && !isPossessive(tokens[i])) return true;
  if (!DETERMINERS.has(tokens[i]?.lower ?? '')) return false;
  for (let k = 0, j = i + 1; k < 3; k += 1, j += 1) {
    const token = tokens[j];
    if (!token?.isWord || DETERMINERS.has(token.lower)) return false;
    if (isRole(token) && !isPossessive(token)) return true;
  }
  return false;
}

const CAPITAL_START = /^[\p{Lu}]/u;
const SPEECH_QUOTE = /["\u201C\u201D]/u;

function startsCapitalised(token: Token | undefined): boolean {
  return !!token && token.isWord && CAPITAL_START.test(token.text);
}

/** "north", "northwest", "north-west": a compass direction, written as one word or hyphenated. */
function isDirection(token: Token | undefined): boolean {
  return (
    !!token && token.isWord && DIRECTION_WORDS.has(token.lower.replace(/[-\u2010-\u2015]/g, ''))
  );
}

/** "is three miles north of…", "are near…": the copula at `index` goes on to say where. */
function statesWhereItLies(tokens: Token[], index: number): boolean {
  const copula = tokens[index]?.lower;
  if (copula !== 'is' && copula !== 'are' && copula !== 'was' && copula !== 'were') return false;
  const next = tokens[index + 1];
  if (!next) return false;
  if (/^\d/.test(next.text)) return true;
  return next.isWord && (LOCATION_STATEMENT_START.has(next.lower) || isDirection(next));
}

/** The opening of a line that introduces a named place: "Rest Hollow, a clearing…". */
function introducesNamedPlace(tokens: Token[]): boolean {
  let n = 0;
  while (startsCapitalised(tokens[n])) {
    n += 1;
  }
  if (n === 0 || LEADING_NOT_A_NAME.has(tokens[0].lower)) return false;
  if (NOT_A_PERSON_SUBJECT.has(tokens[0].lower)) return false;
  const next = tokens[n];
  if (!next) return false;
  const separator = !next.isWord && !/^\d/.test(next.text);
  const copula = next.lower === 'is' || next.lower === 'was';
  if (!separator && !copula) return false;
  // "Old Leeds Manor is dark." is scenery; "Leeds Point is a village…" calls itself a place.
  if (n >= 2 && !copula) return true;
  // One capitalised word is also how any sentence starts: "Afterwards, the guard…". It names a
  // place only when the line goes on to call it one: "Hollowmere, a hamlet…".
  for (let k = n + 1; k < tokens.length && k <= n + 3; k += 1) {
    const token = tokens[k];
    if (!token?.isWord) return false;
    if (PLACE_NOUNS.has(bareLower(token)) && !isPossessive(token)) return true;
  }
  return false;
}

/**
 * A Places entry names a place (#2079). A line of narration, a line of speech, a gesture and a
 * description of scenery are not Journal entries of any kind, even when the model or the
 * keyword classifier typed them `location`. A line names a place when:
 * - it opens with a name that introduces one: "Rest Hollow, a clearing in the pines.",
 *   "Leeds Point is a village…";
 * - its opening noun phrase ends on a place noun or on a capitalised name: "Old Leeds
 *   Manor", "The old iron works", "Town Hall cellar", "Pine Barrens";
 * - or that phrase holds a capitalised name before a place noun and a verb follows:
 *   "The Leeds barn smells of cedar and old smoke."
 * The noun phrase ends at the first comma, dash, preposition, copula or conjunction.
 */
export function readsAsPlace(content: string): boolean {
  if (SPEECH_QUOTE.test(content) || content.includes('/')) return false;
  const tokens = tokensOf(content);
  const first = tokens[0];
  if (!first?.isWord || NOT_A_PLACE_LEAD.has(first.lower)) return false;
  if (introducesNamedPlace(tokens)) return true;
  // "Hollowmere", "The Pines": one capitalised word that is the whole line is a name.
  const bare = tokens.filter((token) => !DETERMINERS.has(token.lower));
  if (
    bare.length === 1 &&
    tokens.length <= 2 &&
    startsCapitalised(bare[0]) &&
    bare[0].text.length >= 3 &&
    !LEADING_NOT_A_NAME.has(bare[0].lower) &&
    !NOT_A_PERSON_SUBJECT.has(bare[0].lower)
  ) {
    return true;
  }

  const start = DETERMINERS.has(first.lower) ? 1 : 0;
  const words: Token[] = [];
  let ended = false;
  let clause = false;
  let stoppedAt = tokens.length;
  for (let i = start; i < tokens.length; i += 1) {
    const token = tokens[i];
    const directionOf =
      isDirection(token) &&
      (tokens[i + 1]?.lower === 'of' ||
        (isDirection(tokens[i + 1]) && tokens[i + 2]?.lower === 'of'));
    if (!token.isWord || NOUN_PHRASE_BOUNDARY.has(token.lower) || directionOf) {
      ended = true;
      // "The cellar is damp.": a copula, a relative or a conjunction opens a statement about it.
      clause = token.isWord && CLAUSE_WORDS.has(token.lower);
      stoppedAt = i;
      break;
    }
    // "Rain hits the road": a second article or a pronoun means a clause, not a name.
    if (DETERMINERS.has(token.lower) || NOT_A_PLACE_LEAD.has(token.lower)) return false;
    words.push(token);
    if (words.length > 5) break;
  }
  ended = ended || (words.length <= 5 && start + words.length >= tokens.length);
  if (words.length === 0) return false;

  const isPlaceNoun = (token: Token): boolean =>
    PLACE_NOUNS.has(token.lower) && !isPossessive(token);
  const last = words[words.length - 1];
  // "Hollow Keep stands empty.", "The Hobart Farm is three miles north of the road.": a line that
  // leads with a name ending on a capitalised place noun is about that place when a verb of a
  // place follows, or when "is" goes on to say where it lies. "The cellar is damp." and "Old Leeds
  // Manor is dark." say what a place is like, or name no place, so they stay out; so does
  // "Mira Hall waves from the porch.", a person whose surname is a place noun.
  let run = 0;
  while (startsCapitalised(words[run])) run += 1;
  if (run >= 2 && isPlaceNoun(words[run - 1])) {
    const next = words[run];
    const verbOfAPlace =
      !!next && !clause && (start === 1 || PLACE_STATEMENT_VERBS.has(next.lower));
    if (verbOfAPlace || (clause && statesWhereItLies(tokens, stoppedAt))) return true;
  }
  if (clause) return false;
  if (ended && words.length <= 5) {
    if (isPlaceNoun(last)) return true;
    // "Throne Room", "Pine Barrens": a name is capitalised throughout.
    if (words.length >= 2 && words.every(startsCapitalised)) return true;
  }
  // "Open Hand Tavern stands by the road.": a capitalised name stands before the place noun.
  const head = words.findIndex(isPlaceNoun);
  const nameBefore = words
    .slice(start === 1 ? 0 : 1, Math.max(head, 0))
    .some((token) => startsCapitalised(token) && !isPossessive(token));
  return head > 0 && nameBefore;
}

/**
 * People holds named people. An `npc` row that is an action or an event is Plot,
 * the journal group those bullets already use, so the line stays on the list.
 * Items and Places are checked too (#1974): a line that leads with a named person
 * ("Agatha Winter — An elderly woman.") is People, and the player's own action is Plot.
 * A Places line that does not name a place is not a Journal entry at all (#2079): the
 * result is null, and the row stays in memory for the DM without a line in the Journal.
 * Quests are left as typed: a goal is often an order ("Find Garrick, the smith.").
 */
export function journalFactGroup(type: string, content: string): string | null {
  if (type === 'npc') return readsAsPerson(content) ? 'npc' : 'plot_point';
  if ((type === 'item' || type === 'location') && leadsWithNamedPerson(content)) return 'npc';
  if ((type === 'item' || type === 'location') && readsAsPlayerAction(content)) {
    return 'plot_point';
  }
  if (type === 'location' && !readsAsPlace(content)) return null;
  return type;
}

/**
 * The type a memory row is stored with (#2079). A row typed `location` or `npc` is stored with
 * the type the Journal rule above gives it, so the write and the Journal read agree: a place
 * stays `location`, a named person `npc`, an action or event `plot_point`. A line that is no
 * Journal entry (scenery, or a spoken line, typed as a place) is stored `atmosphere`, or
 * `dialogue_gem` when it holds speech. The row is kept: the DM's recall does not read the type,
 * and the text and importance are unchanged. Other types are returned as given.
 */
export function memoryTypeToStore(type: string, content: string): string {
  if (type !== 'npc' && type !== 'location') return type;
  const group = journalFactGroup(type, content);
  if (group !== null) return group;
  return SPEECH_QUOTE.test(content) ? 'dialogue_gem' : 'atmosphere';
}

/**
 * About two lines of the journal column (280px, text-sm). Longer bullets are
 * cut on a word and end with "…", the same rule as an explore-card premise.
 */
export const JOURNAL_FACT_LINE_LIMIT = 80;

export function journalFactLine(content: string): string {
  const text = content.trim();
  if (text.length <= JOURNAL_FACT_LINE_LIMIT) return text;

  const preview = text.slice(0, JOURNAL_FACT_LINE_LIMIT);
  const next = text[JOURNAL_FACT_LINE_LIMIT] ?? '';
  const boundary = /\s/.test(next) ? preview : preview.replace(/\S+$/, '');
  const excerpt = (boundary.trimEnd() || text.split(/\s/, 1)[0] || text).trimEnd();
  if (excerpt.length === 0 || excerpt === text) return text;
  return `${excerpt}…`;
}

/** The extractor's example used to be the whole type menu joined with "|". */
export function isMemoryTypeMenu(value: unknown): boolean {
  if (typeof value !== 'string' || !value.includes('|')) return false;
  const allowed = new Set([
    'general',
    'npc',
    'location',
    'quest',
    'item',
    'event',
    'story_beat',
    'character_moment',
    'world_detail',
    'dialogue_gem',
    'atmosphere',
    'plot_point',
    'foreshadowing',
  ]);
  const matched = value.split('|').filter((part) => allowed.has(part.trim()));
  return matched.length >= 4;
}

/**
 * The person a People line is about, when the line names them first (#1974):
 * - the name before " (NPC)" or before a dash: "Emma Leeds (NPC) — A heavily
 *   pregnant woman…", "Agatha Winter — An elderly woman…". A hyphen inside a
 *   name ("Varr-Hesk") is not a dash;
 * - a capitalised name before "is", "was", a comma or a colon: "Emma Leeds is a
 *   young woman…", "Quillon Varr-Hesk, a cook."
 * A pronoun (he, she, they, it) is not a name, and neither is a first word "The",
 * "A" or "An" unless the name is marked " (NPC)".
 * Returns null when the line has no such name.
 */
export function journalPersonName(content: string): string | null {
  const text = content.trim().replace(/^[\u201C"']+/, '');
  const marked = text.match(/^(.+?)\s*(?:\(\s*NPC\s*\)|\s[\u2014\u2013]\s|[\u2014\u2013]|\s-\s)/u);
  const leading = text.match(
    /^([\p{Lu}][\p{L}\p{M}'\u2019-]*(?:\s+[\p{Lu}][\p{L}\p{M}'\u2019-]*){0,4})(?:\s+(?:is|was)\b|\s*[,:])/u,
  );
  // "Emma Leeds is a woman — who…": the name is the shorter of the two readings.
  const fromLeading = !!leading && (!marked || leading[1].length < marked[1].length);
  const raw = fromLeading ? leading[1] : marked?.[1];
  // "Josiah Leeds", "Orville Bracken sets down the rag.": a full name opens the line (#2079).
  if (!raw) return leadingPersonalName(tokensOf(text));
  const name = raw.replace(/\s+/g, ' ').trim();
  const words = name.split(' ');
  if (name.length === 0 || name.length > 60 || words.length > 6) return null;
  if (!/^[\p{Lu}]/u.test(name)) return null;
  // A pronoun is not a name: "She is…", "They — …" (#1974).
  if (/^(?:he|she|they|it)$/i.test(words[0])) return null;
  // "An old man — …", "The Jersey Devil is…": an article leads a description, not a name. A
  // name marked " (NPC)" keeps its article ("The Reverend (NPC) — …").
  const npcMarked =
    !fromLeading && !!marked && /^\s*\(\s*NPC\s*\)/iu.test(text.slice(marked[1].length));
  if (!npcMarked && /^(?:the|a|an)$/i.test(words[0])) return null;
  return name;
}

export interface JournalPersonEntry<T> {
  /** The person's name, or null for a line that names no one first. */
  name: string | null;
  /** The facts about this person, newest first, as the list gave them. */
  facts: T[];
}

/**
 * One person is one entry (#1974): facts that name the same person first go
 * under that name. Facts arrive newest first; an entry takes the place of its
 * newest fact, and its facts keep that order. A line with no name first is
 * its own entry.
 */
export function groupJournalPeople<T extends { content: string }>(
  facts: T[],
): JournalPersonEntry<T>[] {
  const entries: JournalPersonEntry<T>[] = [];
  const byName = new Map<string, JournalPersonEntry<T>>();
  for (const fact of facts) {
    const name = journalPersonName(fact.content);
    if (name === null) {
      entries.push({ name: null, facts: [fact] });
      continue;
    }
    const key = name.toLocaleLowerCase();
    const entry = byName.get(key);
    if (entry) {
      entry.facts.push(fact);
    } else {
      const created = { name, facts: [fact] };
      byName.set(key, created);
      entries.push(created);
    }
  }
  return entries;
}

/**
 * The key two place names share when they differ only by letter case, a space or a hyphen
 * (#2079): "The old iron works" and "The old ironworks", "Rest-Hollow" and "Rest Hollow".
 * Another difference (a leading "The", a comma, another word) keeps them apart.
 */
export function journalPlaceKey(content: string): string {
  return content
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\u2010-\u2015\u2212-]+/gu, '');
}

export interface JournalPlaceEntry<T> {
  /** The facts for this place, newest first, as the list gave them. */
  facts: T[];
}

/**
 * One place is one entry (#2079): facts whose names share a {@link journalPlaceKey} go
 * together. Facts arrive newest first; an entry takes the place of its newest fact, and its
 * facts keep that order.
 */
export function groupJournalPlaces<T extends { content: string }>(
  facts: T[],
): JournalPlaceEntry<T>[] {
  const entries: JournalPlaceEntry<T>[] = [];
  const byKey = new Map<string, JournalPlaceEntry<T>>();
  for (const fact of facts) {
    const key = journalPlaceKey(fact.content);
    const entry = key === '' ? undefined : byKey.get(key);
    if (entry) {
      entry.facts.push(fact);
      continue;
    }
    const created = { facts: [fact] };
    entries.push(created);
    if (key !== '') byKey.set(key, created);
  }
  return entries;
}

/** A place this hero has visited, from the story map (#2079). */
export interface JournalPlace {
  key: string;
  name: string;
  /** The latest visit, ISO 8601. */
  visitedAt: string;
}

/** A person or place the server filed a row under (#2079). */
export interface JournalName {
  key: string;
  name: string;
}

export interface JournalNamedEntry<T> extends JournalPlaceEntry<T> {
  key: string;
  /** The one name this entry goes by, or null for an entry made of memory rows only. */
  name: string | null;
}

export interface JournalPlacesListEntry<T> extends JournalNamedEntry<T> {
  /** The visited map place, or null for a place only known of, or for memory rows only. */
  place: JournalPlace | null;
}

/** A place name as a row may write it: with or without a leading "The" (#2079). */
function placeMatchKey(name: string): string {
  return journalPlaceKey(name.trim().replace(/^the\s+/iu, ''));
}

/** Punctuation that ends the name a line leads with. */
const NAME_PUNCTUATION = /^\s*(?:$|[,.;:!?(\u2013\u2014]|-\s)/u;

/**
 * Whether the name a line leads with stops here: the line or the clause ends, or a preposition,
 * a copula or a verb of a place follows. Another noun names something else ("Boundary Stones
 * path"), and so does "of" ("The Gate of Basalt" is not "The Gate").
 */
export function endsLeadingName(rest: string): boolean {
  if (NAME_PUNCTUATION.test(rest)) return true;
  const next = rest.match(/^\s+([\p{L}'\u2019]+)/u)?.[1].toLowerCase();
  return (
    !!next && next !== 'of' && (NOUN_PHRASE_BOUNDARY.has(next) || PLACE_STATEMENT_VERBS.has(next))
  );
}

/** Whether a Places line leads with this place's name. */
function leadsWithPlace(content: string, name: string): boolean {
  const key = placeMatchKey(name);
  const text = content.trim().replace(/^[\u201C"']+/, '');
  return [...text.matchAll(/[\p{L}\p{M}\p{N}'\u2019]+/gu)].some((word) => {
    const end = word.index + word[0].length;
    return placeMatchKey(text.slice(0, end)) === key && endsLeadingName(text.slice(end));
  });
}

/** A row that is only the entry's name, in any spelling, adds nothing to it. */
function addNote<T extends { content: string }>(entry: JournalNamedEntry<T>, fact: T): void {
  if (
    entry.name === null ||
    placeMatchKey(fact.content.replace(/[.,;:!?\s]+$/u, '')) !== placeMatchKey(entry.name)
  ) {
    entry.facts.push(fact);
  }
}

/**
 * The Journal's People list (#2079): one entry per named person, in the order given (most
 * recently named first), holding the rows filed under it. Rows filed under no one follow,
 * grouped as {@link groupJournalPeople} groups them.
 */
export function joinJournalPeople<T extends { id: string; content: string; entry?: JournalName }>(
  people: JournalName[],
  facts: T[],
): JournalNamedEntry<T>[] {
  const named = new Map(
    people.map(({ key, name }) => [key, { key, name, facts: [] as T[] } as JournalNamedEntry<T>]),
  );
  const rest: T[] = [];
  for (const fact of facts) {
    const entry = fact.entry && named.get(fact.entry.key);
    if (entry) addNote(entry, fact);
    else rest.push(fact);
  }
  return [
    ...named.values(),
    ...groupJournalPeople(rest).map((group) => ({
      key: group.facts[0].id,
      name: null,
      facts: group.facts,
    })),
  ];
}

/**
 * The Journal's Places list (#2079): one entry per visited place, in the order given (newest
 * visit first), holding the rows the server filed under it, or that lead with its name. A place
 * the player only knows of follows, under its one name. Rows that name no place come last,
 * grouped as {@link groupJournalPlaces} groups them.
 */
export function joinJournalPlaces<T extends { content: string; id?: string; entry?: JournalName }>(
  places: JournalPlace[],
  facts: T[],
): JournalPlacesListEntry<T>[] {
  const named = new Map(
    places.map((place) => [
      place.key,
      { key: place.key, name: place.name, place, facts: [] as T[] } as JournalPlacesListEntry<T>,
    ]),
  );
  const rest: T[] = [];
  for (const fact of facts) {
    let entry = fact.entry && named.get(fact.entry.key);
    if (!entry && fact.entry) {
      entry = { ...fact.entry, place: null, facts: [] };
      named.set(entry.key, entry);
    }
    // A server older than the client files nothing: match the visited names here.
    const led = entry
      ? undefined
      : places.find((place) => leadsWithPlace(fact.content, place.name));
    entry ??= led && named.get(led.key);
    if (entry) addNote(entry, fact);
    else rest.push(fact);
  }
  return [
    ...named.values(),
    ...groupJournalPlaces(rest).map((group) => ({
      key: group.facts[0].id ?? group.facts[0].content,
      name: null,
      place: null,
      facts: group.facts,
    })),
  ];
}
