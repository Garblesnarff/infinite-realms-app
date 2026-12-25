/**
 * #2291: reads the healing spell in a story message. In a story only the healing clause must be
 * clear: the hero casts, a spell, a target. Every other word goes to the DM as always. (In a fight
 * each word can cost an action, so `readDeclaredHeals` explains all of them.)
 *
 * Pure: no database.
 */
import { castsInWords, assertedClaimText } from './dm-feature-gate.js';
import {
  STORY_HEALING_SPELLS,
  isStoryHealingSpellId,
} from '../../../../shared/player-combat-spells.js';
import { getSpellById, getSpellByName } from '../../data/spellData.js';

export interface PartyName {
  id: string;
  name: string;
  /** Alive, and below the hit point maximum. */
  hurt: boolean;
}

export type HealingWords =
  /** Null: the player named no spell ("I heal Bram"). */
  | { kind: 'heal'; spellId: string | null; targetIds: string[]; slotLevel: number | null }
  /** The target is a creature of the story: the slot goes, and the DM tells the effect. */
  | { kind: 'outside'; spellId: string | null }
  /** The words can mean more than one thing, so the player is asked. */
  | { kind: 'unclear'; why: 'who' | 'words' | 'two casts'; spellId: string | null };

const LEVELS = ['1st|first', '2nd|second', '3rd|third', '4th|fourth', '5th|fifth'].concat([
  '6th|sixth',
  '7th|seventh',
  '8th|eighth',
  '9th|ninth',
]);
const NTH = `(${LEVELS.join('|')})[- ]level`;
const LEVEL = new RegExp(
  String.raw`\b(?:(?:at|as|with|using|to) (?:an? |my |the )?${NTH}|${NTH}(?: spell)? slot|level ([1-9]))\b|\(${NTH}\)`,
  'gi',
);
/** Longest name first: "Mass Healing Word" is not "Healing Word". */
const SPELL = `(?<spell>${STORY_HEALING_SPELLS.map((spell) => spell.name)
  .sort((a, b) => b.length - a.length)
  .join('|')})`;
const CLAUSE = new RegExp(
  String.raw`\b(?<verb>cast|casts|casting|upcast|use|uses|heal|heals|healing) (?:(?:an?|the|my|another) )?(?:${NTH} )?(?:${SPELL}\b(?: spell\b)?)?`,
  'gi',
);
/** "Cure Wounds on Bram.": the spell's name opens the sentence. */
const BARE_SPELL = new RegExp(`^(?:(?:then|now|first) )?${SPELL}(?= (?:on|upon) )`, 'i');
const WITH_SPELL = new RegExp(
  String.raw`\b(?:with|using|by casting) (?:(?:an?|the|my) )?(?:${NTH} )?${SPELL}\b`,
  'i',
);
/** "I heal Bram with a bandage" is no spell. "With a 2nd-level slot" and "with my magic" are. */
const WITH_A_THING = new RegExp(
  String.raw`\b(?:with|using) (?!(?:an? |my |the )?(?:${NTH}|magic|spell|prayer|holy|divine))`,
  'i',
);

const NEXT_CLAUSE = /[,:]|\b(?:and|then|but|while|so)\b/i;
const MANNER = String.raw`(?:\w+ly|now|then|first|next|also|just|again|finally|start|begin|going to|about to)`;
const ONLY_MANNER = new RegExp(`^(?: ?${MANNER}\\b)* ?$`, 'i');
/** "I use my action to cast", "I kneel beside him to cast". */
const LEADS_TO_CAST =
  /^ ?(?:(?:use|spend|take|raise|lift|lay|place|put|touch|hold|reach|kneel|crouch|bend|lean|stop|pause|stand|step|move|run|walk|go|hurry|rush|turn|focus|concentrate|pray|call|gather|channel|try|attempt|decide|prepare)\b.*) to$/i;
/** The words before the verb give the cast to somebody else, or take it back. */
const NOT_A_CAST =
  /\b(?:not|never|cannot|could|would|might|should|may|can|have|had|has|did|ask|tell|order|beg|plead|convince|persuade|help|need|want|let|get|make|remind|watch|see|hear|wait|pretend|refuse|fail|forget|remember|yesterday)\b|n['’]t\b|['’](?:ve|d)\b/i;
/** "I use Lay on Hands to heal Bram", "I take a potion and heal": the healing is not a spell's. */
const BY_OTHER_MEANS =
  /\b(?:use|with|take|drink|apply|lay|channel|draw)\b(?! (?:my|an?|the) (?:(?:bonus )?action|magic|power|(?:\w+-level )?(?:spell )?slot))/i;
/** "I ask Bram to sit and cast": the hero or Bram. */
const ASKS_SOMEBODY =
  /\b(?:ask|tell|order|beg|plead|convince|persuade|help|want|need|let|get|make|have|remind|watch|hear)\b/i;
/** "I could kneel and cast", "I don't kneel and cast". */
const NOT_ASSERTED = /\b(?:not|never|cannot|could|would|might|should|may|can)\b|n['’]t\b|['’]d\b/i;
const NOT_NOW = /\b(?:yesterday|tomorrow|last night|earlier today|years? ago|days? ago)\b/i;
const LATER = /\b(?:when|whenever|until|as soon as)\b/i;
/** "When he falls, I cast": a plan. "I wait until dark and cast" is a cast now. */
const STARTS_LATER = /^(?:when|whenever|until|as soon as)\b/i;
const NEXT_VERB = /\b(?:and|then|but|while|so)\b/i;
const TAKES_BACK =
  /\b(?:never ?mind|just kidding|scratch that|undo that|wait,? no|no,? wait|actually,? (?:no|i (?:do not|don['’]t)))\b/i;

const SELF = /^(?:myself|me|my own|my (?:wounds?|injur\w+|body|side|arm|leg|chest|head))\b/i;
const GROUP =
  /^(?:everyone|everybody|all of us|us|ourselves|(?:the|my|our) (?:whole |entire )?(?:party|group|friends|companions|allies|team))(?! (?:in|at|from|of)\b)\b/i;
const PRONOUN = /^(?:him|her|them|his|their)\b/i;
const LEAD_IN =
  /^(?:(?:the|my|our|poor|dear|old|wounded|hurt|injured|dying|unconscious|fallen|bleeding|friend|companion|ally) )+/i;
/** "I kneel beside the villager and heal him": "him" need not be the companion. */
const SOMEBODY_ELSE =
  /\b(?:beside|near|to|towards?|over|by|find|approach|reach|help) (?:the|an?|this|that|another) (?!party|group|door|room|road|inn|camp|fire|ground|floor|wall|table)/i;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const spellIdOf = (name: string | undefined): string | null =>
  (name && getSpellByName(name)?.id) || null;

const levelsIn = (text: string): number[] => [
  ...new Set(
    [...text.matchAll(LEVEL)].map((match) => {
      const word = (match[1] ?? match[2] ?? match[4])?.toLowerCase();
      return word
        ? LEVELS.findIndex((words) => words.split('|').includes(word)) + 1
        : Number(match[3]);
    }),
  ),
];

type Who = 'hero' | 'other' | 'unclear';

/** Whose cast it is, from the words of the sentence before the verb. */
function whoCasts(before: string, verb: string, hero: string): Who {
  // "Adda" is Adda Vale, but "The" is not The Scholar.
  const [first] = hero.split(' ').filter((word) => !/^(?:the|an?)$/i.test(word));
  const names = [hero, first ?? hero].map(escapeRegExp).join('|');
  const subject = new RegExp(
    String.raw`^(?:.*\s)?(?:(i)(?:['’](?:ll|m)| will| am)?|${names})(?![\w'’])(.*)$`,
    'iu',
  );
  const isThirdPerson = /s$/i.test(verb);
  const clauses = before.split(NEXT_CLAUSE).map((clause) => clause.trim());
  const own = clauses.pop() ?? '';
  if (NOT_A_CAST.test(own)) return 'other';
  const spoken = subject.exec(own);
  if (spoken) {
    if (spoken[1] && isThirdPerson) return 'other';
    if (ONLY_MANNER.test(spoken[2]) || LEADS_TO_CAST.test(spoken[2])) return 'hero';
    // "I beside the priest cast": another person may stand between the hero and the verb.
    return /\b(?:the|an?|my|our|his|her|their)\s+\w+$/i.test(spoken[2]) ? 'other' : 'unclear';
  }
  if (!ONLY_MANNER.test(own) && !LEADS_TO_CAST.test(own)) return 'other';
  // "I open the door and cast": the nearest clause with a subject says who.
  for (const clause of clauses.reverse()) {
    const match = subject.exec(clause);
    if (match) {
      if (match[1] && isThirdPerson) return 'other';
      if (ASKS_SOMEBODY.test(clause)) return 'unclear';
      return NOT_ASSERTED.test(clause) ? 'other' : 'hero';
    }
    if (/^(?:the|an?|my|our|his|her|their|he|she|they|it|you|we)\b/i.test(clause)) return 'other';
    if (/^\p{Lu}/u.test(clause)) return 'other';
  }
  // "Cast Cure Wounds on Bram": the player leaves out "I".
  return before.trim() && !ONLY_MANNER.test(before.trim())
    ? 'other'
    : isThirdPerson
      ? 'other'
      : 'hero';
}

type Target = { ids: string[] } | 'group' | 'pronoun' | 'many' | null;

/** Who a phrase names, when it is somebody of the party, and the words after the name. */
function partyTarget(
  phrase: string,
  party: readonly PartyName[],
): { target: Target; rest: string } {
  const text = phrase.trim();
  const after = (match: RegExpExecArray): string => text.slice(match[0].length);
  const self = SELF.exec(text);
  if (self) return { target: { ids: [party[0].id] }, rest: after(self) };
  const group = GROUP.exec(text);
  if (group) return { target: 'group', rest: after(group) };
  const pronoun = PRONOUN.exec(text);
  if (pronoun) return { target: 'pronoun', rest: after(pronoun) };

  const full = party.filter(({ name }) => {
    const said = text.toLowerCase();
    const called = name.trim().toLowerCase();
    return called && said.startsWith(called) && !/^[\p{L}\p{N}]/u.test(said.slice(called.length));
  });
  if (full.length) {
    // Two companions with the same name: the one who is hurt.
    const one = full.find((member) => member.hurt) ?? full[0];
    return { target: { ids: [one.id] }, rest: text.slice(one.name.trim().length) };
  }
  const bare = text.replace(LEAD_IN, '');
  const tokens = [...bare.matchAll(/[\p{L}\p{N}]+/gu)];
  let matches = [...party];
  let end = 0;
  for (const token of tokens) {
    // Only a space or a mark inside a name stands between two words of it.
    if (end && !/^[ '’.-]+$/.test(bare.slice(end, token.index))) break;
    const next = matches.filter(({ name }) => wordsOf(name).includes(token[0].toLowerCase()));
    if (!next.length || (!end && /^(?:the|of|an?)$/i.test(token[0]))) break;
    matches = next;
    end = token.index + token[0].length;
  }
  if (!end) return { target: null, rest: text };
  const rest = bare.slice(end);
  // "Bram's wounds" is Bram. "Bram's horse" is not.
  if (
    /^['’]s (?!(?:\w+ )?(?:wound|injur|arm|leg|chest|head|hand|side|shoulder|back|body|burn|cut)\w*)/i.test(
      rest,
    )
  ) {
    return { target: null, rest: text };
  }
  return { target: matches.length === 1 ? { ids: [matches[0].id] } : 'many', rest };
}

/** The target in the words after the spell: party members, a creature of the story, or nobody. */
function readTarget(
  words: string,
  party: readonly PartyName[],
  isDirect: boolean,
): { target: Target | 'outside'; rest: string } {
  const text = words
    .replace(LEVEL, ' ')
    .replace(/^ ?, (?=on\b)/, ' ')
    .replace(/\bat (?:once|last|first)\b/gi, ' ');
  const found = isDirect
    ? [{ word: 'on', phrase: text }]
    : [...text.matchAll(/\b(on|upon|over|at|to heal|healing|to|for|towards?) (?=\S)/gi)].map(
        (match) => ({
          word: match[1].toLowerCase(),
          phrase: text.slice(match.index + match[0].length),
        }),
      );
  const clauseEnd = isDirect ? text.length : text.search(/[,;:.!?]|\b(?:and|then|but|while|so)\b/i);
  for (const { word, phrase } of found) {
    // "... and look at the villager": the cast is over.
    if (!isDirect && clauseEnd >= 0 && text.length - phrase.length > clauseEnd) {
      if (!/healing/.test(word)) break;
    }
    const { target, rest } = partyTarget(phrase, party);
    if (target) return { target, rest };
    if (/^(?:on|upon|over|at)$/.test(word)) return { target: 'outside', rest: phrase };
  }
  return { target: null, rest: '' };
}

/** The healing spell that the hero casts in a story message, or null: the message casts none. */
export function readStoryHealing(
  playerInput: string,
  party: readonly PartyName[],
): HealingWords | null {
  const text = assertedClaimText(playerInput, false)
    .replace(/[*_]+/g, '')
    .replace(/[^\S\n]+/g, ' ');
  const wishes: HealingWords[] = [];
  let earlier = '';
  for (const sentence of text.split(/(?<=[.!?;]) |\n/)) {
    if (NOT_NOW.test(sentence)) continue;
    const opening = BARE_SPELL.exec(sentence);
    for (const match of opening ? [opening] : sentence.matchAll(CLAUSE)) {
      const verb = match.groups?.verb?.toLowerCase() ?? 'cast';
      const isHeal = verb.startsWith('heal');
      const before = opening ? '' : sentence.slice(0, match.index);
      // "I heal Bram by casting Cure Wounds" is one cast, read at its first verb.
      if (/\bby $/.test(before)) continue;
      const after = sentence.slice(match.index + (isHeal ? verb.length + 1 : match[0].length));
      const spellId = spellIdOf((isHeal ? WITH_SPELL.exec(after) : match)?.groups?.spell);
      // "I cast a glance" is no healing spell.
      if (!isHeal && !spellId) continue;
      const who = whoCasts(before, verb, party[0].name);
      if (who === 'other') continue;
      const { target, rest } = readTarget(after, party, isHeal);
      const [clause] = after.split(NEXT_VERB);
      const isLater = STARTS_LATER.test(sentence) || LATER.test(clause);
      if (isHeal && !spellId) {
        // "I heal the old man", "I heal Bram with a bandage", "heal me": the story's, with no cost.
        const isCry = !before.trim() && SELF.test(after) && !/^myself/i.test(after);
        if (who !== 'hero' || !target || target === 'outside' || isCry || isLater) continue;
        if (WITH_A_THING.test(clause) || BY_OTHER_MEANS.test(before)) continue;
      }
      const wish: HealingWords =
        who === 'unclear' || isLater
          ? { kind: 'unclear', why: 'words', spellId }
          : wishOf(
              { spellId, target, rest, before, said: `${earlier} ${before}` },
              // "I cast a 2nd-level Cure Wounds": the level stands before the name.
              levelsIn(sentence.replace(new RegExp(`${NTH} (?=${SPELL})`, 'i'), 'with $1-level ')),
            );
      // "I heal him", and "him" is nobody of the party: the story's too.
      if (wish.spellId || wish.kind !== 'outside') wishes.push(wish);
    }
    earlier += ` ${sentence}`;
  }
  if (!wishes.length) return null;
  const [wish] = wishes;
  const others = castsInWords(playerInput).filter(
    (name) => getSpellByName(name)?.level && !isStoryHealingSpellId(spellIdOf(name)),
  );
  // One message pays for one cast of the engine.
  if (wishes.length > 1 || (wish.kind === 'heal' && others.length)) {
    return { kind: 'unclear', why: 'two casts', spellId: wish.spellId };
  }
  if (TAKES_BACK.test(text)) return { kind: 'unclear', why: 'words', spellId: wish.spellId };
  return wish;

  function wishOf(
    clause: {
      spellId: string | null;
      target: Target | 'outside';
      rest: string;
      before: string;
      said: string;
    },
    levels: number[],
  ): HealingWords {
    const { spellId, target, rest, before, said } = clause;
    const isForMany = (getSpellById(spellId ?? '')?.healingTargets ?? 1) > 1;
    const unclear = (why: 'who' | 'words'): HealingWords => ({ kind: 'unclear', why, spellId });
    const heal = (ids: string[]): HealingWords => ({
      kind: 'heal',
      spellId,
      targetIds: [...new Set(ids)],
      slotLevel: levels[0] ?? null,
    });
    if (levels.length > 1) return unclear('words');
    const outside: HealingWords = { kind: 'outside', spellId };
    if (target === 'outside') return outside;
    if (target === 'many') return unclear('who');
    if (target && typeof target === 'object') {
      const ids = [...target.ids];
      // "on Bram and Mira", "on Bram, Mira and me"
      let more = rest;
      for (;;) {
        const joined = /^ ?(?:,? ?and |, ?)(.*)$/is.exec(more);
        const next = joined ? partyTarget(joined[1], party) : null;
        if (!next?.target || typeof next.target !== 'object' || !/^\W*(?:$|and\b)/i.test(next.rest))
          break;
        ids.push(...next.target.ids);
        more = next.rest;
      }
      return heal(ids);
    }
    const hurt = party.filter((member) => member.hurt);
    if (isForMany && (target !== 'pronoun' || hurt.length)) {
      return heal((hurt.length ? hurt : party.slice(0, 1)).map((member) => member.id));
    }
    const mentionedIn = (words: string): PartyName[] =>
      party
        .slice(1)
        .filter(({ name }) =>
          wordsOf(name).some((word) => word.length > 2 && wordsOf(words).includes(word)),
        );
    if (target === 'pronoun') {
      const others = party.slice(1);
      const mentioned = mentionedIn(said);
      if (mentioned.length === 1) return heal([mentioned[0].id]);
      const hurtOthers = others.filter((member) => member.hurt);
      const candidates = mentioned.length ? mentioned : hurtOthers.length ? hurtOthers : others;
      if (SOMEBODY_ELSE.test(said)) {
        return hurtOthers.length ? unclear('who') : outside;
      }
      if (!candidates.length) return outside;
      return candidates.length === 1 ? heal([candidates[0].id]) : unclear('who');
    }
    // "I walk over to Bram and cast Cure Wounds."
    const beside = target ? [] : mentionedIn(before);
    if (beside.length === 1) return heal([beside[0].id]);
    // Nobody named, or "the party" with a spell for one: the only one who is hurt, as with the
    // sheet's button.
    if (hurt.length > 1 || SOMEBODY_ELSE.test(said)) return unclear('who');
    return heal([(hurt[0] ?? party[0]).id]);
  }
}
