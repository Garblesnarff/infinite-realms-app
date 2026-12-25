/**
 * Metamagic options stored in the character's personality envelope (#1233). The envelope is the
 * JSON document in `personality_notes`; the client owns its shape, and the server reads and
 * writes only the `metamagicOptions` key, leaving every other key as it found it.
 */
import {
  isEngineMetamagic,
  isMetamagicOptionId,
  metamagicOptionCap,
  validateMetamagicOptionList,
  type MetamagicOptionId,
} from '../../../shared/metamagic-options';

const parseEnvelope = (
  personalityNotes: string | null | undefined,
): Record<string, unknown> | null => {
  if (!personalityNotes) return null;
  try {
    const parsed: unknown = JSON.parse(personalityNotes);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * The known Metamagic options a Sorcerer of `sorcererLevel` may use. Fail closed: no envelope, no
 * key or an invalid key read as no options at all. A list longer than the cap belongs to a hero whose
 * level went down: as many as the level allows go on working, those that the engine has first.
 */
export const metamagicOptionsFromEnvelope = (
  personalityNotes: string | null | undefined,
  sorcererLevel: number,
): MetamagicOptionId[] => {
  const envelope = parseEnvelope(personalityNotes);
  if (!envelope || !('metamagicOptions' in envelope)) return [];
  const checked = validateMetamagicOptionList(envelope.metamagicOptions, 20);
  if (!checked.ok) return [];
  const { options } = checked;
  const cap = metamagicOptionCap(sorcererLevel);
  if (options.length <= cap) return options;
  return [
    ...options.filter(isEngineMetamagic),
    ...options.filter((option) => !isEngineMetamagic(option)),
  ].slice(0, cap);
};

/**
 * The write-side check: a stored envelope whose `metamagicOptions` key is present must validate
 * against the Sorcerer level being written. An envelope with no such key always passes.
 */
export const checkEnvelopeMetamagic = (
  personalityNotes: string | null | undefined,
  sorcererLevel: number,
): { ok: true } | { ok: false; reason: string } => {
  const envelope = parseEnvelope(personalityNotes);
  if (!envelope || !('metamagicOptions' in envelope)) return { ok: true };
  const checked = validateMetamagicOptionList(envelope.metamagicOptions, sorcererLevel);
  return checked.ok ? { ok: true } : { ok: false, reason: checked.reason };
};

/** Whether a save leaves the Metamagic list as it is stored: a new note must always save (#2261). */
export const keepsStoredMetamagic = (
  storedPersonalityNotes: string | null | undefined,
  incomingPersonalityNotes: string,
): boolean => {
  const stored = parseEnvelope(storedPersonalityNotes)?.metamagicOptions;
  const incoming = parseEnvelope(incomingPersonalityNotes)?.metamagicOptions;
  return stored !== undefined && JSON.stringify(stored) === JSON.stringify(incoming);
};

/**
 * The re-pick rule on a save (#1233, strategist FIX). A stored, non-empty list is fixed: the same
 * list is accepted, and a superset is accepted only when the cap now allows more than the stored
 * count (Sorcerer 10 or 17). A shrink, a removal, or a superset the cap does not allow is refused.
 * A character with no stored list may make its first pick.
 *
 * #2261: an option that is not in the game may be swapped for one that is. That works one time for
 * each, because an option that is in the game cannot be swapped.
 */
export const checkMetamagicRepick = (
  storedPersonalityNotes: string | null | undefined,
  incomingPersonalityNotes: string,
  sorcererLevel: number,
): { ok: true } | { ok: false; reason: string } => {
  const stored = parseEnvelope(storedPersonalityNotes);
  const storedList = Array.isArray(stored?.metamagicOptions)
    ? (stored.metamagicOptions as unknown[]).filter(isMetamagicOptionId)
    : [];
  if (storedList.length === 0) return { ok: true };
  const incoming = parseEnvelope(incomingPersonalityNotes);
  // A list the stored envelope has but the save does not is a removal, not a choice.
  if (!incoming || !('metamagicOptions' in incoming)) {
    return { ok: false, reason: repickRefusal(storedList) };
  }
  const list = incoming.metamagicOptions;
  // Shape and ids are the validator's to refuse (400); this rule only compares lists.
  if (!Array.isArray(list)) return { ok: true };
  const sameList =
    list.length === storedList.length && storedList.every((option) => list.includes(option));
  if (sameList) return { ok: true };
  const given = storedList.filter((option) => !list.includes(option));
  const taken = list.filter((option) => !storedList.includes(option));
  const swapsAreFair =
    !given.some(isEngineMetamagic) && taken.filter(isEngineMetamagic).length >= given.length;
  const grows = list.length > storedList.length && list.length <= metamagicOptionCap(sorcererLevel);
  if (swapsAreFair && (list.length === storedList.length || grows)) return { ok: true };
  return { ok: false, reason: repickRefusal(storedList) };
};

const repickRefusal = (storedList: readonly string[]) =>
  `Metamagic options cannot be removed once chosen, and only an option that is not in the game yet can be swapped, for one that is. This Sorcerer knows ${storedList.join(', ')}; a new option can be added only when the level allows more (10th and 17th level).`;
