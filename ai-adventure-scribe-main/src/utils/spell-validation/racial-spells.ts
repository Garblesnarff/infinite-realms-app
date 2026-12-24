import { RACIAL_SPELLS } from '../../../shared/racial-spells';

import type { Subrace } from '@/types/character';

const SPELL_MINIMUM_LEVELS: Record<string, number> = {
  'hellish-rebuke': 3,
  'faerie-fire': 3,
  darkness: 5,
};

/**
 * Get racial bonus spells for a character
 */
export function getRacialSpells(
  race: string,
  subrace?: Subrace,
  level: number = 1,
): { cantrips: string[]; spells: string[]; bonusCantrips: number; bonusCantripSource?: string } {
  // Default empty response
  const result = {
    cantrips: [] as string[],
    spells: [] as string[],
    bonusCantrips: 0,
    bonusCantripSource: undefined as string | undefined,
  };

  // Get spells from subrace data if available
  if (subrace) {
    if (subrace.cantrips) {
      result.cantrips = [...subrace.cantrips];
    }
    if (subrace.spells) {
      // Traditionally racial spells from data are unlocked at specific levels
      // For now, if level is not specified we assume level 1
      result.spells = [...subrace.spells];
    }
    if (subrace.bonusCantrip) {
      result.bonusCantrips = subrace.bonusCantrip.count;
      result.bonusCantripSource = subrace.bonusCantrip.source;
    }
  }

  // Fallback to the shared mapping for backwards compatibility and level-based unlocks
  // Helper to apply fallback data
  const applyFallback = (key: string) => {
    const fallback = RACIAL_SPELLS[key];
    if (!fallback) return;

    if (result.cantrips.length === 0 && fallback.cantrips) {
      result.cantrips = [...fallback.cantrips];
    }
    if (result.spells.length === 0 && fallback.spells) {
      result.spells = [...fallback.spells];
    }
    if (result.bonusCantrips === 0 && fallback.bonusCantrips) {
      result.bonusCantrips = fallback.bonusCantrips;
      result.bonusCantripSource = fallback.bonusCantripSource;
    }

    // Apply level-based unlocks
    if (fallback.levelUnlocks) {
      fallback.levelUnlocks.forEach((unlock) => {
        if (level >= unlock.level) {
          if (unlock.spells) {
            result.spells = [...new Set([...result.spells, ...unlock.spells])];
          }
          if (unlock.cantrips) {
            result.cantrips = [...new Set([...result.cantrips, ...unlock.cantrips])];
          }
        }
      });
    }
  };

  // Check subrace first, then race for fallback
  const subraceKey = subrace?.name;
  if (subraceKey && RACIAL_SPELLS[subraceKey]) {
    applyFallback(subraceKey);
  } else if (RACIAL_SPELLS[race]) {
    applyFallback(race);
  }

  // Filter spells by minimum required level
  result.spells = result.spells.filter((spell) => level >= (SPELL_MINIMUM_LEVELS[spell] ?? 1));

  return result;
}
