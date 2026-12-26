/**
 * #2383: who a typed attack means. `detectDeclaredAttack` reads the sentence and decides. This
 * module adds two things around it, from outside, because an open PR holds its file:
 *
 * 1. The adventure's monsters and the creatures of declined fights are on the list. A full name
 *    among them wins; a part of a name is theirs only when nobody else on the list has it.
 * 2. One refusal: "the glass window" shares a word with The Glass Prophet and means nobody.
 */
import { detectDeclaredAttack } from './combat-intent-gate.js';

import type { CombatIntentActor, DeclaredAttack } from './combat-intent-gate.js';

export type NamedActor = CombatIntentActor & {
  /** A monster of the adventure's bestiary that is nobody of its cast. */
  kind?: true;
  /** Only the DM named this creature, in a fight that the player declined. */
  declined?: true;
};

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

/** "The Pepper King (Crime Lord)" is called the Pepper King. */
const calledName = (name: string): string => name.replace(/\([^)]*\)/g, ' ').trim();
const nameWords = (name: string): string[] => wordsOf(calledName(name).replace(/^the\s+/i, ''));

const saysFullName = (playerInput: string, name: string): boolean => {
  const full = nameWords(name).join(' ');
  return full !== '' && ` ${wordsOf(playerInput).join(' ')} `.includes(` ${full} `);
};

/** The name ends before these: "Captain of the Guard", "The Young Ape on the Bank". */
const TAIL = new Set(['of', 'on', 'with', 'from', 'in', 'the']);
/** What can follow a creature without being a noun of its own: "the captain near me". */
const NO_NOUN = new Set(
  `s a an the this that these those my his her their its our your i you he she it we they him them me
   us and or but then than so because since if when while as until till before after again now once
   twice first next last one more hard instead too also still yet together alone with using at on in
   into onto to toward towards from near nearest closest by beside behind under over above below
   against through across along around between of off out up down inside outside upon without who
   which whose whom is was has here there away back right left fast straight dead`.split(/\s+/),
);
const isNoun = (word: string | undefined): boolean =>
  word !== undefined && !NO_NOUN.has(word) && !/^\d+$|(?:ing|ly)$/.test(word);

/**
 * The only words of this name that the player wrote are the front of another thing's name: "glass"
 * in "the glass window", "bank" in "the bank guard".
 */
export function namesAnotherThing(playerInput: string, name: string): boolean {
  if (saysFullName(playerInput, name)) return false;
  const own = nameWords(name);
  const tail = own.findIndex((word, index) => index > 0 && TAIL.has(word));
  const last = own[(tail > 0 ? tail : own.length) - 1] ?? '';
  const shared = new Set(own.filter((word) => !TAIL.has(word)));
  // The player's nouns: a comma or a full stop ends one.
  const followers = playerInput
    .split(/[,.;:!?]/)
    .map(wordsOf)
    .flatMap((words) =>
      words.flatMap((word, index) => (shared.has(word) ? [[word, words[index + 1]]] : [])),
    )
    .filter(([, next]) => !shared.has(next ?? ''));
  return (
    followers.length > 0 &&
    followers.every(
      ([word, next]) =>
        word !== last && isNoun(next) && next !== `${last}s` && next !== `${last}es`,
    )
  );
}

const PRONOUN = /\b(?:him|her|them|it)\b/i;

export interface NamedAttackOptions {
  /** Who "him" means among these creatures; see `detectDeclaredAttack`. */
  antecedentOf?: (actors: readonly NamedActor[]) => CombatIntentActor | null;
}

/** The attack that the player declared, on the creature that the player named, or null. */
export function detectNamedAttack(
  playerInput: string,
  actors: readonly NamedActor[],
  { antecedentOf }: NamedAttackOptions = {},
): DeclaredAttack | null {
  const ask = (list: readonly NamedActor[]): DeclaredAttack | null => {
    const antecedent = antecedentOf?.(list);
    const attack = detectDeclaredAttack(
      playerInput,
      list,
      antecedentOf ? { antecedent: antecedent ?? null } : undefined,
    );
    // "I hit him with the glass shard": "him" is the Prophet, whatever the shard is made of.
    const isHim = PRONOUN.test(playerInput) && attack?.actorName === antecedent?.name.trim();
    return attack && (isHim || !namesAnotherThing(playerInput, attack.actorName)) ? attack : null;
  };
  const known = actors.filter((actor) => !actor.kind && !actor.declined);
  const usual = ask(known);
  if (known.length === actors.length) return usual;

  const called = actors.map((actor) => ({ ...actor, name: calledName(actor.name) }));
  const found = ask(called);
  const target = actors[called.findIndex((actor) => actor.name === found?.actorName)];
  if (!found || !target) return usual;
  const attack = { ...found, actorName: target.name.trim() };
  // A title that fits nobody ("the captain") goes to the one creature there is. That is a person.
  const isNamed = nameWords(target.name).some((word) => wordsOf(playerInput).includes(word));
  if (!isNamed && target.kind && !PRONOUN.test(playerInput)) return usual;
  return !usual || saysFullName(playerInput, target.name) ? attack : usual;
}

/**
 * The declared attack of this turn, beside the creatures that the DM's reply names. When the player
 * wrote the full name of one of those, that one is the target.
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
  const isOther = namesAnotherThing(playerInput, declaredAttack.actorName);
  return isOther && !PRONOUN.test(playerInput) ? null : declaredAttack;
}
