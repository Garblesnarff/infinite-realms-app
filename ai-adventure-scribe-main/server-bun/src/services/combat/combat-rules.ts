import { abilityModifier } from '../../../../shared/ability-modifier';
import { archeryAttackBonus, duelingDamageBonus } from '../../../../shared/fighting-style';
import { proficiencyBonus } from '../../../../shared/proficiency-bonus';

export type WeaponRuleProfile = {
  missingAmmunition?: 'bolts' | 'arrows' | 'bullets' | 'needles';
  id: string;
  name: string;
  damageDice: string;
  damageType: string;
  normalRange: number;
  longRange?: number;
  magicBonus: number;
  finesse: boolean;
  ranged: boolean;
  proficient: boolean;
  /**
   * A to-hit bonus that is already complete, used verbatim instead of being rebuilt from
   * ability modifier + proficiency + magic.
   *
   * Monsters need this and player characters must never set it. A stat block prints one
   * finished number ("+10 to hit") that folds in Strength, proficiency and any magic the
   * designer priced in; there is no decomposition to recover, and a monster participant has
   * no ability scores to recover it from -- `getParticipantAbilityProfile` returns `{}` for a
   * combatant with neither a character nor an NPC row, so every modifier reads +0. Rebuilding
   * from parts is what made a CR 10 golem swing at +2.
   *
   * Player weapons leave this undefined and take the computed path below, unchanged.
   */
  fixedAttackBonus?: number;
  /**
   * The flat damage addend that belongs with `fixedAttackBonus`. Same reasoning: the SRD's
   * `3d8 + 6` states its own +6, which is not the monster's (nonexistent) Strength modifier.
   */
  fixedDamageBonus?: number;
  /**
   * The catalog subcategory is a ranged weapon (bow, crossbow, dart, sling).
   * Distinct from `ranged`, which means the attack's reach is over 5 feet and
   * is also true of some thrown melee weapons. Archery reads this flag.
   * Monsters leave it unset.
   */
  rangedWeapon?: boolean;
  /** A melee weapon from the catalog. Unarmed strikes and monster attacks leave it unset. */
  meleeWeapon?: boolean;
  /** The weapon has the two-handed property. */
  twoHanded?: boolean;
  /** The weapon has the light property (#1639). Unarmed strikes and monster attacks leave it unset. */
  light?: boolean;
  /** The copies the row holds (#1639). Absent for a monster attack, which is one attack. */
  quantity?: number;
  /** Another weapon is wielded besides this one. A shield is not a weapon. */
  otherWeaponWielded?: boolean;
};

export type AttackGeometry = {
  distanceFeet: number;
  hasLineOfSight: boolean;
  cover: 0 | 1 | 2 | 3;
};

export type AttackRuleInput = {
  strength: number;
  dexterity: number;
  level: number;
  baseTargetAc: number;
  weapon: WeaponRuleProfile;
  geometry?: AttackGeometry;
  requestedAdvantage?: boolean;
  requestedDisadvantage?: boolean;
  /**
   * The attacker won a Hide check and has not attacked or taken damage since (#1637). The
   * advantage source is "hidden"; the attack clears the mark, not this resolver.
   */
  attackerHidden?: boolean;
  attackerReckless?: boolean;
  targetReckless?: boolean;
  /**
   * The target took the Dodge action. Dodge imposes disadvantage on attacks against it, and
   * it is its own player-facing reason rather than a second "requested" source (#603).
   */
  targetDodging?: boolean;
  /** The target is under Blur: whoever sees it attacks with disadvantage (#2271). */
  targetBlurred?: boolean;
  /** Faerie Fire is on the target: an attacker who can see it has advantage (#2271). */
  targetOutlined?: boolean;
  /** Spells that act on this one attack roll (Guiding Bolt, Vicious Mockery), by name (#2271). */
  nextAttack?: { advantage: string | null; disadvantage: string | null };
  attackerConditions?: string[];
  targetConditions?: string[];
  /** The attacker's stored fighting styles. Absent for a monster, whose bonus is already fixed. */
  fightingStyles?: unknown;
  /** Rage's damage bonus while the attacker rages (#1638), from its Barbarian level. 0 or absent when not raging. */
  ragingDamageBonus?: number;
  /**
   * The off-hand attack of Two-Weapon Fighting (#1639): a bonus-action attack whose damage takes no
   * ability modifier unless it is negative. The attack roll keeps its modifier.
   */
  offHand?: boolean;
};

type AttackResolutionAbility = 'strength' | 'dexterity';

export type AttackRuleResolution = {
  legal: boolean;
  /** Rage's flat damage in this attack's damage bonus (0 when none). Shown as its own part (#1638). */
  ragingDamage: number;
  refusal?: 'no_line_of_sight' | 'out_of_range' | 'total_cover';
  ability: AttackResolutionAbility;
  abilityModifier: number;
  proficiencyBonus: number;
  attackBonus: number;
  damageBonus: number;
  targetAc: number;
  advantage: boolean;
  disadvantage: boolean;
  /** Short player-facing reasons behind each advantage source, in the order they applied. */
  advantageSources: string[];
  /** Short player-facing reasons behind each disadvantage source, in the order they applied. */
  disadvantageSources: string[];
};

export { abilityModifier };
export { proficiencyBonus };

/** Conditions that impose disadvantage on the attacker's own attacks (2014 5e). */
const ATTACKER_DISADVANTAGE_CONDITIONS = [
  'blinded',
  'poisoned',
  'frightened',
  'restrained',
  'prone',
];
/** Conditions on the target that grant the attacker advantage (2014 5e). */
const TARGET_ADVANTAGE_CONDITIONS = [
  'blinded',
  'paralyzed',
  'petrified',
  'restrained',
  'stunned',
  'unconscious',
];

const includes = (conditions: string[], names: string[]): boolean =>
  conditions.some((condition) => names.includes(condition.toLowerCase()));

/** Pure D&D 5E attack validation/calculation used by every server action source. */
export function resolveAttackRules(input: AttackRuleInput): AttackRuleResolution {
  const { geometry } = input;
  const weapon = weaponAtDistance(input.weapon, geometry?.distanceFeet);
  const ruled = { ...input, weapon };
  const ability =
    weapon.ranged && weapon.meleeWeapon !== true
      ? 'dexterity'
      : weapon.finesse && input.dexterity > input.strength
        ? 'dexterity'
        : 'strength';
  const modifier = abilityModifier(ability === 'dexterity' ? input.dexterity : input.strength);
  const proficiency = weapon.proficient ? proficiencyBonus(input.level) : 0;
  const attackerConditions = input.attackerConditions ?? [];
  const targetConditions = input.targetConditions ?? [];

  if (geometry && !geometry.hasLineOfSight) {
    return illegal('no_line_of_sight', ability, modifier, proficiency, ruled);
  }
  if (geometry?.cover === 3) {
    return illegal('total_cover', ability, modifier, proficiency, ruled);
  }
  if (geometry && geometry.distanceFeet > (weapon.longRange ?? weapon.normalRange)) {
    return illegal('out_of_range', ability, modifier, proficiency, ruled);
  }

  const advantageSources: string[] = [];
  const disadvantageSources: string[] = [];
  if (input.requestedAdvantage) advantageSources.push('requested');
  if (input.requestedDisadvantage) disadvantageSources.push('requested');
  if (input.attackerHidden) advantageSources.push('hidden');
  if (
    input.attackerReckless &&
    weapon.meleeWeapon === true &&
    !weapon.ranged &&
    ability === 'strength'
  )
    advantageSources.push('Reckless Attack');
  if (input.targetReckless) advantageSources.push('target used Reckless Attack');
  if (input.targetDodging) disadvantageSources.push('target is dodging');
  if (input.targetBlurred) disadvantageSources.push('target is blurred');
  if (input.nextAttack?.advantage) advantageSources.push(input.nextAttack.advantage);
  if (input.nextAttack?.disadvantage) disadvantageSources.push(input.nextAttack.disadvantage);
  if (geometry && geometry.distanceFeet > weapon.normalRange)
    disadvantageSources.push('long range');
  // Ranged attacks made while an enemy is within 5 feet are disadvantaged.
  if (geometry && weapon.ranged && geometry.distanceFeet <= 5)
    disadvantageSources.push('ranged attack with a hostile within 5 ft');
  for (const condition of ATTACKER_DISADVANTAGE_CONDITIONS) {
    if (includes(attackerConditions, [condition])) disadvantageSources.push(`you are ${condition}`);
  }
  for (const condition of TARGET_ADVANTAGE_CONDITIONS) {
    if (includes(targetConditions, [condition])) advantageSources.push(`target is ${condition}`);
  }
  // SRD 5.1: a prone target helps an attacker within 5 feet, and hinders every other one.
  if (includes(targetConditions, ['prone'])) {
    if ((geometry?.distanceFeet ?? weapon.normalRange) <= 5)
      advantageSources.push('target is prone');
    else disadvantageSources.push('target is prone');
  }
  if (input.targetOutlined && !includes(attackerConditions, ['blinded']))
    advantageSources.push('Faerie Fire');
  const hasAdvantage = advantageSources.length > 0;
  const hasDisadvantage = disadvantageSources.length > 0;
  // Advantage and disadvantage cancel regardless of how many sources apply.
  const advantage = hasAdvantage && !hasDisadvantage;
  const disadvantage = hasDisadvantage && !hasAdvantage;
  const { attackBonus, damageBonus, ragingDamage } = styleBonuses(
    ruled,
    modifier,
    proficiency,
    ability,
  );

  return {
    ragingDamage,
    legal: true,
    ability,
    abilityModifier: modifier,
    proficiencyBonus: proficiency,
    attackBonus,
    damageBonus,
    targetAc: input.baseTargetAc + coverBonusOf(geometry?.cover),
    advantage,
    disadvantage,
    advantageSources,
    disadvantageSources,
  };
}

/** SRD 5.1: half cover gives +2 and three-quarters cover +5, to AC and to Dexterity saving throws. */
export const coverBonusOf = (cover: 0 | 1 | 2 | 3 | null | undefined): number =>
  cover === 1 ? 2 : cover === 2 ? 5 : 0;

/**
 * Archery and Dueling on the computed path. A monster's fixed bonus is already
 * the whole number, so a style must not be added on top of it.
 */
function styleBonuses(
  input: AttackRuleInput,
  modifier: number,
  proficiency: number,
  ability: AttackResolutionAbility,
): { attackBonus: number; damageBonus: number; ragingDamage: number } {
  const weapon = input.weapon;
  // Rage: +2 to a melee weapon attack that uses Strength (#1638). Unarmed strikes and monster
  // attacks leave `meleeWeapon` unset, so they get none.
  const ragingBonus =
    (input.ragingDamageBonus ?? 0) > 0 &&
    weapon.meleeWeapon === true &&
    !weapon.ranged &&
    ability === 'strength'
      ? (input.ragingDamageBonus ?? 0)
      : 0;
  return {
    attackBonus:
      weapon.fixedAttackBonus ??
      modifier +
        proficiency +
        weapon.magicBonus +
        archeryAttackBonus(input.fightingStyles, weapon.rangedWeapon === true),
    damageBonus:
      weapon.fixedDamageBonus ??
      // #1639: an off-hand attack adds the ability modifier to its damage only when it is negative.
      (input.offHand ? Math.min(modifier, 0) : modifier) +
        weapon.magicBonus +
        duelingDamageBonus(input.fightingStyles, {
          meleeWeapon: weapon.meleeWeapon === true,
          twoHanded: weapon.twoHanded === true,
          otherWeaponWielded: weapon.otherWeaponWielded === true,
        }) +
        ragingBonus,
    ragingDamage: ragingBonus,
  };
}

function illegal(
  refusal: NonNullable<AttackRuleResolution['refusal']>,
  ability: AttackRuleResolution['ability'],
  modifier: number,
  proficiency: number,
  input: AttackRuleInput,
): AttackRuleResolution {
  const { attackBonus, damageBonus, ragingDamage } = styleBonuses(
    input,
    modifier,
    proficiency,
    ability,
  );
  return {
    ragingDamage,
    legal: false,
    refusal,
    ability,
    abilityModifier: modifier,
    proficiencyBonus: proficiency,
    attackBonus,
    damageBonus,
    targetAc: input.baseTargetAc,
    advantage: false,
    disadvantage: false,
    advantageSources: [],
    disadvantageSources: [],
  };
}

/**
 * #1642: a thrown melee weapon (meleeWeapon true and ranged true) is swung within 5 ft and
 * thrown beyond. Within 5 ft, or with no distance to measure, it is the melee weapon it
 * always was. A profile flagged ranged with no throw range (normalRange <= 5) is left
 * exactly as given.
 */
export function weaponAtDistance<
  W extends {
    ranged: boolean;
    normalRange: number;
    longRange?: number;
    meleeWeapon?: boolean;
  },
>(weapon: W, distanceFeet: number | undefined): W {
  if (weapon.meleeWeapon !== true || !weapon.ranged) return weapon;
  if (weapon.normalRange <= 5) return weapon;
  if (distanceFeet !== undefined && distanceFeet > 5) return weapon;
  return { ...weapon, ranged: false, normalRange: 5, longRange: undefined };
}

/** The ability that a class casts its spells with. */
export function spellcastingAbilityOf(className?: string | null): 'cha' | 'wis' | 'int' {
  const normalized = className?.toLowerCase() || '';
  if (['bard', 'paladin', 'sorcerer', 'warlock'].some((name) => normalized.includes(name)))
    return 'cha';
  if (['cleric', 'druid', 'ranger'].some((name) => normalized.includes(name))) return 'wis';
  return 'int';
}
