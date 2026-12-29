import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';

/** #2261: what a player's words ask of his own attack. The storyteller's action cannot say it. */
export interface TypedAttackRider {
  kind: 'reckless_attack' | 'divine_smite';
  /** The slot level that the player named for the Smite. */
  slotLevel?: number;
}

const SLOT_WORDS = ['first', 'second', 'third', 'fourth', 'fifth'];
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five'];

/**
 * The player says "smite" about later, about somebody else, or in speech. A Smite costs a slot and a
 * Reckless Attack helps his foes, so with one of these words the attack stays a plain one.
 */
const NOT_THIS_ATTACK =
  /\b(?:not|never|without|no|but|if|when|unless|until|before|after|later|instead|would|could|should|might|may|almost|save|saving|keep|hold|wait|tell|ask|order|beg|urge|shout|say|yell|cry|scream|whisper|pray|hope|wish|let|think|threaten|pretend)\b|n't\b|["“”?]/;
const LEAD = /^(?:then |and )?(?:i(?:'ll| will|'m going to| am going to| want to| try to)? )?/;
const STRIKE =
  '(?:attack|strike|hit|stab|slash|slice|swing|cut|chop|hack|cleave|smash|bash|lunge|charge|thrust|fight)';
const SPEND =
  '(?:(?:use|spend|burn|expend) (?:my |a |an |one )?[a-z0-9 -]{0,30}(?:slot|smite) (?:to |on |and ))?';
const SMITE = [
  new RegExp(`^${SPEND}(?:divine )?smite\\b`),
  new RegExp(
    `^${STRIKE}\\b.* (?:with|using) (?:a |my )?(?:[a-z0-9]+[ -]level |level [a-z0-9]+ )?(?:divine )?smite\\b`,
  ),
  /^(?:use|add) (?:a |my )?(?:divine )?smite\b/,
  /^(?:divine )?smiting\b/,
];
const RECKLESS = [
  new RegExp(`^recklessly ${STRIKE}\\b`),
  new RegExp(
    `^${STRIKE}\\b(?!.*\\b(?:as|while|who|which|that)\\b.*reckless).* recklessly(?: with\\b.*)?$`,
  ),
  new RegExp(`^${STRIKE} recklessly\\b`),
  /^(?:use|make) (?:a |my )?reckless attack\b/,
  new RegExp(`^${STRIKE}\\b.* (?:with|using) (?:a )?reckless attack\\b`),
];

/** "a second level slot", "a 2nd-level slot", "a level 2 slot", "a level two slot". */
function namedSlotLevel(text: string): number | undefined {
  const before =
    /\b(first|second|third|fourth|fifth|\d(?=(?:st|nd|rd|th)))(?:st|nd|rd|th)?[ -]level\b/;
  const after = /\blevel[ -](\d|one|two|three|four|five)\b/;
  const word = (before.exec(text) ?? after.exec(text))?.[1];
  if (!word) return undefined;
  return SLOT_WORDS.indexOf(word) + 1 || NUMBER_WORDS.indexOf(word) + 1 || Number(word);
}

export function readTypedAttackRider(message: string | undefined): TypedAttackRider | null {
  const text = (message ?? '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (NOT_THIS_ATTACK.test(text)) return null;
  const clauses = text
    .replace(/\brecklessly, i /, 'recklessly ')
    .split(/[.!;,]+ ?| and | then /)
    .map((clause) => clause.trim().replace(LEAD, '').trim());
  const says = (patterns: RegExp[]): boolean =>
    clauses.some((clause) => patterns.some((pattern) => pattern.test(clause)));
  if (says(SMITE)) {
    const slotLevel = namedSlotLevel(text);
    return { kind: 'divine_smite', ...(slotLevel ? { slotLevel } : {}) };
  }
  return says(RECKLESS) ? { kind: 'reckless_attack' } : null;
}

interface MenuAttack {
  type?: string;
  label?: string;
  weaponId?: string;
  slotLevel?: number;
  targetIds?: string[];
}

/**
 * Puts the rider on the attack when the fight's own menu offers that button for this target and
 * weapon, so the words do what the button does. The Smite takes the lowest slot when none is named.
 * A hero without the feature, or a read that fails, attacks as before.
 */
export async function applyTypedAttackRider(
  encounterId: string,
  action: StructuredCombatAction,
): Promise<void> {
  const rider = action.typed_rider;
  if (!rider) return;
  try {
    const response = await fetchWithAuth(
      `/v1/combat/${encodeURIComponent(encounterId)}/legal-actions`,
    );
    if (!response.ok) return;
    const menu = ((await response.json()) as { actions?: MenuAttack[] } | null)?.actions ?? [];
    const weapon = action.weapon_id?.toLowerCase();
    const offered = menu
      .filter(
        (option) =>
          option.type === rider.kind &&
          (rider.slotLevel === undefined || option.slotLevel === rider.slotLevel) &&
          (!weapon ||
            option.weaponId?.toLowerCase() === weapon ||
            option.label?.toLowerCase().includes(weapon)),
      )
      .sort((a, b) => (a.slotLevel ?? 0) - (b.slotLevel ?? 0))[0];
    if (!offered) return;
    if (rider.kind === 'reckless_attack') action.reckless = true;
    else action.divine_smite_slot_level = offered.slotLevel;
    action.weapon_id = offered.weaponId ?? action.weapon_id;
  } catch (error) {
    logger.warn('[PlayerRoll] the typed attack rider was not read', { error });
  }
}
