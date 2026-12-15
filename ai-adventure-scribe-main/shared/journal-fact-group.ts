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

const NAME_WORD = /^[\p{Lu}][\p{Ll}]+(?:-[\p{Lu}][\p{Ll}]+)*$/u;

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
  if (!DETERMINERS.has(tokens[i]?.lower ?? '')) return false;
  for (let k = 0, j = i + 1; k < 3; k += 1, j += 1) {
    const token = tokens[j];
    if (!token?.isWord || DETERMINERS.has(token.lower)) return false;
    if (isRole(token) && !isPossessive(token)) return true;
  }
  return false;
}

/**
 * People holds named people. An `npc` row that is an action or an event is Plot,
 * the journal group those bullets already use, so the line stays on the list.
 * Items and Places are checked too (#1974): a line that leads with a named person
 * ("Agatha Winter — An elderly woman.") is People, and the player's own action is Plot.
 * Quests are left as typed: a goal is often an order ("Find Garrick, the smith.").
 */
export function journalFactGroup(type: string, content: string): string {
  if (type === 'npc') return readsAsPerson(content) ? 'npc' : 'plot_point';
  if ((type === 'item' || type === 'location') && leadsWithNamedPerson(content)) return 'npc';
  if ((type === 'item' || type === 'location') && readsAsPlayerAction(content)) {
    return 'plot_point';
  }
  return type;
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
  if (!raw) return null;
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
