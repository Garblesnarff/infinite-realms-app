/**
 * #2236 shadow: DM prose in a fight that states a distance the board denies, and the word "engine"
 * in prose. Built as the shadow patterns of `narration-harm.ts`: each pattern has a name, and only
 * names reach the log. Log only: nothing here changes a reply.
 */

/** A creature on the board and its distance from the player's hero, as the engine measures it. */
export interface BoardCreature {
  /** Every name the prose may use for it. */
  names: string[];
  distanceFeet: number;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  'twenty-five': 25,
  thirty: 30,
  'thirty-five': 35,
  forty: 40,
  'forty-five': 45,
  fifty: 50,
  sixty: 60,
};

// Longest first, so "twenty-five" is not read as "five".
const NUMBER = `\\d{1,3}|${Object.keys(NUMBER_WORDS)
  .sort((a, b) => b.length - a.length)
  .join('|')}`;
/** Words that stand for a creature. They count only with one creature on the board. */
const CREATURE = 'brute|beast|creature|monster|foe|enemy|attacker|thing';
const MEANS_CREATURE = new RegExp(
  `\\b(?:it|its|he|him|his|she|her|they|them|their|${CREATURE})\\b`,
  'i',
);
/**
 * "ten feet from you", "25 ft away". A bare "30 feet" is a move or a size, and "ten feet from the
 * altar" is not about a creature.
 */
const STATED_FEET = new RegExp(
  `(?<![\\w-])(${NUMBER})[ -]?(?:feet|foot|ft)\\b\\s+(?:(?:away|off|distant|out)\\b(?!\\s+from\\s+(?!you\\b))|(?:away\\s+)?(?:from|of)\\s+(?:you\\b|(?:the|your)\\s+(?:${CREATURE})\\b))`,
  'gi',
);
/** The number is how far something went, not how far away it is. */
const MOVEMENT =
  /\b(?:mov(?:es?|ed|ing)|push(?:es|ed|ing)?|shov(?:es?|ed|ing)|steps?|stepped|stepping|stagger(?:s|ed|ing)?|stumbl(?:es?|ed|ing)|driv(?:es?|en|ing)|drove|slid(?:es?|ing)?|skid(?:s|ded)?|runs?|ran|running|dash(?:es|ed|ing)?|sprint(?:s|ed|ing)?|charg(?:es?|ed|ing)|clos(?:es|ed|ing)|cross(?:es|ed|ing)|leap(?:s|ed|t|ing)?|jump(?:s|ed|ing)?|hurl(?:s|ed|ing)?|throw(?:s|n|ing)?|threw|flings?|flung|falls?|fell|falling|knock(?:s|ed|ing)?|crawl(?:s|ed|ing)?|retreat(?:s|ed|ing)?)\b[^,;:]*$/i;

/** "within ten feet" and "more than ten feet" state a limit, not a distance. */
const AT_MOST = /\b(?:within|under|inside|less\s+than)\s+$/i;
const AT_LEAST = /\b(?:over|beyond|more\s+than|at\s+least)\s+$/i;

const REACH_OWNER = String.raw`(?:(?:your|its|his|her|their|the|striking|melee|easy|arm['’]s|sword['’]s|weapon['’]s)\s+)*`;
const REACH = `${REACH_OWNER}(?:reach|range)`;
const NOT_OUT_OF =
  /(?:\b(?:not|never)|n['’]t|\bno\s+longer)\s+(?:\w+\s+){0,2}?(?:out\s+of|beyond|outside)\b/i;
const NOT_WITHIN = String.raw`(?:not|never|no\s+longer|n['’]t)\s+(?:\w+\s+){0,2}?(?:with)?in\s+`;
const OUT_OF_REACH = new RegExp(
  `\\b(?:(?:just\\s+)?(?:out\\s+of|beyond|outside)\\s+${REACH}|a\\s+(?:stride|step|pace)\\s+short\\s+of\\s+(?:you|the))\\b|${NOT_WITHIN}${REACH}\\b`,
  'i',
);
// "In range" is left out: 35 ft is in range of a bow.
const IN_REACH = new RegExp(
  `\\b(?:with)?in\\s+${REACH_OWNER}reach\\b|\\bat\\s+arm['’]s\\s+length\\b`,
  'i',
);
const FAR_OFF = /\bfar\s+(?:off|away|to\s+the\s+(?:north|south|east|west|left|right))\b/i;
/** A plan or a wish, not where things are. */
const HYPOTHETICAL = /\b(?:if|would|could|might|until|unless|before|once|when|try|tries|trying)\b/i;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isNamed = (sentence: string, name: string): boolean =>
  name.trim() !== '' &&
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name.trim())}(?![\\p{L}\\p{N}])`, 'iu').test(
    sentence,
  );

/** The creatures the sentence names. "Goblin 1" is that goblin, not each goblin on the board. */
function namedCreatures(sentence: string, creatures: readonly BoardCreature[]): BoardCreature[] {
  const names = [...new Set(creatures.flatMap((creature) => creature.names))].filter((name) =>
    isNamed(sentence, name),
  );
  const whole = names.filter(
    (name) => !names.some((other) => other !== name && isNamed(other, name)),
  );
  return creatures.filter((creature) => creature.names.some((name) => whole.includes(name)));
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

/**
 * The names of the distance claims that the board denies. A claim counts only when the sentence
 * names one creature, or when it means a creature ("the brute", "it") and only one is on the board. When several creatures share the
 * name, the board must deny the claim for each of them.
 */
export function boardDistanceShadowPatterns(
  text: string | null | undefined,
  creatures: readonly BoardCreature[],
  allyNames: readonly string[] = [],
): string[] {
  const found = new Set<string>();
  if (!creatures.length) return [];
  for (const sentence of narrationSentences(text)) {
    if (HYPOTHETICAL.test(sentence) || allyNames.some((name) => isNamed(sentence, name))) continue;
    const named = namedCreatures(sentence, creatures);
    const meant = named.length
      ? named
      : creatures.length === 1 && MEANS_CREATURE.test(sentence)
        ? creatures
        : [];
    if (!meant.length) continue;
    // Two different creatures: the distance can be between them.
    if (meant.some((a) => !meant.every((b) => a.names.some((name) => b.names.includes(name))))) {
      continue;
    }
    const denied = (claim: (distanceFeet: number) => boolean): boolean =>
      meant.every((creature) => !claim(creature.distanceFeet));

    for (const match of sentence.matchAll(STATED_FEET)) {
      const before = sentence.slice(0, match.index);
      if (MOVEMENT.test(before)) continue;
      const stated = NUMBER_WORDS[match[1].toLowerCase()] ?? Number(match[1]);
      // The board counts squares of 5 ft: "three feet away" is the next square.
      const onGrid = Math.max(5, Math.ceil(stated / 5) * 5);
      const holds = (distance: number): boolean =>
        AT_MOST.test(before)
          ? distance <= onGrid
          : AT_LEAST.test(before)
            ? distance >= onGrid
            : distance === onGrid;
      if (denied(holds)) found.add('stated_feet');
    }
    if (NOT_OUT_OF.test(sentence)) {
      if (denied((distance) => distance <= 10)) found.add('distant_told_in_reach');
    } else if (OUT_OF_REACH.test(sentence)) {
      if (denied((distance) => distance > 5)) found.add('adjacent_told_out_of_reach');
    } else if (IN_REACH.test(sentence)) {
      // 10 ft is in reach of a glaive or a large creature, so only more than that is denied.
      if (denied((distance) => distance <= 10)) found.add('distant_told_in_reach');
    }
    if (FAR_OFF.test(sentence) && denied((distance) => distance > 5)) {
      found.add('adjacent_told_far_off');
    }
  }
  return [...found].sort();
}

/** "The engine says you hit" is the DM's request showing; a siege engine is part of the story. */
const ENGINE_WORD = /\bengine\b(?![\s-]+(?:of|room|block|oil|bay|house)\b)/gi;
const REAL_ENGINE =
  /\b(?:siege|steam|war|clockwork|arcane|infernal|great|old|brass|iron|dwarven|gnomish|fire|train|ship['’]s)\s+$/i;

/** `['engine_word']` when the prose names the rules engine, else an empty list. */
export function engineWordShadowPatterns(text: string | null | undefined): string[] {
  const hit = narrationSentences(text).some((sentence) =>
    [...sentence.matchAll(ENGINE_WORD)].some(
      (match) => !REAL_ENGINE.test(sentence.slice(0, match.index)),
    ),
  );
  return hit ? ['engine_word'] : [];
}
