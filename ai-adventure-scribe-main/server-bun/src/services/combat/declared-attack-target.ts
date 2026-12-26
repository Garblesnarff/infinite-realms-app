/**
 * #2383: who a typed attack means. `detectDeclaredAttack` reads the sentence and decides. This
 * module adds two things around it, from outside, because an open PR holds its file:
 *
 * 1. The adventure's monsters and the creatures of declined fights are on the list. A full name
 *    among them wins; a part of a name is theirs only when nobody else on the list has it, and a
 *    monster that the player has not met needs its full name.
 * 2. One refusal: "the glass window" shares a word with The Glass Prophet and means nobody.
 */
import { detectDeclaredAttack } from './combat-intent-gate.js';
import { PERSON_TITLES } from '../../../../shared/creature-name-kind.js';
import { PERSON_ROLES } from '../../../../shared/journal-person-words.js';

import type { CombatIntentActor, DeclaredAttack } from './combat-intent-gate.js';

export type NamedActor = CombatIntentActor & {
  /** A monster of the adventure's bestiary that is nobody of its cast. */
  kind?: true;
  /** The player said "no" to a fight with this creature that only the DM or the bestiary knows. */
  declined?: true;
};

/** Lower case, no accents, and no plural: "acolyte" is one of the Naga Acolytes. */
const wordsOf = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word));

/** "The Pepper King (Crime Lord)" is called the Pepper King. */
const calledName = (name: string): string => name.replace(/\([^)]*\)/g, ' ').trim();
const nameWords = (name: string): string[] => wordsOf(calledName(name).replace(/^the\s+/i, ''));

export const saysFullName = (text: string, name: string): boolean => {
  const full = nameWords(name).join(' ');
  return full !== '' && ` ${wordsOf(text).join(' ')} `.includes(` ${full} `);
};

const ARTICLES = new Set(['the', 'a', 'an', 'this', 'that']);
/** The name ends before these: "Captain of the Guard", "The Young Ape on the Bank". */
const TAIL = new Set(['of', 'on', 'with', 'from', 'in', 'the']);
/** What can follow a creature without being a noun of its own: "the captain near me". */
const NO_NOUN = new Set(
  wordsOf(
    `s a an the this that these those my his her their its our your i you he she it we they him them
     me us and or but then than so because since if when while as until till before after again now
     once twice first next last one more hard instead too also still yet together alone with using
     at on in into onto to toward from near nearest closest by beside behind under over above below
     against through across along around between of off out up down inside outside upon without who
     which whose whom is was has here there away back right left fast straight dead aside like
     despite during even though deep full square tonight today downstairs upstairs himself herself
     itself themselves myself just please head knee throat arm leg face`,
  ),
);
/** "The captain", "the factor", "the abbess": the front of a name that stands for the person. */
const isRole = (word: string): boolean =>
  PERSON_TITLES.has(word) || PERSON_ROLES.has(word) || /(?:er|or|es|ist|ian)$/.test(word);

/** "The prophet's throat" has only the "s" of Mother Hen's Boy: no word of that name is there. */
const sharesOnlyGenitive = (playerInput: string, name: string): boolean => {
  const input = wordsOf(playerInput);
  const shared = nameWords(name).filter((word) => input.includes(word));
  return shared.length > 0 && shared.every((word) => word === 's');
};

/**
 * "the glass window" is not The Glass Prophet, and "the bank guard" is not The Young Ape on the
 * Bank: after an article stands a front word of the name, and then another noun of the player's
 * own. In every other case the detector's answer stands.
 */
export function namesAnotherThing(playerInput: string, name: string): boolean {
  if (saysFullName(playerInput, name)) return false;
  if (sharesOnlyGenitive(playerInput, name)) return true;
  const own = nameWords(name);
  const tail = own.findIndex((word, index) => index > 0 && TAIL.has(word));
  const last = own[(tail > 0 ? tail : own.length) - 1] ?? '';
  const front = new Set(own.filter((word) => word !== last && word !== 's' && !TAIL.has(word)));
  const input = wordsOf(playerInput);
  if (input.includes(last) || !input.some((word) => front.has(word))) return false;
  // A comma or a full stop ends a noun: "the glass, then".
  const phrases = playerInput.split(/[,.;:!?]/).map(wordsOf);
  return phrases.every((words) =>
    words.every((word, index) => {
      if (!front.has(word)) return true;
      const next = words[index + 1];
      return (
        ARTICLES.has(words[index - 1] ?? '') &&
        !isRole(word) &&
        next !== undefined &&
        !NO_NOUN.has(next) &&
        !front.has(next) &&
        !/^\d+$|(?:ing|ly)$/.test(next)
      );
    }),
  );
}

/**
 * A monster of the adventure that the player has not met: only its full name calls it, or its name
 * in the DM's last message. "I grab the blade" is no attack on the Bloomhouse Blade.
 */
export const isUnmetMonster = (actor: NamedActor): boolean =>
  Boolean(actor.kind && actor.source === 'campaign' && !actor.declined);

const PRONOUN = /\b(?:him|her|them|it)\b/i;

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
  const ask = (list: readonly NamedActor[]): DeclaredAttack | null => {
    const antecedent = antecedentOf?.(list);
    const attack = detectDeclaredAttack(
      playerInput,
      list.filter((actor) => !sharesOnlyGenitive(playerInput, actor.name)),
      antecedentOf ? { antecedent: antecedent ?? null } : undefined,
    );
    // "I hit him with the glass shard": "him" is the Prophet, whatever the shard is made of.
    const isHim = PRONOUN.test(playerInput) && attack?.actorName === antecedent?.name.trim();
    return attack && (isHim || !namesAnotherThing(playerInput, attack.actorName)) ? attack : null;
  };
  const known = actors.filter((actor) => !actor.kind && !actor.declined);
  const usual = ask(known);
  const present = actors.filter(
    (actor) =>
      !isUnmetMonster(actor) ||
      saysFullName(playerInput, actor.name) ||
      saysFullName(narration, actor.name),
  );
  if (known.length === present.length) return usual;

  const called = present.map((actor) => ({ ...actor, name: calledName(actor.name) }));
  const found = ask(called);
  const target = present[called.findIndex((actor) => actor.name === found?.actorName)];
  if (!found || !target) return usual;
  const attack = { ...found, actorName: target.name.trim() };
  // A title that fits nobody ("the captain") goes to the one creature there is. That is a person.
  const input = wordsOf(playerInput);
  const isNamed = nameWords(target.name).some((word) => input.includes(word));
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
