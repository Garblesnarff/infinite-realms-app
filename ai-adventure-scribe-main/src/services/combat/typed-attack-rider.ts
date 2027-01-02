import type { StructuredCombatAction } from '@/services/combat/combat-action-executor';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';

export { readTypedAttackRider, type TypedAttackRider } from '../../../shared/typed-attack-rider';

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
