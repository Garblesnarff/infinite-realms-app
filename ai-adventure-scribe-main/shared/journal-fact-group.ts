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

/** A role noun within the next few words, before the clause ends: ", a half-orc cook". */
function roleFollows(tokens: Token[], from: number, within = 4): boolean {
  for (let i = from; i < tokens.length && i < from + within; i += 1) {
    const token = tokens[i];
    if (!token?.isWord) return false;
    if (isRole(token)) return true;
  }
  return false;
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
  if (!head) return false;
  const word = bareLower(head);
  if (isPossessive(head) && !PERSON_ROLES.has(word)) return false;
  if (CREATURES.has(word)) return isName(tokens[i + 1]);
  if (!PERSON_ROLES.has(word)) return false;
  return hasDeterminer || isName(tokens[i + 1]);
}

/** "Quillon Varr-Hesk, a cook.", "Grimtooth the goblin", "Vola leads the choir." */
function nameAsSubject(tokens: Token[]): boolean {
  const first = tokens[0];
  if (!first || !isName(first)) return false;
  if (LEADING_NOT_A_NAME.has(first.lower) || NOT_A_PERSON_SUBJECT.has(first.lower)) return false;
  let i = 1;
  while (isName(tokens[i])) i += 1;
  const next = tokens[i];
  if (!next) return false;
  if (!next.isWord || next.lower === 'the' || next.lower === 'is' || next.lower === 'was') {
    return roleFollows(tokens, i + 1);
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
  return titleOrRoleAsSubject(tokens) || nameAsSubject(tokens) || nameIsGiven(tokens);
}

/**
 * People holds named people. An `npc` row that is an action or an event is Plot,
 * the journal group those bullets already use, so the line stays on the list.
 */
export function journalFactGroup(type: string, content: string): string {
  if (type === 'npc' && !readsAsPerson(content)) return 'plot_point';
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
