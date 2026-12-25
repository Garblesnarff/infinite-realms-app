/**
 * What a voice may say (#63): the story, without dice results, HP and AC numbers, option lists,
 * roll requests, rule text and internal blocks. Only the voice uses this. The words on the screen
 * do not change.
 *
 * A voice that loses story is worse than a voice that says a number. So a sentence goes only when
 * all of it is rules; any other sentence is spoken without the numbers of the rules. A number of
 * the story stays: "three goblins", "ten feet down", "7 leagues".
 */
import type { AISegment } from '../voice-routing';

import { cleanBrainstorming } from '@/features/game-session/components/chat/message-list/narrative-cleaning';
import { stripAssetTags } from '@/lib/utils';
import { stripEngineGeneratedLines } from '@/utils/engine-lines';

const CHECK_NAME =
  '(?:Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma|Acrobatics|Animal Handling|Arcana|Athletics|Deception|History|Insight|Intimidation|Investigation|Medicine|Nature|Perception|Performance|Persuasion|Religion|Sleight of Hand|Stealth|Survival)';
const CHECK = String.raw`(?:${CHECK_NAME}(?:\s+\(${CHECK_NAME}\))?\s+(?:ability\s+)?(?:check|save|saving\s+throw|roll)|(?:ability|skill)\s+check|death\s+save|saving\s+throw|(?:spell\s+|weapon\s+)?attack\s+roll)`;
const DICE = String.raw`(?:\d{1,3}[dD]|\bd)(?:4|6|8|10|12|20|100)\b(?:\s*[+−-]\s*\d+)?`;
const POINTS = String.raw`(?:HP|hit\s+points?)`;
const TARGET = String.raw`(?:AC|DC|[Aa]rmou?r\s+[Cc]lass|[Dd]ifficulty\s+[Cc]lass)`;

/** What a roll is for. A clause that tells something else, "while Mira drops the bar", is story. */
const PURPOSE = String.raw`(?:\s+(?:to|for|against|with|using|now|please)\b(?:(?!\b(?:while|as|before|when|until|because|or|and|that|if)\b)[^,;:—–])*)?`;
const LEAD = String.raw`(?:I\s+need|I['’]ll\s+need|you\s+(?:must|need\s+to|can|may|should)|(?:can|could)\s+you|go\s+ahead\s+and)\s+`;
const wholeClause = (patterns: string[]): RegExp[] =>
  patterns.map((pattern) => new RegExp(`^(?:${pattern})$`, 'i'));

/** "Roll for initiative", "Make an Insight check to read him", "I need a Stealth check". */
const REQUESTS = wholeClause([
  String.raw`(?:(?:please|now|then)[\s,]+)?(?:${LEAD})?roll\s+(?:for\s+|to\s+)?(?:an?\s+|the\s+|your\s+)?(?:${DICE}|dice|${CHECK_NAME}|initiative|damage|attack|hit)(?:\s*,?\s*(?:against\s+)?${TARGET}\s*\d+)?${PURPOSE}`,
  String.raw`(?:(?:please|now|then)[\s,]+)?(?:(?:${LEAD})(?:(?:roll|make|attempt)\s+)?|(?:roll|make|give\s+me|attempt)\s+)(?:for\s+)?(?:an?\s+|your\s+)?(?:${TARGET}\s*\d+\s+)?${CHECK}(?:\s*,?\s*(?:against\s+)?${TARGET}\s*\d+)?${PURPOSE}`,
  String.raw`that\s+outcome\s+is\s+not\s+decided\s+yet\s*—\s*the\s+roll\s+still\s+has\s+to\s+be\s+made`,
]);
/** Nothing but a number of the rules: "You rolled a 17", "Armor Class: 16", "He is at 3 HP". */
const RESULTS = wholeClause([
  String.raw`(?:${CHECK}|${CHECK_NAME}|initiative|attack|damage|${TARGET}|${POINTS})\s*[:=]?\s*[+-]?\d[^a-z]*(?:(?:vs|nat|and|${TARGET}|${POINTS}|success|failure|hit|miss)\b[^a-z]*)*`,
  String.raw`damage\s*:\s*\d+\s+[a-z]+`,
  String.raw`(?:you|he|she|they|it|I|[A-Z]\w+)\s+(?:rolls?|rolled|got|gets?)\s+(?:an?\s+)?(?:nat(?:ural)?\s+)?\d+(?:\s+(?:on|with)\s+(?:the|a|your)\s+(?:d20|die|dice))?(?:\s+(?:against|vs\.?)\s+${TARGET}\s*\d+)?`,
  String.raw`(?:your|the|his|her|their)\s+(?:total|roll|result|initiative|score)\s+(?:is|was|comes\s+to)\s+(?:an?\s+)?\d+`,
  String.raw`with\s+an?\s+(?:(?:total|roll)\s+of\s+)?\d+(?:\s+(?:against|vs\.?)\s+${TARGET}\s*\d+)?`,
  String.raw`(?:[\w'’-]+\s+){1,4}?(?:is|are|was|were|has|have|sits?|stands?)\s+(?:(?:now|still|only|just|down|left)\s+)*(?:(?:at|to|on|with)\s+)?\d+(?:\s*(?:\/|of)\s*\d+)?\s*${POINTS}(?:\s+(?:left|remaining|now))?`,
]);
/** "You can use a bonus action to regain hit points equal to 1d10 + your fighter level." */
const RULE_TEXT = wholeClause([
  String.raw`(?:you|a\s+creature|the\s+target)\s+(?:can|must|may)\b.*(?:\bhit\s+points?\s+equal\s+to\b|\bsaving\s+throw\s+or\s+(?:fall|take|be)\b).*`,
]);

const fits = (patterns: RegExp[], clause: string): boolean => {
  const words = clause.replace(/[*_`]/g, '').replace(/^["'“‘\s]+|[.!?…:;,"'”’)\s]+$/g, '');
  return patterns.some((pattern) => pattern.test(words));
};

const PARENTHESES = /\s*\([^()\n]{1,160}\)/g;
const ASIDE_OF_RULES = new RegExp(
  String.raw`${DICE}|${TARGET}\s*:?\s*\d|${POINTS}\s*:?\s*\d|\d\s*${POINTS}|^\s*\([+-]?\d+\)$|\bnat(?:ural)?\s+(?:1|20)\b`,
);

/**
 * The numbers of the rules, each with the words that make no sense without it. What is left reads
 * as a sentence: "drops to 0 hit points and collapses" is "drops and collapses".
 */
const NUMBERS: Array<[RegExp, string]> = [
  // "is at 12 HP and still grinning", "The troll, now at 12 HP, still blocks the bridge".
  [
    new RegExp(
      String.raw`(\s+(?:is|are|was|were))\s+(?:(?:now|still|only|just|down)\s+)*(?:at|to)\s+\d+(?:\s*(?:\/|of)\s*\d+)?\s*${POINTS}(?:\s+left)?\s*,?\s+(?:and|but)(?=\s+(?:still|barely|[a-z]+ing)\b)`,
      'g',
    ),
    '$1',
  ],
  [
    new RegExp(
      String.raw`,\s+(?:(?:now|still|already|down|only|just)\s+)*(?:at|to|with)\s+\d+(?:\s*(?:\/|of)\s*\d+)?\s*${POINTS}(?:\s+left)?\s*,`,
      'g',
    ),
    '',
  ],
  // "is at 3 hit points and snarls": "snarls". "With 3 hit points left, he": "He".
  [
    new RegExp(
      String.raw`\s+(?:is|are|was|were)\s+(?:(?:now|still|only|just|down)\s+)*(?:at|to)\s+\d+(?:\s*(?:\/|of)\s*\d+)?\s*${POINTS}(?:\s+left)?\s*,?\s+(?:and|but)(?=\s+(?!still\b)[a-z]+s\b)`,
      'g',
    ),
    '',
  ],
  [
    new RegExp(
      String.raw`^(?:With|At|Down to|On)\s+(?:only\s+|just\s+)?\d+(?:\s*(?:\/|of)\s*\d+)?\s*${POINTS}(?:\s+(?:left|remaining))?\s*,\s*`,
    ),
    '',
  ],
  [
    new RegExp(
      String.raw`(?<!\b(?:[Ee]ven|is|are|was|were|now|still|down|only|just))\s*,?\s+(?:down\s+)?(?:to|at|with|on|from)\s+(?:only\s+|just\s+)?\d+(?:\s*(?:\/|of)\s*\d+)?\s*${POINTS}(?:\s+(?:left|remaining))?`,
      'g',
    ),
    '',
  ],
  [new RegExp(String.raw`\b${POINTS}\s*(?::|of|is)?\s*\d+(?:\s*\/\s*\d+)?\b`, 'g'), 'hit points'],
  // "against AC 14", "a DC 15 save", "an AC of 16".
  [
    new RegExp(
      String.raw`,?\s+(?:against|vs\.?|versus|at)\s+(?:an?\s+|the\s+|his\s+|her\s+|its\s+|their\s+)?${TARGET}\s*(?:of\s+)?\d+\b(?!\s+[A-Za-z]*\s*(?:check|save|saving|roll))`,
      'g',
    ),
    '',
  ],
  [new RegExp(String.raw`\b${TARGET}\s*\d+\s+(?=\w)`, 'g'), ''],
  [new RegExp(String.raw`,\s*${TARGET}\s*\d+(?=\s*[,.!?]|$)`, 'g'), ''],
  [new RegExp(String.raw`\b(${TARGET})\s*(?:of|is|:|=)?\s*\d+\b`, 'g'), '$1'],
  // "check of 18", "Your Perception 18", "a roll of 17", "you rolled a 17,".
  [
    new RegExp(
      String.raw`\b(${CHECK}|[Rr]oll|[Cc]heck|[Ss]ave|[Tt]otal|[Ii]nitiative)\s+(?:of\s+)?(?:an?\s+)?\d+\b(?!\s*(?:feet|foot|yards?|miles?|paces|inches|times|years|coins|gold))`,
      'g',
    ),
    '$1',
  ],
  [
    /\b([Rr]oll(?:s|ed)?)\s+(?:an?\s+)?\d+(?=\s*(?:[,.;:!?—–]|$|\s(?:on|against|and|but|as|which|for)\b))/g,
    '$1',
  ],
  [/\s+(?:on|with)\s+(?:the|an?|your)\s+d20\b/g, ''],
  // Dice, and amounts of damage and healing.
  [new RegExp(String.raw`\bRoll\s+(?:an?\s+)?${DICE}(?=\s*[.!?,]|$)`, 'g'), 'Roll the dice'],
  [
    new RegExp(String.raw`\s*(?:${DICE})(?:\s+(?=(?:points?\s+of\s+)?(?:[a-z]+\s+)?damage))?`, 'g'),
    ' ',
  ],
  [/\s+for\s+\d+\s+(?:points?\s+of\s+)?(?:[a-z]+\s+)?(?:damage|hit\s+points?)\b/g, ''],
  [/\b\d+\s+(?=(?:points?\s+of\s+)?(?:[a-z]+\s+)?damage\b)/g, ''],
  [/\bpoints?\s+of\s+(?=(?:[a-z]+\s+)?damage\b)/g, ''],
  [
    /\b((?:regain|recover|restore|heal|gain|lose|los)(?:s|e?d|t)?|restoring|healing|regaining)\s+\d+\s+(?=hit\s+points?\b|HP\b)/gi,
    '$1 ',
  ],
  [/\b\d+\s+(?=XP\b|experience\s+points?\b)/g, ''],
  [/\b([Aa]) (?=(?:Acrob|Animal H|Arcana|Athl|Insi|Intel|Intim|Invest)\w+)/g, '$1n '],
];

const withoutAsides = (text: string): string =>
  text.replace(PARENTHESES, (aside) => (ASIDE_OF_RULES.test(aside) ? '' : aside));
const tidy = (text: string): string =>
  text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,(?:\s*,)+/g, ',')
    .trim();
const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The sentence with its story and without the numbers of the rules. */
function withoutNumbers(sentence: string): string {
  let text = sentence;
  for (const [pattern, words] of NUMBERS) text = text.replace(pattern, words);
  return text === sentence ? sentence : capitalized(tidy(text));
}

/**
 * A clause that is only a result goes when it stands first, or last after "and". It never goes
 * from behind "but", "until" or "unless": the other half can be false without it.
 */
const FIRST_CLAUSE =
  /^([^,;:—–]*?)(\s*[,;:—–]\s*(?:and\s+|so\s+|but\s+)?|\s+and\s+|\s+but\s+)(?=\S)/;
const LAST_CLAUSE =
  /(?:\s*[;—–]\s*(?:and\s+)?|,\s+(?:and\s+)?|\s+and\s+)(?!(?:but|yet|until|unless|though|although)\b)([^,;—–]*)$/;
const HAS_SUBJECT = /^(?:you|your|he|his|she|her|it|its|they|their|the|an?|one|[A-Z][\w'’-]*)\s+\S/;
const POINTS_IN = new RegExp(String.raw`\d\s*${POINTS}`);

/** What a character says is story, with its numbers: `change` sees a mark for each quote. */
function outsideQuotes(sentence: string, change: (text: string) => string): string {
  const quotes: string[] = [];
  const marked = sentence.replace(
    /["“][^"”]*["”]?/g,
    (quote) => `\uE000${quotes.push(quote) - 1}\uE001`,
  );
  return change(marked).replace(/\uE000(\d+)\uE001/g, (_mark, index) => quotes[Number(index)]);
}

const storySentence = (sentence: string): string =>
  outsideQuotes(sentence, (marked) => {
    let text = withoutAsides(marked);
    if (fits(REQUESTS, text) || fits(RESULTS, text) || fits(RULE_TEXT, text)) return '';
    const first = FIRST_CLAUSE.exec(text);
    if (first && fits(RESULTS, first[1])) {
      const rest = text.slice(first[0].length);
      // "has 200 hit points and a temper" is one clause.
      const oneClause = first[2].trim() === 'and' && POINTS_IN.test(first[1]);
      if (!oneClause && HAS_SUBJECT.test(rest)) text = capitalized(rest);
    }
    const last = LAST_CLAUSE.exec(text);
    if (last && fits(RESULTS, last[1])) {
      text = text.slice(0, last.index) + (/[.!?…]*$/.exec(text)?.[0] ?? '');
    }
    return withoutNumbers(text);
  });

/** For a reply that holds only rules. A result is nothing without its number, so it keeps it. */
const rulesSentence = (sentence: string): string =>
  outsideQuotes(sentence, (text) =>
    fits(RESULTS, text) || fits(RULE_TEXT, text) ? text : withoutNumbers(withoutAsides(text)),
  );

const ROLL_BLOCK = /```ROLL_REQUESTS_V1[\s\S]*?```/g;
const VISUAL_PROMPT = /^[ \t]*(?:\*\*)?VISUAL[ \t]+PROMPT:.*$/gim;
const RULE_LINE = /^[ \t]*-{3,}[ \t]*$/gm;
/** "[HP 18/20] [Clock 0/6] [Scene: The Garden]" */
const BRACKETS = /\[[^[\]\n]{1,96}\](?:\s*\[[^[\]\n]{1,96}\])*/g;
const TRACKER = /\[(?:HP|AC|Clock|Scene)\b/;

const withoutBlocks = (text: string): string =>
  cleanBrainstorming(text)
    .replace(ROLL_BLOCK, '')
    .replace(VISUAL_PROMPT, '')
    .replace(RULE_LINE, '')
    .replace(BRACKETS, (group) => (TRACKER.test(group) ? '' : group));

const eachSentence = (text: string, clean: (sentence: string) => string): string =>
  text
    .split(/(?<=[.!?…]["'”’)*]{0,3})(?<!\bvs\.)(\s+)|(\n+)/)
    .map((part) => (part && part.trim() ? clean(part) : part))
    .join('');

const marker = (label: string): RegExp =>
  new RegExp(
    String.raw`(?:^|[.!?:…]["'”’)*]{0,3}\s+|\n[ \t]*)(?:\*\*)?${label}[.)](?:\*\*)?\s+(?=\S)`,
    'g',
  );
const startOf = (match: RegExpExecArray): number =>
  match.index + match[0].search(/(?:\*\*)?[A-Z\d]+[.)](?:\*\*)?\s+$/);

/** "What do you do?" and "You can:" before a list make it a list of choices. */
const ASKS_FOR_A_CHOICE =
  /\b(?:what\s+(?:do|will|would)\s+you\s+do|you\s+(?:can|could|may|might)|(?:your\s+)?(?:options|choices)(?:\s+are)?)\s*[:?…]*["'”’)*]*\s*$/i;
const DASHES = /(?:^|\n)[ \t]*[-•*]\s+(\S)[^\n]*\n[ \t]*[-•*]\s+\S/;

/** The first "A. … B. …" or "1. **…** 2. **…**" list in the text, as [start, end]. */
function optionList(text: string): [number, number] | null {
  const dashes = DASHES.exec(text);
  if (
    dashes &&
    (dashes[1] === '*' || ASKS_FOR_A_CHOICE.test(text.slice(0, dashes.index))) &&
    !/^\n?[ \t]*\*\s+\*/.test(dashes[0])
  ) {
    return [dashes.index, text.length];
  }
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
    if (
      !isLetters &&
      !/^1[.)]\s+\*\*/.test(text.slice(first)) &&
      !ASKS_FOR_A_CHOICE.test(text.slice(0, first))
    ) {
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
 * "I rolled a 17". A reply that holds nothing but rules is spoken, so Listen always has something
 * to say.
 */
export function storyOnlySegments<T extends Pick<AISegment, 'text' | 'type'>>(
  segments: readonly T[],
): T[] {
  const whole = withoutOptions(segments.map((segment) => segment.text)).map((text) =>
    withoutBlocks(stripAssetTags(stripEngineGeneratedLines(text))),
  );
  const keep = (clean: (sentence: string) => string): T[] =>
    segments.flatMap((segment, index) => {
      const text = segment.type === 'dm' ? eachSentence(whole[index], clean) : whole[index];
      return /[\p{L}\p{N}]/u.test(text) ? [{ ...segment, text: text.trim() }] : [];
    });
  const story = keep(storySentence);
  return story.length > 0 ? story : keep(rulesSentence);
}
