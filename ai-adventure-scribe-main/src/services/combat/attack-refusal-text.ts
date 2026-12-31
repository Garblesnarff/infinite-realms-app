import type { CombatRefusalDetails } from './combat-action-executor';

/** Refusals whose server message is itself a sentence for the player. */
const WORDED_BY_THE_SERVER = new Set([
  'reckless_attack_refused',
  'no_attack_action',
  'not_light',
  'same_weapon',
]);

const TEXT_BY_REASON = new Map(
  Object.entries({
    weapon_not_equipped: 'That weapon is not equipped. Equip it first.',
    not_equipped: 'That weapon is not equipped. Equip it first.',
    weapon_not_on_sheet: 'That weapon is not on your character sheet. Choose another weapon.',
    no_line_of_sight: 'You cannot see the target from here.',
    out_of_range: 'The target is out of range. Move closer.',
    total_cover: 'The target is behind full cover.',
  }),
);

/**
 * Why the engine refused an attack, in words for the player (#2354), or undefined when the reason
 * is not one the player can use: a raw engine message ("Actor is not the current-turn
 * participant") never reaches the screen from here.
 */
export function attackRefusalText(
  refusal: Pick<CombatRefusalDetails, 'reason' | 'ammunition'> | undefined,
  serverMessage?: string,
): string | undefined {
  const reason = refusal?.reason;
  if (!reason) return undefined;
  if (reason === 'no_ammunition') {
    return refusal.ammunition
      ? `You have no ${refusal.ammunition} for that weapon. Choose another weapon.`
      : undefined;
  }
  if (WORDED_BY_THE_SERVER.has(reason)) return serverMessage;
  return TEXT_BY_REASON.get(reason);
}
