import { ENGINE_METAMAGIC_IDS, type EngineMetamagicId } from '../../../shared/metamagic-options';

/**
 * The Metamagic option that a player typed for a spell (#2261): "I quicken my fire bolt", "I cast an
 * empowered burning hands", "I cast fire bolt with Quickened Spell". Point costs are real, so only
 * the hero's own cast counts: no question, no "not", no quoted speech, no other creature's spell.
 * The words are read one by one. No regular expression looks for a sentence here.
 */
const VERBS = new Map<string, EngineMetamagicId>([
  ['quicken', 'quickened'],
  ['empower', 'empowered'],
  ['heighten', 'heightened'],
]);
const NAMES = new Map<string, EngineMetamagicId>(ENGINE_METAMAGIC_IDS.map((id) => [id, id]));
/** Words that may stand between the option and the spell, or between the verb and the option. */
const FILLER = new Set([
  'my',
  'the',
  'a',
  'an',
  'another',
  'metamagic',
  'spell',
  'cantrip',
  'version',
  'of',
]);
const CAST = new Set('cast use throw hurl launch shoot fire unleash'.split(' '));
/** Words that may stand between "I" and the verb, or before a command. */
const LEAD = new Set(
  ', and then now will want like to quickly try going gonna so ok okay yes'.split(' '),
);
const JOINS = new Set([',', 'and', 'then']);
const SELF = new Set(['i', "i'll", "i'm", "i'd", 'im']);
/** Before the option, these say that it does not happen, or only perhaps. */
const DOUBT = new Set(
  (
    "not no never don't dont won't wont can't cant cannot without instead didn't " +
    'if unless when can could would should may might maybe'
  ).split(' '),
);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z']+|,/g) ?? [];

/** Steps back over filler words, from the word before `index`. */
const beforeFiller = (words: readonly string[], index: number): number => {
  let at = index - 1;
  while (at >= 0 && FILLER.has(words[at])) at -= 1;
  return at;
};

/** Whether the verb at `index` is the hero's: "I <verb>", "I ..., and <verb>", or a command. */
const isOwnVerb = (words: readonly string[], index: number): boolean => {
  let at = index - 1;
  let joined = false;
  while (at >= 0 && LEAD.has(words[at])) {
    joined ||= JOINS.has(words[at]);
    at -= 1;
  }
  if (at < 0 || SELF.has(words[at])) return true;
  const self = joined ? words.findIndex((word) => SELF.has(word)) : -1;
  return self >= 0 && self < at;
};

/** The options that one sentence puts on the spell. */
function optionsIn(words: readonly string[], spell: readonly string[]): EngineMetamagicId[] {
  const found: Array<{ option: EngineMetamagicId; at: number }> = [];
  const namesSpellAt = (index: number): boolean =>
    words[index] === spell.join('') ||
    spell.every((word, offset) => words[index + offset] === word);
  words.forEach((_, start) => {
    if (!namesSpellAt(start)) return;
    const at = beforeFiller(words, start);
    const word = words[at];
    // "I quicken my fire bolt"
    const verbOption = VERBS.get(word);
    if (verbOption && isOwnVerb(words, at)) found.push({ option: verbOption, at });
    // "I cast an empowered burning hands"
    const nameOption = NAMES.get(word);
    if (nameOption) {
      const verb = beforeFiller(words, at);
      if (CAST.has(words[verb]) && isOwnVerb(words, verb)) found.push({ option: nameOption, at });
    }
  });
  // "I cast fire bolt with Quickened Spell"
  if (
    words.some((_, index) => namesSpellAt(index)) &&
    words.some((word, index) => CAST.has(word) && isOwnVerb(words, index))
  ) {
    words.forEach((word, at) => {
      const option = NAMES.get(word);
      if (!option || words[at + 1] !== 'spell') return;
      if (['with', 'using', 'use', 'as'].includes(words[beforeFiller(words, at)])) {
        found.push({ option, at });
      }
    });
  }
  const doubt = words.findIndex((word) => DOUBT.has(word));
  return found.filter(({ at }) => doubt < 0 || at < doubt).map(({ option }) => option);
}

export function typedMetamagic(
  message: string | null | undefined,
  spellName: string,
): EngineMetamagicId | null {
  const spell = wordsOf(spellName);
  if (!message || spell.length === 0) return null;
  // Every second piece is quoted speech.
  const pieces = message.replace(/[‘’]/g, "'").split(/["“”]/);
  const own = pieces.filter((_, index) => index % 2 === 0).join(' . ');
  const found = new Set<EngineMetamagicId>();
  for (const [sentence] of own.matchAll(/[^.!?;\n]+[.!?;\n]?/g)) {
    if (sentence.endsWith('?')) continue;
    for (const option of optionsIn(wordsOf(sentence), spell)) found.add(option);
  }
  // One cast takes one option here, so two named options carry none.
  return found.size === 1 ? [...found][0] : null;
}
