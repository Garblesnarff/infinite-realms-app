/**
 * Reads the healing spells the player typed in a fight (#2271): "I cast Cure Wounds on Bram",
 * "I heal myself and attack the wolf".
 *
 * A slot is spent only when the words say that the player's hero casts or heals now, so a clause
 * has to START as such a declaration. Everything else (a question, a cry for help, a story about
 * the past) is not one, and words that do not say who is healed make the caller ask.
 */
import { collectEntityMentions } from './attack-pair.js';
import { playerAffirmedText, startsStrike } from './player-attack-input.js';
import { PLAYER_COMBAT_HEALING_SPELLS } from '../../../shared/player-combat-spells.js';
import { getSpellById } from '../data/spellData.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';

export interface DeclaredHeal {
  /** The spell the player named, or null for "I heal Bram". */
  spellId: string | null;
  /** Digest ids of the creatures to heal. Empty: the words do not say who, so the player is asked. */
  targetIds: string[];
  /** The slot the player named ("with a 2nd-level slot"), else null. */
  slotLevel: number | null;
}

export interface DeclaredHeals {
  heals: DeclaredHeal[];
  /** The player's other words, for an attack beside the spell. */
  rest: string;
  /** An attack stands before the first healing spell in the message. */
  strikeFirst: boolean;
}

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const ORDINAL_WORDS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
];
const LEVEL = String.raw`(?:(?:[1-9](?:st|nd|rd|th)|${ORDINAL_WORDS.join('|')})[- ]level|(?:level|lvl)[- ]?(?:[1-9]|${NUMBER_WORDS.join('|')}))`;

/** Longest name first: "Mass Healing Word" is not "Healing Word". */
const SPELL_NAME = `(?:${[...PLAYER_COMBAT_HEALING_SPELLS]
  .map((spell) => spell.name.toLowerCase().replace(/ /g, '\\s+'))
  .sort((a, b) => b.length - a.length)
  .join('|')})`;
const spellIdOf = (name: string): string =>
  PLAYER_COMBAT_HEALING_SPELLS.find(
    (spell) => spell.name.toLowerCase() === name.toLowerCase().replace(/\s+/g, ' '),
  )!.id;

const start = (pattern: string): RegExp => new RegExp(`^(?:${pattern})`, 'i');

const LEAD = start(
  String.raw`(?:and|so|ok|okay|yes|now|then|next|first|also|finally|again|please|\w+ly|(?:as|with|for)\s+(?:an?|my)\s+(?:bonus\s+)?action|on\s+my\s+turn|this\s+turn)\b[\s,]*`,
);
const SUBJECT = start(String.raw`(?:i'll|i'm|i'd(?=\s+(?:like|love)\b)|i(?!'d)|let\s+me)\b\s*`);
const AUXILIARY = start(
  String.raw`(?:will|shall|am|would(?=\s+(?:like|love)\b)|do|must|also|then|now|first|again|instead|(?:like|love|want|wish|going|try|trying|attempt|choose|decide|have|need)\s+to|gonna|\w+ly)\b\s*`,
);
/** "I use a 2nd-level slot to", "I spend my bonus action to". */
const PAYMENT = start(
  String.raw`(?:us(?:e|ing)|spend(?:ing)?|burn(?:ing)?|tak(?:e|ing)|expend(?:ing)?)\s+(?:an?|my|the|one)\s+[^,]{0,40}?\b(?:slot|action|turn|magic|power)\s+(?:to|for|on)\s+`,
);
/** "I kneel down to", "I reach out to". */
const MOTION = start(
  String.raw`(?:kneel|reach|step|move|run|rush|hurry|turn|bend|lean|stoop|go|walk|crouch|stop|stretch|raise|lift)\b[^,]{0,60}?\s+to\s+(?=(?:cast|heal|use)\b)`,
);
const CAST = start(String.raw`(?:upcast|cast|use)(?:ing)?\s+|using\s+`);
const HEAL = start(String.raw`heal(ing)?\b\s*(?:up\b\s*)?`);
/** "Cure Wounds at 2nd level on Bram": the slot, or a "quickly", before the target. */
const AT_LEVEL = start(
  String.raw`(?:(?:at|with|using)\s+(?:(?:an?|my)\s+)?${LEVEL}(?:\s+(?:spell\s+)?slot)?|\w+ly)\b\s*`,
);
const DETERMINER = start(String.raw`(?:an?|my|the|another|one)\s+`);
const SPELL = start(String.raw`(${SPELL_NAME})\b\s*(?:spell\b\s*)?`);
const ANY_HEALING = start(
  String.raw`(?:heal|healing(?:\s+(?:spell|magic))?)(?=\s+(?:on|upon|for|to)\b|\s*$)\s*`,
);
const PREPOSITION = start(
  String.raw`(?:(?:on|upon|onto|for|to|over)|at(?!\s+(?:${LEVEL}|once)))\s+`,
);
/** Where the words about the target end. */
const TAIL =
  /(?:^|\s+)(?:with|using|via|as|at|from|again|now|please|immediately|right\s+(?:now|away)|before|after|while|so|because|in|by|to|until|through|since|instead|rather)\b/i;
/** Words after the spell that say nothing about who it is for. */
const PLAIN_TAIL =
  /^\s*(?:$|(?:with|using|as|at|from|again|now|please|immediately|right\s+(?:now|away))\b)/i;
const NAMED_IN_TAIL = new RegExp(
  String.raw`\b(?:with|using|via|through|by\s+(?:casting|using))\s+(?:(?:an?|my|the|another)\s+)?(?:${LEVEL}\s+)?(${SPELL_NAME})\b`,
  'i',
);
/** Another healing spell, which has no rule in a fight: not one of ours. */
const OTHER_SPELL =
  /\b(?:mass\s+cure\s+wounds|prayer\s+of\s+healing|goodberr\w*|regenerat\w*|lesser\s+restoration|aid)\b/i;
/** Healing that is not a spell has its own path (Lay on Hands, a potion, Second Wind). */
const NOT_A_SPELL =
  /\b(?:potion|lay(?:ing)?\s+(?:on|my)\s+(?:\w+\s+)?hands?|second\s+wind|kit|bandage\w*|medicine|herbs?|drink\w*|salve|poultice|rest(?:ing)?|scroll|wand)\b/i;
/** "I tell Mercy to step up and heal Bram": what follows is Mercy's to do. */
const SOMEBODY_ELSE =
  /\b(?:ask|tell|told|beg|order|urge|command|instruct|convince|want|wait|shout|yell|call|signal|motion|need)\w*\s+\S.*?\sto\s+\w|\b(?:let(?!\s+me\b)|watch|see|hear|imagine|dream)\w*\b/i;
const NOT_NOW =
  /\b(?:yesterday|earlier|already|ago|previously|used\s+to|last\s+(?:turn|round|night|time|week|day|fight|battle)|when(?:ever)?|as\s+soon\s+as|once\s+(?:i|he|she|it|the|they|we)|next\s+(?:turn|round|time)|later|tomorrow)\b/i;

const WOUND = String.raw`(?:wounds?|injur(?:y|ies)|cuts?|bruises?|burns?|bites?|scratch(?:es)?|arm|leg|hand|shoulder|chest|side|head|body|hit\s+points|hp|health)`;
const OWN_WOUNDS = new RegExp(
  String.raw`^(my|his|her|their|your|its)\s+(?:\w+\s+){0,3}${WOUND}$`,
  'i',
);
const WOUNDS_OF_NAME = new RegExp(String.raw`^(.+?)(?:'s|s')\s+(?:\w+\s+){0,3}${WOUND}$`, 'i');
const SELF = /^(?:myself|me|self)$/i;
const PRONOUN = /^(?:him|her|them|you|ya|he|she)$/i;
const EVERYBODY =
  /^(?:us|(?:all|both)\s+of\s+us|all|everyone|everybody|(?:the|my|our)\s+(?:whole\s+|entire\s+)?(?:party|group|team)|ourselves)$/i;
const FRIEND = /^(?:my|our|the)\s+(?:\w+\s+)?(?:friend|ally|companion|comrade|partner|teammate)$/i;
const FRIENDS =
  /^(?:my|our|the)\s+(?:\w+\s+)?(?:friends|allies|companions|comrades|partners|teammates|others)$/i;
const OWN_SUBJECT = /^(?:\w+ly\s+|and\s+|then\s+)?i\b/i;
const NAME_FILLER = new Set(['the', 'of', 'and', 'von', 'van', 'sir', 'lady', 'lord', 'captain']);
/** Other things a hero does: "I heal Bram and step back" names one creature. */
const OTHER_ACTION =
  /^(?:i|then|cast|use|heal|step|move|run|walk|back|retreat|hide|dodge|duck|dash|disengage|pray|shout|yell|call|say|tell|ask|help|pull|drag|carry|stand|draw|raise|lift|take|get|look|wait|go|keep|stay|turn|fall|ready|hold|drop|pick|open|close|grab|push|shove|search|whisper|smile|nod|kneel|return|continue|block|protect|guard|defend|cover|watch|try|end)\b/i;

const levelIn = (text: string): number | null => {
  const word = new RegExp(String.raw`\b${LEVEL}\b`, 'i').exec(text)?.[0].toLowerCase();
  if (!word) return null;
  const digit = /[1-9]/.exec(word);
  if (digit) return Number(digit[0]);
  const parts = word.split(/[- ]/);
  const at = Math.max(
    ...parts.map((part) => Math.max(ORDINAL_WORDS.indexOf(part), NUMBER_WORDS.indexOf(part))),
  );
  return at < 0 ? null : at + 1;
};

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

interface Board {
  digest: TacticalDigest;
  actor: DigestEntity;
  others: DigestEntity[];
}

/** The creatures these words name on the board. */
function mentioned(text: string, { digest, actor, others }: Board): string[] {
  const said = new Set(wordsOf(text));
  // "Bram" is enough for "Bram Stone".
  const byWord = [actor, ...others].filter((entity) =>
    wordsOf(entity.name ?? entity.id).some(
      (word) => word.length > 2 && !NAME_FILLER.has(word) && said.has(word),
    ),
  );
  return [
    ...new Set([
      ...collectEntityMentions(digest, text).flatMap((mention) => mention.ids),
      ...byWord.map((entity) => entity.id),
    ]),
  ];
}

/** Who one name, pronoun or "my wounds" is. Null: nobody we can be sure of. */
function whoIs(words: string, board: Board, before: string): string[] | null {
  const text = words.trim();
  const { actor, others } = board;
  if (SELF.test(text)) return [actor.id];
  if (EVERYBODY.test(text)) return [actor.id, ...others.map((entity) => entity.id)];
  if (FRIENDS.test(text)) return others.length ? others.map((entity) => entity.id) : null;
  if (FRIEND.test(text)) return others.length === 1 ? [others[0].id] : null;
  const owner = OWN_WOUNDS.exec(text)?.[1].toLowerCase();
  if (owner === 'my') return [actor.id];
  if (owner || PRONOUN.test(text)) {
    // The last creature the player named before the pronoun, else the only companion.
    const named = mentioned(before, board).filter((id) => id !== actor.id);
    if (named.length) {
      return named.length === 1 && others.some((entity) => entity.id === named[0]) ? named : null;
    }
    return others.length === 1 ? [others[0].id] : null;
  }
  const possessor = WOUNDS_OF_NAME.exec(text)?.[1];
  // "Bram's brother" is not Bram, and "my wolf" is not the wolf that attacks.
  if (!possessor && /(?:'s|s')\s+\w/.test(text)) return null;
  const ids = mentioned(possessor ?? text, board);
  if (ids.length !== 1) return null;
  const isFriend = ids[0] === actor.id || others.some((entity) => entity.id === ids[0]);
  return isFriend || !/^my\b/i.test(text) ? ids : null;
}

/** Everybody the phrase names, or null when one of them is not known. */
function targetsIn(phrase: string, board: Board, before: string): string[] | null {
  const ids: string[] = [];
  for (const part of phrase.split(/\s*(?:,|&|\band\b)\s*/i)) {
    if (!part || OTHER_ACTION.test(part)) continue;
    const who = whoIs(part, board, before);
    if (!who) return null;
    ids.push(...who);
  }
  return ids.length ? [...new Set(ids)] : null;
}

interface ReadClause extends DeclaredHeal {
  /** The clause names its target itself, so names after a comma belong to it. */
  names: boolean;
}

/** One clause that declares a healing spell now, or null. */
function readClause(clause: string, board: Board, before: string): ReadClause | null {
  let text = clause.trim();
  const eat = (pattern: RegExp): RegExpExecArray | null => {
    const match = pattern.exec(text);
    if (match) text = text.slice(match[0].length);
    return match;
  };
  // "On Bram I cast Cure Wounds": the target stands first.
  const fronted = eat(/^(?:on|for)\s+(?=(.{1,40}?),?\s+i\b)/i)?.[1];
  if (fronted) text = text.slice(fronted.length).replace(/^,?\s+/, '');
  while (eat(LEAD));
  const subject = !!eat(SUBJECT);
  while (eat(AUXILIARY));
  eat(PAYMENT);
  const motion = eat(MOTION)?.[0];

  let spellId: string | null = null;
  let phrase = fronted ?? '';
  let healingAsNoun = false;
  if (eat(CAST)) {
    const inverted = new RegExp(
      String.raw`^(?:on|upon)\s+(.{1,40}?)\s+(?:(?:an?|the|my)\s+)?(?:${LEVEL}\s+)?(?=${SPELL_NAME}\b)`,
      'i',
    ).exec(text);
    if (inverted) {
      phrase = inverted[1];
      text = text.slice(inverted[0].length);
    }
    eat(DETERMINER);
    eat(start(String.raw`${LEVEL}\s+`));
    const named = eat(SPELL);
    if (named) spellId = spellIdOf(named[1]);
    else if (!eat(ANY_HEALING)) return null;
  } else {
    // The spell's name first: "Healing Word" also starts like "healing Bram".
    const named = eat(SPELL);
    if (named) {
      spellId = spellIdOf(named[1]);
      // "Cure Wounds is a good spell" is talk.
      if (!PREPOSITION.test(text) && !PLAIN_TAIL.test(text)) return null;
    } else {
      const heal = eat(HEAL);
      if (!heal) return null;
      healingAsNoun = !!heal[1] && !subject;
    }
  }

  while (eat(AT_LEVEL));
  eat(PREPOSITION);
  const tailAt = TAIL.exec(text)?.index ?? text.length;
  const tail = text.slice(tailAt);
  phrase ||= text.slice(0, tailAt).trim();
  spellId ??= NAMED_IN_TAIL.exec(tail)?.[1] ? spellIdOf(NAMED_IN_TAIL.exec(tail)![1]) : null;
  if (!spellId && OTHER_SPELL.test(clause)) return null;

  // "Heal me!" and "I turn to Bram to heal me" ask somebody else.
  if (/^me$/i.test(phrase) && (!subject || motion) && (!spellId || motion)) return null;

  const slotLevel = levelIn(clause);
  const most = spellId ? (getSpellById(spellId)?.healingTargets ?? 1) : 1;
  const answer = (targetIds: string[] | null): ReadClause => ({
    spellId,
    slotLevel,
    names: !!phrase,
    targetIds: targetIds && targetIds.length <= most ? targetIds : [],
  });
  if (phrase) {
    const targets = targetsIn(phrase, board, `${before} ${motion ?? ''}`);
    return !targets && healingAsNoun ? null : answer(targets);
  }
  if (healingAsNoun) return null;
  if (!PLAIN_TAIL.test(tail)) return answer(null);
  if (most > 1) {
    return answer([board.actor.id, ...board.others.map((entity) => entity.id)].slice(0, most));
  }
  return answer(board.others.length ? null : [board.actor.id]);
}

/** The clauses of one sentence. "and" ends one only before the next thing the hero does. */
function clausesIn(sentence: string): string[] {
  const parts = sentence.split(/\s*[,|]\s*|\s+(?:but|then|while)\s+|\s+(and)\s+/i);
  const clauses: string[] = [];
  let joins = false;
  for (const part of parts) {
    if (part === undefined) {
      joins = false;
    } else if (/^and$/i.test(part)) {
      joins = true;
    } else if (joins && clauses.length && !OTHER_ACTION.test(part) && !startsStrike(part)) {
      clauses[clauses.length - 1] += ` and ${part}`;
      joins = false;
    } else if (part.trim()) {
      clauses.push(part.trim());
      joins = false;
    }
  }
  return clauses;
}

export function readDeclaredHeals(
  playerInput: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): DeclaredHeals | null {
  const board: Board = {
    digest,
    actor,
    others: [...digest.entities.values()].filter(
      (entity) => entity.id !== actor.id && !actor.relations.has(entity.id),
    ),
  };
  const spoken = playerInput
    .replace(/[’‘]/g, "'")
    .replace(/["“][^"”]*["”]/g, ' ')
    .replace(/(^|\s)'[^']{2,}'(?=[\s.,!?]|$)/g, '$1 ')
    .replace(/\b(mr|mrs|ms|dr|st|prof|capt|sgt|lt|col|gen)\./gi, '$1')
    // "I cast Cure Wounds, on Bram" and "On Bram, I cast Cure Wounds" are one clause.
    .replace(/,\s+(?=(?:on|upon)\s)/gi, ' ')
    .replace(/((?:^|[.!?]\s*)on\s+[^,.!?]{1,40}),\s+(?=i\b)/gi, '$1 ');
  // The hero in the third person: "Adda casts Cure Wounds on Bram".
  const heroName = wordsOf(actor.name ?? actor.id).filter((word) => !NAME_FILLER.has(word))[0];
  const text = playerAffirmedText(
    heroName
      ? spoken.replace(
          new RegExp(
            String.raw`(^|[.!?,]\s*)(?:the\s+)?${heroName}(?:\s+\w+)?\s+(cast|heal|use)s\b`,
            'gi',
          ),
          '$1I $2',
        )
      : spoken,
  );
  if (!text.trim()) return null;

  const heals: ReadClause[] = [];
  const rest: string[] = [];
  let strikeFirst = false;
  let before = '';
  let slotBeside: number | null = null;
  const pieces = text.split(/([.!?;\n]+)/);
  for (let index = 0; index < pieces.length; index += 2) {
    const end = pieces[index + 1] ?? '.';
    const isQuestion = end.includes('?');
    const clauses = clausesIn(pieces[index]);
    const isPlan = NOT_NOW.test(pieces[index]);
    // "Mercy, heal Bram!" is an order to Mercy.
    const calls = clauses.some(
      (clause) =>
        !SPELL.test(clause) &&
        /^(?:[A-Z][\w'-]*|someone|somebody|anyone|cleric|healer|help|please)$/.test(clause),
    );
    const others: string[] = [];
    let previous: ReadClause | null = null;
    let orders = false;
    for (const clause of clauses) {
      const heal: ReadClause | null =
        isQuestion || isPlan || ((calls || orders) && !OWN_SUBJECT.test(clause))
          ? null
          : readClause(clause, board, before);
      const isOwn = heal && !NOT_A_SPELL.test(heal.spellId ? clause : text);
      if (isOwn) {
        const same = heals.find(
          (known) =>
            known.targetIds.join() === heal.targetIds.join() &&
            (!known.spellId || !heal.spellId || known.spellId === heal.spellId),
        );
        if (same) {
          same.spellId ??= heal.spellId;
          same.slotLevel ??= heal.slotLevel;
        } else {
          heals.push(heal);
        }
        previous = same ?? heal;
      } else {
        // "... on Bram, Mercy and myself": more names for the spell before the comma.
        const more: string[] | null =
          previous?.names && !startsStrike(clause) && !OTHER_ACTION.test(clause)
            ? targetsIn(clause, board, before)
            : null;
        if (previous && more) {
          const all: string[] = [...new Set([...previous.targetIds, ...more])];
          const most = previous.spellId ? (getSpellById(previous.spellId)?.healingTargets ?? 1) : 1;
          previous.targetIds = previous.targetIds.length && all.length <= most ? all : [];
        } else {
          previous = null;
          if (!heals.length && !isQuestion && startsStrike(clause)) strikeFirst = true;
          if (/^(?:at|with|using)\b|\bslot\b/i.test(clause)) slotBeside ??= levelIn(clause);
          others.push(clause);
        }
      }
      before += ` ${clause}`;
      orders = SOMEBODY_ELSE.test(clause) || (orders && !OWN_SUBJECT.test(clause));
    }
    if (others.length) rest.push(`${others.join(', ')}${isQuestion ? '?' : '.'}`);
  }
  if (!heals.length) return null;
  if (heals.length === 1) heals[0].slotLevel ??= slotBeside;
  return {
    heals: heals.map(({ spellId, targetIds, slotLevel }) => ({ spellId, targetIds, slotLevel })),
    rest: rest.join(' '),
    strikeFirst,
  };
}

/**
 * The spell for "I heal Bram". A touch spell for a creature within reach heals more; Healing Word
 * goes farther and leaves the Action, so it is the one beside an attack.
 */
export function chooseHealingSpell(
  heldSpells: readonly string[],
  actor: DigestEntity,
  target: DigestEntity | undefined,
  besideStrike: boolean,
): string | null {
  const single = heldSpells.filter((id) => (getSpellById(id)?.healingTargets ?? 1) === 1);
  const far = target
    ? Math.max(Math.abs(actor.x - target.x), Math.abs(actor.y - target.y)) * 5 > 5
    : false;
  const wantsTouch = !far && !besideStrike;
  return (
    single.find((id) => (getSpellById(id)?.range.toLowerCase() === 'touch') === wantsTouch) ??
    single[0] ??
    heldSpells[0] ??
    null
  );
}
