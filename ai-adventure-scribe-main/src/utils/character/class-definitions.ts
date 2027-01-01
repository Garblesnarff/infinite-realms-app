/**
 * Class Definitions and Resource Initialization
 *
 * Extracted from classFeatures.ts.
 * Defines D&D 5e class features and resource scaling.
 */

import type { ClassFeature, CharacterResources } from '@/types/combat';
import type { ClassFeatureName } from '@/types/combat-features';

/** A feature with no count of its own (#2261: the ones that work and were not on the sheet). */
function passive(
  className: string,
  level: number,
  name: ClassFeatureName,
  displayName: string,
  description: string,
): ClassFeature {
  return {
    name,
    displayName,
    description,
    className,
    level,
    type: 'passive',
    usesPerRest: 'none',
  };
}

const extraAttack = (className: string): ClassFeature =>
  passive(
    className,
    5,
    'extra_attack',
    'Extra Attack',
    'When you take the Attack action, you can attack twice.',
  );

/**
 * Get class features for a given class and level
 */
export const CLASS_FEATURES_MAP: Record<string, (level: number) => ClassFeature[]> = {
  barbarian: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'rage',
        displayName: 'Rage',
        description:
          'In battle, you fight with primal ferocity. You gain resistance to bludgeoning, piercing, and slashing damage, and bonus damage to Strength-based melee attacks.',
        className: 'barbarian',
        level: 1,
        type: 'bonus_action',
        usesPerRest: 'long',
        maxUses:
          level >= 20 ? 999 : level < 3 ? 2 : level < 6 ? 3 : level < 12 ? 4 : level < 17 ? 5 : 6,
        currentUses:
          level >= 20 ? 999 : level < 3 ? 2 : level < 6 ? 3 : level < 12 ? 4 : level < 17 ? 5 : 6,
      });

      features.push({
        name: 'unarmored_defense' as ClassFeatureName,
        displayName: 'Unarmored Defense',
        description:
          'While you are not wearing any armor, your Armor Class equals 10 + your Dexterity modifier + your Constitution modifier. You can use a shield and still gain this benefit.',
        className: 'barbarian',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });
    }

    if (level >= 2) {
      features.push(
        passive(
          'barbarian',
          2,
          'reckless_attack',
          'Reckless Attack',
          'On your first attack of a turn you can attack without care. Your Strength melee attacks have advantage that turn, and attacks on you have advantage until your next turn.',
        ),
        passive(
          'barbarian',
          2,
          'danger_sense',
          'Danger Sense',
          'You have advantage on Dexterity saves against effects you can see, unless you are blinded, deafened or unable to act.',
        ),
      );
    }
    if (level >= 5) features.push(extraAttack('barbarian'));

    return features;
  },

  rogue: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'expertise' as ClassFeatureName,
        displayName: 'Expertise',
        description:
          "At 1st level, choose two of your skill proficiencies, or one of your skill proficiencies and your proficiency with thieves' tools. Your proficiency bonus is doubled for any ability check you make that uses either of the chosen proficiencies.",
        className: 'rogue',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });

      features.push({
        name: 'sneak_attack',
        displayName: 'Sneak Attack',
        description:
          'Once per turn, you can deal extra damage when you hit a target with advantage or when another enemy is within 5 feet of the target.',
        className: 'rogue',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });

      features.push({
        name: 'thieves_cant',
        displayName: "Thieves' Cant",
        description:
          "You know thieves' cant, a secret mix of dialect, jargon, and code that lets you hide messages in seemingly normal conversation.",
        className: 'rogue',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });
    }

    if (level >= 5) {
      features.push({
        name: 'uncanny_dodge',
        displayName: 'Uncanny Dodge',
        description:
          'When an attacker that you can see hits you with an attack, you can use your reaction to halve the damage.',
        className: 'rogue',
        level: 5,
        type: 'reaction',
        usesPerRest: 'none',
      });
    }

    if (level >= 2) {
      features.push(
        passive(
          'rogue',
          2,
          'cunning_action',
          'Cunning Action',
          'On your turn you can Dash, Disengage or Hide with your bonus action.',
        ),
      );
    }

    return features;
  },

  fighter: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'second_wind',
        displayName: 'Second Wind',
        description:
          'You can use a bonus action to regain hit points equal to 1d10 + your fighter level.',
        className: 'fighter',
        level: 1,
        type: 'bonus_action',
        usesPerRest: 'short',
        maxUses: 1,
        currentUses: 1,
      });
    }

    if (level >= 2) {
      features.push({
        name: 'action_surge',
        displayName: 'Action Surge',
        description:
          'You can take one additional action on top of your regular action and a possible bonus action.',
        className: 'fighter',
        level: 2,
        type: 'active',
        usesPerRest: 'short',
        maxUses: level >= 17 ? 2 : 1,
        currentUses: level >= 17 ? 2 : 1,
      });
    }

    if (level >= 5) features.push(extraAttack('fighter'));

    return features;
  },

  paladin: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'divine_sense',
        displayName: 'Divine Sense',
        description:
          'As an action, you can open your awareness to detect strong evil and powerful good until the end of your next turn. You can use this feature a number of times equal to 1 + your Charisma modifier, regaining all uses on a long rest.',
        className: 'paladin',
        level: 1,
        type: 'active',
        usesPerRest: 'long',
      });

      features.push({
        name: 'lay_on_hands',
        displayName: 'Lay on Hands',
        description:
          'Your blessed touch can heal wounds. You have a pool of healing power that replenishes when you take a long rest.',
        className: 'paladin',
        level: 1,
        type: 'active',
        usesPerRest: 'long',
        maxUses: level * 5,
        currentUses: level * 5,
      });
    }

    if (level >= 2) {
      features.push({
        name: 'divine_smite',
        displayName: 'Divine Smite',
        description:
          'When you hit a creature with a melee weapon attack, you can expend one spell slot to deal radiant damage to the target.',
        className: 'paladin',
        level: 2,
        type: 'passive',
        usesPerRest: 'none',
      });
    }

    if (level >= 3) {
      features.push({
        name: 'channel_divinity',
        displayName: 'Channel Divinity',
        description:
          'You can channel divine energy to fuel magical effects. You start with two such effects: Sacred Weapon and Turn the Unholy.',
        className: 'paladin',
        level: 3,
        type: 'active',
        usesPerRest: 'short',
        maxUses: 1,
        currentUses: 1,
      });
    }

    if (level >= 5) features.push(extraAttack('paladin'));

    return features;
  },

  monk: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'martial_arts',
        displayName: 'Martial Arts',
        description:
          'Your practice of martial arts gives you mastery of combat styles that use unarmed strikes and monk weapons. You can use Dexterity instead of Strength for the attack and damage rolls of your unarmed strikes and monk weapons, and you can roll a martial arts die in place of the normal damage.',
        className: 'monk',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });

      features.push({
        name: 'unarmored_defense' as ClassFeatureName,
        displayName: 'Unarmored Defense',
        description:
          'While you are wearing no armor and not wielding a shield, your AC equals 10 + your Dexterity modifier + your Wisdom modifier.',
        className: 'monk',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });
    }

    // Ki starts at 2nd level in the 2014 PHB — it must not appear on a
    // level-1 monk (its resource pool is likewise gated in
    // getInitialCharacterResources).
    if (level >= 2) {
      features.push({
        name: 'ki',
        displayName: 'Ki',
        description: 'Your training allows you to harness the mystic energy of ki.',
        className: 'monk',
        level: 2,
        type: 'passive',
        usesPerRest: 'short',
      });
    }

    if (level >= 3) {
      features.push({
        name: 'deflect_missiles',
        displayName: 'Deflect Missiles',
        description:
          'You can use your reaction to deflect or catch the missile when you are hit by a ranged weapon attack.',
        className: 'monk',
        level: 3,
        type: 'reaction',
        usesPerRest: 'none',
      });
    }

    if (level >= 5) features.push(extraAttack('monk'));

    return features;
  },

  bard: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'bardic_inspiration',
        displayName: 'Bardic Inspiration',
        description:
          'You can inspire others through stirring words or music, giving them a Bardic Inspiration die.',
        className: 'bard',
        level: 1,
        type: 'bonus_action',
        usesPerRest: 'short',
        maxUses: level < 5 ? 2 : level < 15 ? 3 : 4,
        currentUses: level < 5 ? 2 : level < 15 ? 3 : 4,
      });
    }

    if (level >= 2) {
      features.push(
        passive(
          'bard',
          2,
          'jack_of_all_trades',
          'Jack of All Trades',
          'You add half your proficiency bonus, rounded down, to ability checks that do not have it already. This counts for initiative too.',
        ),
      );
    }
    if (level >= 3) {
      features.push(
        passive(
          'bard',
          3,
          'expertise',
          'Expertise',
          'Your proficiency bonus counts twice on checks with the two skills you picked.',
        ),
      );
    }

    return features;
  },

  ranger: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push(
        passive(
          'ranger',
          1,
          'favored_enemy',
          'Favored Enemy',
          'You have studied one kind of creature and know its ways.',
        ),
        passive(
          'ranger',
          1,
          'natural_explorer',
          'Natural Explorer',
          'You know one kind of land well.',
        ),
      );
    }
    if (level >= 5) features.push(extraAttack('ranger'));

    return features;
  },

  warlock: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push(
        passive(
          'warlock',
          1,
          'pact_magic',
          'Pact Magic',
          'Your Warlock spell slots come back after a short rest or a long rest.',
        ),
      );
    }

    return features;
  },

  cleric: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 2) {
      features.push({
        name: 'channel_divinity',
        displayName: 'Channel Divinity',
        description: 'You can channel divine energy to fuel magical effects.',
        className: 'cleric',
        level: 2,
        type: 'active',
        usesPerRest: 'short',
        maxUses: level < 6 ? 1 : level < 18 ? 2 : 3,
        currentUses: level < 6 ? 1 : level < 18 ? 2 : 3,
      });
    }

    return features;
  },

  druid: (level: number) => {
    const features: ClassFeature[] = [];

    if (level >= 1) {
      features.push({
        name: 'druidic',
        displayName: 'Druidic',
        description:
          'You know Druidic, the secret language of druids. You can speak the language and use it to leave hidden messages.',
        className: 'druid',
        level: 1,
        type: 'passive',
        usesPerRest: 'none',
      });
    }

    if (level >= 2) {
      features.push({
        name: 'wild_shape' as ClassFeatureName,
        displayName: 'Wild Shape',
        description:
          'You can use your action to magically assume the shape of a beast that you have seen before.',
        className: 'druid',
        level: 2,
        type: 'active',
        usesPerRest: 'short',
        maxUses: level >= 20 ? 999 : 2,
        currentUses: level >= 20 ? 999 : 2,
      });
    }

    return features;
  },
};

/**
 * Get hit die for a class
 */
export function getHitDie(className: string): number {
  const hitDice: Record<string, number> = {
    barbarian: 12,
    fighter: 10,
    paladin: 10,
    ranger: 10,
    bard: 8,
    cleric: 8,
    druid: 8,
    monk: 8,
    rogue: 8,
    warlock: 8,
    sorcerer: 6,
    wizard: 6,
  };

  return hitDice[className.toLowerCase()] || 8;
}

/**
 * Character resources plus the druid Wild Shape pool that `CharacterResources`
 * does not model.
 */
export interface InitialCharacterResources extends CharacterResources {
  wildShape?: { max: number; current: number };
}

/**
 * Initialize character resources based on class and level
 */
export function getInitialCharacterResources(
  className: string,
  level: number,
): InitialCharacterResources {
  const resources: InitialCharacterResources = {
    hitDice: {
      [`d${getHitDie(className)}`]: { max: level, current: level },
    },
  };

  switch (className.toLowerCase()) {
    case 'barbarian':
      resources.rages = {
        max:
          level >= 20 ? 999 : level < 3 ? 2 : level < 6 ? 3 : level < 12 ? 4 : level < 17 ? 5 : 6,
        current:
          level >= 20 ? 999 : level < 3 ? 2 : level < 6 ? 3 : level < 12 ? 4 : level < 17 ? 5 : 6,
      };
      break;

    case 'fighter':
      resources.actionSurge = {
        max: level >= 17 ? 2 : 1,
        current: level >= 17 ? 2 : 1,
      };
      break;

    case 'monk':
      if (level >= 2) {
        resources.kiPoints = { max: level, current: level };
      }
      break;

    case 'sorcerer':
      if (level >= 2) {
        resources.sorceryPoints = { max: level, current: level };
      }
      break;

    case 'bard':
      resources.bardic_inspiration = {
        max: level < 5 ? 2 : level < 15 ? 3 : 4,
        current: level < 5 ? 2 : level < 15 ? 3 : 4,
      };
      break;

    case 'cleric':
      if (level >= 2) {
        resources.channelDivinity = {
          max: level < 6 ? 1 : level < 18 ? 2 : 3,
          current: level < 6 ? 1 : level < 18 ? 2 : 3,
        };
      }
      break;

    case 'druid':
      if (level >= 2) {
        resources.wildShape = {
          max: level >= 20 ? 999 : 2,
          current: level >= 20 ? 999 : 2,
        };
      }
      break;

    case 'paladin':
      resources.layOnHands = { max: level * 5, current: level * 5 };
      if (level >= 3) {
        resources.channelDivinity = {
          max: 1,
          current: 1,
        };
      }
      break;
  }

  return resources;
}
