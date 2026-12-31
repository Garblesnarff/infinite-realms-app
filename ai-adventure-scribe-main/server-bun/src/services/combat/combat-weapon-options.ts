import { findCatalogWeapon } from './weapon-catalog.js';
import { defaultWeapon } from './weapon-grounding.js';

import type { WeaponRuleProfile } from './combat-rules.js';
import type { LegalActionType } from '../../../../shared/combat-legal-action-types';

export function isEquippedWeaponCandidate(candidate: {
  itemType: string | null | undefined;
  name: string;
  properties?: Record<string, unknown>;
}): boolean {
  const damage = candidate.properties?.damage;
  const customWeaponShape =
    candidate.itemType === 'custom' &&
    Boolean(damage && typeof damage === 'object' && !Array.isArray(damage));
  return (
    candidate.itemType === 'weapon' ||
    customWeaponShape ||
    Boolean(findCatalogWeapon(candidate.name))
  );
}

export type WeaponTargetResolution = {
  targetId: string;
  legal: boolean;
  refusal?: 'no_line_of_sight' | 'out_of_range' | 'total_cover';
};

/**
 * Builds one attack chip per weapon. Ranged weapons must already be in range.
 * For melee weapons, canCloseDistance checks whether a target can be reached this turn.
 */
export function buildCombatWeaponOptions(
  weapons: WeaponRuleProfile[],
  targetsByWeapon: (weapon: WeaponRuleProfile) => WeaponTargetResolution[],
  options?: {
    canCloseDistance?: (targetId: string, weapon: WeaponRuleProfile) => boolean;
    /**
     * #1059: the weapons are carried but not equipped. The chip offers the
     * equip and the attack as one choice — drawing is the turn's free
     * object interaction — and the client equips (the same write the
     * sheet's Equip control makes) before it declares the attack, so the
     * attack intent finds the weapon equipped.
     */
    equipFirst?: boolean;
    /** The distance to the nearest target, when there is a board. */
    nearestTargetFeet?: number;
  },
): Array<{
  type: LegalActionType;
  label: string;
  weaponId: string;
  targetIds: string[];
  equipFirst?: boolean;
}> {
  // The first option is what a plain press on Attack uses. It is the weapon that a typed "I attack"
  // takes at this distance (#2396): no bow at 5 feet. A weapon without ammunition can only be refused,
  // so it comes last (#2383). The sort is stable: the others keep their order.
  // A throw at long range has disadvantage: there the best weapon walks up instead.
  const feet = options?.nearestTargetFeet;
  const typed = defaultWeapon(weapons, weapons, feet);
  const isLongShot = typed && feet !== undefined && feet > Math.max(5, typed.normalRange);
  const usual = isLongShot ? weapons.find((weapon) => !weapon.missingAmmunition) : typed;
  const rank = (weapon: WeaponRuleProfile): number =>
    weapon.missingAmmunition ? 2 : weapon.id === usual?.id ? 0 : 1;
  const usableFirst = [...weapons].sort((a, b) => rank(a) - rank(b));
  return usableFirst.flatMap((weapon) => {
    const resolutions = targetsByWeapon(weapon);
    const legalTargets = resolutions.filter((target) => target.legal);
    const meleeTargetsNeedingMovement = resolutions.filter(
      (target) =>
        !target.legal &&
        target.refusal === 'out_of_range' &&
        !weapon.ranged &&
        (options?.canCloseDistance?.(target.targetId, weapon) ?? true),
    );
    const targetIds = [...legalTargets, ...meleeTargetsNeedingMovement].map(
      (target) => target.targetId,
    );
    if (!targetIds.length) return [];
    const needsMovement = legalTargets.length === 0 && meleeTargetsNeedingMovement.length > 0;
    return [
      {
        type: 'attack' as const,
        label: `${options?.equipFirst ? 'Equip and attack' : 'Attack'} with ${weapon.name}${needsMovement ? ' (move closer first)' : ''}`,
        weaponId: weapon.id,
        targetIds,
        ...(options?.equipFirst ? { equipFirst: true } : {}),
      },
    ];
  });
}
