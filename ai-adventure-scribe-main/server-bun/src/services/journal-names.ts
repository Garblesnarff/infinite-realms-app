/**
 * One name for each place and person in the Journal (#2079). The story map's name and the cast's
 * name win: a memory row that leads with such a name, a variant of it (spaces and hyphens are
 * equal, a leading "The" or a title is optional) or a part that only one name holds, goes under
 * that name. Pure rules; journal-people.ts loads the names and the hero's messages.
 */
import {
  endsLeadingName,
  journalFactGroup,
  journalPlaceKey,
} from '../../../shared/journal-fact-group';
import {
  CREATURES,
  LEADING_NOT_A_NAME,
  PERSON_ROLES,
  PERSON_VERBS,
} from '../../../shared/journal-person-words';

export interface JournalName {
  key: string;
  name: string;
}

/** Words for a part of a place. A way ("path", "road", "bridge") leads elsewhere, so none here. */
const PIECE = `(?:chambers?|square|tower|steps|stairs|altar|hall|rooms?|cellar|courtyard|yard|roof|nave|gallery|interior|entrance)`;

const TITLES = new Set(
  `abbess abbot brother sister father mother grandmother grandfather factor captain sergeant
  sheriff deputy doctor dr professor widow old master mistress mayor sir lady lord saint chef head
  commodore king queen prince princess reverend auditor registrar maestro madame granny`.split(
    /\s+/,
  ),
);

/** A name that holds one of these is not split into parts: "Little Fig" is never "Fig". */
const COMMON_WORDS = new Set(
  `little young old big gives breaks glass iron grey gray dead one man woman boy girl first last
  new black white red blue green silver gold bone ash salt tin brass wax with from who that
  stranger faceless sleeping silent blind lost hollow deep`.split(/\s+/),
);

const WORD = /[\p{L}\p{M}\p{N}]+(?:['\u2019][\p{L}\p{M}]+)?/gu;

/** The key two spellings of one name share. */
export function nameKey(name: string): string {
  return journalPlaceKey(name.trim().replace(/^the\s+/iu, ''));
}

const bare = (name: string): string => name.trim().replace(/^the\s+/iu, '');

/** A way leads somewhere else: "The Sunken Temple road" is not the Temple. */
const WAY_AFTER = new RegExp(
  `^(?:['\u2019]s)?\\s+(?:path|road|trail|bridge)s?(?![\\p{L}\\p{M}\\p{N}])`,
  'iu',
);

/** A row or a label without opening quotes and without a leading "The". */
const rowText = (content: string): string => bare(content.trim().replace(/^[\u201C"'*_]+/, ''));

/** The words of a name, apart from possessive endings. */
const wordsOf = (name: string): string[] =>
  (name.match(WORD) ?? []).map((word) => word.replace(/['\u2019]s$/u, ''));

function namePattern(name: string): string {
  return bare(name)
    .split(/[\s\u2010-\u2015-]+/u)
    .filter(Boolean)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['\u2019]/g, "['\u2019]"))
    .join('[\\s\\u2010-\\u2015-]*');
}

const WORD_END = `(?![\\p{L}\\p{M}\\p{N}])`;

/** What one name needs for matching, worked out once: a Journal asks for it for every row. */
interface NameForm {
  /** The letters a match must begin with: the first word, up to any apostrophe. */
  opening: string;
  letter: string;
  pattern: string;
  leading: Map<string, RegExp>;
  anywhere: RegExp | null;
}

const ascii = (letter: string): boolean => letter !== '' && letter.charCodeAt(0) < 128;

const forms = new Map<string, NameForm>();
function formOf(name: string): NameForm {
  let form = forms.get(name);
  if (!form) {
    if (forms.size > 5000) forms.clear();
    const opening = bare(name).split(/[\s\u2010-\u2015'\u2019-]/u)[0];
    form = {
      opening,
      letter: opening.charAt(0).toLowerCase(),
      pattern: namePattern(name),
      leading: new Map(),
      anywhere: null,
    };
    forms.set(name, form);
  }
  return form;
}

/** What follows `name` when `text` leads with it, or null. */
function after(text: string, name: string, flags: string): string | null {
  const form = formOf(name);
  // Most rows do not start with the name: the first letter settles that without a pattern.
  // Only for ASCII: other letters can match under `i` without sharing a lower case.
  const head = text.charAt(0);
  const plain = ascii(head) && ascii(form.letter);
  if (!form.pattern || (plain && head.toLowerCase() !== form.letter)) return null;
  let regex = form.leading.get(flags);
  if (!regex) {
    regex = new RegExp(`^${form.pattern}${WORD_END}`, flags);
    form.leading.set(flags, regex);
  }
  const match = text.match(regex);
  return match ? text.slice(match[0].length) : null;
}

/**
 * Whether another name holds a word, so a part of this name is not one only it holds. A
 * possessive is not holding it: "Zdena's Pastry Stall" is Zdena's own.
 */
function heldByOthers(word: string, own: string, names: string[]): boolean {
  const holders = holdersOf(names).get(word.toLocaleLowerCase());
  if (!holders) return false;
  return holders.size > 1 || !holders.has(nameKey(own));
}

/** Each word of a list of names, with the names that hold it; built once per list. */
const wordIndexes = new WeakMap<string[], Map<string, Set<string>>>();
function holdersOf(names: string[]): Map<string, Set<string>> {
  let index = wordIndexes.get(names);
  if (!index) {
    index = new Map();
    for (const name of names) {
      const key = nameKey(name);
      for (const word of name.match(WORD) ?? []) {
        const lower = word.toLocaleLowerCase();
        index.set(lower, (index.get(lower) ?? new Set()).add(key));
      }
    }
    wordIndexes.set(names, index);
  }
  return index;
}

const PIECE_AFTER = new RegExp(`^(?:['\u2019]s)?\\s+${PIECE}${WORD_END}`, 'iu');
const PIECE_OF = new RegExp(`^${PIECE}\\s+of\\s+(?:the\\s+)?`, 'iu');

/**
 * The place a Places row is about. `shown` are the places the player knows; `allNames` are every
 * name on the map, so that "The Heartwood Basin" is never filed under "The Heartwood" and a head
 * noun two places share ("Tower") matches neither.
 */
export function placeOfRow(
  content: string,
  shown: JournalName[],
  allNames: string[],
): JournalName | null {
  let text = rowText(content);
  const ofPiece = text.match(PIECE_OF);
  if (ofPiece) text = text.slice(ofPiece[0].length);

  const goesOn = (rest: string): boolean => PIECE_AFTER.test(rest) || endsLeadingName(rest);
  // The longest name that leads the row decides, shown or not. Any word may follow it, except
  // a way, and "of", which makes another name ("The Gate of Basalt" is not "The Gate").
  const whole = allNames
    .filter((name) => after(text, name, 'iu') !== null)
    .sort((a, b) => nameKey(b).length - nameKey(a).length)[0];
  if (whole) {
    const rest = after(text, whole, 'iu')!;
    if (WAY_AFTER.test(rest) || /^\s+of(?![\p{L}\p{M}\p{N}])/iu.test(rest)) return null;
    return shown.find((place) => nameKey(place.name) === nameKey(whole)) ?? null;
  }

  const byHead = shown.filter((place) => {
    const words = wordsOf(bare(place.name));
    const head = words[words.length - 1];
    if (words.length < 2 || !head || heldByOthers(head, place.name, allNames)) return false;
    // Case matters: "Pool chamber" names the place, "pool of blood" does not.
    const rest = after(text, head, 'u');
    return rest !== null && goesOn(rest);
  });
  return byHead.length === 1 ? byHead[0] : null;
}

export interface JournalPerson extends JournalName {
  /** The full name, or the name without its title: read in any spelling. */
  names: string[];
  /** A given name or surname that only this person holds: read as written, case and all. */
  parts: string[];
}

const isOrdinaryWord = (word: string): boolean => {
  const lower = word.toLocaleLowerCase();
  return LEADING_NOT_A_NAME.has(lower) || PERSON_ROLES.has(lower) || CREATURES.has(lower);
};

function withoutTitle(name: string): string {
  const words = bare(name).split(/\s+/);
  while (words.length > 1 && TITLES.has(words[0].toLocaleLowerCase())) words.shift();
  return words.join(' ');
}

/**
 * The people a Journal can name, from the cast and the DM's speaker labels. A one-word name that
 * is an ordinary word ("Dragon", "Chef") is no one. `placeNames` keep "Porcelain" of
 * "Grandmother Porcelain" from naming a person when a place holds the word too.
 */
export function journalPeople(castNames: string[], placeNames: string[]): JournalPerson[] {
  const people = new Map<string, string>();
  for (const raw of castNames) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = nameKey(name);
    if (key.length < 2 || name.length > 60 || people.has(key)) continue;
    if (wordsOf(bare(name)).length === 1 && isOrdinaryWord(bare(name))) continue;
    people.set(key, name);
  }
  const allNames = [...people.values(), ...placeNames];
  const short = [...people.values()].map(withoutTitle).map(nameKey);

  return [...people].map(([key, name]) => {
    const names = [name];
    const shortened = withoutTitle(name);
    const shortKey = nameKey(shortened);
    if (
      shortKey !== key &&
      !people.has(shortKey) &&
      short.filter((other) => other === shortKey).length === 1 &&
      !isOrdinaryWord(shortened) &&
      !(wordsOf(shortened).length === 1 && heldByOthers(shortened, name, allNames))
    ) {
      names.push(shortened);
    }
    const words = wordsOf(shortened);
    const personal =
      words.length === 2 &&
      words.every((word) => /^\p{Lu}/u.test(word) && !COMMON_WORDS.has(word.toLocaleLowerCase()));
    const parts = personal
      ? words.filter((word) => !isOrdinaryWord(word) && !heldByOthers(word, name, allNames))
      : [];
    return { key, name, names, parts };
  });
}

/**
 * The one person of `named` who holds a label that is a title alone: "Chef" is Chef Ambrosius while
 * the story has named no other chef (#2079). Null for any other name, and when two people hold it.
 */
function holderOfTitle(label: string, named: JournalPerson[]): JournalPerson | null {
  const title = bare(label).toLocaleLowerCase();
  if (!TITLES.has(title)) return null;
  // "The Chef's Assistant" is no chef, so the possessive stays.
  const holders = named.filter(({ name }) =>
    (name.match(WORD) ?? []).slice(0, -1).some((word) => word.toLocaleLowerCase() === title),
  );
  return holders.length === 1 ? holders[0] : null;
}

const POSSESSIVE = /^['\u2019]/u;

/** The person a People row is about: the longest name or part that leads it. */
export function personOfRow(content: string, people: JournalPerson[]): JournalPerson | null {
  const text = rowText(content);
  let best: { person: JournalPerson; length: number } | null = null;
  const offer = (person: JournalPerson, length: number): void => {
    if (!best || length > best.length) best = { person, length };
  };
  for (const person of people) {
    for (const name of person.names) {
      const rest = after(text, name, 'iu');
      // "Little Fig's mother" is a row about someone else.
      if (rest !== null && !POSSESSIVE.test(rest)) offer(person, text.length - rest.length);
    }
    for (const part of person.parts) {
      const rest = after(text, part, 'u');
      // "Ines Okonjo" is not Ines Calado, and "Zdena's stall" is a place.
      if (rest !== null && !POSSESSIVE.test(rest) && !/^\s+\p{Lu}/u.test(rest)) {
        offer(person, text.length - rest.length);
      }
    }
  }
  return (best as { person: JournalPerson } | null)?.person ?? null;
}

const VERB_NEXT = new RegExp(`^\\s+(${[...PERSON_VERBS].join('|')})${WORD_END}`, 'u');

/**
 * Whether the DM's prose names this person. Case matters ("saplings" are not "The Saplings"). A
 * one-word name counts inside a sentence or before a person's verb, never as a sentence's first
 * word alone ("End of the line.").
 */
export function proseNames(text: string, person: JournalPerson): boolean {
  return [...person.names, ...person.parts].some((name) => {
    // Most messages do not hold the name at all.
    const form = formOf(name);
    if (!form.pattern || !text.includes(form.opening)) return false;
    form.anywhere ??= new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${form.pattern}${WORD_END}`, 'gu');
    const single = wordsOf(bare(name)).length === 1;
    for (const match of text.matchAll(form.anywhere)) {
      const before = text.slice(0, match.index);
      const rest = text.slice(match.index + match[0].length);
      const part = person.parts.includes(name);
      if (part && (POSSESSIVE.test(rest) || /^\s+\p{Lu}/u.test(rest))) continue;
      if (!single || /[\p{Ll}\d,;]\s+(?:the\s+)?$/u.test(before) || VERB_NEXT.test(rest)) {
        return true;
      }
    }
    return false;
  });
}

const NOT_A_SPEAKER = new Set(
  ['unknown npc', 'unknown', 'dm', 'dungeon master', 'narrator', 'you', 'player'].map(nameKey),
);

export interface JournalRow {
  id: string;
  type: string | null;
  content: string;
  createdAt: Date | string | null;
}

export interface JournalNames {
  /** The person or place a row goes under, by row id. */
  entries: Map<string, JournalName & { type: 'npc' | 'location' }>;
  /** Everyone named, most recently named first. */
  people: JournalName[];
}

export interface JournalNameSources {
  cast: string[];
  /** Every place name on the map, known or not: for telling names apart only. */
  placeNames: string[];
  knownPlaces: JournalName[];
  heroName: string;
  /** DM messages of this hero, newest first. */
  messages: Array<{ text: string; speakers: string[]; createdAt: number }>;
}

/** Pure: the names for one Journal, from the rows and the sources. */
export function nameJournal(rows: JournalRow[], sources: JournalNameSources): JournalNames {
  const hero = new Set(
    [sources.heroName, sources.heroName.split(/\s+/)[0] ?? ''].map(nameKey).filter(Boolean),
  );
  const speakers = [...new Set(sources.messages.flatMap((message) => message.speakers))].filter(
    (name) =>
      /^\p{Lu}/u.test(name.trim()) && !NOT_A_SPEAKER.has(nameKey(name)) && !hero.has(nameKey(name)),
  );
  const placeKeys = new Set(sources.placeNames.map(nameKey));
  const cast = journalPeople(sources.cast, sources.placeNames);
  // A speaker the cast already holds, by any of its names, is that cast member.
  const known = (name: string): JournalPerson | null => personOfRow(name, cast);
  const people = journalPeople(
    [...sources.cast, ...speakers.filter((name) => !known(name) && !placeKeys.has(nameKey(name)))],
    sources.placeNames,
  ).filter((person) => !hero.has(person.key));

  const lastNamed = new Map<string, number>();
  const name = (person: JournalPerson, at: number): void => {
    if (at >= (lastNamed.get(person.key) ?? -Infinity)) lastNamed.set(person.key, at);
  };

  for (const message of sources.messages) {
    const text = message.text.replace(/\[[A-Z_]+:[^\]]*\]/g, ' ');
    const spoke = new Set(
      message.speakers.flatMap((speaker) => personOfRow(speaker, people)?.key ?? []),
    );
    for (const person of people) {
      if (spoke.has(person.key) || proseNames(text, person)) name(person, message.createdAt);
    }
  }

  const entries: JournalNames['entries'] = new Map();
  for (const row of rows) {
    if (row.type !== 'npc' && row.type !== 'location') continue;
    const group = journalFactGroup(row.type, row.content);
    if (row.type === 'location' && (group === 'location' || group === null)) {
      const place = placeOfRow(row.content, sources.knownPlaces, sources.placeNames);
      if (place) entries.set(row.id, { ...place, type: 'location' });
    } else if (row.type === 'npc' || group === 'npc') {
      const person = personOfRow(row.content, people);
      if (!person) continue;
      entries.set(row.id, { key: person.key, name: person.name, type: 'npc' });
      name(person, row.createdAt ? new Date(row.createdAt).getTime() : 0);
    }
  }

  const named = people.filter((person) => lastNamed.has(person.key));
  // A cast can hold "Balthazar" and "Head Chef Balthazar": the story that named one named a chef.
  const told = people.filter(
    ({ key, name: full }) => lastNamed.has(key) || lastNamed.has(nameKey(withoutTitle(full))),
  );
  for (const person of named) {
    const holder = holderOfTitle(person.name, told);
    if (!holder || !lastNamed.has(holder.key)) continue;
    name(holder, lastNamed.get(person.key)!);
    lastNamed.delete(person.key);
    for (const [id, entry] of entries) {
      if (entry.type === 'npc' && entry.key === person.key) {
        entries.set(id, { key: holder.key, name: holder.name, type: 'npc' });
      }
    }
  }

  return {
    entries,
    people: people
      .filter((person) => lastNamed.has(person.key))
      .sort((a, b) => lastNamed.get(b.key)! - lastNamed.get(a.key)!)
      .map(({ key, name: label }) => ({ key, name: label })),
  };
}

/** The speaker labels of a stored DM reply (`context.narration_segments`). */
export function speakersOf(context: unknown): string[] {
  const segments = (context as { narration_segments?: unknown } | null)?.narration_segments;
  if (!Array.isArray(segments)) return [];
  return segments.flatMap((segment) => {
    const { type, character } = (segment ?? {}) as { type?: unknown; character?: unknown };
    return type === 'character' && typeof character === 'string' && character.trim()
      ? [character.trim()]
      : [];
  });
}
