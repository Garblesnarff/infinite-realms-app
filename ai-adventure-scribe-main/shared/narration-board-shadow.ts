/**
 * #2236 shadow: DM prose in a fight that states a distance the board denies, and prose that names
 * the rules engine. Built as the shadow patterns of `narration-harm.ts`: each pattern has a name,
 * and only names reach the log. Log only: nothing here changes a reply.
 *
 * The log holds no prose, so a wrong count cannot be checked later. A claim therefore counts only
 * when its subject is clear: a creature on the board that is the subject of the same clause, or the
 * player ("you") and such a creature. Anything else is a miss, not a count.
 */

/** A creature on the board and its distance from the player's hero, as the engine measures it. */
export interface BoardCreature {
  /** Every name the prose may use for it. */
  names: string[];
  distanceFeet: number;
}

const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS =
  'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const NUMBER = [
  String.raw`\d{1,3}`,
  String.raw`(?:an?|${ONES.join('|')})\s+hundred`,
  String.raw`(?:${TENS.join('|')})(?:[ -](?:${ONES.join('|')}))?`,
  TEENS.join('|'),
  ONES.join('|'),
].join('|');

function numberOf(words: string): number {
  const [first, second] = words.toLowerCase().split(/[\s-]+/);
  if (/^\d/.test(first)) return Number(first);
  const one = ONES.indexOf(first) + 1;
  if (second === 'hundred') return (one || 1) * 100;
  if (TENS.includes(first)) {
    return (TENS.indexOf(first) + 2) * 10 + (second ? ONES.indexOf(second) + 1 : 0);
  }
  return TEENS.includes(first) ? TEENS.indexOf(first) + 10 : one;
}

/** Words that stand for a creature. They count only with one creature on the board. */
const GENERIC = 'brute|beast|creature|monster|foe|enemy|attacker';

const LIMIT = String.raw`(?:within|under|inside|less\s+than|over|beyond|more\s+than|at\s+least)`;
const FEET = String.raw`(?:(?<limit>${LIMIT})\s+)?(?<feet>${NUMBER})(?:[ -]?(?:feet|foot|ft)\b|\s?['’′])`;
/** The end of the claim: nothing after it may tie the distance to something else than the player. */
const FROM_YOU = String.raw`(?:\s+(?:from|of)\s+you\b|(?!\s+(?:from|of)\b))`;
const AWAY = String.raw`(?:\s+(?:away|off|distant|out)\b${FROM_YOU}|\s+(?:from|of)\s+you\b)`;
const REACH_WORDS = String.raw`(?:(?:the|your|easy|striking|melee|arm['’]s|sword['’]s|weapon['’]s)\s+)*reach\b(?!\s+(?:of|from)\s+(?!you\b|your\b))`;
const NOT = String.raw`(?:not|never|no\s+longer|(?:is|are)n['’]t)(?:\s+(?:yet|quite))?`;

const CLAIMS: Array<{ kind: 'feet' | 'out' | 'in' | 'far'; pattern: string }> = [
  { kind: 'feet', pattern: FEET + AWAY },
  { kind: 'in', pattern: String.raw`${NOT}\s+(?:out\s+of|beyond|outside)\s+${REACH_WORDS}` },
  { kind: 'out', pattern: String.raw`${NOT}\s+(?:with)?in\s+${REACH_WORDS}` },
  { kind: 'out', pattern: String.raw`(?:out\s+of|beyond|outside)\s+${REACH_WORDS}` },
  // "In range" is left out: 35 ft is in range of a bow.
  { kind: 'in', pattern: String.raw`(?:(?:with)?in\s+${REACH_WORDS}|at\s+arm['’]s\s+length\b)` },
  {
    kind: 'far',
    pattern: String.raw`far\s+(?:(?:off|away)\b${FROM_YOU}|to\s+the\s+(?:north|south|east|west|left|right)\b)`,
  },
];

/**
 * The words between the creature and the claim are walked one at a time (`onlyPlaceWords`), never
 * matched by one pattern: a repeated group in which a word fits twice doubles its time per word.
 */
const ADVERB =
  /^(?:still|now|only|just|already|also|yet|there|here|again|some|about|around|roughly|barely|\w+ly)$/i;
const STANDS =
  /^(?:is|are|stands?|remains?|stays?|waits?|looms?|lurks?|crouches|hovers?|towers?|sits?|halts?|stops?|lands?|keeps?)$/i;
/** "the closest", "the big ugly", and never a word that starts another noun phrase. */
const ADJECTIVES = String.raw`(?:(?!(?:in|at|on|by|near|of|beside|behind|with|from|to|the|an?|and|or|is|are|than|its|his|her|your)\b)[a-z-]+\s+){0,3}`;
const PLACE = String.raw`(?:\s+(?:in|at|on)\s+the\s+(?:(?:front|back|rear|left|right|far|near)\s+)?(?:rank|line|front|back|rear|left|right|side))?`;

/** The verb says how far something went, or where somebody looks, not where the creature is. */
const NOT_A_PLACE =
  /^(?:moves|pushes|shoves|steps|staggers|stumbles|drives|slides|skids|runs|dashes|sprints|charges|closes|crosses|leaps|jumps|hurls|throws|flings|falls|knocks|crawls|retreats|backs|flees|drags|pulls|rolls|flies|looks|stares|gazes|peers|glances|points|gestures|aims|shoots|swings|strikes)$/i;
/** A plan, a wish, the past, or "nearly": not where things are now. */
const NOT_NOW =
  /\b(?:if|would|could|might|until|unless|before|once|when|try|tries|trying|was|were|had|been|ago|earlier|almost|nearly|practically)\b/i;
/** Any claim has one of these words, so most clauses need no more than this one test. */
const CLAIM_WORD = /\d\s?['’′]|(?:\b|\d)(?:feet|foot|ft)\b|\b(?:reach|far|length|short)\b/i;

/** This runs on the server's only thread: longer text is not read (#2246). */
export const MAX_CHECKED_REPLY_CHARS = 12_000;
const MAX_SENTENCE_CHARS = 1_000;
const MAX_CLAUSE_CHARS = 200;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namePattern = (name: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name.trim())}(?![\\p{L}\\p{N}])`, 'iu');
const namePatterns = (names: readonly string[]): Map<string, RegExp> =>
  new Map(names.filter((name) => name.trim()).map((name) => [name, namePattern(name)]));

/** The names the sentence uses. "Goblin 1" is that goblin, not each goblin on the board. */
function namesIn(sentence: string, patterns: ReadonlyMap<string, RegExp>): string[] {
  const names = [...patterns.keys()].filter((name) => patterns.get(name)!.test(sentence));
  return names.filter(
    (name) => !names.some((other) => other !== name && patterns.get(name)!.test(other)),
  );
}

const narrationSentences = (text: string | null | undefined): string[] =>
  (text && text.length <= MAX_CHECKED_REPLY_CHARS ? text : '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('⚙'))
    .join('\n')
    .replace(/"[^"]*"|“[^“”]*”/g, ' ')
    // "25 ft. away" is one sentence.
    .replace(/\bft\./gi, 'ft')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.replace(/\s+/g, ' '))
    .filter((sentence) => sentence.length <= MAX_SENTENCE_CHARS);

/** Each clause has its own subject. A comma does not end one: "The goblin snarls, ten feet away". */
const clausesOf = (sentence: string): string[] =>
  sentence.split(/\s*[;:—–]\s*|,?\s+\b(?:and|but|as|while|so|though|although|where|because)\s+/i);

interface Claim {
  kind: 'feet' | 'out' | 'in' | 'far' | 'short';
  limit?: string;
  feet?: string;
}

/**
 * True when only verbs of place and adverbs stand between the subject and the claim, or one other
 * verb ("snarls") and adverbs after it. A noun there is another subject, so "The ogre guards a
 * chest ten feet away" is out. After "you are" only adverbs may stand.
 */
function onlyPlaceWords(between: string, subject: 'creature' | 'you'): boolean {
  if (!/\s$/.test(between)) return false;
  let otherVerb = false;
  const words = between.split(/[\s,]+/).filter(Boolean);
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (/^a$/i.test(word) && /^mere$/i.test(words[index + 1] ?? '')) index++;
    else if (ADVERB.test(word)) continue;
    else if (subject === 'you' || otherVerb) return false;
    else if (STANDS.test(word)) continue;
    else if (/^[a-z]+s$/i.test(word) && !NOT_A_PLACE.test(word)) otherVerb = true;
    else return false;
  }
  return true;
}

const CLAIM_PATTERNS = CLAIMS.map(({ kind, pattern }) => ({
  kind,
  pattern: new RegExp(pattern, 'gi'),
}));
const YOU = /^\W*(?:(?:now|then|still),?\s+)?you(?:\s+are|\s+stand|\s+remain|['’]re)(?=\s)/i;

/** The patterns that hold the creature's name, made one time for each name. */
function patternsFor(who: string, soleCreature: boolean) {
  const creature = String.raw`(?:(?:the|an?|your)\s+)?${ADJECTIVES}(?:${who})(?!['’\w-])`;
  const owner = String.raw`(?:(?:the\s+)?${ADJECTIVES}(?:${who})['’]s${soleCreature ? '|its|his|her|their' : ''})\s+(?:\w+\s+)?reach\b`;
  return {
    subject: new RegExp(
      String.raw`^\W*(?:(?:now|then|still|here|there|ahead),?\s+)?${creature}${PLACE}`,
      'i',
    ),
    fromCreature: new RegExp(String.raw`${FEET}(?:\s+away)?\s+from\s+${creature}`, 'gi'),
    outOfReach: new RegExp(
      String.raw`(?:${NOT}\s+(?:with)?in|out\s+of|beyond|outside)\s+${owner}`,
      'gi',
    ),
    inReach: new RegExp(String.raw`(?:with)?in\s+${owner}`, 'gi'),
    // "Far to the north, the ogre's greatclub crashes down a stride short of you."
    farFirst: new RegExp(
      String.raw`^\W*far\s+(?:off|away|to\s+the\s+(?:north|south|east|west|left|right)),\s+the\s+${ADJECTIVES}(?:${who})\b`,
      'i',
    ),
    short: new RegExp(
      String.raw`\bthe\s+${ADJECTIVES}(?:${who})(?:['’]s\s+\w+)?(?:\s+\w+){1,3}\s+a\s+(?:stride|step|pace)\s+short\s+of\s+you\b`,
      'i',
    ),
  };
}

/** The claims of one clause about the creature that the patterns name. */
function claimsOf(clause: string, patterns: ReturnType<typeof patternsFor>): Claim[] {
  const claims: Claim[] = [];
  const read = (
    kind: Claim['kind'],
    pattern: RegExp,
    head: RegExpExecArray | null,
    subject: 'creature' | 'you',
  ): boolean => {
    if (!head) return false;
    const rest = clause.slice(head[0].length);
    for (const match of rest.matchAll(pattern)) {
      if (!onlyPlaceWords(rest.slice(0, match.index), subject)) continue;
      claims.push({ kind, limit: match.groups?.limit, feet: match.groups?.feet });
      return true;
    }
    return false;
  };
  const creature = patterns.subject.exec(clause);
  for (const { kind, pattern } of CLAIM_PATTERNS) {
    if (read(kind, pattern, creature, 'creature') && (kind === 'in' || kind === 'out')) break;
  }
  const you = YOU.exec(clause);
  read('feet', patterns.fromCreature, you, 'you');
  read('out', patterns.outOfReach, you, 'you');
  read('in', patterns.inReach, you, 'you');
  if (patterns.farFirst.test(clause)) claims.push({ kind: 'far' });
  if (patterns.short.test(clause)) claims.push({ kind: 'short' });
  return claims;
}

/** The pattern name when the board denies the claim for each creature that it can mean. */
function deniedPattern(claim: Claim, meant: readonly BoardCreature[]): string | null {
  const denied = (holds: (distanceFeet: number) => boolean): boolean =>
    meant.every((creature) => !holds(creature.distanceFeet));
  switch (claim.kind) {
    case 'feet': {
      // The board counts squares of 5 ft: "three feet away" is the next square.
      const onGrid = Math.max(5, Math.ceil(numberOf(claim.feet ?? '') / 5) * 5);
      const holds = (distance: number): boolean => {
        if (!claim.limit) return distance === onGrid;
        return /^(?:within|under|inside|less)/i.test(claim.limit)
          ? distance <= onGrid
          : distance >= onGrid;
      };
      return denied(holds) ? 'stated_feet' : null;
    }
    case 'in':
      // 10 ft is in reach of a glaive or a large creature, so only more than that is denied.
      return denied((distance) => distance <= 10) ? 'distant_told_in_reach' : null;
    case 'far':
      return denied((distance) => distance > 5) ? 'adjacent_told_far_off' : null;
    default:
      return denied((distance) => distance > 5) ? 'adjacent_told_out_of_reach' : null;
  }
}

/**
 * The names of the distance claims that the board denies. When several creatures share the name,
 * the board must deny the claim for each of them. A sentence with two different creatures or with
 * an ally is left out: the distance can be between them.
 */
export function boardDistanceShadowPatterns(
  text: string | null | undefined,
  creatures: readonly BoardCreature[],
  allyNames: readonly string[] = [],
): string[] {
  const found = new Set<string>();
  if (!creatures.length) return [];
  const sole = creatures.length === 1;
  const creatureNames = namePatterns(creatures.flatMap((creature) => creature.names));
  const allies = [...namePatterns(allyNames).values()];
  const made = new Map<string, ReturnType<typeof patternsFor>>();
  for (const sentence of narrationSentences(text)) {
    if (!CLAIM_WORD.test(sentence) || NOT_NOW.test(sentence)) continue;
    if (allies.some((ally) => ally.test(sentence))) continue;
    const names = namesIn(sentence, creatureNames);
    if (names.length > 1 || (!names.length && !sole)) continue;
    const meant = names.length
      ? creatures.filter((creature) => creature.names.includes(names[0]))
      : creatures;
    const who = [...names.map((name) => escapeRegExp(name.trim())), ...(sole ? [GENERIC] : [])];
    const key = who.join('|');
    const patterns = made.get(key) ?? patternsFor(key, sole);
    made.set(key, patterns);
    for (const clause of clausesOf(sentence)) {
      if (clause.length > MAX_CLAUSE_CHARS || !CLAIM_WORD.test(clause)) continue;
      for (const claim of claimsOf(clause, patterns)) {
        const pattern = deniedPattern(claim, meant);
        if (pattern) found.add(pattern);
      }
    }
  }
  return [...found].sort();
}

/**
 * "The engine says you hit" is the DM's request showing. A machine that hums or roars is part of the
 * story, so the word counts only when the engine rules, or when a hit or a miss is by the engine.
 */
const RULES_ENGINE = [
  /\bengine\s+(?:has\s+|have\s+)?(?:says?|said|decides?|decided|rules|ruled|resolves?|resolved|reports?|reported|determines?|determined|confirms?|confirmed|declares?|declared|states|stated|rolls?\s+(?:(?:an?|the|your|its)\s+)?(?:attack|hit|damage|die|dice|d?\d+))\b/i,
  /\bengine(?:(?:['’]s)?\s+(?:rulings?|verdict|results?|outcomes?)|['’]s\s+(?:facts?|rolls?|numbers))\b/i,
  /\bengine\s+gives?\s+(?:you|it|him|her|them)\s+(?:\w+\s+){1,2}(?:move|turn|action)\b/i,
  /\baccording\s+to\s+the\s+(?:\w+\s+)?engine\b/i,
  /\bby\s+the\s+engine,.*\b(?:hits?|misse[sd]|strikes?|attack|damage)\b/i,
];

/** `['engine_word']` when the prose names the rules engine, else an empty list. */
export function engineWordShadowPatterns(text: string | null | undefined): string[] {
  return narrationSentences(text).some((sentence) =>
    RULES_ENGINE.some((pattern) => pattern.test(sentence)),
  )
    ? ['engine_word']
    : [];
}
