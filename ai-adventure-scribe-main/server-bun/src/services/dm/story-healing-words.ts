/**
 * #2291: reads the healing spell in a story message. The rest of the message goes to the DM as
 * always, so only the healing clause must be clear, and three edges are hard:
 *
 * - the declaration: "I", at most a word such as "gently", and "cast". Any other word there
 *   ("I nearly cast", "After I cast") means that nothing is cast;
 * - the target: every word of the phrase is part of one name of the party. No target, or "him",
 *   makes us ask. Any other name is a creature outside the party;
 * - one spell in each message.
 *
 * Do not add patterns for more ways to say it: a sentence that is not read costs the player nothing,
 * a sentence read wrongly heals the wrong person.
 *
 * Pure: no database. Each clause is read one time, from its first word, so a long message is cheap.
 */
import { assertedClaimText } from './dm-feature-gate.js';
import {
  STORY_HEALING_SPELLS,
  isStoryHealingSpellId,
} from '../../../../shared/player-combat-spells.js';
import { allSpells, getSpellById, getSpellByName } from '../../data/spellData.js';

export interface PartyName {
  id: string;
  name: string;
  /** Alive, and below the hit point maximum. */
  hurt: boolean;
}

export type HealingWords =
  /** Null: the player named no spell ("I heal Bram"). */
  | { kind: 'heal'; spellId: string | null; targetIds: string[]; slotLevel: number | null }
  /** The target is a creature of the story: the slot goes, and the DM tells the effect. */
  | { kind: 'outside'; spellId: string }
  /** The words can mean more than one thing, so the player is asked. */
  | { kind: 'unclear'; why: 'who' | 'words' | 'two casts'; spellId: string | null };

const NTH_WORDS = [
  '1st|first',
  '2nd|second',
  '3rd|third',
  '4th|fourth',
  '5th|fifth',
  '6th|sixth',
  '7th|seventh',
  '8th|eighth',
  '9th|ninth',
];
const NTH = `(${NTH_WORDS.join('|')})[- ]level`;
const LEVEL = new RegExp(
  String.raw`\b(?:(?:at|as|with|using|to) (?:an? |my |the )?${NTH}(?: spell)?(?: slot)?|(?:(?:at|with|using) (?:an? |my |the )?)?level ([1-9])(?: slot)?)\b|\(${NTH}\)`,
  'gi',
);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Longest name first: "Mass Healing Word" is not "Healing Word". */
const anyOf = (names: readonly string[]): string =>
  `(${[...names]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')})(?![\\w'’-])(?: spell\\b)?`;
const HEALING = anyOf(STORY_HEALING_SPELLS.map((spell) => spell.name));
const SPELL = anyOf(allSpells.map((spell) => spell.name));

/** The only words that may stand beside "I" before the cast; "then" starts a new clause. */
const MANNER = '(?:gently|softly|quickly|slowly|carefully|quietly|now|also|will)';
const HERO = `(?:${MANNER} )*i(?:['’]ll)?(?: ${MANNER})*`;
const A = `(?:(?:an?|the|my) )?`;
/** Each one is read at the start of a clause. */
const CAST = new RegExp(`(?:(${HERO}) |(?:${MANNER} )*)(?:up)?cast ${A}(?:${NTH} )?${SPELL}`, 'iy');
const USE = new RegExp(`(?:(${HERO}) |(?:${MANNER} )*)use ${A}(?:${NTH} )?${HEALING}`, 'iy');
const HEAL = new RegExp(`(${HERO}) heal (?=\\S)`, 'iy');
/** "... and Healing Word on myself": a second spell behind the first cast. */
const JOINED = new RegExp(`${A}${SPELL}`, 'iy');
const CASTING = new RegExp(`\\bcasting ${A}${SPELL}`, 'i');
/** "Cure Wounds on Bram." */
const BARE = new RegExp(`${HEALING}(?= (?:on|upon|to) )`, 'iy');
const HERO_ACTS = new RegExp(`^${HERO}(?![\\w'’])`, 'i');
const BY_SPELL = new RegExp(
  String.raw`\b(?:with|using|by casting) ${A}(?:${NTH} )?${HEALING}`,
  'i',
);
/** "I heal Bram with a bandage" is no spell. */
const BY_A_THING = /\b(?:with|using|by)\b/i;

const NEXT_CLAUSE = /[,;:()—–]| - |\b(?:and|then|but|while|so|plus)\b/gi;
const CLAUSE_END = new RegExp(`${NEXT_CLAUSE.source}|$`, 'i');
/** Nothing in this sentence happens now. */
const NOT_NOW =
  /\b(?:yesterday|tomorrow|last night|earlier today|(?:years?|days?|hours?) ago|dream\w*|hope|wish|imagine|pretend|remember|recall|forget|nearly|almost|rarely|seldom)\b/i;
/** "I ask Bram to sit and cast", "I could kneel and cast": the clause before gives no "I cast". */
const NOT_THE_HERO =
  /\b(?:not|never|cannot|could|would|might|should|may|can|have|had|ask|tell|order|beg|convince|persuade|want|need|let|get|make|remind|watch|see|hear|think|plan)\b|n['’]t\b|['’]d\b/i;
const LATER = /\b(?:when|whenever|until|as soon as|once (?:he|she|they|it))\b/i;
const STARTS_LATER = new RegExp(`^(?:${LATER.source})`, 'i');
const TAKES_BACK =
  /\b(?:never ?mind|just kidding|scratch that|undo that|wait,? no|no,? wait|actually,? (?:no|i (?:do not|don['’]t)))\b/i;

/** Where the phrase that names the target ends. */
const PHRASE_END = new RegExp(
  String.raw`[,;:.!?()—–]| - |(?<![\w'’])(?:and|then|but|while|so|plus|who|whom|that|which|as|with|using|before|after|until|when|whenever|because|since|again|now|once|twice|in|from|by|near|beside|behind|here|there|for|at|to|on|upon|over|if|${MANNER.slice(3, -1)})(?![\w'’])`,
  'i',
);
const SELF = /^(?:myself|me|my (?:own )?(?:wounds?|body|side|arm|leg|chest|head))$/i;
const GROUP =
  /^(?:everyone|everybody|all of us|us|us all|ourselves|(?:the|my|our) (?:whole |entire )?(?:party|group|friends|companions|allies|team))$/i;
const COMPANION = /^(?:my|our) (?:companion|friend|ally)$/i;
const PRONOUN = /^(?:him|her|them|it|you)$/i;
/** Not clear, and perhaps somebody of the party: "his arm", "my wounded friend", "nobody". */
const PERHAPS_PARTY =
  /^(?:his|her|their|its|one|both|each|some|any|nobody|no one|someone|somebody|anyone|anybody|either|another)\b|\b(?:myself|me|us|party|companions?|friends?|ally|allies)\b/i;
const ARTICLE = /^(?:the|an?|of)$/i;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** 'who': a name that can be two people. 'vague': "him", "somebody". */
type Target = { ids: string[] } | 'group' | 'outside' | 'who' | 'vague';

/** Who one phrase names, and the words after it. */
function readPhrase(text: string, party: readonly PartyName[]): { target: Target; rest: string } {
  // A name can hold a comma or "and": the whole name counts before the end of the phrase is looked for.
  const said = text.toLowerCase();
  const whole = party.filter(({ name }) => {
    const called = name.trim().toLowerCase();
    if (!called || !said.startsWith(called)) return false;
    const next = said.slice(called.length);
    return !next.trim() || PHRASE_END.exec(next.trimStart())?.index === 0;
  });
  if (whole.length) {
    // Two companions with the same whole name: the one who is hurt.
    const one = whole.find((member) => member.hurt) ?? whole[0];
    return { target: { ids: [one.id] }, rest: text.slice(one.name.trim().length) };
  }
  const end = PHRASE_END.exec(text)?.index ?? text.length;
  const phrase = text.slice(0, end).trim();
  const rest = text.slice(end);
  const target = whoIs(phrase, party);
  // "Everyone in the village" is not the party.
  const isElsewhere = target === 'group' && /^(?:in|at|from|near) /i.test(rest);
  return { target: isElsewhere ? 'outside' : target, rest };
}

function whoIs(phrase: string, party: readonly PartyName[]): Target {
  const others = party.slice(1);
  if (SELF.test(phrase)) return { ids: [party[0].id] };
  if (GROUP.test(phrase)) return 'group';
  if (COMPANION.test(phrase)) {
    if (!others.length) return 'outside';
    return others.length === 1 ? { ids: [others[0].id] } : 'who';
  }
  if (PRONOUN.test(phrase)) return others.length ? 'vague' : 'outside';
  const words = wordsOf(phrase);
  if (words.some((word) => !ARTICLE.test(word))) {
    const named = party.filter(({ name }) => {
      const parts = wordsOf(name);
      return words.every((word) => parts.includes(word));
    });
    if (named.length) return named.length === 1 ? { ids: [named[0].id] } : 'who';
  }
  // "Bram's horse" is another creature, "Bram's arm" may be Bram.
  const owned = /^(.*?)['’]s? (.+)$/.exec(phrase);
  if (owned && !/^(?:\w+ )?(?:wound|injur|arm|leg|chest|head|hand|side|body)\w*$/i.test(owned[2])) {
    return 'outside';
  }
  // "Poor Bram" is perhaps Bram. "The stone golem" is not Bram Stone.
  const isFirstName = party.some(({ name }) => {
    const first = wordsOf(name).find((word) => !ARTICLE.test(word));
    return first && words.includes(first);
  });
  if (isFirstName) return 'who';
  return !words.length || PERHAPS_PARTY.test(phrase) ? 'vague' : 'outside';
}

/** The target in the words after the spell. */
function readTarget(
  after: string,
  party: readonly PartyName[],
): { target: Target | null; rest: string } {
  // "Cure Wounds, on Bram" and "Cure Wounds (2nd level) on Bram".
  const text = after.replace(LEVEL, ' ').replace(/^[\s,]+(?=(?:on|upon) )/, ' ');
  const end = [...text.matchAll(NEXT_CLAUSE)][0]?.index ?? text.length;
  for (const match of text.matchAll(/\b(on|upon|to heal|to|at|for) (?=\S)/gi)) {
    if (match.index > end) break;
    const { target, rest } = readPhrase(text.slice(match.index + match[0].length), party);
    // "... to close the wound on Bram", "... for the last time": these words name nobody.
    const phrase = text.slice(match.index + match[0].length);
    const namesNobody =
      /^for$/i.test(match[1]) ||
      (/^to$/i.test(match[1]) && !/^(?:the|an?|my|\p{Lu})/u.test(phrase));
    if (namesNobody && typeof target !== 'object' && target !== 'group') continue;
    return { target, rest };
  }
  return { target: null, rest: text };
}

const levelsIn = (text: string): number[] => [
  ...new Set(
    [...text.matchAll(LEVEL)].map((match) => {
      const word = (match[1] ?? match[3])?.toLowerCase();
      return word
        ? NTH_WORDS.findIndex((words) => words.split('|').includes(word)) + 1
        : Number(match[2]);
    }),
  ),
];

interface Cast {
  /** Null: "I heal Bram". */
  spellId: string | null;
  /** The words after the spell, or after "I heal". */
  after: string;
  /** The level before the spell: "a 2nd-level Cure Wounds". */
  level?: string;
  /** "I heal": the target stands directly after the verb. */
  isDirect?: boolean;
  /** The player left out "I", so the message must hold nothing else. */
  isBare?: boolean;
  /** "When he falls, I cast": a plan. */
  isLater: boolean;
  /** Nothing stands before the cast in its sentence. */
  isFirst: boolean;
}

const readAt = (pattern: RegExp, text: string, index: number): RegExpExecArray | null => {
  pattern.lastIndex = index;
  return pattern.exec(text);
};
const spellIdOf = (name: string): string | null => getSpellByName(name)?.id ?? null;

/** "I heal Bram", "I heal Bram with Cure Wounds": the cast, or null for a bandage. */
function readHeal(after: string, isLater: boolean): Cast | null {
  const own = after.slice(0, after.search(CLAUSE_END));
  const by = BY_SPELL.exec(own);
  if (!by && BY_A_THING.test(own.replace(LEVEL, ' '))) return null;
  return { spellId: by ? spellIdOf(by[2]) : null, after, isDirect: true, isLater, isFirst: true };
}

/** The spells that the hero casts in one sentence, in the player's order. */
function castsIn(sentence: string, isOpening: boolean): Cast[] {
  if (NOT_NOW.test(sentence)) return [];
  const casts: Cast[] = [];
  const isLater = STARTS_LATER.test(sentence);
  const heal = readAt(HEAL, sentence, 0);
  const healed = heal && readHeal(sentence.slice(heal[0].length), isLater);
  if (healed) casts.push(healed);

  // "I open the door and cast": the clause before says who casts.
  let heroActs = false;
  let start = 0;
  for (const next of [...sentence.matchAll(NEXT_CLAUSE), null]) {
    const clause = sentence.slice(start, next?.index);
    const at = start + clause.length - clause.trimStart().length;
    const add = (match: RegExpExecArray, name: string, more: Partial<Cast> = {}): void => {
      const after = sentence.slice(at + match[0].length);
      casts.push({ spellId: spellIdOf(name), after, isLater, isFirst: !start, ...more });
    };
    const cast = readAt(CAST, sentence, at) ?? readAt(USE, sentence, at);
    const joined = casts.length ? readAt(JOINED, sentence, at) : null;
    const bare = isOpening && !start ? readAt(BARE, sentence, at) : null;
    if (cast && (cast[1] || heroActs || casts.length)) add(cast, cast[3], { level: cast[2] });
    else if (cast && isOpening && !start) add(cast, cast[3], { level: cast[2], isBare: true });
    else if (bare) add(bare, bare[1], { isBare: true });
    // "... and Bless on Mira", but not "... and sleep".
    else if (
      joined &&
      (isStoryHealingSpellId(spellIdOf(joined[1])) || /^\p{Lu}/u.test(joined[1]))
    ) {
      add(joined, joined[1]);
    }
    // "I cast Bless on Bram before casting Cure Wounds on myself."
    const casting = casts.length && !healed?.spellId ? CASTING.exec(clause) : null;
    if (casting) add(casting, casting[1]);
    if (NOT_THE_HERO.test(clause)) heroActs = false;
    else if (HERO_ACTS.test(clause.trim())) heroActs = true;
    if (next) start = next.index + next[0].length;
  }
  return casts;
}

/** The healing spell that the hero casts in a story message, or null: the message casts none. */
export function readStoryHealing(
  playerInput: string,
  party: readonly PartyName[],
): HealingWords | null {
  const text = assertedClaimText(playerInput, false)
    .replace(/[*_]+/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
  const sentences = text.split(/(?<=[.!?;]) |\n/).filter((sentence) => sentence.trim());
  const casts = sentences.flatMap((sentence, index) => castsIn(sentence.trim(), !index));
  const healing = casts.find(({ spellId }) => !spellId || isStoryHealingSpellId(spellId));
  if (!healing) return null;
  const { spellId, after, level, isDirect, isBare, isLater, isFirst } = healing;
  const unclear = (why: 'who' | 'words' | 'two casts'): HealingWords => ({
    kind: 'unclear',
    why,
    spellId,
  });
  if (casts.length > 1) return unclear('two casts');

  const { target, rest } = isDirect ? readPhrase(after, party) : readTarget(after, party);
  const tail = rest.replace(/^[\s,]+/, '');
  // "I heal the old man", "I heal him": no spell and no name, so it is the story's, with no cost.
  if (!spellId && (target === 'outside' || target === 'vague')) {
    return null;
  }
  if (isLater || LATER.test(tail.slice(0, tail.search(CLAUSE_END))) || TAKES_BACK.test(text))
    return unclear('words');
  // "Cast Cure Wounds on me!" can be a cry to somebody else.
  if (
    isBare &&
    (sentences.length > 1 || /^\W*\w+ me\b/i.test(after) || /[\p{L}\p{N}]/u.test(rest) || !target)
  ) {
    return unclear('words');
  }
  const levels = levelsIn(`${level ? `at ${level}-level` : ''} ${after}`);
  if (levels.length > 1) return unclear('words');
  const heal = (ids: string[]): HealingWords => ({
    kind: 'heal',
    spellId,
    targetIds: [...new Set(ids)],
    slotLevel: levels[0] ?? null,
  });

  if (target === 'outside') return { kind: 'outside', spellId: spellId! };
  if (target === 'who' || target === 'vague') return unclear('who');
  const isAlone = party.length === 1;
  if (!target) {
    // A hero alone who says nothing else means themself.
    const isAll = isFirst && sentences.length === 1 && !/[\p{L}\p{N}]/u.test(rest);
    return isAlone && isAll ? heal([party[0].id]) : unclear('who');
  }
  if (target === 'group') {
    const isForMany = (getSpellById(spellId ?? '')?.healingTargets ?? 1) > 1;
    if (!isForMany && !isAlone) return unclear('who');
    const hurt = party.filter((member) => member.hurt);
    return heal((hurt.length ? hurt : party.slice(0, 1)).map((member) => member.id));
  }
  const ids = [...target.ids];
  for (let more = rest; ; ) {
    // "on Bram and Mira", "on Bram, Mira and me"
    const item = /^ ?(?:,? ?and |, ?)(.+)$/i.exec(more)?.[1];
    const next = item ? readPhrase(item, party) : null;
    if (!item || !next) break;
    if (typeof next.target === 'object') {
      ids.push(...next.target.ids);
      more = next.rest;
      continue;
    }
    // "on Bram and the villager", "on Bram and Marta": one of the two is not in the party.
    const other = /^ ?,? ?and (.+)$/.exec(more)?.[1] ?? '';
    if (
      /^(?:(?:[Tt]he|an?|my|his|her|their) (?:\S+ )?\S+|him|her|them|\p{Lu}\S*)[.!]*$/u.test(other)
    ) {
      return unclear('who');
    }
    break;
  }
  return heal(ids);
}
