import { ownedSessionCharacter } from './dm-feature-gate.js';
import {
  isFightEffectSpell,
  isPlayerCombatHealingSpell,
  isPlayerCombatSpell,
  resolveCatalogSpell,
} from '../../data/spellData.js';

/**
 * The spells on the session hero's sheet that the engine casts in a fight (#2271). One that is not
 * prepared today is in it: the engine then gets the cast and refuses it with the reason (#2327).
 */
export async function heldFightSpells(sessionId: string, userId: string): Promise<string[]> {
  const character = await ownedSessionCharacter(sessionId, userId);
  if (!character) return [];
  const { getParticipantAbilityProfile } = await import('../combat/data-access.js');
  const profile = await getParticipantAbilityProfile({ characterId: character.id });
  return [
    ...new Set(
      [...profile.spellIds, ...(profile.unpreparedSpellIds ?? [])]
        .map((id) => resolveCatalogSpell(id))
        .filter(
          (spell) =>
            isPlayerCombatHealingSpell(spell) ||
            isPlayerCombatSpell(spell) ||
            isFightEffectSpell(spell),
        )
        .map((spell) => spell!.id),
    ),
  ];
}
