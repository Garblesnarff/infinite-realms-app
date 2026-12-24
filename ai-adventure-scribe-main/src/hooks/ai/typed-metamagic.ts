import { ENGINE_METAMAGIC_IDS, type EngineMetamagicId } from '../../../shared/metamagic-options';

const VERBS = new Map<string, EngineMetamagicId>([
  ['quicken', 'quickened'],
  ['empower', 'empowered'],
  ['heighten', 'heightened'],
]);
const VERB = `(?<option>${[...VERBS.keys()].join('|')})`;
const NAME = `(?<option>${ENGINE_METAMAGIC_IDS.join('|')})`;
const ARTICLE = '(?:my |the |an? )?';
const TARGET = '(?: (?:at|on|against|towards?) (.+?))?';
/** No declaration of one cast is longer. */
const MAX_LENGTH = 160;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** "the goblin", "Goblin Archer", "it": words that name a creature of the fight and say nothing else. */
const isTarget = (phrase: string, creatures: readonly string[]): boolean => {
  const words = wordsOf(phrase.replace(/^(?:the|that|this|an?) /, ''));
  if (/^(?:him|her|it|them)$/.test(words.join(' '))) return true;
  return creatures.some((creature) => {
    const name = wordsOf(creature);
    return words.every((word) => name.includes(word) || name.includes(word.replace(/s$/, '')));
  });
};

/**
 * The Metamagic option that a player typed for a spell (#2261). It spends sorcery points, so the
 * whole message has to be one of three forms, with this spell in it and, if there is a target, a
 * creature of the fight. Any other word means no option: the chip under More is the sure way.
 */
export function typedMetamagic(
  message: string | undefined,
  spellName: string,
  creatures: readonly string[],
): EngineMetamagicId | null {
  const spell = wordsOf(spellName).join('[ -]?');
  if (!message || !spell || message.length > MAX_LENGTH) return null;
  const text = message.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim();
  const forms = [
    // "I quicken my fire bolt"
    `${VERB} ${ARTICLE}${spell}${TARGET}`,
    // "I cast a quickened fire bolt"
    `cast ${ARTICLE}${NAME} ${spell}${TARGET}`,
    // "I cast fire bolt with Quickened Spell"
    `cast ${ARTICLE}${spell}${TARGET} (?:with|using) (?:my )?${NAME} spell${TARGET}`,
  ];
  for (const form of forms) {
    const match = new RegExp(`^i(?:'ll| will)? ${form}[.!]{0,3}$`).exec(text);
    const option = match?.groups?.option;
    if (!match || !option) continue;
    const targets = match.slice(1).filter((group) => group && group !== option);
    if (targets.some((target) => /[^\p{L}\p{N} '-]/u.test(target))) return null;
    if (!targets.every((target) => isTarget(target, creatures))) return null;
    return VERBS.get(option) ?? (option as EngineMetamagicId);
  }
  return null;
}
