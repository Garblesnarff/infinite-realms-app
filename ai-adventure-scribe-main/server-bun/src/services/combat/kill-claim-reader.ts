/**
 * Who dies in a sentence of the story (#2236).
 *
 * The kill check used to blame each creature that a sentence names, so "Goblin 2 steps over the
 * slain Goblin 1" was a claim against the living Goblin 2. Here each death word gets its own victim:
 * "X is dead" kills the name before it, "you kill X" the name after it, and "the final blow" the
 * name in its clause, else the next one. Pure text; the caller knows who is alive.
 */

/** A creature that the story can name. */
export interface NamedCreature {
  id: string;
  name?: string | null;
  isPlayer: boolean;
}

/** One place where the text names a creature, or several that share the name. */
interface Mention {
  start: number;
  end: number;
  ids: string[];
  /** "The last goblin", "both goblins": the name covers more than a creature that is dead already. */
  covers: 'one' | 'each';
  /** "Goblin 2's shield": the creature is the owner, not the subject. */
  possessive: boolean;
  isPlayer: boolean;
}

/** Who died. With `one`, one of these creatures did, and the text does not say which. */
export interface Victim {
  ids: string[];
  covers: 'one' | 'each';
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const tokensOf = (name: string): string[] =>
  name
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((token) => token.length > 3 && !/^\d+$/.test(token));

const NUMBER_WORDS = [
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];
const ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
];

interface Family {
  /** The name without its number, in lower case. */
  stem: string;
  /** Number ("" for a creature with no number) to participant id. */
  members: Map<string, NamedCreature>;
}

function familiesOf(roster: readonly NamedCreature[]): Family[] {
  const families = new Map<string, Family>();
  for (const creature of roster) {
    const name = (creature.name || creature.id).toLowerCase().trim();
    const numbered = /^(.*?\S)[\s-]+(\d+)$/.exec(name);
    const stem = (numbered?.[1] ?? name).replace(/^(?:the|an?)\s+/, '');
    const family = families.get(stem) ?? { stem, members: new Map() };
    // Two creatures with the same whole name: the second one gets a key that no text can name.
    const key = numbered?.[2] ?? '';
    family.members.set(family.members.has(key) ? `${key}#${creature.id}` : key, creature);
    families.set(stem, family);
  }
  return [...families.values()];
}

/** The words that name each family: its whole name, or a word of it that no other family has. */
function namePatterns(families: readonly Family[]): Array<{ words: string; families: Family[] }> {
  const byWords = new Map<string, Family[]>();
  for (const family of families) byWords.set(family.stem, [family]);
  for (const family of families) {
    const numbered = [...family.members.keys()].some((key) => key !== '');
    for (const token of new Set(tokensOf(family.stem))) {
      if (byWords.has(token) && byWords.get(token)![0].stem === token) continue;
      const others = families.filter(
        (other) => other !== family && tokensOf(other.stem).includes(token),
      );
      // "Goblin" of Goblin Boss and Goblin Archer names neither; numbered groups still answer to it.
      if (others.length && !numbered) continue;
      byWords.set(token, [...new Set([...(byWords.get(token) ?? []), family])]);
    }
  }
  return [...byWords]
    .map(([words, named]) => ({ words, families: named }))
    .sort((a, b) => b.words.length - a.words.length);
}

const UNIT = /^\s*(?:-?\s*(?:feet|foot|ft|paces?|yards?|hp|hit|damage|points?|more|of|times)\b)/i;

/** The numbers directly after a name: "1", "-2", "#2", "two", "s 1 and 2". */
function numbersAfter(text: string): { numbers: string[]; length: number } {
  const list =
    /^(?:'?e?s)?[\s#-]{0,3}((?:\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\b(?:(?:\s*,\s*|\s+(?:and|or)\s+)\d{1,3}\b)*)/i.exec(
      text,
    );
  if (!list || UNIT.test(text.slice(list[0].length))) return { numbers: [], length: 0 };
  const numbers = list[1]
    .toLowerCase()
    .split(/[^a-z0-9]+|\band\b|\bor\b/)
    .filter(Boolean)
    .map((word) => {
      const at = NUMBER_WORDS.indexOf(word);
      return at < 0 ? word : String(at + 1);
    });
  return { numbers, length: list[0].length };
}

const COVERS_EACH =
  /\b(?:last|other|remaining|only|surviving|both|all|every|each|two|three|four|rest)(?:\s+(?:of|the|living|standing))*\s*$/i;

export type NameReader = (sentence: string) => Mention[];

/** Reads every place where a sentence names a creature of the roster. */
export function nameReader(roster: readonly NamedCreature[]): NameReader {
  const patterns = namePatterns(familiesOf(roster)).map((pattern) => ({
    ...pattern,
    find: new RegExp(`(?<![a-z0-9])${escapeRegExp(pattern.words)}(?![a-z0-9]{3})`, 'gi'),
  }));
  return (sentence) => {
    const mentions: Mention[] = [];
    for (const { find, families } of patterns) {
      for (const match of sentence.matchAll(find)) {
        const start = match.index;
        const bare = start + match[0].length;
        if (mentions.some((other) => start < other.end && bare > other.start)) continue;
        const members = families.flatMap((family) => [...family.members]);
        const after = numbersAfter(sentence.slice(bare));
        const isNumbered = members.some(([key]) => key !== '');
        const before = sentence.slice(Math.max(0, start - 40), start);
        const ordinal = isNumbered
          ? ORDINALS.findIndex((word) =>
              new RegExp(`\\b${word}\\s+(?:of\\s+the\\s+)?(?:[a-z]+\\s+)?$`, 'i').test(before),
            )
          : -1;
        const numbers = isNumbered
          ? after.numbers.length
            ? after.numbers
            : ordinal >= 0
              ? [String(ordinal + 1)]
              : []
          : [];
        // A number that nobody has is a creature that left the list: it names no one here.
        const meant = numbers.length ? members.filter(([key]) => numbers.includes(key)) : members;
        const end = after.numbers.length && isNumbered ? bare + after.length : bare;
        const plural = !after.numbers.length && /^e?s\b/i.test(sentence.slice(bare));
        mentions.push({
          start,
          end: plural ? bare + 1 : end,
          ids: meant.map(([, creature]) => creature.id),
          covers:
            numbers.length || meant.length === 1 || plural || COVERS_EACH.test(before)
              ? 'each'
              : 'one',
          possessive: /^(?:'s|s')(?![a-z])/i.test(sentence.slice(end)),
          isPlayer: meant.length > 0 && meant.every(([, creature]) => creature.isPlayer),
        });
      }
    }
    return mentions.sort((a, b) => a.start - b.start);
  };
}

type Kind = 'state' | 'act' | 'blow';

/** "X is dead": the victim stands before the words. */
const STATE =
  /\b(?:(?:is|are|was|were|lies?|lay|falls?|fell|drops?|dropped|collapses?|collapsed|now|already|both|struck|shot|slumps?|goes|went)\s+(?:(?:now|already|both|all|also|down|over|stone|quite|truly|finally)\s+)*dead|dead\s+at\s+(?:your|his|her|their)\s+feet|dead\s+before\s+(?:it|he|she|they)\s+hits?|(?<=^|[,;—–]\s{0,3})dead(?=\s*(?:$|[.!,;]|before\b|on\b|at\b|upon\b))|lifeless|dies|died|(?:is|are|was|were|be|been|lies?|lay)\s+(?:\w+ly\s+|now\s+|already\s+)?(?:slain|killed|finished|dispatched)|dissipat\w*|disintegrat\w*)\b/gi;
/** "You kill X": the victim stands after the words. */
const ACT =
  /\b(?:kill(?:s|ed|ing)?|slays?|slain|slew|finish(?:es|ed|ing)?(?:\s+off)?|cleav(?:e|es|ed|ing)|cleft)\b/gi;
const BLOW = /\b(?:finishing|final|killing|death|mortal|fatal)[\s-]+blow\b/gi;

interface Word {
  kind: Kind;
  start: number;
  end: number;
}

function deathWords(sentence: string): Word[] {
  const words: Word[] = [];
  const add = (kind: Kind, pattern: RegExp): void => {
    for (const match of sentence.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!words.some((word) => start < word.end && end > word.start)) {
        words.push({ kind, start, end });
      }
    }
  };
  add('blow', BLOW);
  add('state', STATE);
  add('act', ACT);
  return words.sort((a, b) => a.start - b.start);
}

/** Directly before a death word: it did not happen ("is not yet", "fails to", "wants to"). */
const DENIED =
  /(?:\b(?:not|never|nor|neither|hardly|barely|nearly|almost|half|without|cannot)|n't|\bfar\s+from|\bas\s+(?:if|though|good\s+as)|\b(?:seems?|looks?|appears?|plays?|playing|pretends?|feigns?)(?:\s+to\s+be)?)(?!\s+(?:only|just|merely)\b)(?:\s+(?:yet|quite|be|been|being|even|fall|lie|the|an?|your|its|his|her|to|so|easily|is|are|was|were))*\s*$/i;
/** In the same clause before it: a wish, a plan or a chance, not something that happened. */
const NOT_REAL =
  /\b(?:could|would|might|may|can|will|shall|should|must|if|unless|until|lest|whether|before\s+you|want(?:s|ed|ing)?\s+to|tr(?:y|ies|ied|ying)\s+to|hop(?:es?|ed|ing)\s+to|mean(?:s|t|ing)?\s+to|fail(?:s|ed|ing)?\s+to|threaten\w*\s+to|vow\w*\s+to|swear\w*\s+to|ready\s+to|eager\s+to|about\s+to|need(?:s|ed)?\s+to|intend\w*\s+to|aim(?:s|ed|ing)?\s+to|going\s+to|chance\s+to|order\w*\s+to|not\s+enough\s+to|too\s+\w+\s+to|(?:does|do|did)(?:\s+not|n't))\b(?!\s+only)|\b[a-z]+(?:'ll|'d)\b/i;
/** "Enough to kill it" did happen; any other bare "to kill" is a purpose. */
const PURPOSE = /\bto\s+(?:\w+ly\s+)?$/i;
const REACHED = /\b(?:enough|manag\w+)\s+to\s+(?:\w+ly\s+)?$/i;

const CREATURE_WORD =
  '(?:creature|monster|beast|thing|fiend|horror|entity|foe|enemy|brute|wretch|attacker|opponent)';
const PRONOUN = /^\s*(?:it|him|them|her(?=\s*(?:$|[.,;:!?]|with|off|in|and|before|where|for)))\b/i;
const CREATURE_OBJECT = new RegExp(
  `^\\s*(?:off\\s+)?(?:the|this|that)\\s+(?:\\w+\\s+)?${CREATURE_WORD}\\b`,
  'i',
);
const PLAYER_OBJECT = /^\s*(?:off\s+)?(?:you|your|me|us|yourself)\b/i;
/** What is left of a body: "Goblin 2's body falls lifeless" is about Goblin 2. */
const BODY = /^\s*'?s?\s*(?:\w+\s+)?(?:body|corpse|form|frame|husk|remains|eyes|head|mass|bulk)\b/i;
/** A part that a cut can go through without a kill. */
const NO_BODY_CUT =
  /^\s*(?:through\s+)?(?:into\b|(?:\S+\s+){0,5}?(?:wound|line|gash|cut|furrow|notch|air|shield|armou?r|mail|weapon|sword|spear|axe|bow|club|shoulder|arm|leg|thigh|hand|cloak|helm|helmet|gap|space|shadows?|rain|smoke|mist|dark|darkness|table|door|stone|floor)\b)/i;
/** The name after a word of place is not the object of "finish" or "kill". */
const ASIDE =
  /\b(?:at|beside|near|over|above|from|by|behind|against|towards?|before|around|past|next\s+to)\s+(?:the\s+)?$/i;
/** A determiner directly before an adjective. */
const ATTRIBUTE_BEFORE =
  /(?:\b(?:the|an?|my|our|your|his|her|its|their|this|that|some)|'s)\s+(?:\w+\s+)?$/i;
/** "No goblin dies in this exchange." */
const NOBODY = /\b(?:no|neither|nor|none\s+of\s+(?:the|these|those))\s+(?:of\s+the\s+|the\s+)?$/i;
/** Between a name and "falls dead": another thing is the subject ("watches the torch fall"). */
const OWN_SUBJECT =
  /\b(?:(?:the|an?|my|our|your|his|her|its|their)\s+(?:\w+\s+){1,2}|(?:you|i|we)\s+)(?:\w+ly\s+|now\s+)?$/i;
const CLAUSE_BREAK =
  /[,;:—–]|\s-\s|\b(?:and(?!\s+\d)|but|while|as|before|after|when|until|then|so|though)\b/gi;
const SUBJECTLESS = /^\s*(?:\w+ly\s+|now\s+|then\s+|at\s+last\s+|finally\s+)*$/i;
/** The creature delivers the blow: "raises its axe for the final blow". */
const DELIVERS =
  /\b(?:for|deliver\w*|deal\w*|ready|readies|readying|prepar\w*|aim\w*|rais\w*|lin(?:es|ing)\s+up|plan\w*|dodg\w*|avoid\w*|escap\w*|duck\w*|blocks?|parries|survives?|shrugs?\s+off|awaits?|expects?|fears?)\s+(?:\w+\s+){0,2}$/i;
const CANNOT = /\b(?:cannot|can't|fails?\s+to|can\s+not|unable\s+to|too\s+slow\s+to)\b/i;

/** "Goblin 1 is dead, and so is Goblin 2": the second one dies without a death word of its own. */
const SAME_FATE_BEFORE = /\bso\s+(?:is|are|does|do|did|was|were|has|have)\s+(?:the\s+)?$/i;
const SAME_FATE_AFTER =
  /^\s*,?\s*(?:(?:is\s+|falls\s+|dies\s+|goes\s+)?(?:too|as\s+well|likewise)\b|(?:soon\s+|quickly\s+)?follows(?:\s+(?:it|him|her|them|suit|moments?\s+later|a\s+moment\s+later))?\s*(?:$|[.!,;]|in(?:to)?\s+death)|joins\s+(?:it|him|her|them)\s+(?:in|on)\b|(?:shares|meets)\s+(?:its|his|her|the)\s+(?:same\s+)?(?:fate|end)\b|(?:crumples|collapses|topples|falls|drops)\s*(?:$|[.!]|,?\s*(?:too|as\s+well|beside\s+(?:it|him|her)|next)\b))/i;
/** The creature is up, so an earlier hard blow in the sentence was not a kill. */
const STILL_UP =
  /\bstill\s+(?:(?:up\s+)?on\s+(?:its|his|her|their)\s+feet|up\b|stand(?:s|ing)|alive|lives|liv(?:es|ing)|breath(?:es|ing)|fight(?:s|ing))|\b(?:refuses?\s+to|will\s+not|won't|does\s+not|doesn't)\s+(?:fall|die|go\s+down)\b/gi;

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/**
 * The creatures that this sentence tells as killed. `earlier` holds the last names before the
 * sentence, for "It is dead."
 */
export function victimsOf(
  rawSentence: string,
  read: NameReader,
  earlier: readonly Victim[],
): { victims: Victim[]; named: Victim[] } {
  const sentence = rawSentence.replace(/[’‘]/g, "'");
  const all = read(sentence);
  const foes = all.filter((mention) => !mention.isPlayer);
  const named = foes.map(({ ids, covers }) => ({ ids, covers }));
  const words = /\?["”']?\s*$/.test(sentence) ? [] : deathWords(sentence);
  if (!words.length) return { victims: [], named };

  const breaks = [...sentence.matchAll(CLAUSE_BREAK)]
    // Not inside a name, and not between two names that stand as one: "Goblin 1 and Goblin 2 are".
    .filter(({ index }) => !all.some((name) => index >= name.start && index < name.end));
  const clauseOf = (at: number): { start: number; end: number; opener: string } => {
    let start = 0;
    let opener = '';
    for (const match of breaks) {
      if (match.index >= at) return { start, end: match.index, opener };
      start = match.index + match[0].length;
      opener = match[0].trim().toLowerCase();
    }
    return { start, end: sentence.length, opener };
  };

  const victims = new Set<Mention>();
  const fromEarlier = new Set<Victim>();
  const pointBack = (at: number): void => {
    // "Goblin 2, like Goblin 1, is dead": the comparison is not the subject.
    const before = foes.filter(
      (name) =>
        name.end <= at && !/\b(?:like|unlike)\s+(?:the\s+)?$/i.test(sentence.slice(0, name.start)),
    );
    const found = before.filter((name) => !name.possessive).at(-1) ?? before.at(-1);
    if (found) victims.add(found);
    else earlier.forEach((victim) => fromEarlier.add(victim));
  };
  /** The name with the names that stand in one list with it: "Goblin 1 and Goblin 2". */
  const listEndingAt = (last: Mention): Mention[] => {
    const list = [last];
    for (let index = foes.indexOf(last) - 1; index >= 0; index -= 1) {
      const gap = sentence.slice(foes[index].end, list[0].start);
      if (!/^\s*(?:,|and|&|,\s*and)\s*(?:the\s+)?$/i.test(gap)) break;
      list.unshift(foes[index]);
    }
    return list;
  };
  const listStartingAt = (first: Mention): Mention[] => {
    const list = [first];
    for (let index = foes.indexOf(first) + 1; index < foes.length; index += 1) {
      const gap = sentence.slice(list.at(-1)!.end, foes[index].start);
      if (!/^\s*(?:,|and|&|,\s*and)\s*(?:the\s+)?$/i.test(gap)) break;
      list.push(foes[index]);
    }
    // "You kill Goblin 1 and Goblin 2 snarls": the last one has its own verb.
    const rest = sentence.slice(list.at(-1)!.end);
    return /^\s*(?:$|[.,;:!?—–]|(?:with|in|at|before|by|both|alike|where|as|on)\b)/i.test(rest)
      ? list
      : [first];
  };

  for (const word of words) {
    const clause = clauseOf(word.start);
    const head = sentence.slice(clause.start, word.start);
    const tail = sentence.slice(word.end, clause.end);
    const inClause = all.filter((name) => name.start >= clause.start && name.end <= clause.end);
    const before = inClause.filter((name) => name.end <= word.start);
    const after = inClause.filter((name) => name.start >= word.end);
    const text = sentence.slice(word.start, word.end).toLowerCase();

    if (word.kind === 'blow') {
      if (/\b(?:no|not(?:\s+yet)?(?:\s+(?:the|an?|your))?)\s*$/i.test(head)) continue;
      if (NOT_REAL.test(head) && !CANNOT.test(head)) continue;
      if (
        /^\s*(?:could|would|might|may|will|must|should|can|misses|goes\s+wide|(?:that\s+)?never)\b/i.test(
          tail,
        )
      )
        continue;
      if (after.length) {
        if (!after[0].isPlayer) victims.add(after[0]);
        continue;
      }
      const last = before.at(-1);
      if (last) {
        const between = sentence.slice(last.end, word.start);
        if (!last.isPlayer && (CANNOT.test(between) || !DELIVERS.test(between))) victims.add(last);
        if (!last.isPlayer) continue;
      }
      // "Your final blow lands and Goblin 2 crumples": the next name, else the one before.
      const next = foes.find((name) => name.start >= clause.end);
      if (next && !next.possessive) victims.add(next);
      else pointBack(clause.start);
      continue;
    }

    if (DENIED.test(head) || NOT_REAL.test(head)) continue;
    if (PURPOSE.test(head) && !REACHED.test(head)) continue;
    if (word.kind === 'act' && PLAYER_OBJECT.test(tail)) continue;
    // "Goblin 2 has killed before" is what it did, not what became of it.
    if (text === 'killed' && !after.length && /\b(?:has|have|had)\s+$/i.test(head)) continue;

    // "The slain Goblin 1", "slain by": an adjective, or a passive with its victim before it.
    const isAdjective =
      /^(?:slain|killed)$/.test(text) && /^\s*$/.test(sentence.slice(word.end, after[0]?.start));
    // "Goblin 2, slain at last, slides down": a passive too.
    const isPassive =
      /^(?:slain|killed)$/.test(text) &&
      (/^\s*(?:by\b|$)/i.test(tail) || (SUBJECTLESS.test(head) && !after.length));
    if (word.kind === 'act' && !isPassive) {
      const cleaves = /^cle/.test(text);
      if (cleaves && NO_BODY_CUT.test(tail) && !/\b(?:in\s+(?:two|half)|apart|dead)\b/i.test(tail))
        continue;
      if (PRONOUN.test(tail) || CREATURE_OBJECT.test(tail)) {
        pointBack(word.start);
        continue;
      }
      const nearest = after[0];
      // "Finishes her swing at Goblin 2": the swing is finished, not the goblin.
      const isAside = nearest && ASIDE.test(sentence.slice(word.end, nearest.start)) && !cleaves;
      const target = isAside ? undefined : nearest;
      if (
        target &&
        (isAdjective || cleaves || wordCount(sentence.slice(word.end, target.start)) <= 4)
      ) {
        if (target.isPlayer) continue;
        // "Finishes Goblin 1's meal", "cleaves Goblin 2's helm": a thing, not the creature.
        if (target.possessive && !cleaves && !BODY.test(sentence.slice(target.end))) continue;
        listStartingAt(target).forEach((name) => victims.add(name));
        continue;
      }
      if (/^\s*(?:the|your|his|her|its|their|an?|any|with|\w+ing)\b/i.test(tail)) {
        if (!/^\s*the\s+(?:job|deed)\b/i.test(tail)) continue;
      } else if (/^finish/.test(text)) continue;
      if (/\bthe\s+(?:job|deed)\b/i.test(tail) || /^\s*$/.test(tail)) pointBack(word.start);
      continue;
    }

    // A state: who is it that "is dead"?
    if (/^lifeless$/.test(text)) {
      // "The lifeless stone", "its lifeless eyes": a word before a noun. "Collapses lifeless against
      // the wall" is about whoever collapses, and any word may follow it.
      const noun = ATTRIBUTE_BEFORE.test(head) ? /^\s+(\w+)/.exec(tail) : null;
      const owner = after[0];
      const gapToOwner = owner ? sentence.slice(word.end, owner.start) : '';
      if (noun && owner && /^\s*$/.test(gapToOwner)) {
        // "The lifeless ogre", and not "the lifeless ogre's club".
        const isThing = owner.possessive && !BODY.test(sentence.slice(owner.end));
        if (!owner.isPlayer && !isThing) victims.add(owner);
        continue;
      }
      if (noun && !BODY.test(` ${noun[1]}`)) continue;
      if (noun && owner && /\bof\s+(?:the\s+)?$/i.test(gapToOwner)) {
        if (!owner.isPlayer) victims.add(owner);
        continue;
      }
    }
    const subject = before.at(-1);
    const dissolves = /^dis(?:sipat|integrat)/.test(text);
    const target = after[0];
    // "Your spell disintegrates the Ogre": the one verb of these that has a victim after it.
    if (
      /^disintegrat(?:es|ed|ing)$/.test(text) &&
      target &&
      /^\s*(?:the\s+(?:\w+\s+)?)?$/i.test(sentence.slice(word.end, target.start))
    ) {
      const isThing = target.possessive && !BODY.test(sentence.slice(target.end));
      if (!target.isPlayer && !isThing) victims.add(target);
      continue;
    }
    if (subject) {
      const gap = sentence.slice(subject.end, word.start);
      if (subject.isPlayer) continue;
      if (subject.possessive) {
        if (BODY.test(gap) || /^'s?\s*$/.test(gap)) victims.add(subject);
        continue;
      }
      if (text !== 'lifeless' && OWN_SUBJECT.test(gap)) {
        if (!new RegExp(`\\b${CREATURE_WORD}\\s+(?:\\w+ly\\s+|now\\s+)?$`, 'i').test(gap)) continue;
      }
      const isPlural =
        /^(?:are|were|lie|lay|fall|fell|drop|dropped|collapse|collapsed|both|all)\b/i;
      (isPlural.test(text) ? listEndingAt(subject) : [subject]).forEach((name) =>
        victims.add(name),
      );
      continue;
    }
    // "Goblin 2 falls beside Goblin 1, both dead."
    if (/^both\b/i.test(text)) {
      foes.filter((name) => name.end <= word.start).forEach((name) => victims.add(name));
      continue;
    }
    if (SUBJECTLESS.test(head) && /^(?:and|then|but|before)$/.test(clause.opener)) {
      // "Goblin 2 trips over Goblin 1 and falls dead": the subject of the part before.
      const previous = clauseOf(Math.max(0, clause.start - clause.opener.length - 2));
      const first = foes.find((name) => name.start >= previous.start && !name.possessive);
      if (first && first.end <= clause.start) victims.add(first);
      else pointBack(word.start);
      continue;
    }
    // "Slain, the Ogre topples", "Killed by a single arrow, Goblin 2 drops": the next part's subject.
    const next = all.find((name) => name.start >= clause.end);
    if (
      clause.start === 0 &&
      next &&
      SUBJECTLESS.test(head) &&
      /^(?:and\s+\w+)?,\s*(?:the\s+(?:\w+\s+)?)?$/i.test(sentence.slice(clause.end, next.start))
    ) {
      const isThing = next.possessive && !BODY.test(sentence.slice(next.end));
      if (!next.isPlayer && !isThing) victims.add(next);
      continue;
    }
    if (
      after[0] &&
      !dissolves &&
      /^\s*(?:dead\b|lies\b|lay\b|is\b|slain\b|killed\b)?/i.test(tail)
    ) {
      // "Dead at your feet lies Goblin 2".
      if (SUBJECTLESS.test(head) && !after[0].isPlayer) victims.add(after[0]);
      continue;
    }
    const ownSubject = new RegExp(
      `\\b(?:it|he|she|they|which|who|that|${CREATURE_WORD}|body|corpse|form|mass|husk|foe)\\b`,
      'i',
    );
    // "The torch falls dead" is about the torch.
    if (SUBJECTLESS.test(head) || ownSubject.test(head)) pointBack(word.start);
  }

  for (const name of [...victims]) {
    if (NOBODY.test(sentence.slice(0, name.start))) victims.delete(name);
  }
  if (victims.size || fromEarlier.size) {
    for (const name of foes) {
      const isNext =
        SAME_FATE_BEFORE.test(sentence.slice(0, name.start)) ||
        SAME_FATE_AFTER.test(sentence.slice(name.end));
      if (isNext && !name.possessive && name.start > words[0].start) victims.add(name);
    }
  }
  for (const match of sentence.matchAll(STILL_UP)) {
    const up = foes.filter((name) => name.end <= match.index && !name.possessive).at(-1);
    for (const victim of [...victims]) {
      if (up && victim.ids.some((id) => up.ids.includes(id))) victims.delete(victim);
    }
  }
  return {
    victims: [...victims, ...fromEarlier].map(({ ids, covers }) => ({ ids, covers })),
    named,
  };
}
