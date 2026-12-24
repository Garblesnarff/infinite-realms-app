import {
  findSrdClass,
  getSrdCantripsKnown,
  getSrdSpellQuotas,
} from '../../../shared/srd-class-data';

import type { CharacterClass } from '@/types/character';
import type { SpellcastingInfo } from '@/utils/spell-validation/types';

/**
 * Get complete spellcasting information for a class at a given level
 * Level-based spell counts by class following D&D 5E rules
 */
export function getSpellcastingInfo(
  characterClass: CharacterClass,
  level: number = 1,
): SpellcastingInfo | null {
  if (!characterClass.spellcasting && level === 1) {
    return null;
  }

  const spellcasting = characterClass.spellcasting;

  // Level 1 defaults - used for reference or base values
  const baseSpellcasting: Record<string, Partial<SpellcastingInfo>> = {
    Wizard: {
      cantripsKnown: 3,
      spellsKnown: 6, // In spellbook
      hasSpellbook: true,
      ritualCasting: true,
      spellcastingAbility: 'intelligence',
    },
    Cleric: {
      cantripsKnown: 3,
      spellsPrepared: 1, // Wis mod + level (minimum 1)
      ritualCasting: true,
      spellcastingAbility: 'wisdom',
    },
    Bard: {
      cantripsKnown: 2,
      spellsKnown: 4,
      ritualCasting: false,
      spellcastingAbility: 'charisma',
    },
    Druid: {
      cantripsKnown: 2,
      spellsPrepared: 1, // Wis mod + level (minimum 1)
      ritualCasting: true,
      spellcastingAbility: 'wisdom',
    },
    Sorcerer: {
      cantripsKnown: 4,
      spellsKnown: 2,
      ritualCasting: false,
      spellcastingAbility: 'charisma',
    },
    Warlock: {
      cantripsKnown: 2,
      spellsKnown: 2,
      isPactMagic: true,
      ritualCasting: false,
      spellcastingAbility: 'charisma',
    },
    Paladin: {
      cantripsKnown: 0,
      spellsPrepared: 0,
      ritualCasting: false,
      spellcastingAbility: 'charisma',
    },
    Ranger: {
      cantripsKnown: 0,
      spellsKnown: 0,
      ritualCasting: false,
      spellcastingAbility: 'wisdom',
    },
  };

  // Use case-insensitive lookup
  const normalizedClassName =
    characterClass.name.charAt(0).toUpperCase() + characterClass.name.slice(1).toLowerCase();
  const classBase = baseSpellcasting[normalizedClassName];

  if (!classBase && !spellcasting) {
    return null;
  }

  // Handle level-based scaling
  const result: SpellcastingInfo = {
    cantripsKnown: classBase?.cantripsKnown || 0,
    spellsKnown: classBase?.spellsKnown,
    spellsPrepared: classBase?.spellsPrepared,
    hasSpellbook: classBase?.hasSpellbook || false,
    isPactMagic: classBase?.isPactMagic || false,
    ritualCasting: classBase?.ritualCasting || false,
    spellcastingAbility:
      classBase?.spellcastingAbility ||
      (spellcasting?.ability as SpellcastingInfo['spellcastingAbility']) ||
      'intelligence',
  };

  const srdClass = findSrdClass(normalizedClassName);
  if (srdClass) {
    result.cantripsKnown = getSrdCantripsKnown(srdClass.name, level);
    const { known } = getSrdSpellQuotas(srdClass.name, level, 0);
    if (srdClass.spellcasting?.knownSpellsByLevel || result.hasSpellbook) {
      result.spellsKnown = known;
    }
  }

  // Base preparation: the ability modifier is added where the scores are known.
  if (normalizedClassName === 'Cleric' || normalizedClassName === 'Druid') {
    result.spellsPrepared = level;
  }
  if (normalizedClassName === 'Paladin') {
    result.spellsPrepared = level >= 2 ? Math.floor(level / 2) : 0;
  }

  return result;
}
