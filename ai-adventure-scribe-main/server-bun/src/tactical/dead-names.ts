/**
 * The creatures that a player's words name, on a board with a dead one (#2253).
 *
 * The readers after this one know a creature by its full name, and give a name that the dead and the
 * living share to the living. So "I attack Dutch" (Dutch Pellam is dead), "I attack the dead goblin"
 * and "I attack the corpse" would fall to whoever is nearest. Here such words become the slug of the
 * creature that they mean, which every later reader knows. A question costs the player nothing, a
 * blow at the wrong creature does.
 *
 * One rule for all of them: at each word, the longest name that fits wins. So "the dire wolf" is
 * never the Wolf, and "Goblin 10" is never Goblin 1. Words are looked up in a table, one at a time:
 * no pattern is built from a name.
 */
import { BODY_PART, WEAPON_NOUN } from './player-attack-input.js';

import type { TacticalDigest } from './digest-parse.js';

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'");
const wordsOf = (name: string): string[] =>
  fold(name)
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];

const ARTICLE = /^(?:the|an?|that|this|these|those)$/;
/** Words that are part of many names and name nobody. */
const NO_NAME =
  /^(?:the|an?|of|and|or|in|on|at|to|for|from|by|with|it|one|thing|creature|monster|beast|enemy|foe|man|woman|figure|guy|dead|\d+)$/;
const NOT_A_CREATURE = new RegExp(`^(?:${WEAPON_NOUN}|${BODY_PART})$`, 'i');
const DEAD = /^(?:dead|slain|lifeless)$/;
const BODY = /^(?:body|bodies|corpses?|remains|carcass|carcasses)$/;
const OWNED = /^(?:my|his|her|its|their|your|our|s)$/;
/** Where something is, not what is struck: "beside the body", "from behind Dutch". */
const PLACE =
  /^(?:from|behind|beside|near|over|under|past|by|around|between|above|below|alongside|across|for|like|after|before|without|with|using)$/;
const AIM = /^(?:at|on|into|in|against|towards?|to|through|of)$/;
/** What can stand after a name that is the whole object: "Dutch with my sword", not "old bridge". */
const AFTER_NAME =
  /^(?:at|into|on|in|through|across|down|out|for|from|against|straight|right|back|up|with|using|and|or|again|once|twice|now|first|next|near|beside|behind|more|hard|before|after|while|as|until|to|by|over|who|that|so|then|\w+ly)$/;
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ORDINALS = 'first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ');

interface Names {
  /** The living creatures and the dead with this full name. */
  living: string[];
  dead: string[];
  /** Those with these words as a part of a longer name. */
  livingPart: string[];
  deadPart: string[];
}

/** "Goblins", "wolves", "bodies": the last word of a name for more than one. */
const pluralsOf = (word: string): string[] => [
  `${word}s`,
  `${word}es`,
  ...(/(?:f|fe)$/.test(word) ? [word.replace(/fe?$/, 'ves')] : []),
  ...(/[^aeiou]y$/.test(word) ? [word.replace(/y$/, 'ies')] : []),
  ...(/man$/.test(word) ? [word.replace(/man$/, 'men')] : []),
];

function namesOnBoard(digest: TacticalDigest): Map<string, Names> {
  const names = new Map<string, Names>();
  const add = (words: string[], list: keyof Names, slug: string): void => {
    const key = words.join(' ');
    const entry = names.get(key) ?? { living: [], dead: [], livingPart: [], deadPart: [] };
    if (!entry[list].includes(slug)) entry[list].push(slug);
    names.set(key, entry);
  };
  const learn = (slug: string, name: string, isDead: boolean): void => {
    const full = isDead ? 'dead' : 'living';
    const part = isDead ? 'deadPart' : 'livingPart';
    const words = wordsOf(name);
    for (const whole of [words, wordsOf(slug)]) {
      add(whole, full, slug);
      if (whole.length > 1 && ARTICLE.test(whole[0]!)) add(whole.slice(1), full, slug);
    }
    const isName = (word: string): boolean => word.length > 2 && !NO_NAME.test(word);
    for (let start = 0; start < words.length; start += 1) {
      for (let end = start + 1; end <= words.length; end += 1) {
        const run = words.slice(start, end);
        const last = run.at(-1)!;
        if (!isName(run[0]!) || !(isName(last) || (run.length > 1 && /^\d+$/.test(last)))) continue;
        if (run.length === 1 && NOT_A_CREATURE.test(last)) continue;
        add(run, part, slug);
        for (const plural of pluralsOf(last)) add([...run.slice(0, -1), plural], part, slug);
      }
    }
  };
  for (const [slug, name] of digest.dead) learn(slug, name, true);
  for (const entity of digest.entities.values()) {
    learn(entity.id, entity.name ?? entity.id, false);
  }
  return names;
}

/** "Beside the " at the end of a text, once the creature after it is taken out. */
const withoutPlace = (text: string): string => {
  const at = /([a-z]+)\s+(?:(?:the|an?|that|this)\s+)?$/i.exec(text);
  return at && PLACE.test(at[1]!.toLowerCase()) ? text.slice(0, at.index) : text;
};

interface Word {
  text: string;
  start: number;
  end: number;
}

/** A creature in the player's words. `slug` null: a dead one without a name ("the corpse"). */
interface Found {
  start: number;
  end: number;
  slug: string | null;
  isDead: boolean;
  /** Words that say "dead", "body" or "corpse" stand with it. */
  isMarked: boolean;
  isStruck: boolean;
  /** The later readers do not read these words as this creature. */
  isNew: boolean;
}

export interface ClausesOf {
  /** The clauses that declare the player's attack. Only there an ordinary word can be a name. */
  strikes: (text: string) => string[];
  spellName: (clause: string) => string | undefined;
}

export interface DeadNames {
  text: string;
  /** The words mean a dead creature and do not say which one of several. */
  isNameless: boolean;
}

const HEALS = /\b(?:heals?|healing|cures?)\b/i;

/** The player's words, with each creature that a later reader could take for another one as a slug. */
export function nameTheDead(
  playerInput: string,
  digest: TacticalDigest,
  { strikes, spellName }: ClausesOf,
): DeadNames {
  const text = fold(playerInput);
  const names = namesOnBoard(digest);
  const longest = Math.max(...[...names.keys()].map((key) => key.split(' ').length));
  const words: Word[] = [...text.matchAll(/[a-z0-9]+/gi)].map((match) => ({
    text: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
  /** Whether nothing but a space or a hyphen stands between a word and the one before it. */
  const isJoined = (index: number): boolean =>
    /^[\s_#'()-]*$/.test(text.slice(words[index - 1]!.end, words[index]!.start)) ||
    (words[index - 1]!.text.length < 4 &&
      /^\.\s$/.test(text.slice(words[index - 1]!.end, words[index]!.start)));

  // Where the player acts on a creature. A part of a name counts only here.
  const acts: Array<{ start: number; end: number; isHeal: boolean }> = [];
  const spells = new Map<string, string | undefined>();
  const mark = (clause: string, from: number, isHeal: boolean): number => {
    const start = text.indexOf(clause, from);
    if (start < 0) return from;
    if (!spells.has(clause)) spells.set(clause, spellName(clause));
    const spell = spells.get(clause);
    const skip = spell ? clause.toLowerCase().indexOf(spell.toLowerCase()) : -1;
    acts.push({
      start: skip < 0 ? start : start + skip + spell!.length,
      end: start + clause.length,
      isHeal,
    });
    return start + clause.length;
  };
  let from = 0;
  for (const clause of strikes(text)) from = mark(clause, from, false);
  from = 0;
  for (const clause of text.split(/[,.;!?]+/))
    if (HEALS.test(clause)) from = mark(clause, from, true);
  const actAt = (word: Word) => acts.find((act) => word.start >= act.start && word.end <= act.end);

  /** Whether the words before this one make it what is struck. */
  const isStruck = (index: number): boolean => {
    if (index > 0 && isJoined(index) && words[index - 1]!.text === 'my') return false;
    const act = actAt(words[index]!);
    for (let at = index - 1; at >= 0 && words[at]!.start >= (act?.start ?? 0); at -= 1) {
      const word = words[at]!.text;
      const before = words[at - 1]?.text ?? '';
      if (word === 'for' && /^(?:go|goes|going|aim|aiming)$/.test(before)) return true;
      if (PLACE.test(word)) return false;
      // "The heart of Dutch" is Dutch, "the name of Dutch" is not.
      if (word === 'of') return NOT_A_CREATURE.test(before);
      if (AIM.test(word)) return true;
    }
    return true;
  };
  const nearest = (slugs: string[], isHeal: boolean): string | undefined => {
    const hero = digest.entities.get(digest.activeId ?? '');
    const distance = (slug: string): number => hero?.relations.get(slug)?.distanceFeet ?? Infinity;
    return slugs
      .filter((slug) => slug !== hero?.id && (isHeal || hero?.relations.has(slug)))
      .sort((a, b) => distance(a) - distance(b))[0];
  };

  /** The names that the words from `index` can be, the longest first, with the words they take. */
  function* namesAt(
    index: number,
  ): Generator<{ entry: Names; next: number; isNumberWord: boolean }> {
    let most = 1;
    while (most <= longest && index + most < words.length && isJoined(index + most)) most += 1;
    for (let size = most; size > 0; size -= 1) {
      const run = words.slice(index, index + size).map((word) => word.text);
      const next = index + size;
      const entry = names.get(run.join(' '));
      if (entry) yield { entry, next, isNumberWord: false };
      // "Goblin one", "goblin number one" and "the first goblin", but not "the goblin one last time".
      const number = NUMBERS.indexOf(run.at(-1)!) + 1;
      if (
        number &&
        size > 1 &&
        !/^(?:last|more|final|time|by|of|at|after)$/.test(words[next]?.text ?? '')
      ) {
        const base = run.slice(0, /^(?:number|no|nr)$/.test(run.at(-2)!) ? -2 : -1);
        const numbered = names.get([...base, number].join(' '));
        if (numbered) yield { entry: numbered, next, isNumberWord: true };
      }
      const ordinal = ORDINALS.indexOf(run[0]!) + 1;
      const counted = ordinal && names.get([...run.slice(1), ordinal].join(' '));
      if (counted) yield { entry: counted, next, isNumberWord: true };
    }
  }

  /** The creature whose name starts at this word. */
  const readName = (index: number, isMarked: boolean): (Found & { next: number }) | null => {
    const act = actAt(words[index]!);
    for (const { entry, next, isNumberWord } of namesAt(index)) {
      const last = words[next - 1]!;
      const isBody = next < words.length && isJoined(next) && bodyAfter(next) !== null;
      const marked = isMarked || isBody;
      const found = (slug: string, isDead: boolean, isNew: boolean) => ({
        start: words[index]!.start,
        end: last.end,
        slug,
        isDead,
        isMarked: marked && isDead,
        isStruck: !!act && isStruck(index),
        isNew,
        next,
      });
      const dead = entry.dead[0] ?? entry.deadPart[0];
      if (marked && dead) return found(dead, true, true);
      if (entry.living.length) return found(entry.living[0]!, false, isNumberWord);
      if (entry.dead.length) return found(entry.dead[0]!, true, isNumberWord);
      // A part of a name: only as the whole object of what the player does.
      const after = words[next];
      const isWhole =
        !after ||
        after.start >= (act?.end ?? 0) ||
        !isJoined(next) ||
        AFTER_NAME.test(after.text) ||
        (after.text === 's' &&
          (NOT_A_CREATURE.test(words[next + 1]?.text ?? '') ||
            NOT_A_CREATURE.test(words[next + 2]?.text ?? '')));
      if (!act || !isWhole || !isStruck(index)) continue;
      const living = nearest(entry.livingPart, act.isHeal);
      if (living) return found(living, false, true);
      if (entry.deadPart.length) return found(entry.deadPart[0]!, true, true);
    }
    return null;
  };
  /** "'s corpse", "body", "'s lifeless body" from this word on: the word after it, else null. */
  const bodyAfter = (index: number): number | null => {
    let at = index;
    if (words[at]?.text === 's') at += 1;
    if (DEAD.test(words[at]?.text ?? '')) at += 1;
    return BODY.test(words[at]?.text ?? '') ? at + 1 : null;
  };

  const found: Found[] = [];
  for (let index = 0; index < words.length; ) {
    // A living Dead Knight is no dead knight: a name that starts here goes first.
    const named = readName(index, false);
    if (named) {
      const body = named.isMarked ? bodyAfter(named.next) : null;
      if (body) named.end = words[body - 1]!.end;
      found.push(named);
      index = body ?? named.next;
      continue;
    }
    const isDeadWord = DEAD.test(words[index]!.text);
    if (!isDeadWord && !BODY.test(words[index]!.text)) {
      index += 1;
      continue;
    }
    // "The dead goblin", "the dead old goblin", "the lifeless body of the goblin".
    let at = index;
    let isBody = !isDeadWord;
    if (isDeadWord && bodyAfter(index)) {
      at = index + 1;
      isBody = true;
    }
    at += 1;
    if (isBody && words[at]?.text === 'of') {
      at += 1;
      while (words[at] && (ARTICLE.test(words[at]!.text) || DEAD.test(words[at]!.text))) at += 1;
    }
    const isNoun = (word: Word | undefined): boolean =>
      !!word && !AFTER_NAME.test(word.text) && !ARTICLE.test(word.text) && !AIM.test(word.text);
    const owner = words[index - 1]?.text ?? '';
    const start = words[ARTICLE.test(owner) ? index - 1 : index]!.start;
    const says = isBody
      ? words[at - 1]!.text === 'of' ||
        ARTICLE.test(words[at - 1]!.text) ||
        DEAD.test(words[at - 1]!.text)
      : true;
    const whose =
      says && words[at] && isJoined(at)
        ? (readName(at, true) ??
          (isDeadWord && isNoun(words[at]) && words[at + 1] && isJoined(at + 1)
            ? readName(at + 1, true)
            : null))
        : null;
    if (whose?.isDead) {
      found.push({ ...whose, start, isStruck: !!actAt(words[index]!) && isStruck(index) });
      index = whose.next;
      continue;
    }
    // Nobody with that name is dead, or no name at all: "the corpse", "the dead man", "the dead".
    const act = actAt(words[index]!);
    if (act && isStruck(index) && (isBody ? !OWNED.test(owner) : ARTICLE.test(owner))) {
      const noun = !isBody && isNoun(words[at]) && isJoined(at) ? words[at]! : words[at - 1]!;
      const end = whose
        ? whose.end
        : isBody
          ? words[isDeadWord ? index + 1 : index]!.end
          : noun.end;
      found.push({
        start,
        end,
        slug: null,
        isDead: true,
        isMarked: true,
        isStruck: true,
        isNew: true,
      });
      while (index < words.length && words[index]!.start < end) index += 1;
      continue;
    }
    index += 1;
  }

  const struck = found.filter((creature) => creature.isStruck);
  const onlyTheDead = struck.length > 0 && struck.every(({ isDead }) => isDead);
  const isHero = (creature: Found): boolean => creature.slug === digest.activeId;
  let read = '';
  let end = 0;
  for (const creature of found) {
    // "The dire wolf beside the wolf": the wolf is where he lies. A body beside a foe is no target.
    const isPlace =
      !creature.isStruck &&
      !!actAt({ text: '', start: creature.end - 1, end: creature.end }) &&
      (creature.isDead ? creature.isMarked : onlyTheDead && !isHero(creature));
    if (!isPlace && !creature.isNew) continue;
    const first = isPlace ? 0 : creature.start;
    const kept = isPlace ? withoutPlace(text.slice(end, creature.start)) : text.slice(end, first);
    read += kept + (isPlace ? '' : (creature.slug ?? [...digest.dead.keys()][0]!));
    end = creature.end;
  }
  if (!end) return { text: playerInput, isNameless: false };
  return {
    text: read + text.slice(end),
    isNameless: digest.dead.size > 1 && struck.some(({ slug }) => slug === null),
  };
}
