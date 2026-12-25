/**
 * The words of a player who strikes at a dead creature (#2253).
 *
 * The readers after this one know a creature by its full name, and give a name that the dead and the
 * living share to the living. So "I attack Dutch" (Dutch Pellam is dead) and "I attack the dead
 * goblin" would fall to whoever is nearest. Here such words become the slug of the creature that they
 * mean, which every later reader knows. A question costs the player nothing, a blow at the wrong
 * creature does.
 */
import { collectEntityMentions } from './attack-pair.js';
import { BODY_PART, WEAPON_NOUN } from './player-attack-input.js';

import type { TacticalDigest } from './digest-parse.js';

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'");
const wordsOf = (name: string): string[] =>
  fold(name)
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];

/** Words that are part of many names and name nobody. */
const NO_NAME =
  /^(?:the|an?|of|and|or|in|on|at|to|for|from|by|with|it|one|thing|creature|monster|beast|enemy|foe|man|woman|figure|guy|dead|\d+)$/;
const NOT_A_CREATURE = new RegExp(`^(?:${WEAPON_NOUN}|${BODY_PART})$`, 'i');

/** Runs of a name's words, the longest first: "dutch pellam", "dutch", "pellam". */
function partsOf(name: string): string[][] {
  const words = wordsOf(name);
  const runs: string[][] = [];
  for (let length = words.length; length > 0; length -= 1) {
    for (let start = 0; start + length <= words.length; start += 1) {
      const run = words.slice(start, start + length);
      const isName = (word: string): boolean => !NO_NAME.test(word) && word.length > 2;
      const isWhole = length === words.length;
      if (isWhole || (isName(run[0]!) && (isName(run.at(-1)!) || /^\d+$/.test(run.at(-1)!))))
        runs.push(run);
    }
  }
  return runs;
}

/** Each run of words in the names of the dead, with the slugs that it can mean. */
function deadParts(digest: TacticalDigest): Map<string, string[]> {
  const parts = new Map<string, string[]>();
  for (const [slug, name] of digest.dead) {
    for (const run of [...partsOf(name), wordsOf(slug)]) {
      const key = run.join(' ');
      const slugs = parts.get(key) ?? [];
      if (!slugs.includes(slug)) parts.set(key, [...slugs, slug]);
    }
  }
  return parts;
}

const oneOf = (parts: Iterable<string>): string =>
  [...parts]
    .sort((a, b) => b.length - a.length)
    .map((part) => part.split(' ').map(escaped).join('[\\s-]+'))
    .join('|');
const keyOf = (matched: string): string => wordsOf(matched).join(' ');

/** Where something is, not what is struck: "beside the body", "from behind Dutch". */
const PLACE =
  '(?:from|behind|beside|near|over|under|past|by|around|between|above|below|alongside|across|for|like|after|before|without)';
const BODY = '(?:body|bodies|corpse|corpses|remains|carcass)';
const DEAD = '(?:dead|slain|lifeless)';

/** "The dead goblin", "the body of Dutch", "the goblin's corpse": the dead one, also when one lives. */
function nameTheMarked(text: string, digest: TacticalDigest, parts: Map<string, string[]>): string {
  // "Goblin 2" is not Goblin 1 with a number after it.
  const name = `(${oneOf(parts.keys())})(?![\\w-])(?!\\s+\\d)`;
  const marked = new RegExp(
    `(\\b${PLACE}\\s+)?\\b(?:(?:the|that|this|an?)\\s+)?(?:` +
      `(?:${DEAD}\\s+)?${BODY}\\s+of\\s+(?:(?:the|that|this|an?)\\s+)?(?:${DEAD}\\s+)?${name}|` +
      `${DEAD}\\s+(?:(?!(?:the|an?|and|or|but|then|with|before|at|on|in|to|${BODY})\\b)\\w+\\s+)?${name}|` +
      `(${oneOf(parts.keys())})(?:'s?)?\\s+(?:${DEAD}\\s+)?${BODY}\\b)`,
    'gi',
  );
  const livingNames = [...digest.entities.values()].map((entity) =>
    wordsOf(entity.name ?? entity.id).join(' '),
  );
  return text.replace(marked, (all, place: string | undefined, a, b, c) => {
    // A living "Dead Knight" is no dead knight.
    const said = keyOf(place ? all.slice(place.length) : all).replace(
      /^(?:the|that|this|an?) /,
      '',
    );
    if (livingNames.some((living) => living.replace(/^(?:the|an?) /, '').startsWith(said))) {
      return all;
    }
    return place ? '' : parts.get(keyOf(a ?? b ?? c))![0]!;
  });
}

/** What can stand after a name that is the whole object: "Dutch with my sword", not "old bridge". */
const AFTER_NAME = `(?=\\s*$|\\s*[^\\w\\s'-]|'s\\s+(?:\\w+\\s+)?${BODY_PART}\\b|'s?\\s*$|\\s+(?:at|into|on|in|through|across|down|out|for|from|against|straight|right|back|up|with|using|and|again|once|twice|now|first|next|more|hard|before|after|while|as|until|to|by|over|who|that|so|then|\\w+ly)\\b)`;
const GOVERNS = new RegExp(
  `^(?:${PLACE}|with|using|of|at|on|into|in|against|towards?|to|through)$`,
);

/** Whether the words before a name make it what is struck. */
function isStruck(before: string): boolean {
  const words = before.toLowerCase().match(/[\w']+/g) ?? [];
  if (words.at(-1) === 'my') return false;
  const at = words.findLastIndex((word) => GOVERNS.test(word));
  if (at < 0) return true;
  // "The heart of Dutch" is Dutch, "the name of Dutch" is not.
  if (words[at] === 'of') return NOT_A_CREATURE.test(words[at - 1] ?? '');
  return !new RegExp(`^(?:${PLACE}|with|using)$`).test(words[at]!);
}

/** "I attack Dutch": the living creature with that word in its name, else the dead one. */
function nameThePart(
  clause: string,
  digest: TacticalDigest,
  parts: Map<string, string[]>,
  spellName: string | undefined,
): string {
  const names = [...parts.keys()].filter((part) => !NOT_A_CREATURE.test(part));
  if (!names.length || collectEntityMentions(digest, clause).some(isAnother(digest))) return clause;
  // "Burning Hands" is not the Burning Man.
  const spell = spellName ? clause.toLowerCase().indexOf(spellName.toLowerCase()) : -1;
  const from = spell < 0 ? 0 : spell + spellName!.length;
  const pattern = new RegExp(`(?<![\\w-])(${oneOf(names)})(?![\\w-])${AFTER_NAME}`, 'gi');
  for (const match of clause.matchAll(pattern)) {
    if (match.index < from || !isStruck(clause.slice(from, match.index))) continue;
    const key = keyOf(match[1]!);
    const hero = digest.entities.get(digest.activeId ?? '');
    const living = [...(hero?.relations.values() ?? [])]
      .filter(({ id }) =>
        ` ${wordsOf(digest.entities.get(id)?.name ?? id).join(' ')} `.includes(` ${key} `),
      )
      .sort((a, b) => a.distanceFeet - b.distanceFeet);
    const slug = living[0]?.id ?? parts.get(key)![0]!;
    return clause.slice(0, match.index) + slug + clause.slice(match.index + match[0].length);
  }
  return clause;
}

const isAnother =
  (digest: TacticalDigest) =>
  ({ ids }: { ids: string[] }): boolean =>
    !(ids.length === 1 && ids[0] === digest.activeId);

/**
 * The player's words with the dead that they mean named by slug. `strikesIn` gives the clauses that
 * declare the attack, and only there a part of a name counts: elsewhere it is an ordinary word.
 */
export function nameTheDead(
  playerInput: string,
  digest: TacticalDigest,
  strikesIn: (text: string) => string[],
  spellNameIn: (clause: string) => string | undefined,
): string {
  const parts = deadParts(digest);
  let text = nameTheMarked(fold(playerInput), digest, parts);
  for (const clause of strikesIn(text)) {
    const read = nameThePart(clause, digest, parts, spellNameIn(clause));
    if (read !== clause) text = text.replace(clause, () => read);
  }
  return text === fold(playerInput) ? playerInput : text;
}
