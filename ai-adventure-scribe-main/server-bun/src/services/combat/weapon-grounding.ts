/**
 * Grounds a narrated weapon name against the character sheet.
 *
 * `weaponIdFromPurpose` and `weaponIdFromProse` read a weapon out of free narration. That is a
 * guess about prose, but `weapon_id` is consumed as a hard identity claim: it selects the
 * reach/range profile for the approach decision and it is handed to `getEquippedWeaponProfile`,
 * which throws `Requested weapon is not equipped` on a miss. So the DM writing "she looses an
 * arrow from her elvish bow" could 422 the whole attack — an unrecognized weapon name must not
 * be able to stop a fight.
 *
 * This is the floor, not the fix. The fix is that the DM is shown the character's real
 * equipment (see the `<equipment>` block in the frontend prompt builder) so it stops inventing
 * names in the first place. This module catches what still gets through, and says so out loud
 * via `DM_WEAPON_UNGROUNDED` rather than silently swapping the weapon.
 *
 * @module server/services/combat/weapon-grounding
 */
import {
  catalogWeaponIsRanged,
  findCatalogWeapon,
  isUnarmedWeaponClaim,
  looseWeaponNounMatches,
  normalizeWeaponName,
  UNARMED_STRIKE,
  weaponProfileMatches,
} from './weapon-catalog.js';
import { abilityModifier } from '../../../../shared/ability-modifier.js';

import type { WeaponRuleProfile } from './combat-rules.js';

export type GroundedWeapon = {
  /** The weapon the engine will actually swing. */
  weapon: WeaponRuleProfile;
  /**
   * What to pass on as `weaponId`. Undefined when the resolution is the unarmed fallback,
   * which is a rules default rather than an equipped row and would not re-resolve by id.
   */
  weaponId: string | undefined;
  /** False when a name was claimed and the sheet does not back it. */
  grounded: boolean;
  /** The name that was claimed, kept for the log line. */
  requested: string | null;
  /**
   * True when the requested weapon is on the character sheet (carried) but not in the
   * equipped list (#260). The caller refuses a player-sourced intent with "not equipped"
   * instead of silently substituting. False for weapons the character does not own at
   * all: those take the ungrounded path (substitute + DM_WEAPON_UNGROUNDED). A
   * player-sourced intent naming a real weapon it does not own is refused by the
   * caller with "not on character sheet" (see refuseUngroundedPlayerWeapon — "real"
   * there means catalog name/alias, magic-item name, or inventory row id); DM-sourced
   * intents are never refused, and loose phrases that resolve to none of those
   * ("sword") are never refusals either.
   */
  notEquipped: boolean;
};

/**
 * "sword" is the equipped Longsword: gives that weapon's own name for a loose word (#2236). Any
 * other claim, and a loose word with no equipped weapon of that sort, comes back unchanged.
 */
export function nameLooseWeapon(
  claim: string | null | undefined,
  equipped: WeaponRuleProfile[],
): string | undefined {
  if (!claim || equipped.some((profile) => weaponProfileMatches(profile, claim))) {
    return claim ?? undefined;
  }
  return equipped.find((profile) => looseWeaponNounMatches(profile, claim))?.name ?? claim;
}

/**
 * The hero's better weapon first (#2396). The rows come in the order of the alphabet, so a Veteran
 * with a longsword at +8 drew his bow at +4. The value of a swing is the chance to hit AC 14 times the
 * average damage; weapons of the same value keep their order.
 */
export function bestWeaponFirst(
  weapons: WeaponRuleProfile[],
  scores: { strength: number | null; dexterity: number | null } | null | undefined,
): WeaponRuleProfile[] {
  if (!scores || weapons.length < 2) return weapons;
  const strength = scores.strength ?? 10;
  const dexterity = scores.dexterity ?? 10;
  const value = (weapon: WeaponRuleProfile): number => {
    const byDexterity = weapon.rangedWeapon || (weapon.finesse && dexterity > strength);
    const bonus = abilityModifier(byDexterity ? dexterity : strength) + weapon.magicBonus;
    const [count = 0, sides = 0] = weapon.damageDice.split(/d/i).map(Number);
    const average = weapon.damageDice.includes('d') ? (count * (sides + 1)) / 2 : count;
    const toHit = Math.min(19, Math.max(1, 7 + bonus + (weapon.proficient ? 2 : 0))) / 20;
    return toHit * Math.max(0, average + bonus);
  };
  return [...weapons].sort((a, b) => value(b) - value(a));
}

/**
 * The weapon of an attack that names none (#2236). The hero's list has his best weapon first. Beside
 * the target the first one that is no bow is taken; at a reach of 10 feet a melee weapon that is not a
 * thrown one. With the target farther away, a ranged or thrown weapon that can reach it goes first, at
 * normal range before long range. Then the first equipped weapon. One without ammunition is taken
 * only when there is no other. With no known distance, the first one.
 *
 * A shot or a throw at long range has disadvantage. When the caller says that the hero can walk to
 * the target with his best weapon, he takes that one instead, as the Attack button does (#2396).
 */
export function defaultWeapon(
  equipped: WeaponRuleProfile[],
  carried: WeaponRuleProfile[],
  targetDistanceFeet: number | undefined,
  canWalkTo?: (weapon: WeaponRuleProfile) => boolean,
): WeaponRuleProfile | undefined {
  if (targetDistanceFeet === undefined) return equipped[0];
  const loaded = equipped.filter(
    (weapon) => !carried.some((row) => row.id === weapon.id && row.missingAmmunition),
  );
  const fallback = loaded[0] ?? equipped[0];
  // Beside the target the best one that is no bow, a dagger too: it is a melee attack there (#2396).
  if (targetDistanceFeet <= 5) return loaded.find((weapon) => !weapon.rangedWeapon) ?? fallback;
  // A thrown weapon has a long range; a reach weapon (glaive, 10 ft) does not.
  const melee = loaded.find(
    (weapon) =>
      !weapon.rangedWeapon &&
      weapon.longRange === undefined &&
      targetDistanceFeet <= Math.max(5, weapon.normalRange),
  );
  if (melee) return melee;
  const missiles = loaded.filter((weapon) => weapon.rangedWeapon || weapon.longRange !== undefined);
  const inNormalRange = missiles.find((weapon) => targetDistanceFeet <= weapon.normalRange);
  if (!inNormalRange && fallback && !fallback.ranged && canWalkTo?.(fallback)) return fallback;
  return (
    inNormalRange ??
    missiles.find((weapon) => targetDistanceFeet <= (weapon.longRange ?? 0)) ??
    fallback
  );
}

/**
 * Picks the weapon a narrated name was reaching for.
 *
 * On a miss the substitute matches the *attack type* of the claim, not just position in the
 * list: "with her longbow" on a character carrying a shortbow and a shortsword resolves to the
 * shortbow, so the reach check still says ranged and approach does not walk her into melee.
 * When the claimed name is not in the SRD catalog at all there is no type to match, so the
 * default equipped weapon stands in.
 *
 * `targetDistanceFeet` and `canWalkTo` serve only an attack that names no weapon: see `defaultWeapon`.
 */
export function groundRequestedWeapon(
  requestedWeaponId: string | null | undefined,
  equipped: WeaponRuleProfile[],
  carried: WeaponRuleProfile[] = [],
  targetDistanceFeet?: number,
  canWalkTo?: (weapon: WeaponRuleProfile) => boolean,
): GroundedWeapon {
  const fallback = equipped[0];
  const asProfile = (weapon: WeaponRuleProfile | undefined): WeaponRuleProfile =>
    weapon ?? { ...UNARMED_STRIKE };
  const idFor = (weapon: WeaponRuleProfile | undefined): string | undefined => weapon?.id;

  // Nothing was claimed, so nothing can be ungrounded. The default weapon is the answer.
  if (!requestedWeaponId || !normalizeWeaponName(requestedWeaponId)) {
    const weapon = defaultWeapon(equipped, carried, targetDistanceFeet, canWalkTo);
    return {
      weapon: asProfile(weapon),
      weaponId: idFor(weapon),
      grounded: true,
      requested: null,
      notEquipped: false,
    };
  }

  // Unarmed Strike is a legal Attack while a weapon is equipped (PHB 195). A punch must
  // not silently become the rapier in the other hand — that is #1807.
  if (isUnarmedWeaponClaim(requestedWeaponId)) {
    return {
      weapon: { ...UNARMED_STRIKE },
      weaponId: undefined,
      grounded: true,
      requested: requestedWeaponId,
      notEquipped: false,
    };
  }

  const exact = equipped.find((profile) => weaponProfileMatches(profile, requestedWeaponId));
  if (exact) {
    return {
      weapon: exact,
      weaponId: exact.id,
      grounded: true,
      requested: requestedWeaponId,
      notEquipped: false,
    };
  }

  const catalog = findCatalogWeapon(requestedWeaponId);
  const wantsRanged = catalog ? catalogWeaponIsRanged(requestedWeaponId) : undefined;
  const byType =
    wantsRanged === undefined
      ? undefined
      : equipped.find(
          (profile) => (profile.ranged && profile.meleeWeapon !== true) === wantsRanged,
        );
  const substitute = byType ?? fallback;
  // #260: the requested weapon is on the sheet but not equipped. The substitute is
  // returned for the approach geometry, but a player-sourced intent must be refused
  // with "equip it first" instead of silently swapping.
  if (carried.some((profile) => weaponProfileMatches(profile, requestedWeaponId))) {
    return {
      weapon: asProfile(substitute),
      weaponId: idFor(substitute),
      grounded: false,
      requested: requestedWeaponId,
      notEquipped: true,
    };
  }
  // Not owned at all: a narration hallucination. The substitute stands in and the
  // caller logs DM_WEAPON_UNGROUNDED; this path never refuses.
  return {
    weapon: asProfile(substitute),
    weaponId: idFor(substitute),
    grounded: false,
    requested: requestedWeaponId,
    notEquipped: false,
  };
}
