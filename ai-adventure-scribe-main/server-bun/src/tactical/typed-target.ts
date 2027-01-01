/**
 * Who a typed attack is aimed at, on a board with a dead creature (#2253).
 *
 * One rule: the target is the name that stands directly after the verb, or after its "at", "on" or
 * "into". There the longest name wins, so "the dire wolf" is not the Wolf. A name later in the
 * sentence ("next to the orc", "over the bandit") says where, and is no target, except after "and".
 * With no name at that place, the older readers decide as they always did.
 */
import { numberedName } from './identity.js';
import { BODY_PART, WEAPON_NOUN } from './player-attack-input.js';

import type { TacticalDigest } from './digest-parse.js';

export type TypedTarget =
  /** The words mean a dead creature. The name is null when they do not say which of several. */
  | { dead: string | null }
  /** Digest ids for each name, in the player's order. More than one id: they share the name. */
  | { living: string[][] };

const words = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    // "Goblin number one" is "goblin one".
    .replace(/\bnumber\s/g, '')
    .match(/[a-z0-9]+|[^\sa-z0-9'’#_-]/g) ?? [];

const AIM = /^(?:at|on|onto|into|in|against|towards?|to|through|with|using)$/;
/** "Over the corpse AT the orc", "out AT Dutch": the target can still come after a place. */
const AIM_AFTER_PLACE = /^(?:at|on|onto|into|against)$/;
/** Another thought starts here, and no target of this verb. */
const BREAK =
  /^(?:and|or|but|then|while|as|until|when|if|because|before|after|that|who|which|so|[^a-z0-9])$/;
/** The end of the words about the target: "Dutch again", "the wolf over the orc", "it until". */
const END =
  /^(?:from|behind|beside|near|next|over|under|past|by|around|between|above|below|alongside|across|away|for|like|after|before|without|while|as|until|when|if|because|and|or|but|then|again|once|twice|now|hard|back|down|up|out|off|who|that|which|of|so|\w+ly|[^a-z0-9])$/;
const DEAD = /^(?:dead|slain|lifeless)$/;
const BODY = /^(?:body|bodies|corpses?|remains|carcass|carcasses)$/;
const OWNED = /^(?:my|his|her|its|their)$/;
const NO_NAME =
  /^(?:the|an?|of|one|thing|creature|monster|beast|enemy|foe|man|woman|figure|guy|dead|\w{1,2})$/;
const NOT_A_CREATURE = new RegExp(`^(?:${WEAPON_NOUN}|${BODY_PART})$`);
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

interface Creature {
  id: string;
  isDead: boolean;
  names: string[][];
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((word, index) => word === b[index]);

/** Whether these words are a creature's whole name, or a part of it that can stand for the name. */
function fits(run: readonly string[], { names }: Creature): 'whole' | 'part' | null {
  if (names.some((name) => same(name, run))) return 'whole';
  const [first, last] = [run[0]!, run.at(-1)!];
  if (NO_NAME.test(first) || (run.length === 1 && NOT_A_CREATURE.test(first))) return null;
  const forms = [
    run,
    // "Goblin one", and "goblins" for one of them.
    [...run.slice(0, -1), String(NUMBERS.indexOf(last) + 1)],
    [...run.slice(0, -1), last.replace(/s$/, '')],
  ];
  return names.some((name) =>
    forms.some((form) => name.some((_, at) => same(name.slice(at, at + form.length), form))),
  )
    ? 'part'
    : null;
}

interface Named {
  start: number;
  end: number;
  isWhole: boolean;
  creatures: Creature[];
}

/** The longest name between two words of the sentence. */
function longestName(
  said: readonly string[],
  start: number,
  end: number,
  creatures: readonly Creature[],
): Named | null {
  let best: Named | null = null;
  const most = Math.max(...creatures.flatMap(({ names }) => names.map((name) => name.length)));
  for (let at = start; at < end; at += 1) {
    for (let to = at + 1; to <= Math.min(said.length, at + most); to += 1) {
      const run = said.slice(at, to);
      const whole = creatures.filter((creature) => fits(run, creature) === 'whole');
      // "Old" is no name in "the old orc", nor "guard" in "with my guard up", and "Goblin one" is none in "the goblin one last time".
      const after = said[to];
      const isEnd =
        !after ||
        END.test(after) ||
        AIM.test(after) ||
        BODY.test(after) ||
        (after === 's' && said.slice(to + 1, to + 3).some((word) => NOT_A_CREATURE.test(word)));
      const found = whole.length
        ? whole
        : isEnd && said[at - 1] !== 'my'
          ? creatures.filter((creature) => fits(run, creature))
          : [];
      const isLonger = !best || to - at > best.end - best.start;
      const isSame = !!best && to - at === best.end - best.start;
      if (found.length && (isLonger || (isSame && whole.length && !best!.isWhole)))
        best = { start: at, end: to, isWhole: whole.length > 0, creatures: found };
    }
  }
  return best;
}

/** The creature that the words after a verb aim at, and those that "and" adds to it. */
export function targetAfterVerb(
  text: string,
  digest: TacticalDigest,
  /** A healing spell is for a companion, an attack is for a foe. */
  isHeal = false,
): TypedTarget | null {
  const hero = digest.entities.get(digest.activeId ?? '');
  const creature = (id: string, name: string, isDead: boolean): Creature => ({
    id,
    isDead,
    names: [words(name.replace(/^(?:the|an?)\s+/i, '')), words(id.replace(/^(?:the|an?)-/, ''))],
  });
  const creatures = [
    ...[...digest.dead].map(([id, name]) => creature(id, name, true)),
    ...[...digest.entities.values()]
      .filter(({ id }) => (isHeal ? id !== hero?.id : hero?.relations.has(id)))
      .map(({ id, name }) => creature(id, name ?? id, false)),
  ];
  const said = words(text);
  const living: string[][] = [];
  let at = 0;
  while (at < said.length) {
    while (at < said.length && AIM.test(said[at]!)) at += 1;
    let end = at;
    // "One of the dead goblins", "the body of Dutch", "the heart of Dutch".
    const isInside = (word: string, before = ''): boolean =>
      word === 'of' &&
      (/^(?:one|two|some|any|each|all|both)$/.test(before) ||
        BODY.test(before) ||
        NOT_A_CREATURE.test(before));
    while (end < said.length && (!END.test(said[end]!) || isInside(said[end]!, said[end - 1]))) {
      if (AIM.test(said[end]!)) break;
      end += 1;
    }
    const named = longestName(said, at, end, creatures);
    const isMarked = said.slice(at, Math.max(end, named?.end ?? 0)).some((word, index) => {
      const place = at + index;
      if (named && place >= named.start && place < named.end) return false;
      if (BODY.test(word)) return !OWNED.test(said[place - 1] ?? '');
      return DEAD.test(word) && (!named || place < named.start);
    });
    if (!living.length && (isMarked || named?.creatures.every(({ isDead }) => isDead))) {
      const dead = longestName(
        said,
        at,
        end,
        creatures.filter(({ isDead }) => isDead),
      );
      const id =
        dead?.creatures[0]!.id ?? (digest.dead.size === 1 ? [...digest.dead.keys()][0] : null);
      return { dead: id ? nameOfDead(digest, id) : null };
    }
    const alive = isMarked ? [] : (named?.creatures ?? []).filter(({ isDead }) => !isDead);
    if (alive.length) living.push(alive.map(({ id }) => id));
    at = Math.max(end, named?.end ?? 0);
    // After a target only "and" adds one. "Swing my sword AT the orc" has none yet.
    if (living.length ? said[at] !== 'and' : BREAK.test(said[at] ?? '')) break;
    if (!living.length && !AIM.test(said[at] ?? '')) {
      while (at < said.length && !AIM_AFTER_PLACE.test(said[at]!) && !BREAK.test(said[at]!))
        at += 1;
      if (BREAK.test(said[at] ?? '')) break;
    }
    at += 1;
  }
  return living.length ? { living } : null;
}

/** "Goblin 1", when another creature is called Goblin too. */
function nameOfDead(digest: TacticalDigest, id: string): string {
  const name = digest.dead.get(id)!;
  const isShared =
    [...digest.dead].some(([other, its]) => other !== id && its === name) ||
    [...digest.entities.values()].some((entity) => entity.name === name);
  return isShared ? numberedName(name, id) : name;
}
