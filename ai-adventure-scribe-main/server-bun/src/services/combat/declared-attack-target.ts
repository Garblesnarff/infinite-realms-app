/**
 * #2383: who a typed attack means. `detectDeclaredAttack` reads the sentence and decides. This
 * module adds one thing around it, from outside, because an open PR holds its file: the adventure's
 * monsters and the creatures of declined fights are on the list. A full name among them wins; a part
 * of a name is theirs only when nobody else on the list has it, and a monster that the player has
 * not met needs its full name.
 */
import { detectDeclaredAttack } from './combat-intent-gate.js';

import type { CombatIntentActor, DeclaredAttack } from './combat-intent-gate.js';

export type NamedActor = CombatIntentActor & {
  /** A monster of the adventure's bestiary that is nobody of its cast. */
  kind?: true;
  /** The player said "no" to a fight with this creature that only the DM or the bestiary knows. */
  declined?: true;
};

/** The words as they are written, without accents. */
const tokensOf = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

/** Lower case and no plural: "acolyte" is one of the Naga Acolytes. */
const stem = (token: string): string => {
  const word = token.toLowerCase();
  return word.length > 3 ? word.replace(/s$/, '') : word;
};
const wordsOf = (text: string): string[] => tokensOf(text).map(stem);

/** "The Pepper King (Crime Lord)" is called the Pepper King. */
const calledName = (name: string): string => name.replace(/\([^)]*\)/g, ' ').trim();
const nameWords = (name: string): string[] => wordsOf(calledName(name).replace(/^the\s+/i, ''));

export const saysFullName = (text: string, name: string): boolean => {
  const full = nameWords(name).join(' ');
  return full !== '' && ` ${wordsOf(text).join(' ')} `.includes(` ${full} `);
};

const SMALL_WORDS = new Set(['s', 'a', 'an', 'the', 'of', 'on', 'in', 'and', 'with', 'my']);

/**
 * The words of the name that call this creature. The owner in Brandt's Runner is somebody else: his
 * name calls the Runner only when the player says it as an owner too, "Brandt's man" (#2396). What
 * stands before the owner is the creature's own: "Jory" is Jory the Baker's Son.
 */
const callingWords = (playerInput: string, name: string): string[] => {
  const [, before, after] =
    /^(.*)['’]s\b(.*)$/i.exec(calledName(name).replace(/^the\s+/i, '')) ?? [];
  if (!before) return nameWords(name);
  const isOwnerSaid = ` ${wordsOf(playerInput).join(' ')} `.includes(
    ` ${wordsOf(before).at(-1)} s `,
  );
  if (isOwnerSaid) return nameWords(name);
  const own = /^(.+)(?:,|\s(?:the|of|at|from|in|on)\s)/i.exec(before)?.[1] ?? '';
  return [...wordsOf(own).filter((word) => !SMALL_WORDS.has(word)), ...wordsOf(`s ${after}`)];
};

/**
 * "The prophet's throat" has only the "s" of Mother Hen's Boy, and "Brandt" only the owner of Brandt's
 * Runner: no word that calls that creature is there.
 */
const sharesOnlyGenitive = (playerInput: string, name: string): boolean => {
  const input = wordsOf(playerInput);
  const isSaid = (word: string): boolean => input.includes(word);
  return (
    nameWords(name).some(isSaid) &&
    !callingWords(playerInput, name).some((word) => word !== 's' && isSaid(word))
  );
};

const PRONOUN = /\b(?:him|her|them|it)\b/i;

/** The words of the name that the player said. */
const saidWords = (playerInput: string, name: string): string[] => {
  const input = wordsOf(playerInput);
  return nameWords(name).filter((word) => !SMALL_WORDS.has(word) && input.includes(word));
};

/**
 * Of the creatures that the story has here, those that the player's words fit as well as the person
 * whom main's matcher took by a part of his name. "The prophet with my glass sword" fits the Prophet
 * and no Glass Prowler; "him" is who the caller says.
 */
const fitAsWell = <T extends { name: string }>(
  playerInput: string,
  taken: string,
  here: readonly T[],
): T[] => {
  const said = saidWords(playerInput, taken);
  if (said.length === 0 || PRONOUN.test(playerInput)) return [];
  return here.filter(({ name }) => {
    const calling = callingWords(playerInput, name);
    return said.every((word) => calling.includes(word));
  });
};

/**
 * A monster of the adventure that the player has not met: only its full name calls it, or its name
 * in the DM's last message. "I grab the blade" is no attack on the Bloomhouse Blade.
 */
export const isUnmetMonster = (actor: NamedActor): boolean =>
  Boolean(actor.kind && actor.source === 'campaign' && !actor.declined);

export interface NamedAttackOptions {
  /** Who "him" means among these creatures; see `detectDeclaredAttack`. */
  antecedentOf?: (actors: readonly NamedActor[]) => CombatIntentActor | null;
  /** The last DM message: a monster that it names can be called by a part of its name. */
  narration?: string;
}

/** The attack that the player declared, on the creature that the player named, or null. */
export function detectNamedAttack(
  playerInput: string,
  actors: readonly NamedActor[],
  { antecedentOf, narration = '' }: NamedAttackOptions = {},
): DeclaredAttack | null {
  const ask = (list: readonly NamedActor[]): DeclaredAttack | null =>
    detectDeclaredAttack(
      playerInput,
      list.filter((actor) => !sharesOnlyGenitive(playerInput, actor.name)),
      antecedentOf ? { antecedent: antecedentOf(list) ?? null } : undefined,
    );
  const known = actors.filter((actor) => !actor.kind && !actor.declined);
  const usual = ask(known);
  const present = actors.filter(
    (actor) =>
      !isUnmetMonster(actor) ||
      saysFullName(playerInput, actor.name) ||
      saysFullName(narration, actor.name),
  );
  // "The ape", when the DM has just named the Glass-Hide Ape, is not The Young Ape on the Bank, whom
  // the message does not name (#2396).
  if (
    usual &&
    !saysFullName(playerInput, usual.actorName) &&
    !saysFullName(narration, usual.actorName)
  ) {
    const inStory = actors.filter((actor) => saysFullName(narration, actor.name));
    const met = ask(fitAsWell(playerInput, usual.actorName, inStory));
    if (met) return met;
  }
  if (known.length === present.length) return usual;

  const called = present.map((actor) => ({ ...actor, name: calledName(actor.name) }));
  const found = ask(called);
  const target = present[called.findIndex((actor) => actor.name === found?.actorName)];
  if (!found || !target) return usual;
  const attack = { ...found, actorName: target.name.trim() };
  // A title that fits nobody ("the captain") goes to the one creature there is. That is a person.
  if (saidWords(playerInput, target.name).length === 0 && target.kind && !PRONOUN.test(playerInput))
    return usual;
  return !usual || saysFullName(playerInput, target.name) ? attack : usual;
}

/** Before a noun these do not say who is meant. */
const PLAIN_WORDS = new Set([
  ...SMALL_WORDS,
  ...['his', 'her', 'your', 'their', 'this', 'that', 'at', 'to', 'from', 'by', 'for', 'is', 'as'],
]);

/**
 * The message has the word, each time in lower case and after a word that is not his: "a
 * glass-skinned ape". "Behind the desk Darkwater laughs" is Darkwater.
 */
const isOfAnother = (word: string, own: readonly string[], narration: string): boolean => {
  const uses = narration.split(/[.!?;:\n]+/).flatMap((sentence) => {
    const tokens = tokensOf(sentence);
    const words = tokens.map(stem);
    return words.flatMap((one, index) =>
      one === word ? [{ asWritten: tokens[index]!, before: words[index - 1] ?? '' }] : [],
    );
  });
  return (
    uses.length > 0 &&
    uses.every(
      ({ asWritten, before }) =>
        /^[a-z]/.test(asWritten) &&
        before !== '' &&
        !PLAIN_WORDS.has(before) &&
        !own.includes(before),
    )
  );
};

/** Somebody else on the list has the word in his name: the Glass-Hide Ape, Chef Mordant. */
const hasNamesake = (word: string, taken: string, list: ReadonlyArray<{ name: string }>): boolean =>
  list.some(({ name }) => name !== taken && nameWords(name).includes(word));

/**
 * True when the last DM message uses the player's word for somebody else: "a glass-skinned ape" is
 * not The Young Ape on the Bank, "the rival chef" is not Head Chef Balthazar. The page does not know
 * who that is, so it must not offer the person; the DM's reply says it (#2396). Without a namesake on
 * the list or the word in the message, or with the person's own name there, the matcher's answer
 * stands: "the tall professor" is the one professor there is.
 */
export function storyMeansAnother(
  playerInput: string,
  taken: string,
  narration: string,
  list: ReadonlyArray<{ name: string }>,
): boolean {
  if (saysFullName(playerInput, taken) || saysFullName(narration, taken)) return false;
  const head = PRONOUN.test(playerInput) ? undefined : saidWords(playerInput, taken).at(-1);
  return (
    head !== undefined &&
    hasNamesake(head, taken, list) &&
    isOfAnother(head, nameWords(taken), narration)
  );
}

/**
 * The same for the DM's request, which does not know the player's words here: a word of the person's
 * own name ("ape", not the "bank" on which he sits) is used for somebody else. The request must not
 * tell the DM to start a fight with the friend. The page has offered him before, if he was meant.
 */
export function storyHasNamesake(
  name: string,
  narration: string,
  list: ReadonlyArray<{ name: string }>,
): boolean {
  if (saysFullName(narration, name)) return false;
  const [core = ''] = calledName(name)
    .replace(/^the\s+/i, '')
    .split(/\s(?:of|on|in|at|from|with|who)\s/i);
  return wordsOf(core).some(
    (word) =>
      !SMALL_WORDS.has(word) &&
      hasNamesake(word, name, list) &&
      isOfAnother(word, nameWords(name), narration),
  );
}

/**
 * The declared attack of this turn, beside the creatures that the DM's reply puts into the fight. The
 * full name of one of those wins. A part of a name ("the rival chef") goes to the DM's Chef Mordant,
 * not to a Head Chef Balthazar whom the reply does not put there (#2396).
 */
export function settleDeclaredAttack(
  declaredAttack: DeclaredAttack,
  playerInput: string,
  dmCombatants: ReadonlyArray<{ name: string; monsterId?: string }>,
): DeclaredAttack | null {
  if (saysFullName(playerInput, declaredAttack.actorName)) return declaredAttack;
  const named = dmCombatants.filter((combatant) => saysFullName(playerInput, combatant.name));
  const attack = named.length > 0 ? detectDeclaredAttack(playerInput, named) : null;
  if (attack) return attack;
  if (!dmCombatants.some(({ name }) => saysFullName(name, declaredAttack.actorName))) {
    const called = fitAsWell(playerInput, declaredAttack.actorName, dmCombatants);
    const foe = called.length > 0 ? detectDeclaredAttack(playerInput, called) : null;
    if (foe) return foe;
  }
  const isNobody = sharesOnlyGenitive(playerInput, declaredAttack.actorName);
  return isNobody && !PRONOUN.test(playerInput) ? null : declaredAttack;
}
