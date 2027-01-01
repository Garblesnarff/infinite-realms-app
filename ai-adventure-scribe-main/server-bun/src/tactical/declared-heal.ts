/**
 * Reads the one healing spell the player typed in a fight (#2271).
 *
 * A slot is spent only when this small form explains EVERY word of the sentence:
 *
 *   ["as my bonus action"] "I cast" <healing spell> or "I heal", [level or slot], "on" <one name
 *   on the board> or "myself", and beside it an attack or a plain move.
 *
 * Any word the form does not know makes the caller ask. Do not add patterns for more ways to say
 * it: a sentence that is not read costs the player nothing, a sentence read wrongly costs a slot.
 */
import { isDeadName, resolveDigestEntity } from './digest-parse.js';
import { playerAffirmedText, startsStrike } from './player-attack-input.js';
import { PLAYER_COMBAT_HEALING_SPELLS } from '../../../shared/player-combat-spells.js';
import { findPlayerCombatSpellInText, getSpellById } from '../data/spellData.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';

type ActionCost = 'action' | 'bonus';

export interface DeclaredHeal {
  /** The spell the player named, or null for "I heal Bram". */
  spellId: string | null;
  /** Digest ids of the creatures to heal. Empty: the player named nobody. */
  targetIds: string[];
  /** The level the player named, else null. */
  slotLevel: number | null;
  /** What the player pays with, when the words say so. */
  cost: ActionCost | null;
}

export interface DeclaredHeals {
  /** Null: the player wants to heal, but the form does not explain the words. */
  heal: DeclaredHeal | null;
  /** The player's other words, for an attack beside the spell. */
  rest: string;
  /** Words of the rest that are not read as an attack or a move. */
  hasUnread: boolean;
  /** An attack stands before the healing spell. */
  strikeFirst: boolean;
}

const LEVEL_WORDS = [
  ['1', '1st', 'one', 'first'],
  ['2', '2nd', 'two', 'second'],
  ['3', '3rd', 'three', 'third'],
  ['4', '4th', 'four', 'fourth'],
  ['5', '5th', 'five', 'fifth'],
  ['6', '6th', 'six', 'sixth'],
  ['7', '7th', 'seven', 'seventh'],
  ['8', '8th', 'eight', 'eighth'],
  ['9', '9th', 'nine', 'ninth'],
];
const levelOf = (word: string): number =>
  LEVEL_WORDS.findIndex((words) => words.includes(word.toLowerCase())) + 1;
const N = `(${LEVEL_WORDS.flat().join('|')})`;
const NTH_LEVEL = `${N}[- ]level`;

/** Longest name first: "Mass Healing Word" is not "Healing Word". */
const SPELL = `(${[...PLAYER_COMBAT_HEALING_SPELLS]
  .map((spell) => spell.name.toLowerCase())
  .sort((a, b) => b.length - a.length)
  .join('|')})(?: spell)?`;
const spellIdOf = (name: string): string =>
  PLAYER_COMBAT_HEALING_SPELLS.find((spell) => spell.name.toLowerCase() === name.toLowerCase())!.id;

const at = (pattern: string): RegExp => new RegExp(`^(?:${pattern})(?![\\w'-]) ?`, 'i');
const A = '(?:an? |my |the )?';
const FIRST_WORD = at('then|now|first');
const PAYS = [
  at('(?:as|with|for|using) (?:an? |my )(bonus )?action'),
  /^(?:my )?(bonus )?action: ?/i,
  at('(?:i )?use my (bonus )?action to(?= )'),
];
const SPENDS_SLOT = at(`(?:i )?use (?:an? |my )${NTH_LEVEL}(?: spell)? slot to(?= )`);
const SUBJECT = at("i(?:'ll| will)?");
const CAST_SPELL = at(`(?:up)?cast ${A}(?:${NTH_LEVEL} )?${SPELL}`);
const BARE_SPELL = at(SPELL);
const HEAL = at('heal');
const WITH_SPELL = at(`(?:with|using) ${A}(?:${NTH_LEVEL} )?${SPELL}`);
const LEVEL = [
  at(`(?:(?:at|as|with|using) )?${A}${NTH_LEVEL}(?: spell)?(?: slot)?`),
  at(`(?:at )?level ${N}`),
];
const SLOT_AT_END = new RegExp(
  `,? (?:(?:at|as|with|using) ${A}${NTH_LEVEL}(?: spell)?(?: slot)?|(?:at )?level ${N})$`,
  'i',
);
const NAME = "([^,]{1,60}?)(?= (?:as|at|with|for|using|level)(?![\\w'-])|$) ?";
const HEALED = new RegExp(`^${NAME}`, 'i');
const ON = new RegExp(`^on ${NAME}`, 'i');

/** The hero's wish to heal, in whatever words: read by the form above, or asked about. */
const WANTS_HEAL = new RegExp(
  String.raw`\bi(?:'ll|'m)? (?!(?:would|can|used)\b)(?:\S+ ){0,2}?(?:(?:up)?cast\b.*\b(?:heal\w*|cure wounds)|heal)\b`,
  'i',
);
const BARE_HEAL = new RegExp(
  `^(?:(?:up)?cast ${A}(?:${NTH_LEVEL} )?)?(?:${SPELL}|heal(?! me| us))\\b`,
  'i',
);
const MOVE =
  /^(?:i(?:'ll| will)? )?(?:move|step|run|walk|rush|hurry|go|kneel|crouch)(?: (?:up|over|back|down|away|forward|closer))*(?: (?:to|toward|towards|by|beside|behind|near|next to) (.{1,60}))?$/i;
/** Another sentence that may take the spell back or put it off. It only ever makes us ask. */
const SECOND_THOUGHT =
  /\b(?:wait|actually|never ?mind|instead|rather|kidding|undo|if|unless|when|until|next|later|last|plan)\b/i;

interface Board {
  digest: TacticalDigest;
  actor: DigestEntity;
  /** Everybody on the board who is not the hero's enemy. */
  party: DigestEntity[];
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The one creature with this name on the board: "Bram", "Bram Stone", "the wolf". */
function named(name: string, { digest }: Board): DigestEntity | null {
  if (/^(?:the|an?)$/i.test(name)) return null;
  // Dutch is dead: the words are his name, and not a part of Captain Dutch's (#2253).
  if (isDeadName(digest, name)) return null;
  const exact = resolveDigestEntity(digest, name);
  if (exact) return exact;
  // "Aldric" is Brother Aldric.
  const said = wordsOf(name.replace(/^the /i, ''));
  if (!said.length) return null;
  const matches = [...digest.entities.values()].filter((entity) => {
    const words = wordsOf(entity.name ?? entity.id);
    return said.every((word) => words.includes(word));
  });
  return matches.length === 1 ? matches[0] : null;
}

const isKnownMove = (move: RegExpExecArray | null, board: Board): boolean =>
  !!move && (!move[1] || !!named(move[1], board));

/** "step back", "I run to Bram": the hero moves, and nothing else is said. */
export const isPlainMove = (words: string): boolean => {
  const move = MOVE.exec(words);
  return !!move && !move[1];
};

/** "... with a 2nd-level slot" at the end of a cast: the level, and the words before it. */
export function readSlotAtEnd(words: string): { rest: string; slotLevel: number | null } {
  const slot = SLOT_AT_END.exec(words);
  return slot
    ? { rest: words.slice(0, slot.index), slotLevel: levelOf(slot[1] ?? slot[2]) }
    : { rest: words, slotLevel: null };
}

/** The healing spell a clause declares, when the form explains every word of it. */
function readHeal(clause: string, board: Board, mayOmitSubject: boolean): DeclaredHeal | null {
  let text = clause.replace(FIRST_WORD, '');
  const eat = (...patterns: RegExp[]): RegExpExecArray | null => {
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (!match) continue;
      text = text.slice(match[0].length);
      return match;
    }
    return null;
  };
  const targets: DigestEntity[] = [];
  const levels: string[] = [];
  const costs: ActionCost[] = [];
  const readCost = (): boolean => {
    const match = eat(...PAYS);
    if (match) costs.push(match[1] ? 'bonus' : 'action');
    return !!match;
  };
  const readTarget = (pattern: RegExp, self: RegExp): boolean => {
    const name = eat(pattern)?.[1];
    const target = name ? (self.test(name) ? board.actor : named(name, board)) : null;
    if (target) targets.push(target);
    return !!target;
  };

  const isOwn = mayOmitSubject || /^i\b/i.test(text);
  const slot = eat(SPENDS_SLOT);
  if (slot) levels.push(slot[1]);
  else readCost();
  if (!eat(SUBJECT) && !isOwn) return null;
  const cast = eat(CAST_SPELL);
  if (cast?.[1]) levels.push(cast[1]);
  let spell = cast?.[2] ?? eat(BARE_SPELL)?.[1];
  // "I heal me" is no way to say it, and "heal me" is a cry for help.
  if (!spell && !(eat(HEAL) && readTarget(HEALED, /^myself$/i))) return null;
  while (text) {
    const withSpell = spell ? null : eat(WITH_SPELL);
    const level = withSpell ? withSpell[1] : eat(...LEVEL)?.[1];
    if (level) levels.push(level);
    if (withSpell) spell = withSpell[2];
    else if (!level && !readCost() && (targets.length || !readTarget(ON, /^(?:myself|me)$/i))) {
      return null;
    }
  }
  if (levels.length > 1 || costs.length > 1) return null;

  const spellId = spell ? spellIdOf(spell) : null;
  const most = getSpellById(spellId ?? '')?.healingTargets ?? 1;
  // Nobody named: a group spell is for the whole party, and a hero alone heals themself.
  if (!targets.length && board.party.length <= most) targets.push(...board.party);
  return {
    spellId,
    targetIds: targets.map((entity) => entity.id),
    slotLevel: levels.length ? levelOf(levels[0]) : null,
    cost: costs[0] ?? null,
  };
}

/** The hero's attack in a clause, without the words about the action it takes; else null. */
function readStrike(clause: string): { text: string; cost: ActionCost | null } | null {
  const own = clause.replace(FIRST_WORD, '');
  const pays = PAYS.map((pattern) => pattern.exec(own)).find((match) => match);
  const text = pays ? own.slice(pays[0].length).replace(/^(?:i )?/i, 'I ') : own;
  const isStrike =
    startsStrike(text) || (/^(?:i )?cast /i.test(text) && !!findPlayerCombatSpellInText(text));
  if (!isStrike || playerAffirmedText(text) !== text) return null;
  return { text, cost: pays ? (pays[1] ? 'bonus' : 'action') : null };
}

export function readDeclaredHeals(
  playerInput: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): DeclaredHeals | null {
  const board: Board = {
    digest,
    actor,
    party: [...digest.entities.values()].filter((entity) => !actor.relations.has(entity.id)),
  };
  // Quoted words are somebody's speech. The mark that stays is a word the form does not know.
  const spoken = playerInput
    .replace(/[’‘]/g, "'")
    .replace(/["“”][^"“”]*(?:["“”]|$)/g, ' " ')
    .replace(/(^|[^\w])'(?=\w).*(?:'(?!\w)|$)/gs, '$1 " ')
    .replace(/\b(action),/gi, '$1');

  let heal: DeclaredHeal | null = null;
  let healText = '';
  let asks = false;
  let strikeFirst = false;
  let strikeCost: ActionCost | null = null;
  // "Mercy, heal Bram" is an order: a clause without "I" needs the hero's own clause before it.
  let isHeroSpeaking = true;
  const rest: string[] = [];
  const unread: string[] = [];
  const pieces = spoken.split(/([.!?;\n]+)/);
  for (let index = 0; index < pieces.length; index += 2) {
    const sentence = pieces[index].replace(/\s+/g, ' ').trim();
    if (!sentence) continue;
    const isQuestion = !!pieces[index + 1]?.includes('?');
    // A question, or a plan with an "if", declares nothing.
    if (isQuestion || !playerAffirmedText(sentence).trim()) {
      rest.push(`${sentence}${isQuestion ? '?' : '.'}`);
      unread.push(sentence);
      isHeroSpeaking = false;
      continue;
    }
    const parts = sentence.split(
      /( ?, ?(?:(?:and|then|but) )*| (?:and then|and|then|but|while) )/i,
    );
    const others: string[] = [];
    let healsHere = false;
    let unreadHere = false;
    for (let part = 0; part < parts.length; part += 2) {
      const clause = parts[part].trim();
      if (!clause) continue;
      // "I cast Cure Wounds on Bram, level 3", or a name with "and" in it.
      const longer = healsHere
        ? [`${healText} ${clause}`, `${healText}${parts[part - 1]}${clause}`].find((text) =>
            readHeal(text, board, true),
          )
        : undefined;
      const declared = readHeal(longer ?? clause, board, isHeroSpeaking || !!longer);
      if (declared) {
        // Two healing spells in one message: the player says which one comes first.
        asks ||= !!heal && !longer;
        heal = declared;
        healText = longer ?? clause;
        healsHere = true;
        isHeroSpeaking = true;
        continue;
      }
      const strike = readStrike(clause);
      others.push(strike?.text ?? clause);
      if (strike) {
        strikeFirst ||= !heal;
        strikeCost ??= strike.cost;
      }
      const move = MOVE.exec(clause);
      const isRead: boolean = strike
        ? isHeroSpeaking || /^i\b/i.test(strike.text)
        : isKnownMove(move, board);
      unreadHere ||= !isRead;
      asks ||=
        WANTS_HEAL.test(playerAffirmedText(clause)) ||
        (!isRead && BARE_HEAL.test(clause) && (isHeroSpeaking || /^i\b/i.test(sentence)));
      isHeroSpeaking = isRead;
    }
    // Every word of the sentence with the spell is read, or nothing is cast.
    asks ||= healsHere && unreadHere;
    if (others.length) rest.push(`${others.join(', ')}.`);
    if (unreadHere) unread.push(sentence);
  }
  if (!heal && !asks) return null;
  asks ||= unread.some((sentence) => SECOND_THOUGHT.test(sentence));
  // "I heal Bram and with my action I hit the goblin": the heal is the bonus action.
  if (heal && strikeCost) {
    asks ||= heal.cost === strikeCost;
    heal.cost ??= strikeCost === 'action' ? 'bonus' : 'action';
  }
  return {
    heal: asks ? null : heal,
    rest: rest.join(' '),
    hasUnread: !!unread.length,
    strikeFirst,
  };
}

/**
 * The spell that pays with what the player said: a named one, or for "I heal Bram" a touch spell
 * for a creature within reach, which heals more, else Healing Word. Null: no such spell, so ask.
 */
export function chooseHealingSpell(
  heldSpells: readonly string[],
  heal: DeclaredHeal,
  board: { digest: TacticalDigest; actor: DigestEntity },
  besideStrike: boolean,
): string | null {
  const cost = heal.cost ?? (besideStrike && !heal.spellId ? 'bonus' : null);
  const fits = (heal.spellId ? [heal.spellId] : heldSpells).filter((id) => {
    const spell = getSpellById(id);
    const isBonus = !!spell?.castingTime.toLowerCase().includes('bonus action');
    const paysRight = !cost || isBonus === (cost === 'bonus');
    return paysRight && (!!heal.spellId || (spell?.healingTargets ?? 1) === 1);
  });
  const target = board.digest.entities.get(heal.targetIds[0] ?? '');
  const isNear =
    !target ||
    Math.max(Math.abs(board.actor.x - target.x), Math.abs(board.actor.y - target.y)) <= 1;
  return (
    fits.find((id) => (getSpellById(id)?.range.toLowerCase() === 'touch') === isNear) ??
    fits[0] ??
    null
  );
}
