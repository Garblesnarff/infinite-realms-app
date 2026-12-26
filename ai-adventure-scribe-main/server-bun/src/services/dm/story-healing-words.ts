/**
 * #2291: the healing spell in a story message. The server heals at once for one exact form only:
 *
 *   "I" ["gently"] "cast" <healing spell> [level] "on" <target> [level]
 *
 * The target is a name of the party, "myself", "me", "self", or "my companion" when there is one. A
 * spell for many also takes nobody, "us", "all", "everyone" or "the party". Every other sentence of
 * the hero with "cast" or "use" and the name of a healing spell is a question for the player, who
 * answers with one tap. Do not add patterns for more ways to say it: a tap costs the player little,
 * a sentence read wrongly costs a slot.
 *
 * Pure: no database.
 */
import { STORY_HEALING_SPELLS } from '../../../../shared/player-combat-spells.js';
import { slotOrdinal } from '../../../../shared/slot-ordinal.js';
import { allSpells, getSpellByName } from '../../data/spellData.js';

export interface PartyName {
  id: string;
  name: string;
  /** Alive, and below the hit point maximum. */
  hurt: boolean;
}

export type HealingWords =
  | { kind: 'heal'; spellId: string; targetIds: string[]; slotLevel: number | null }
  /** The player chose somebody outside the party: the slot goes, and the DM tells the effect. */
  | { kind: 'outside'; spellId: string; slotLevel: number | null }
  | { kind: 'question'; spellIds: string[]; slotLevel: number | null };

/** The target of the choice for a creature of the story. No other words lead there. */
const OUTSIDE_THE_PARTY = 'someone outside the party';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Longest name first: "Mass Healing Word" is not "Healing Word". */
const anyOf = (names: readonly string[]): string =>
  [...names]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
const HEALING = `(${anyOf(STORY_HEALING_SPELLS.map((spell) => spell.name))})`;
const HEALING_NAME = new RegExp(String.raw`\b${HEALING}\b`, 'gi');
const SPELL_NAME = new RegExp(
  String.raw`\b(?:${anyOf(allSpells.map((spell) => spell.name))})\b`,
  'g',
);
const CASTS_SPELL = new RegExp(
  String.raw`\bcast(?:ing)? (?:an? |the )?(?:${anyOf(allSpells.map((spell) => spell.name))})\b`,
  'gi',
);

const NTH_WORDS =
  '1st|first 2nd|second 3rd|third 4th|fourth 5th|fifth 6th|sixth 7th|seventh 8th|eighth 9th|ninth'.split(
    ' ',
  );
const NTH = `(${NTH_WORDS.join('|')})[- ]level`;
const NUMBERS = 'one two three four five six seven eight nine'.split(' ');
/** "2nd level", "level 2", "level two", "lvl 2", "L2". */
const LEVEL = String.raw`(?:(?:at|as|with|using|to) )?(?:an? |the |my )?\b(?:${NTH}|(?:(?:level|lvl) ?|l(?=[1-9]))([1-9]|${NUMBERS.join('|')}))(?: spell)?(?: slot)?\b`;
const ANY_LEVEL = new RegExp(LEVEL, 'gi');
const MANNER = '(?:gently|softly|quickly|slowly|carefully|quietly|now|then|also)';

/** "I cast Cure Wounds": the declaration, with "I" or behind "I open the door and". */
const DECLARES = new RegExp(
  String.raw`(?:\b(I)(?:['’]ll| will)?|\b(?:and|then))(?: ${MANNER})* (?:upcast|cast|use) (?:an? |the |my )?(?:${NTH} )?${HEALING}\b(?: spell\b)?`,
  'i',
);
/** The words before it leave no doubt that the hero casts now. */
const BEFORE_I = new RegExp(
  String.raw`^(?:.*(?:[,;:—–(]|\b(?:and|then|but|so)))?(?: ?${MANNER})* ?$`,
  'i',
);
const HERO_ACTS = new RegExp(`^(?:${MANNER} )*I `, 'i');
const DOUBT =
  /\b(?:if|when|whenever|unless|until|before|after|once|as|while|not|never|cannot|could|would|might|should|may|can|nearly|almost|rarely|dream\w*|hope|wish|imagine|pretend|remember|think|plan|say|want|ask|tell|order|beg|let|make|have|watch|see|hear|yesterday|tomorrow)\b|n['’]t\b/i;
/** What may follow the target. The words behind it are the DM's. */
const ENDS = String.raw`^ ?(?:$|[.!?;:,)—–-]|(?:and|then|but|while|who|whose|as|so|with|because|since|again|\w+ly`;
const MANY_ENDS = new RegExp(`${ENDS})\\b)`, 'i');
/** "Bram in the cave" is Bram. "Everyone in the village" is not the party. */
const NAME_ENDS = new RegExp(`${ENDS}|to|for|before|in|by|from|near|beside)\\b)`, 'i');
/** "..., when he falls", "... or myself", "... and the villager." */
const NOT_THE_END =
  /^[ ,—–-]*(?:or|if|when|whenever|unless|until)\b|^ ?(?:, ?|,? ?and )(?:then |also )?(?:on )?(?:myself|me|him|her|them|(?:the|an?|my|his|her|their) (?:\S+ )?\S+|(?!I\b)\p{Lu}\S*(?: \p{Lu}\S*)?)(?:[.!;]|$)/u;
const TAKES_BACK =
  /\b(?:twice|two times|never ?mind|just kidding|scratch that|undo|actually|instead|or rather|i mean|wait,? no|on second thoughts?)\b|[,;—–-] ?no\b/i;
/** "Dr. Voss": a mark inside a name ends no sentence. A quote beside a cast makes the cast unclear. */
const NAME_MARK = '\uE000';
const QUOTE = '\uE001';

/** The words after the target speak of the cast again. Each word here only makes the game ask. */
const SPEAKS_AGAIN =
  /\b(?:mind|cancel|forget|stop|not|no|hold on|wait|slot|level|scroll|ritual|free|but|except)\b/i;
/** "Then Mira." */
const THEN_A_NAME = /\b[Tt]hen \p{Lu}\p{L}+/u;

const CASTS = /\b(?:up)?cast(?:s|ing)?\b|\bus(?:e|es|ing)\b/i;
/** "I don't cast ...", "I never cast ...": the clause that is not a cast. */
const NEGATED = /(?:\b(?:not|never|cannot)|n['’]t)(?: \w+){0,2} (?:cast|use)\b[^,;]*/gi;
const NOUN = String.raw`(?: (?!(?:[Ii]|and|then|but|to|so|or|now|\w+ly)\b)[\p{L}-]+){1,2}`;
/** "The priest casts ...", "I watch Bram cast ...", "she is casting ...": another caster. */
const OTHER_CASTER = new RegExp(
  String.raw`(?:\b(?:[Tt]he|[Aa]n?|[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir)${NOUN}|\b(?:[Hh]e|[Ss]he|[Tt]hey|[Ww]e|[Yy]ou|him|her|them|someone|somebody)|\p{Lu}\p{L}+(?= casts| uses| is)|(?<=\S )\p{Lu}\p{L}+)(?: \w+ly)? (?:casts?|uses|(?:is|are|was|were) (?:casting|using))\b[^,;]*?(?=,|;| and I\b|$)`,
  'gu',
);
const ASKS_OTHER =
  /\b(?:ask|tell|order|beg|urge|convince|persuade|command|instruct|help|(?:want|need) (?!to\b))[^,;]{0,80}? to (?:cast|use)\b[^,;]*/gi;
const IMPERATIVE = new RegExp(String.raw`^\W*(?:${MANNER} )*(?:upcast|cast|use)\b`, 'i');

const MANY = /^(?:on |upon )?(?:(?:all of )?us|all|everyone|everybody|(?:the|my|our) party)\b/i;
const wordsOf = (name: string): string[] => name.trim().split(/\s+/);

const LEVEL_FIRST = new RegExp(String.raw`^(?:,? ?${LEVEL}| ?\(${NTH}\))`, 'i');
const skipLevel = (words: string): string => words.replace(LEVEL_FIRST, '');

/** Each way to write a member: the whole name, and each part of it that nobody else has. */
function namesOf(party: readonly PartyName[]): Array<{ text: string; id: string }> {
  const parts = party.map(({ name }) => {
    const words = wordsOf(name);
    return words.flatMap((_, from) =>
      words.slice(from).map((__, more) => words.slice(from, from + more + 1).join(' ')),
    );
  });
  const names = party.flatMap((member, index) =>
    parts[index]
      .filter(
        (part) =>
          part &&
          !/^(?:the|of|and|an?)$/i.test(part) &&
          (part === wordsOf(member.name).join(' ') ||
            !parts.some(
              (others, other) =>
                other !== index && others.some((o) => o.toLowerCase() === part.toLowerCase()),
            )),
      )
      .map((text) => ({ text, id: member.id, hurt: member.hurt })),
  );
  // The longest first. Of two members with one name, the one who is hurt.
  return names.sort((a, b) => b.text.length - a.text.length || Number(b.hurt) - Number(a.hurt));
}

/** The target at the start of the words after the spell, and the words behind it. */
function readTarget(
  words: string,
  party: readonly PartyName[],
  isForMany: boolean,
): { targetIds: string[] | 'outside'; rest: string } | null {
  if (isForMany) {
    const rest = skipLevel(words.replace(MANY, ''));
    const hurt = party.filter((member) => member.hurt);
    const all = hurt.length ? hurt : party.slice(0, 1);
    if (MANY_ENDS.test(rest)) return { targetIds: all.map((member) => member.id), rest };
  }
  const on = /^(?:on|upon|to) /i.exec(words);
  if (!on) return null;
  const text = words.slice(on[0].length);
  const options = [
    ...['myself', 'me', 'self'].map((name) => ({ text: name, id: party[0].id })),
    ...(party.length === 2 ? [{ text: 'my companion', id: party[1].id }] : []),
    { text: OUTSIDE_THE_PARTY, id: null },
    ...namesOf(party),
  ];
  for (const { text: name, id } of options) {
    const rest = skipLevel(text.slice(name.length));
    if (text.toLowerCase().startsWith(name.toLowerCase()) && NAME_ENDS.test(rest)) {
      return { targetIds: id === null ? 'outside' : [id], rest };
    }
  }
  return null;
}

const levelsIn = (text: string): number[] => [
  ...new Set(
    [...text.matchAll(ANY_LEVEL)].map(
      ([, nth, digit]) =>
        Number(digit) ||
        NUMBERS.indexOf(digit?.toLowerCase()) + 1 ||
        NTH_WORDS.findIndex((words) => words.split('|').includes(nth.toLowerCase())) + 1,
    ),
  ),
];

/** The sentence without a cast that is denied or somebody else's. */
const ownWords = (sentence: string, hero: string): string =>
  sentence
    .replace(NEGATED, ' ')
    .replace(ASKS_OTHER, ' ')
    .replace(OTHER_CASTER, (cast) => (cast.startsWith(hero) ? cast : ' '));

/** The answers to a question, each in the exact form. `targets` are names, or "myself". */
export function choicesFor(
  spells: ReadonlyArray<{ name: string; healingTargets?: number }>,
  targets: readonly string[],
  slotLevel: number | null,
): string[] {
  const level = slotLevel ? ` at ${slotOrdinal(slotLevel)} level` : '';
  return [
    ...spells.flatMap(({ name, healingTargets = 1 }) => [
      ...(healingTargets > 1 ? ['the party'] : targets).map(
        (target) => `I cast ${name} on ${target}${level}.`,
      ),
      `I cast ${name} on ${OUTSIDE_THE_PARTY}${level}.`,
    ]),
    'I do not cast it.',
  ];
}

/** The healing spell of a story message, or null: the message has none, and the DM reads it. */
export function readStoryHealing(
  playerInput: string,
  members: readonly PartyName[],
): HealingWords | null {
  const quiet = (name: string): string => name.replace(/[.!?]/g, NAME_MARK);
  const party = members.map((member) => ({ ...member, name: quiet(member.name) }));
  const names = party.map((member) => member.name);
  const said = members.reduce(
    (words, { name }) =>
      /[.!?]/.test(name) ? words.replace(new RegExp(escapeRegExp(name), 'gi'), quiet) : words,
    playerInput.replace(/[*_]+/g, ''),
  );
  const text = said
    .replace(/"[^"]*"|“[^”]*”|(?<!\w)'[^'\n]+'(?!\w)/g, (quoted, offset: number) => {
      if (names.some((name) => name.includes(quoted))) return quoted;
      const speech = quoted.slice(1, -1);
      if (getSpellByName(speech.trim())) return speech;
      // Speech with its own full stop stands alone when a new sentence follows it.
      const next = said.slice(offset + quoted.length);
      return /[.!?]\s*$/.test(speech) && /^\s*(?:$|i\b|[^\p{Ll}\s])/u.test(next)
        ? ' . '
        : ` ${QUOTE} `;
    })
    .replace(/\s+/g, ' ')
    .trim();
  const hero = wordsOf(names[0]).find((word) => !/^(?:the|an?)$/i.test(word)) ?? names[0];
  const heroCasts = new RegExp(
    String.raw`\bI\b|(?<![\p{L}])${escapeRegExp(hero)}(?![\p{L}])`,
    'iu',
  );

  const sentences = [...text.matchAll(/[^.!?]+[.!?]*/g)].filter(([sentence]) => {
    if (sentence.includes('?')) return false;
    const own = ownWords(sentence.trim(), hero);
    return (
      CASTS.test(own) &&
      own.search(HEALING_NAME) >= 0 &&
      (heroCasts.test(own) || IMPERATIVE.test(own))
    );
  });
  if (!sentences.length) return null;

  const words = sentences.map(([sentence]) => sentence).join(' ');
  const spellIds = [
    ...new Set(
      [...words.matchAll(HEALING_NAME)].flatMap(([name]) => getSpellByName(name)?.id ?? []),
    ),
  ];
  const levels = levelsIn(words);
  const slotLevel = levels.length === 1 ? levels[0] : null;
  const question: HealingWords = { kind: 'question', spellIds, slotLevel };

  const [{ 0: sentence, index }] = sentences;
  const spells = [...sentence.matchAll(HEALING_NAME)].length;
  // "Bram and Bless on myself". A member can have the name of a spell ("Light").
  const hasOther = [...sentence.matchAll(SPELL_NAME)].some(
    ([name]) =>
      !spellIds.includes(getSpellByName(name)?.id ?? '') &&
      !names.some((member) => wordsOf(member).includes(name)),
  );
  const isOneCast =
    sentences.length === 1 &&
    spells === 1 &&
    !hasOther &&
    [...text.matchAll(CASTS_SPELL)].length <= 1;
  if (!isOneCast || levels.length > 1 || TAKES_BACK.test(text)) return question;

  const cast = DECLARES.exec(sentence);
  if (!cast) return question;
  const before = sentence.slice(0, cast.index).trimStart();
  const isSaid = cast[1] ? BEFORE_I.test(before) : HERO_ACTS.test(before);
  if (!isSaid || before.includes(QUOTE) || DOUBT.test(before)) return question;

  // From the whole message: a name can hold a full stop ("Dr. Voss").
  const after = skipLevel(text.slice(index + cast.index + cast[0].length)).trimStart();
  const [spellId] = spellIds;
  const isForMany = (getSpellByName(cast.at(-1)!)?.healingTargets ?? 1) > 1;
  const target = readTarget(after, party, isForMany);
  if (!target || NOT_THE_END.test(target.rest)) return question;
  // "... on Bram and then, slowly, on myself.", "... on Bram. Then on me."
  const others = [
    'myself',
    'me',
    'self',
    'him',
    'her',
    'them',
    ...namesOf(party).map((n) => n.text),
  ];
  const hasSecond = new RegExp(
    String.raw`(?:^[^.!?]*|[.!?] (?:(?:no|then|and|also),? )*)\b(?:on|upon) (?:${anyOf(others)})(?![\p{L}'’])`,
    'iu',
  ).test(target.rest);
  if (hasSecond || THEN_A_NAME.test(target.rest) || SPEAKS_AGAIN.test(target.rest)) {
    // "... on Bram. I use a 3rd-level slot."
    const [later, ...more] = levelsIn(target.rest);
    return { ...question, slotLevel: slotLevel ?? (more.length ? null : (later ?? null)) };
  }
  if (target.targetIds === 'outside') return { kind: 'outside', spellId, slotLevel };
  return { kind: 'heal', spellId, targetIds: target.targetIds, slotLevel };
}
