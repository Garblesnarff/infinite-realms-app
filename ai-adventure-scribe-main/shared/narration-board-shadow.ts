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

const ADVERB = String.raw`(?:still|now|only|just|already|also|yet|there|here|again|some|about|around|roughly|barely|a\s+mere|\w+ly)`;
const STANDS = String.raw`(?:is|are|stands?|remains?|stays?|waits?|looms?|lurks?|crouches|hovers?|towers?|sits?|halts?|stops?|lands?|keeps?)`;
/**
 * What may stand between the creature and the claim: verbs of place and adverbs, or one other verb
 * ("snarls"). A noun there is another subject, so "The ogre guards a chest ten feet away" is out.
 */
const BETWEEN = String.raw`(?:\s+(?:${STANDS}|${ADVERB})|,)*(?:\s+(?<verb>(?!${STANDS}\b)[a-z]+s)(?:\s+${ADVERB}|,)*)?\s+`;
/** "the closest", "the big ugly", and never a word that starts another noun phrase. */
const ADJECTIVES = String.raw`(?:(?!(?:in|at|on|by|near|of|beside|behind|with|from|to|the|an?|and|or|is|are|than|its|his|her|your)\b)[a-z-]+\s+){0,3}?`;
const PLACE = String.raw`(?:\s+(?:in|at|on)\s+the\s+(?:(?:front|back|rear|left|right|far|near)\s+)?(?:rank|line|front|back|rear|left|right|side))?`;

/** The verb says how far something went, or where somebody looks, not where the creature is. */
const NOT_A_PLACE =
  /^(?:moves|pushes|shoves|steps|staggers|stumbles|drives|slides|skids|runs|dashes|sprints|charges|closes|crosses|leaps|jumps|hurls|throws|flings|falls|knocks|crawls|retreats|backs|flees|drags|pulls|rolls|flies|looks|stares|gazes|peers|glances|points|gestures|aims|shoots|swings|strikes)$/i;
/** A plan, a wish, the past, or "nearly": not where things are now. */
const NOT_NOW =
  /\b(?:if|would|could|might|until|unless|before|once|when|try|tries|trying|was|were|had|been|ago|earlier|almost|nearly|practically)\b/i;
/** "not far away", "not ten feet away" are no claim of that distance. */
const NEGATED_CLAIM = new RegExp(String.raw`\b${NOT}\s+(?:\w+\s+)?$`, 'i');

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isNamed = (sentence: string, name: string): boolean =>
  name.trim() !== '' &&
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name.trim())}(?![\\p{L}\\p{N}])`, 'iu').test(
    sentence,
  );

/** The names the sentence uses. "Goblin 1" is that goblin, not each goblin on the board. */
function namesIn(sentence: string, creatures: readonly BoardCreature[]): string[] {
  const names = [...new Set(creatures.flatMap((creature) => creature.names))].filter((name) =>
    isNamed(sentence, name),
  );
  return names.filter((name) => !names.some((other) => other !== name && isNamed(other, name)));
}

const narrationSentences = (text: string | null | undefined): string[] =>
  (text ?? '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('⚙'))
    .join('\n')
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    // "25 ft. away" is one sentence.
    .replace(/\bft\./gi, 'ft')
    .split(/(?<=[.!?])\s+|\n+/);

/** Each clause has its own subject. A comma does not end one: "The goblin snarls, ten feet away". */
const clausesOf = (sentence: string): string[] =>
  sentence.split(/\s*[;:—–]\s*|,?\s+\b(?:and|but|as|while|so|though|although|where|because)\s+/i);

interface Claim {
  kind: 'feet' | 'out' | 'in' | 'far' | 'short';
  limit?: string;
  feet?: string;
}

/** The claims of one clause about the creature that `who` matches. */
function claimsOf(clause: string, who: string, soleCreature: boolean): Claim[] {
  const claims: Claim[] = [];
  const read = (kind: Claim['kind'], pattern: string): void => {
    const match = new RegExp(pattern, 'i').exec(clause);
    if (!match) return;
    const { limit, feet, verb, lead } = match.groups ?? {};
    if (verb && NOT_A_PLACE.test(verb)) return;
    if (lead !== undefined && NEGATED_CLAIM.test(lead)) return;
    claims.push({ kind, limit, feet });
  };
  const creature = String.raw`(?:(?:the|an?|your)\s+)?${ADJECTIVES}(?:${who})(?!['’\w-])`;
  const start = String.raw`^\W*(?:(?:now|then|still|here|there|ahead),?\s+)?`;
  for (const { kind, pattern } of CLAIMS) {
    const before = claims.length;
    read(kind, `${start}${creature}${PLACE}${BETWEEN}${pattern}`);
    if (claims.length > before && (kind === 'in' || kind === 'out')) break;
  }
  const you = String.raw`^\W*(?:(?:now|then|still),?\s+)?you(?:\s+are|\s+stand|\s+remain|['’]re)(?:\s+${ADVERB})*\s+`;
  read('feet', `${you}${FEET}(?:\\s+away)?\\s+from\\s+${creature}`);
  const owner = String.raw`(?:(?:the\s+)?${ADJECTIVES}(?:${who})['’]s${soleCreature ? '|its|his|her|their' : ''})\s+(?:\w+\s+)?reach\b`;
  read('out', `${you}(?:${NOT}\\s+(?:with)?in|out\\s+of|beyond|outside)\\s+${owner}`);
  read('in', `${you}(?:with)?in\\s+${owner}`);
  // "Far to the north, the ogre's greatclub crashes down a stride short of you."
  read(
    'far',
    String.raw`^\W*far\s+(?:off|away|to\s+the\s+(?:north|south|east|west|left|right)),\s+the\s+${ADJECTIVES}(?:${who})\b`,
  );
  read(
    'short',
    String.raw`\bthe\s+${ADJECTIVES}(?:${who})(?:['’]s\s+\w+)?(?:\s+\w+){1,3}\s+a\s+(?:stride|step|pace)\s+short\s+of\s+you\b`,
  );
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
  for (const sentence of narrationSentences(text)) {
    if (NOT_NOW.test(sentence) || allyNames.some((name) => isNamed(sentence, name))) continue;
    const names = namesIn(sentence, creatures);
    if (names.length > 1) continue;
    const sole = creatures.length === 1;
    if (!names.length && !sole) continue;
    const meant = names.length
      ? creatures.filter((creature) => creature.names.includes(names[0]))
      : creatures;
    const who = [...names.map((name) => escapeRegExp(name.trim())), ...(sole ? [GENERIC] : [])];
    for (const clause of clausesOf(sentence)) {
      for (const claim of claimsOf(clause, who.join('|'), sole)) {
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
