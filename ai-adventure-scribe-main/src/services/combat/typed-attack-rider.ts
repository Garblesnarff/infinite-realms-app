import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';

/** #2261: what a player's words ask of his own attack. The storyteller's action cannot say it. */
export interface TypedAttackRider {
  kind: 'reckless_attack' | 'divine_smite';
  /** The slot level that the player named for the Smite. */
  slotLevel?: number;
  /** "My highest slot". */
  highest?: boolean;
}

const SLOT_WORDS = ['first', 'second', 'third', 'fourth', 'fifth'];
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five'];

/**
 * The player says "smite" about later, about somebody else, or in speech. A Smite costs a slot and a
 * Reckless Attack helps his foes, so with one of these words the attack stays a plain one.
 */
const NOT_THIS_ATTACK =
  /\b(?:not|never|without|no|but|if|when|unless|until|before|after|once|soon|next|later|instead|would|could|should|might|may|almost|save|saving|keep|hold|wait|tell|ask|order|beg|urge|shout|say|yell|cry|scream|whisper|pray|hope|wish|let|think|threaten|pretend|only|crits?|criticals?|nat(?:ural)? (?:20|twenty)|(?:second|third|last) (?:hit|attack|swing|strike))\b|n't\b|["“”?]/;
const LEAD = /^(?:then |and )?(?:i(?:'ll| will|'m going to| am going to| want to| try to)? )?/;
const STRIKE =
  '(?:attack|strike|hit|stab|slash|slice|swing|cut|chop|hack|cleave|smash|bash|lunge|charge|thrust|fight)';
const SPEND =
  '(?:(?:use|spend|burn|expend) (?:my |a |an |one )?[a-z0-9 -]{0,30}(?:slot|smite) (?:to |on |and ))?';
/** "... who struck me with divine smite" is the foe's. */
const NOT_THE_FOES = '(?!.*\\b(?:who|whose|which|that|as|while)\\b)';
const SMITE = [
  new RegExp(`^${SPEND}(?:divine )?smite\\b`),
  new RegExp(
    `^${STRIKE}\\b${NOT_THE_FOES}.* (?:with|using) (?:a |my )?(?:[a-z0-9]+[ -]level |level [a-z0-9]+ )?(?:divine )?smite\\b`,
  ),
  /^(?:swing|raise|lift|use) my [a-z' -]{1,30} to (?:divine )?smite\b/,
  /^(?:use|add|using|with) (?:a |my )?(?:divine )?smite\b/,
  /^(?:divine )?smiting\b/,
];
const RECKLESS = [
  new RegExp(`^reckless(?:ly)? ${STRIKE}\\b`),
  /^recklessly$/,
  // "the goblin charging recklessly" is the foe's as well.
  new RegExp(`^${STRIKE}\\b${NOT_THE_FOES}(?!.*ing recklessly).* recklessly(?: with\\b.*)?$`),
  new RegExp(`^${STRIKE} recklessly\\b`),
  /^(?:use|make) (?:a |my )?reckless attack\b/,
  new RegExp(`^${STRIKE}\\b.* (?:with|using) (?:a )?reckless attack\\b`),
];

/** The level of the slot: "a second level slot", "a level 2 slot", "smite at 2nd level". Not of the foe. */
function namedSlotLevel(text: string): number | undefined {
  const ordinal = '(first|second|third|fourth|fifth|\\d)(?:st|nd|rd|th)?[ -]level';
  const number = 'level[ -](\\d|one|two|three|four|five)';
  const spent = '(?: spell)? (?:slot|(?:divine )?smite)\\b';
  for (const pattern of [ordinal + spent, number + spent, `at ${ordinal}$`, `at ${number}$`]) {
    const word = new RegExp(`\\b${pattern}`).exec(text)?.[1];
    if (word) return SLOT_WORDS.indexOf(word) + 1 || NUMBER_WORDS.indexOf(word) + 1 || Number(word);
  }
  return undefined;
}

export function readTypedAttackRider(message: string | undefined): TypedAttackRider | null {
  const text = (message ?? '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (NOT_THIS_ATTACK.test(text)) return null;
  const sentences = text
    .replace(/\brecklessly, i /, 'i recklessly ')
    .split(/[.!;]+ ?/)
    .filter(Boolean);
  // "Mira, smite the orc!" is an order. A line without "I" is his own only when nothing else is said.
  const own = sentences.filter(
    (sentence) =>
      /^(?:then |and )?i\b/.test(sentence) || (sentences.length === 1 && !sentence.includes(',')),
  );
  const clauses = own
    .flatMap((sentence) => sentence.split(/, ?| and | then /))
    .map((clause) => clause.trim().replace(LEAD, '').trim());
  const says = (patterns: RegExp[]): boolean =>
    clauses.some((clause) => patterns.some((pattern) => pattern.test(clause)));
  if (says(SMITE)) {
    const slotLevel = namedSlotLevel(sentences.join(' '));
    if (slotLevel) return { kind: 'divine_smite', slotLevel };
    const isHighest = /\b(?:highest|biggest|best|strongest)\b[a-z ]* slot\b/.test(text);
    return { kind: 'divine_smite', ...(isHighest ? { highest: true } : {}) };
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
      .sort((a, b) => (a.slotLevel ?? 0) - (b.slotLevel ?? 0))
      .at(rider.highest ? -1 : 0);
    if (!offered) return;
    if (rider.kind === 'reckless_attack') action.reckless = true;
    else action.divine_smite_slot_level = offered.slotLevel;
    action.weapon_id = offered.weaponId ?? action.weapon_id;
  } catch (error) {
    logger.warn('[PlayerRoll] the typed attack rider was not read', { error });
  }
}
