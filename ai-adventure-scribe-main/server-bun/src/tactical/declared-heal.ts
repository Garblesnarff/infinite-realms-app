/**
 * Reads a healing spell the player typed in a fight (#2271): "I cast Cure Wounds on Bram",
 * "I heal myself". Only the player's own words count, so the model never picks who is healed.
 */
import { collectEntityMentions } from './attack-pair.js';
import { clausesOf, playerAffirmedText } from './player-attack-input.js';
import { PLAYER_COMBAT_HEALING_SPELLS } from '../../../shared/player-combat-spells.js';
import { getSpellById } from '../data/spellData.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';

export interface DeclaredHeal {
  spellId: string;
  /** Digest ids of the creatures to heal. Empty: the words do not say who, so the player is asked. */
  targetIds: string[];
  /** The slot the player named ("with a 2nd-level slot"), else null. */
  slotLevel: number | null;
  /** The player's other words, for an attack beside the spell. */
  rest: string;
}

/** Longest name first: "Mass Healing Word" is not "Healing Word". */
const HEALING_SPELLS = [...PLAYER_COMBAT_HEALING_SPELLS].sort(
  (a, b) => b.name.length - a.name.length,
);

const CAST = /\b(?:cast|casting|use|using|say|speak)\s+/gi;
const HEAL = /\bheal(?:ing)?\s+(?=\w)/i;
/** Another creature casts it, or the player only talks about it. */
const NOT_THE_PLAYER =
  /\b(?:ask|tell|told|beg|order|urge|let|watch|see|hear|wait|hope|have|make|get|need)\w*\b|\bwant\w*\s+(?!to\b)/i;
/** Healing that is not a spell has its own path (Lay on Hands, a potion, Second Wind). */
const NOT_A_SPELL =
  /\b(?:potion|lay(?:ing)?\s+(?:on|my)\s+hands?|second\s+wind|kit|bandage\w*|medicine|herbs?|drink\w*|salve|rest\w*)\b/i;
const SELF = /\b(?:myself|me|my|mine|self)\b/i;
const OTHER_PRONOUN = /\b(?:him|her|them|it)\b/i;
const SLOT = /\b([1-9])(?:st|nd|rd|th)[- ]level\b|\blevel[- ]([1-9])\b/i;
const NAME_FILLER = new Set(['the', 'of', 'and', 'von', 'van', 'sir', 'lady', 'lord', 'captain']);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The healing cast in one clause: the spell it names (null for "I heal ...") and the words after. */
function healIn(clause: string): { spellId: string | null; after: string } | null {
  for (const cast of clause.matchAll(CAST)) {
    if (NOT_THE_PLAYER.test(clause.slice(0, cast.index))) continue;
    const object = clause
      .slice(cast.index + cast[0].length)
      .replace(/^(?:an?|my|the|another)\s+(?:spell\s+)?/i, '')
      .replace(/^(?:[1-9]\w\w[- ]level|level[- ][1-9])\s+/i, '');
    const spell = HEALING_SPELLS.find((candidate) =>
      new RegExp(`^${candidate.name.replace(/ /g, '\\s+')}\\b`, 'i').test(object),
    );
    if (spell) return { spellId: spell.id, after: object.slice(spell.name.length) };
  }
  const heal = HEAL.exec(clause);
  if (!heal || NOT_A_SPELL.test(clause) || NOT_THE_PLAYER.test(clause.slice(0, heal.index)))
    return null;
  // "I cast a healing word" is above; "a healing light" and "the healing pool" are things.
  if (/\b(?:an?|the|my|this|that|some)\s+$/i.test(clause.slice(0, heal.index))) return null;
  return { spellId: null, after: clause.slice(heal.index + heal[0].length) };
}

function targetsOf(
  after: string,
  digest: TacticalDigest,
  actor: DigestEntity,
  most: number,
): string[] {
  const party = [...digest.entities.values()].filter((entity) => !actor.relations.has(entity.id));
  const mentions = collectEntityMentions(digest, after);
  if (mentions.some((mention) => mention.ids.length > 1)) return [];
  const said = new Set(wordsOf(after));
  // "Bram" is enough for "Bram Stone": a word of a party member's name, when one member has it.
  const byWord = party.filter((entity) =>
    wordsOf(entity.name ?? entity.id).some(
      (word) => word.length > 2 && !NAME_FILLER.has(word) && said.has(word),
    ),
  );
  const named = [...new Set([...mentions.flatMap((m) => m.ids), ...byWord.map((e) => e.id)])];
  if (SELF.test(after) && !named.includes(actor.id)) named.push(actor.id);
  if (named.length) return named.length <= most ? named : [];
  if (most > 1) return party.slice(0, most).map((entity) => entity.id);
  const others = party.filter((entity) => entity.id !== actor.id);
  if (OTHER_PRONOUN.test(after)) return others.length === 1 ? [others[0].id] : [];
  return others.length ? [] : [actor.id];
}

const feetBetween = (a: DigestEntity, b: DigestEntity | undefined): number =>
  b ? Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * 5 : 0;

export function readDeclaredHeal(
  playerInput: string,
  digest: TacticalDigest,
  actor: DigestEntity,
  heldSpells: readonly string[],
): DeclaredHeal | null {
  // The sheet's Cast button names its target on the client.
  if (/\[spell_id=/i.test(playerInput)) return null;
  const clauses = clausesOf(playerAffirmedText(playerInput));
  for (const { text, question } of clauses) {
    if (question) continue;
    const heal = healIn(text);
    if (!heal) continue;
    const single = heldSpells.filter((id) => (getSpellById(id)?.healingTargets ?? 1) === 1);
    if (!heal.spellId && !single.length) continue;
    const most = heal.spellId ? (getSpellById(heal.spellId)?.healingTargets ?? 1) : 1;
    const targetIds = targetsOf(heal.after, digest, actor, most);
    const far = feetBetween(actor, digest.entities.get(targetIds[0] ?? '')) > 5;
    const spellId =
      heal.spellId ??
      single.find((id) => (getSpellById(id)?.range.toLowerCase() === 'touch') !== far) ??
      single[0];
    const slot = SLOT.exec(text);
    return {
      spellId,
      targetIds,
      slotLevel: slot ? Number(slot[1] ?? slot[2]) : null,
      rest: clauses
        .filter((clause) => clause.text !== text)
        .map((clause) => clause.text)
        .join('. '),
    };
  }
  return null;
}
