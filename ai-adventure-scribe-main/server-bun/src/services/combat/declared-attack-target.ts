/**
 * #2383: who a typed attack means.
 *
 * `detectDeclaredAttack` reads the sentence, and takes a creature when one word of its name is in
 * the target: "the glass window" and "the Glass Prowler" both gave The Glass Prophet. This module
 * asks it, and then checks that the player's words name that creature. A creature that they do not
 * name is taken off the list, and the detector is asked again. The answer is the creature that the
 * player named, or nobody.
 */
import { detectDeclaredAttack } from './combat-intent-gate.js';
import { CREATURE_KIND_NOUNS, PERSON_TITLES } from '../../../../shared/creature-name-kind.js';
import { CREATURES, PERSON_ROLES } from '../../../../shared/journal-person-words.js';

import type { CombatIntentActor, DeclaredAttack } from './combat-intent-gate.js';

/** `kind` marks a monster of the adventure's bestiary: "the prowler", never "Prowler" alone. */
export type NamedActor = CombatIntentActor & { kind?: true };

/** No name and its adjectives is longer; the limit keeps a sentence of repeated words cheap. */
const LONGEST_PHRASE = 12;

const wordSet = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean));

const DETERMINERS = wordSet(
  'the a an this that these those my his her their its our your another other one two three four five six both all some every each',
);
const PRONOUNS = wordSet('him her them it');
/** The words that can stand after a finished name. Any other word belongs to one longer name. */
const AFTER_A_NAME = wordSet(`
  with using at on in into onto to toward towards from near by beside behind under over above below
  before after against through across along around between of off out up down inside outside upon
  without while as if when until till because since so and or but then than that which who whose
  he she it they i we you him her them his their my our a an the again now first once twice hard
  instead too also next right here there away back fast straight still yet together alone already
  anyway square head point is was has for just please s`);
/** After these words the target follows: "swing my sword at", "drive the knife into". */
const LEADS_TO_TARGET = wordSet('at on into against toward towards upon');
const TARGET_PREFIX = wordSet('at on into against toward towards upon out back for through');
const IN_ANY_NAME = wordSet('the a an of on from in at with who to and or s');
const OPENS_A_TAIL = wordSet('of on from in at with who to by under below above for and or');
const THINGS = wordSet(`
  statue corpse body remains door gate window banner cage painting portrait mask mirror tree bridge
  wall table chest box rope chain throne nest lair egg eggs house home shop cart ship boat tent bank
  boss leader alpha mother queen king chief shaman scout rider master handler`);
/** Who can belong to a person: "the captain's dog" is not the captain. */
const COMPANIONS = wordSet(`
  dog cat horse pet friend ally companion follower bodyguard son daughter wife husband men people
  crew family army`);
/** Words that describe a creature and do not make it another kind. */
const DESCRIBES = wordSet(`
  big large huge small little tiny tall short old young fat thin near far left right middle last
  first second third next other same bigger larger smaller nearer closer evil foul vile cruel poor
  mad sick weak dumb mean dead lone sole main wild fierce great damn very most strong loud quick
  slow bloody ugly angry nasty filthy scary nearby creepy hungry sleepy mighty lousy pesky`);
const DESCRIBING_ENDING = /^(?:[a-z]{3,}ing|[a-z]{2,}[^e\W]ed|[a-z]{3,}(?:est|ous|ful|less))$/;

/** "Bedřich" typed on an English keyboard is still Bedřich. */
const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '');
/** "The Pepper King (Crime Lord)" is called the Pepper King. */
const calledName = (name: string): string =>
  fold(name)
    .replace(/\([^)]*\)/g, ' ')
    .trim();

interface Token {
  word: string;
  capital: boolean;
  /** A comma, a full stop or a quote stands before this word. */
  afterPause: boolean;
}

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of fold(text).matchAll(/[a-z0-9]+/gi)) {
    const index = match.index ?? 0;
    tokens.push({
      word: match[0].toLowerCase(),
      capital: /^[A-Z]/.test(match[0]),
      afterPause: /[,.;:!?"“”()\n]/.test(fold(text).slice(end, index)),
    });
    end = index + match[0].length;
  }
  return tokens;
}

interface NameForm {
  words: string[];
  /** The noun that the name is about: "hound" in "Chrono-Hound", "captain" in "Captain of the Guard". */
  heads: string[];
}

interface ActorName {
  forms: NameForm[];
  /** Every word of the name, without the small ones. */
  words: ReadonlySet<string>;
  /** "The Glass Prophet": a title, so a part of it is not a given name. */
  isTitle: boolean;
}

/** "Goblin 2" and "Captain of the Guard" are about "goblin" and "captain". */
function headOf(words: string[]): string | undefined {
  const tail = words.findIndex((word, index) => index > 0 && OPENS_A_TAIL.has(word));
  const own = (tail > 0 ? words.slice(0, tail) : words).filter((word) => !/^\d+$/.test(word));
  return own.at(-1);
}

function readName(name: string): ActorName {
  const forms = calledName(name)
    .split('/')
    .map((form) => tokensOf(form).map((token) => token.word))
    .map((words) => (words[0] === 'the' ? words.slice(1) : words))
    .filter((words) => words.length > 0)
    .map((words): NameForm => {
      // "Snout the Tinker" is Snout, and also the Tinker.
      const the = words.indexOf('the');
      const parts =
        the > 0 && !OPENS_A_TAIL.has(words[the - 1] ?? '')
          ? [words.slice(0, the), words.slice(the + 1)]
          : [words];
      return { words, heads: parts.flatMap((part) => headOf(part) ?? []) };
    });
  return {
    forms,
    words: new Set(forms.flatMap((form) => form.words).filter((word) => !IN_ANY_NAME.has(word))),
    isTitle: /^\W*the\s/i.test(name),
  };
}

/** A noun for someone who does something: "the doorkeeper", "the storyteller". */
const DOER = /[a-z]{2,}(?:er|or|ist|ian|man)$/;
const isKindNoun = (word: string): boolean => CREATURES.has(word) || CREATURE_KIND_NOUNS.has(word);
const isRole = (word: string): boolean => PERSON_TITLES.has(word) || PERSON_ROLES.has(word);
const describes = (word: string): boolean => DESCRIBES.has(word) || DESCRIBING_ENDING.test(word);

/** `full`: the whole name. `short`: a part that stands for it. `wrong`: words of another thing. */
type Reading = 'full' | 'short' | 'wrong' | null;

/** How the words from `start` name this creature; null when no word of the name is in the phrase. */
function readPhrase(
  tokens: Token[],
  start: number,
  name: ActorName,
  actor: NamedActor,
): { reading: Reading; end: number; own: number } {
  let first = start;
  while (tokens[first] && DETERMINERS.has(tokens[first]?.word ?? '')) first += 1;
  const hasArticle = first > start;
  let end = first;
  while (end < first + LONGEST_PHRASE && tokens[end] && !(end > first && tokens[end]?.afterPause)) {
    const word = tokens[end]?.word ?? '';
    const opens = end === first && (DESCRIBES.has(word) || word === 'head');
    if (AFTER_A_NAME.has(word) && !opens && !name.forms.some((form) => starts(form, end))) break;
    end += 1;
  }
  function starts(form: NameForm, at: number): boolean {
    return form.words.every((word, index) => tokens[at + index]?.word === word);
  }
  const own = tokens.slice(first, end).filter((token) => name.words.has(token.word)).length;
  const answer = (reading: Reading): { reading: Reading; end: number; own: number } => ({
    reading,
    end,
    own,
  });

  // What stands after the name: "the goblin statue" and "the captain's dog" are not the creature.
  const endsHere = (next: number): boolean => {
    const token = tokens[next];
    if (!token || token.afterPause) return true;
    if (token.word === 's') {
      const rest: string[] = [];
      for (let at = next + 1; tokens[at] && !tokens[at]?.afterPause; at += 1) {
        const word = tokens[at]?.word ?? '';
        if (AFTER_A_NAME.has(word)) break;
        rest.push(word);
      }
      // In doubt it is an attack on the owner: "the goblin's exposed side" (#39).
      const owned = rest.at(-1) ?? '';
      return ![owned, ...singularsOf(owned)].some(
        (word) => isKindNoun(word) || isRole(word) || THINGS.has(word) || COMPANIONS.has(word),
      );
    }
    if (AFTER_A_NAME.has(token.word) || /^(?:\d+|[a-z]{3,}ing|[a-z]{3,}ly)$/.test(token.word))
      return true;
    if (hasArticle) return false;
    return !(isKindNoun(token.word) || isRole(token.word) || THINGS.has(token.word));
  };
  // "the marsh hound" is not the Chrono-Hound; "the wounded hound" can be.
  const isOtherKind = (until: number): boolean =>
    tokens
      .slice(first, until)
      .some(({ word }) => !name.words.has(word) && !describes(word) && !/^\d+$/.test(word));
  // A person has no article. "The fig" is a fruit, "the Fig" can be a hurried player.
  const isPlainWord = (at: number, head: string): boolean =>
    hasArticle &&
    actor.source === 'campaign' &&
    !actor.kind &&
    !name.isTitle &&
    !isKindNoun(head) &&
    !isRole(head) &&
    !DOER.test(head) &&
    !tokens[at]?.capital;

  for (const form of name.forms) {
    for (let at = first; at < end; at += 1) {
      if (!starts(form, at)) continue;
      const next = at + form.words.length;
      end = Math.max(end, next);
      const head = form.heads[0] ?? '';
      const wrong =
        !endsHere(next) ||
        ((actor.kind || isKindNoun(head) || (hasArticle && actor.source === 'campaign')) &&
          isOtherKind(at)) ||
        (form.words.length === 1 && isPlainWord(at, head));
      return answer(wrong ? 'wrong' : 'full');
    }
  }
  if (own === 0) return answer(null);

  const digits = tokens.slice(first, end).find((token) => /^\d+$/.test(token.word));
  if (
    digits &&
    !name.words.has(digits.word) &&
    name.forms.some((f) => /^\d+$/.test(f.words.at(-1) ?? ''))
  )
    return answer('wrong');
  for (let at = end - 1; at >= first; at -= 1) {
    const { word } = tokens[at] ?? { word: '' };
    if (!name.words.has(word)) continue;
    if (!endsHere(at + 1)) return answer('wrong');
    if (name.forms.some((form) => form.heads.includes(word))) {
      const isKind = actor.kind || isKindNoun(word) || isRole(word);
      return answer((isKind && isOtherKind(at)) || isPlainWord(at, word) ? 'wrong' : 'short');
    }
    // A part from the front: "Dutch" for Dutch Pellam, "the captain" for Captain Reeves. "The
    // glass" is not the Glass Prophet. After a front part the phrase must be over.
    const stands =
      !actor.kind && at === end - 1 && (isRole(word) || (!hasArticle && !name.isTitle));
    return answer(stands && !isOtherKind(at) ? 'short' : 'wrong');
  }
  return answer('wrong');
}

/** The first target after the verb that has a word of this name, as the detector reads it. */
function readAfterVerb(
  tokens: Token[],
  verbAt: number,
  name: ActorName,
  actor: NamedActor,
): { reading: Reading | 'pronoun'; own: number } {
  let at = verbAt + 1;
  while (at < tokens.length) {
    while (TARGET_PREFIX.has(tokens[at]?.word ?? '')) at += 1;
    const word = tokens[at]?.word ?? '';
    const next = tokens[at + 1];
    if (PRONOUNS.has(word) && (!next || next.afterPause || AFTER_A_NAME.has(next.word)))
      return { reading: 'pronoun', own: 0 };
    const phrase = readPhrase(tokens, at, name, actor);
    if (phrase.reading === 'full' || phrase.reading === 'short') return phrase;
    // "a rock at the goblin": the creature comes after "at". "The chest near the goblin" is a chest.
    let link = phrase.end;
    while (
      tokens[link] &&
      !tokens[link]?.afterPause &&
      !LEADS_TO_TARGET.has(tokens[link]?.word ?? '')
    )
      link += 1;
    if (!tokens[link] || tokens[link]?.afterPause) return phrase;
    if (phrase.reading === 'wrong' && link > phrase.end) return phrase;
    at = link + 1;
  }
  return { reading: null, own: 0 };
}

const MOVES = wordSet('move walk run advance approach close');

/** How the player's words name the creature that the detector took for `verb`. */
function readingOf(
  tokens: Token[],
  verb: string,
  actor: NamedActor,
): { reading: Reading | 'pronoun'; own: number } {
  const name = readName(actor.name);
  const verbWord = tokensOf(verb)[0]?.word ?? '';
  const isVerb = (word: string): boolean =>
    word === verbWord || word === `${verbWord}s` || word === `${verbWord}es`;
  let last: { reading: Reading | 'pronoun'; own: number } = { reading: null, own: 0 };
  for (let at = tokens.length - 1; at >= 0; at -= 1) {
    if (!isVerb(tokens[at]?.word ?? '')) continue;
    const found = readAfterVerb(tokens, at, name, actor);
    if (found.reading === 'pronoun') {
      // "I move toward the glass window and attack it"
      const move = tokens.findIndex((token) => MOVES.has(token.word));
      const to = tokens.findIndex(
        (token, index) => index > move && /^to(?:wards?)?$/.test(token.word),
      );
      if (move >= 0 && move < at && to > move) {
        const goal = readPhrase(tokens, to + 1, name, actor);
        if (goal.reading === 'wrong') return goal;
      }
      return found;
    }
    if (found.reading) return found;
    last = found;
  }
  // "I throw a punch at Jory" is a `strike`: there is no such word in the sentence.
  if (last.reading === null && !tokens.some((token) => isVerb(token.word))) {
    for (let at = 0; at < tokens.length; at += 1) {
      const found = readPhrase(tokens, at, name, actor);
      if (found.reading === 'full' || found.reading === 'short') return found;
    }
  }
  return last;
}

/** Whether the words name this creature anywhere, as the target or as the one who acts. */
const isNamedIn = (tokens: Token[], actor: NamedActor): boolean => {
  const name = readName(actor.name);
  return tokens.some((_, at) => {
    const { reading } = readPhrase(tokens, at, name, actor);
    return reading === 'full' || reading === 'short';
  });
};

const singularsOf = (word: string): string[] =>
  /[^s]s$/.test(word)
    ? [
        word.slice(0, -1),
        word.replace(/es$/, ''),
        word.replace(/ies$/, 'y'),
        word.replace(/ves$/, 'f'),
        word.replace(/ves$/, 'fe'),
      ].filter((base) => base !== word)
    : word.endsWith('men')
      ? [word.replace(/men$/, 'man')]
      : [];

/**
 * The detector knows a name only word for word. "The goblins" is written as "the goblin" when that
 * is the name on the list, and "the clerk" as "the clerks" for the Registry Clerks.
 */
function withListedNouns(input: string, actors: readonly NamedActor[]): string {
  const names = actors.map((actor) => readName(actor.name));
  const heads = new Set(names.flatMap((name) => name.forms.flatMap((form) => form.heads)));
  const known = new Set(names.flatMap((name) => [...name.words]));
  return input
    .replace(
      /\b(?:one|two|three|four|some|both|all|each|any|either) of (the|these|those)\b/gi,
      '$1',
    )
    .replace(/[a-z]+/gi, (written) => {
      const word = written.toLowerCase();
      if (known.has(word) || AFTER_A_NAME.has(word)) return written;
      const listed =
        singularsOf(word).find((base) => heads.has(base)) ??
        [...heads].find((head) => singularsOf(head).includes(word));
      if (!listed) return written;
      return written === word ? listed : `${listed.charAt(0).toUpperCase()}${listed.slice(1)}`;
    });
}

/** The story says "a Marsh Hound" and never the Chrono-Hound: "the hound" is not on the list. */
function isAnotherInTheStory(narration: Token[], name: ActorName): boolean {
  const heads = new Set(name.forms.flatMap((form) => form.heads));
  let another = false;
  for (let at = 1; at < narration.length; at += 1) {
    const [before, token] = [narration[at - 1], narration[at]];
    if (!before || !token || !heads.has(token.word)) continue;
    if (name.words.has(before.word)) return false;
    const opensSentence = at === 1 || before.afterPause;
    another ||=
      token.capital &&
      before.capital &&
      !token.afterPause &&
      !opensSentence &&
      !DETERMINERS.has(before.word) &&
      !describes(before.word);
  }
  return another;
}

const withoutNumber = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/\s+\d+$/, '');

/** One of the creatures that a short name can mean, or null when the words do not say which. */
function pickShort(
  found: Array<{ actor: NamedActor; own: number }>,
  narration: Token[],
): NamedActor | null {
  const most = Math.max(...found.map(({ own }) => own));
  let actors = found
    .filter(({ own }) => own === most)
    .map(({ actor }) => actor)
    .filter((actor) => {
      const met = actor.source !== 'campaign';
      return met || !isAnotherInTheStory(narration, readName(actor.name));
    });
  const isOne = (): boolean => new Set(actors.map((actor) => withoutNumber(actor.name))).size === 1;
  const inStory = (actor: NamedActor): boolean => {
    const { forms } = readName(actor.name);
    return forms.some((form) =>
      narration.some((_, at) =>
        form.words.every((word, index) => narration[at + index]?.word === word),
      ),
    );
  };
  for (const test of [
    (actor: NamedActor) => actor.source === 'map',
    inStory,
    (actor: NamedActor) => actor.source === 'ledger',
  ]) {
    if (isOne()) break;
    const some = actors.filter(test);
    if (some.length > 0) actors = some;
  }
  return isOne() ? (actors[0] ?? null) : null;
}

export interface NamedAttackOptions {
  /** Who "him" means; see `detectDeclaredAttack`. */
  antecedent?: CombatIntentActor | null;
  /** The last DM message. It tells one hound from another. */
  narration?: string;
}

/** The attack that the player declared, on the creature that the player named, or null. */
export function detectNamedAttack(
  playerInput: string,
  actors: readonly NamedActor[],
  options: NamedAttackOptions = {},
): DeclaredAttack | null {
  if (typeof playerInput !== 'string' || !playerInput.trim()) return null;
  const input = withListedNouns(fold(playerInput), actors);
  const tokens = tokensOf(input);
  // One creature alone is who "him" means, as in the detector, also when others leave the list.
  const antecedent = Object.hasOwn(options, 'antecedent')
    ? (options.antecedent ?? null)
    : actors.length === 1
      ? (actors[0] ?? null)
      : null;

  const said = new Set(tokens.map((token) => token.word));
  let left = actors.filter((actor) => {
    if (typeof actor.name !== 'string' || !actor.name.trim()) return false;
    const { words } = readName(actor.name);
    return ![...words].some((word) => said.has(word)) || isNamedIn(tokens, actor);
  });
  const ask = (
    list: readonly NamedActor[],
  ): { attack: DeclaredAttack; actor: NamedActor } | null => {
    const called = list.map((actor) => ({ ...actor, name: calledName(actor.name) }));
    const attack = detectDeclaredAttack(input, called, {
      antecedent: antecedent && { ...antecedent, name: calledName(antecedent.name) },
    });
    if (!attack) return null;
    const actor = [...list, ...(antecedent ? [antecedent] : [])].find(
      (candidate) => calledName(candidate.name) === attack.actorName,
    );
    return actor ? { attack: { ...attack, actorName: actor.name.trim() }, actor } : null;
  };

  for (;;) {
    const answer = ask(left);
    if (!answer) return null;
    const { reading } = readingOf(tokens, answer.attack.verb, answer.actor);
    if (reading === 'full' || reading === 'pronoun') return answer.attack;
    // "I grab the Professor": the detector gives the one creature there is, whatever its name.
    if (reading === null && tokens.some(({ word }) => PERSON_TITLES.has(word)))
      return answer.attack;
    if (reading === 'short') {
      const found = left
        .map((actor) => ({ actor, ...readingOf(tokens, answer.attack.verb, actor) }))
        .filter((candidate) => candidate.reading === 'short');
      const picked = pickShort(found, tokensOf(options.narration ?? ''));
      return picked ? (ask([picked])?.attack ?? null) : null;
    }
    const before = left.length;
    left = left.filter(
      (actor) =>
        actor !== answer.actor && readingOf(tokens, answer.attack.verb, actor).reading !== 'wrong',
    );
    if (left.length === before) return null;
  }
}

/**
 * The declared attack of this turn, checked against the player's words and the creatures that the
 * DM's reply names. When the player named one of those, that one is the target.
 */
export function settleDeclaredAttack(
  declaredAttack: DeclaredAttack,
  playerInput: string,
  dmCombatants: ReadonlyArray<{ name: string; monsterId?: string }>,
): DeclaredAttack | null {
  const declared: NamedActor = {
    name: declaredAttack.actorName,
    ...(declaredAttack.actorSlug ? { actorSlug: declaredAttack.actorSlug } : {}),
    ...(declaredAttack.monsterId ? { monsterId: declaredAttack.monsterId } : {}),
  };
  const named = detectNamedAttack(
    playerInput,
    [...dmCombatants.map((combatant) => ({ ...combatant, source: 'map' as const })), declared],
    { antecedent: declared },
  );
  return named?.actorName === declaredAttack.actorName ? declaredAttack : named;
}
