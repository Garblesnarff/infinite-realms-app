/**
 * What a voice may say (#63): the story, without dice results, HP and AC numbers, option lists,
 * roll requests, rule text and internal blocks. Only the voice uses this. The words on the screen
 * do not change.
 *
 * A number in the story stays: "three goblins", "ten feet down", "7 leagues". When a sentence
 * mixes story and rules, the story half is kept if it can stand alone.
 */
import type { AISegment } from '../voice-routing';

import { cleanBrainstorming } from '@/features/game-session/components/chat/message-list/narrative-cleaning';
import { stripAssetTags } from '@/lib/utils';
import { stripEngineGeneratedLines } from '@/utils/engine-lines';

const CHECK_NAME =
  'Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma|Acrobatics|Animal Handling|Arcana|Athletics|Deception|History|Insight|Intimidation|Investigation|Medicine|Nature|Perception|Performance|Persuasion|Religion|Sleight of Hand|Stealth|Survival';
const DICE = String.raw`(?:\d{1,3}[dD]|\bd)(?:4|6|8|10|12|20|100)\b(?:\s*[+−-]\s*\d+)?`;
const TARGET = String.raw`\b(?:AC|DC|(?:armou?r|difficulty)\s+class)\s*(?:of|is|[:=])?\s*\d`;
const HIT_POINTS = String.raw`\bHP\s*:?\s*\d|\d\s*HP\b|\b(?:at|to|has|have|with)\s+\d+(?:\s*(?:\/|of)\s*\d+)?\s+hit\s+points?\b`;
const RULE_TERM = String.raw`\bsaving\s+throws?\b|\bbonus\s+action\b|\bspell\s+slots?\b|\bhit\s+points?\s+equal\s+to\b|\b(?:${CHECK_NAME})(?:\s+\(\w+\))?\s+(?:check|save)\b`;
/** Words that are rules and never story. */
const RULES = new RegExp(
  `${DICE}|${TARGET}|${HIT_POINTS}|${RULE_TERM}|\\bnat(?:ural)?\\s+(?:1|20)\\b|\\d\\s*XP\\b|\\binitiative\\s*(?:of|is|:)?\\s*\\d`,
);

/** "Roll for initiative", "Roll Strength to hold on". The name has a capital: "roll history back" stays. */
const ROLL_REQUEST = new RegExp(
  String.raw`^(?:(?:Please|Now|Then)\s+)?[Rr]oll\s+(?:for\s+|to\s+)?(?:an?\s+|your\s+)?(?:(?:${CHECK_NAME})\b|initiative\b|damage\b|attack\b|hit\b)`,
);
/** What the server writes in place of a claim that the dice contradict (narration-outcome.ts). */
const ROLL_VERDICT =
  /\b(?:succeeded|failed)\s+\(-?\d+(?:\s+vs\s+[AD]C\s+\d+)?\)|\bthe roll still has to be made\b/;

const ROLL_BLOCK = /```ROLL_REQUESTS_V1[\s\S]*?```/g;
const VISUAL_PROMPT = /^[ \t]*(?:\*\*)?VISUAL[ \t]+PROMPT:.*$/gim;
const RULE_LINE = /^[ \t]*-{3,}[ \t]*$/gm;
/** "[HP 18/20] [Clock 0/6] [Scene: The Garden]" */
const BRACKETS = /\[[^[\]\n]{1,96}\](?:\s*\[[^[\]\n]{1,96}\])*/g;
const TRACKER = /\[(?:HP|AC|Clock|Scene)\b/;
const PARENTHESES = /\s*\([^()\n]{1,160}\)/g;

const DAMAGE_FOR = /\s+for\s+\d+\s+(?:points?\s+of\s+)?(?:[a-z]+\s+)?(?:damage|hit\s+points?)\b/g;
const AMOUNT = /\b\d+\s+(?=(?:points?\s+of\s+)?(?:[a-z]+\s+)?damage\b)/g;
const HEALED =
  /\b((?:regain|recover|restore|heal|gain|lose)(?:s|e?d)?)\s+\d+\s+(?=hit\s+points?\b)/gi;

/** Drop the amount and keep the words: "the wolf takes 3 damage" is "the wolf takes damage". */
const withoutAmounts = (text: string): string =>
  text
    .replace(DAMAGE_FOR, '')
    .replace(AMOUNT, '')
    .replace(/\bpoints?\s+of\s+(?=(?:[a-z]+\s+)?damage\b)/g, '')
    .replace(HEALED, '$1 ');

const QUOTED = /["“][^"”]*["”]?/g;
const CLAUSE_BREAK = /\s*[;—–]\s*(?:and\s+|but\s+)?|,\s+(?:and\s+|but\s+|so\s+)?|\s+and\s+/g;
const HAS_SUBJECT =
  /^(?!(?:After|As|At|Before|By|For|From|In|On|Once|Per|While|With)\b)(?:you|your|he|his|she|her|it|its|they|their|the|an?|one|[A-Z][\w'’-]*)\s+\S+\s+\S/;
/** "If you fail the DC 15 save, you fall": without its first half this would be false. */
const CONDITION = /^(?:if|when|whenever|unless|on\s+an?|should|once|each|until)\b/i;
const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The half of a sentence that is story, when the rules stand only in the other half. */
function storyHalf(sentence: string): string {
  if (CONDITION.test(sentence)) return '';
  const breaks = [...sentence.matchAll(CLAUSE_BREAK)];
  for (const match of breaks) {
    const rest = sentence.slice(match.index + match[0].length);
    if (!RULES.test(rest) && HAS_SUBJECT.test(rest)) return capitalized(rest);
  }
  for (const match of breaks.reverse()) {
    const start = sentence.slice(0, match.index);
    if (!RULES.test(start) && HAS_SUBJECT.test(start)) return `${start}.`;
  }
  return '';
}

function storySentence(sentence: string): string {
  const plain = sentence.replace(/[*_`]/g, '');
  if (ROLL_REQUEST.test(plain) || ROLL_VERDICT.test(plain)) return '';
  // A character may speak of dice: only the words outside the quotes are checked.
  if (!RULES.test(withoutAmounts(plain.replace(QUOTED, ''))) && /["“]/.test(plain)) return sentence;
  const text = withoutAmounts(
    sentence.replace(PARENTHESES, (aside) => (RULES.test(aside) ? '' : aside)),
  );
  return RULES.test(text) ? storyHalf(text) : text;
}

/** A reply that is only a roll request or a verdict, without its numbers. */
const rollOnly = (text: string): string => {
  const spoken = text
    .replace(PARENTHESES, (aside) => (/\d/.test(aside) ? '' : aside))
    .replace(new RegExp(`\\s*(?:${DICE})`, 'g'), '')
    .replace(/\s*,?\s*\b[AD]C\s*\d+/g, '');
  return /^\W*(?:please\s+|now\s+|then\s+)?(?:roll|make|give me)\b|\b(?:succeeded|failed)\b/i.test(
    spoken,
  )
    ? spoken
    : '';
};

const withoutBlocks = (text: string): string =>
  cleanBrainstorming(text)
    .replace(ROLL_BLOCK, '')
    .replace(VISUAL_PROMPT, '')
    .replace(RULE_LINE, '')
    .replace(BRACKETS, (group) => (TRACKER.test(group) ? '' : group));

const withoutRules = (text: string): string =>
  text
    .split(/(?<=[.!?…]["'”’)*]{0,3})(?<!\bvs\.)(\s+)|(\n+)/)
    .map((part) => (part && part.trim() ? storySentence(part) : part))
    .join('');

const marker = (label: string): RegExp =>
  new RegExp(
    String.raw`(?:^|[.!?:…]["'”’)*]{0,3}\s+|\n[ \t]*)(?:\*\*)?${label}\.(?:\*\*)?\s+(?=\S)`,
    'g',
  );
const startOf = (match: RegExpExecArray): number =>
  match.index + match[0].search(/(?:\*\*)?[A-Z\d]+\.(?:\*\*)?\s+$/);

/** The first "A. … B. …" or "1. **…** 2. **…**" list in the text, as [start, end]. */
function optionList(text: string): [number, number] | null {
  for (const labels of ['ABCDEFGH'.split(''), ['1', '2', '3', '4', '5', '6', '7', '8']]) {
    const starts: number[] = [];
    let from = 0;
    for (const label of labels) {
      const pattern = marker(label);
      pattern.lastIndex = from;
      const match = pattern.exec(text);
      if (!match) break;
      starts.push(startOf(match));
      // The mark before the next item may be the end of this one, so it is read again.
      from = match.index + match[0].length;
    }
    if (starts.length < 2) continue;
    const [first] = starts;
    const ownLine = text.slice(0, first).trim() === '' || /\n[ \t]*$/.test(text.slice(0, first));
    const isLetters = labels[0] === 'A';
    // A numbered list is a choice when its items are bold, or when no "…:" line introduces it.
    // "The rules of the house:" and its two lines are story.
    if (!isLetters && !/^1\.\s+\*\*/.test(text.slice(first))) {
      if (!ownLine || text.slice(0, first).trim() === '' || /:\s*$/.test(text.slice(0, first))) {
        continue;
      }
    }
    // The screen hides everything from a list on its own lines; a list inside a paragraph ends
    // with the sentence of its last item.
    if (ownLine) return [first, text.length];
    const last = starts[starts.length - 1];
    const end = /[.!?…]["'”’)]{0,2}(?=\s|$)/g;
    end.lastIndex = last + 3;
    const stop = end.exec(text);
    return [first, stop ? stop.index + stop[0].length : text.length];
  }
  return null;
}

/** Cut the option list from the whole reply: a quote in an option splits it over segments. */
function withoutOptions(texts: string[]): string[] {
  const starts: number[] = [];
  let whole = '';
  for (const text of texts) {
    if (whole && !/\s$/.test(whole) && !/^\s/.test(text)) whole += ' ';
    starts.push(whole.length);
    whole += text;
  }
  const list = optionList(whole);
  if (!list) return texts;
  const before = whole.slice(0, list[0]);
  const label = /(?:^|\s)["']?options["']?\s*:\s*$/i.exec(before);
  // "You weigh your options:" keeps its words; a bare "options:" after a sentence goes too.
  const from =
    label && /(?:^|[.!?…]["'”’)]?)$/.test(before.slice(0, label.index)) ? label.index : list[0];
  return texts.map((text, index) => {
    const start = Math.max(0, from - starts[index]);
    const end = Math.max(0, list[1] - starts[index]);
    if (start >= text.length || end === 0) return text;
    return text.slice(0, start).replace(/:\s*$/, '. ') + text.slice(end);
  });
}

/**
 * The segments a voice may speak. A character's own words keep their numbers: a gambler may say
 * "I rolled a 17". When a reply holds nothing but a roll request or a verdict, it is spoken
 * without its numbers, so Listen still has something to say.
 */
export function storyOnlySegments<T extends Pick<AISegment, 'text' | 'type'>>(
  segments: readonly T[],
): T[] {
  const whole = withoutOptions(segments.map((segment) => segment.text)).map((text) =>
    withoutBlocks(stripAssetTags(stripEngineGeneratedLines(text))),
  );
  const keep = (clean: (text: string) => string): T[] =>
    segments.flatMap((segment, index) => {
      const text = segment.type === 'dm' ? clean(whole[index]) : whole[index];
      return /[\p{L}\p{N}]/u.test(text) ? [{ ...segment, text: text.trim() }] : [];
    });
  const story = keep(withoutRules);
  if (story.length > 0) return story;
  return keep(rollOnly);
}
