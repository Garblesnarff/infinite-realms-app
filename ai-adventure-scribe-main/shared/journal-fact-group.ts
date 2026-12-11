/**
 * Which journal group a memory belongs in, and how a long bullet is cut (#1974).
 *
 * The Journal labels server memory type `npc` as "People". The extractor used to
 * be shown a type menu that starts with `npc`, and the first segment of that
 * menu was stored, so an action such as "Fire at the gaunt figure…" was filed
 * as a person. Grouping looks at the words as well as the stored type, so a
 * row already saved that way leaves People without a rewrite of the memories
 * table.
 */

const NAME_WORD = /^[\p{Lu}][\p{Ll}]+(?:-[\p{Lu}][\p{Ll}]+)*$/u;

/** First words that start an action or an event, not a person's name. */
const LEADING_NOT_A_NAME = new Set([
  'a',
  'an',
  'the',
  'he',
  'she',
  'they',
  'we',
  'i',
  'it',
  'you',
  'his',
  'her',
  'their',
  'its',
  'our',
  'fire',
  'attack',
  'loose',
  'cast',
  'strike',
  'shoot',
  'charge',
  'dodge',
  'hide',
  'sneak',
  'open',
  'search',
  'look',
  'take',
  'give',
  'ask',
  'tell',
  'run',
  'go',
  'walk',
  'move',
  'talk',
  'speak',
  'use',
  'drink',
  'draw',
  'aim',
  'throw',
  'push',
  'pull',
  'climb',
  'jump',
  'wait',
  'flee',
  'help',
  'check',
  'grab',
  'read',
  'light',
  'drop',
  'rest',
  'knock',
  'pick',
  'unlock',
  'call',
  'shout',
  'ready',
  'equip',
  'try',
  'swing',
  'stab',
  'slash',
  'hit',
  'kill',
  'roll',
  'turn',
  'enter',
  'leave',
  'follow',
  'chase',
  'escape',
  'break',
  'kick',
  'barge',
  'force',
]);

function wordsOf(content: string): string[] {
  return content
    .trim()
    .replace(/^[\u201C"']+/, '')
    .split(/[^\p{L}\p{M}'’\u2019-]+/u)
    .filter((word) => word.length > 0);
}

/** A memory names a person when it names someone, not when it starts with a command. */
export function readsAsPerson(content: string): boolean {
  const words = wordsOf(content);
  if (words.length === 0) return false;
  if (words.slice(1).some((word) => NAME_WORD.test(word))) return true;
  const first = words[0] ?? '';
  if (!NAME_WORD.test(first)) return false;
  return !LEADING_NOT_A_NAME.has(first.toLowerCase());
}

/**
 * People holds named people. An `npc` row that is an action or an event is Plot,
 * the journal group those bullets already use, so the line stays on the list.
 */
export function journalFactGroup(type: string, content: string): string {
  if (type === 'npc' && !readsAsPerson(content)) return 'plot_point';
  return type;
}

/**
 * About two lines of the journal column (280px, text-sm). Longer bullets are
 * cut on a word and end with "…", the same rule as an explore-card premise.
 */
export const JOURNAL_FACT_LINE_LIMIT = 80;

export function journalFactLine(content: string): string {
  const text = content.trim();
  if (text.length <= JOURNAL_FACT_LINE_LIMIT) return text;

  const preview = text.slice(0, JOURNAL_FACT_LINE_LIMIT);
  const next = text[JOURNAL_FACT_LINE_LIMIT] ?? '';
  const boundary = /\s/.test(next) ? preview : preview.replace(/\S+$/, '');
  const excerpt = (boundary.trimEnd() || text.split(/\s/, 1)[0] || text).trimEnd();
  if (excerpt.length === 0 || excerpt === text) return text;
  return `${excerpt}…`;
}

/** The extractor's example used to be the whole type menu joined with "|". */
export function isMemoryTypeMenu(value: unknown): boolean {
  if (typeof value !== 'string' || !value.includes('|')) return false;
  const allowed = new Set([
    'general',
    'npc',
    'location',
    'quest',
    'item',
    'event',
    'story_beat',
    'character_moment',
    'world_detail',
    'dialogue_gem',
    'atmosphere',
    'plot_point',
    'foreshadowing',
  ]);
  const matched = value.split('|').filter((part) => allowed.has(part.trim()));
  return matched.length >= 4;
}
