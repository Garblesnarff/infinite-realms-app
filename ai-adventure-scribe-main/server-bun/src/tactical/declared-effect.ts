/**
 * A typed spell of `shared/fight-effects.ts` (#2271): "I cast Hold Person on the bandit", "I command
 * the goblin to flee". The player's words name the spell and the creatures. The storyteller never
 * picks them: words that name the spell and are not read here are asked about.
 *
 * Several of these names are ordinary words (command, sleep, bane), so a spell is read only after
 * "cast" or "use", and "command" only with a creature and a word of the spell.
 */
import { isPlainMove, readSlotAtEnd } from './declared-heal.js';
import { resolveDigestEntity } from './digest-parse.js';
import { playerAffirmedText } from './player-attack-input.js';
import { COMMAND_WORDS, FIGHT_EFFECT_SPELLS } from '../../../shared/fight-effects.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';
import type { CommandWord, FightEffectSpell } from '../../../shared/fight-effects.js';

export interface DeclaredEffect {
  effect: FightEffectSpell;
  /** Null: the words name the spell, but not (or not clearly) whom. */
  targets: DigestEntity[] | null;
  slotLevel: number | null;
  option?: CommandWord;
  /** The other words of the message. */
  rest: string;
}

/** Longest name first. "Blindness" and "Blindness/Deafness" are one spell. */
const NAMES = FIGHT_EFFECT_SPELLS.flatMap((effect) =>
  [effect.name, ...(effect.id === 'blindness-deafness' ? ['Blindness'] : [])].map((name) => ({
    effect,
    name: name.toLowerCase(),
  })),
).sort((left, right) => right.name.length - left.name.length);

const COMMANDS: ReadonlyArray<readonly [CommandWord, RegExp]> = [
  ['halt', /^(?:halt|stop|freeze|stand still)$/],
  ['grovel', /^(?:grovel|kneel)$/],
  ['flee', /^(?:flee|run|run away)$/],
];

const commandWordOf = (words: string): CommandWord | undefined =>
  COMMANDS.find(([, pattern]) => pattern.test(words.trim().toLowerCase()))?.[0];

const CAST =
  /^(?:(?:then|now|first) )?(?:i(?:'ll| will)? )?(?:up)?(?:cast|use) (?:an? |my |the )?(?:(?:\d(?:st|nd|rd|th)|first|second|third|fourth|fifth)[- ]level )?/i;
const LEVEL_IN_FRONT = /(\d(?:st|nd|rd|th)|first|second|third|fourth|fifth)[- ]level /i;
const LEVELS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const ORDER = /^(?:i(?:'ll| will)? )?command (.{1,60}?) to (.{1,20})$/i;
const NAMED_AFTER = /^(?:spell )?(?:on|at|against|over|onto|around) (.{1,120})$/i;

const levelInFront = (clause: string): number | null => {
  const word = LEVEL_IN_FRONT.exec(clause)?.[1].toLowerCase();
  return word ? (LEVELS[word] ?? Number(word[0])) : null;
};

/** Everybody that "the bandit, Greta and the wolf" names, or null when one name is not on the board. */
function creaturesIn(
  words: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): DigestEntity[] | null {
  const found = words
    .split(/,(?: and)? | and | & /i)
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) =>
      /^(?:myself|me)$/i.test(name)
        ? actor
        : resolveDigestEntity(digest, name.replace(/^the /i, '')),
    );
  const named = found.filter((entity): entity is DigestEntity => !!entity);
  return named.length === found.length && new Set(named).size === named.length ? named : null;
}

function readCast(
  clause: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): Omit<DeclaredEffect, 'rest'> | null {
  const order = ORDER.exec(clause);
  const orderWord = order ? commandWordOf(order[2]) : undefined;
  if (order && orderWord) {
    return {
      effect: FIGHT_EFFECT_SPELLS.find(({ id }) => id === 'command')!,
      targets: creaturesIn(order[1], digest, actor),
      slotLevel: null,
      option: orderWord,
    };
  }
  const start = CAST.exec(clause)?.[0];
  if (!start) return null;
  const named = clause.slice(start.length).toLowerCase();
  const match = NAMES.find(
    ({ name }) => named.startsWith(name) && !/^[\w'-]/.test(named.slice(name.length)),
  );
  if (!match) return null;
  const { effect, name } = match;
  let after = clause.slice(start.length + name.length).trim();
  let option: CommandWord | undefined;
  if (effect.options) {
    const inside = /^[("']?(\w+)[)"']?(?= |$)/.exec(after);
    const last = /(?: and (?:tell|order|command) (?:him|her|it|them))? to (\w+(?: away)?)$/i.exec(
      after,
    );
    const front = inside && commandWordOf(inside[1]);
    if (front) {
      option = front;
      after = after.slice(inside[0].length).trim();
    } else if (last && commandWordOf(last[1])) {
      option = commandWordOf(last[1]);
      after = after.slice(0, last.index).trim();
    }
  }
  const slot = readSlotAtEnd(` ${after}`);
  const aimedAt = NAMED_AFTER.exec(slot.rest.trim())?.[1];
  return {
    effect,
    targets: aimedAt ? creaturesIn(aimedAt, digest, actor) : slot.rest.trim() ? null : [],
    slotLevel: slot.slotLevel ?? levelInFront(start),
    ...(option ? { option } : {}),
  };
}

/** The effect spell that the player's message casts, or null when it casts none. */
export function readDeclaredEffect(
  playerInput: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): DeclaredEffect | null {
  const sentences = playerInput
    .slice(0, 600)
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?;\n])/);
  const rest: string[] = [];
  let read: Omit<DeclaredEffect, 'rest'> | null = null;
  for (const sentence of sentences) {
    const isQuestion = /\?\s*$/.test(sentence);
    const words = sentence
      .replace(/[.!?;\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (read || isQuestion || !words || playerAffirmedText(words).trim() !== words) {
      if (words) rest.push(sentence.trim());
      continue;
    }
    // The whole sentence, else its part before "and I attack": a name can hold an "and" too.
    const cuts = [...words.matchAll(/,? (?:and then|then|and|but) (?=(?:i )?\w)/gi)];
    const pieces = [
      [words, ''],
      ...cuts.map((cut) => [words.slice(0, cut.index), words.slice(cut.index + cut[0].length)]),
    ];
    const casts = pieces.map(([clause, tail]) => ({ cast: readCast(clause, digest, actor), tail }));
    const best = casts.find(({ cast }) => cast?.targets?.length) ?? casts.find(({ cast }) => cast);
    if (!best?.cast) {
      rest.push(sentence.trim());
      continue;
    }
    read = best.cast;
    if (best.tail && !isPlainMove(best.tail)) {
      rest.push(/^i\b/i.test(best.tail) ? `${best.tail}.` : `I ${best.tail}.`);
    }
  }
  return read ? { ...read, rest: rest.join(' ') } : null;
}

/** The question when the words do not say enough. */
export const askForEffect = ({ effect, option }: Omit<DeclaredEffect, 'rest'>): string => {
  if (effect.options && !option) {
    const words = COMMAND_WORDS.map(({ name }) => name);
    return `Which word do you say: ${words.slice(0, -1).join(', ')} or ${words.at(-1)}? For example: "I command the bandit to halt."`;
  }
  const example = effect.aim === 'friend' ? 'myself' : 'the bandit';
  return `${effect.aim === 'area' ? 'Where do you aim' : 'Whom do you cast'} ${effect.name}${effect.aim === 'area' ? '' : ' on'}? For example: "I cast ${effect.name} on ${example}."`;
};
