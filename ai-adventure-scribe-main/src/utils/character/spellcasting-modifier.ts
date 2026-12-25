import { abilityModifier } from '../../../shared/ability-modifier';

import type { Character } from '@/types/character';

import { applyRacialBonusesToAbilityScores } from '@/utils/racialAbilityBonuses';

/**
 * The spellcasting modifier of a hero in the creation wizard. Its scores there have no racial bonus
 * yet, so this adds it.
 */
export function wizardSpellcastingModifier(character: Character | null | undefined): number {
  const ability = character?.class?.spellcasting?.ability;
  if (!ability || !character.abilityScores) return 0;
  const scores = applyRacialBonusesToAbilityScores(
    character.abilityScores,
    character.race ?? null,
    character.subrace ?? null,
    character.racialAbilityChoices,
  );
  return abilityModifier(scores[ability]?.score ?? 10);
}
