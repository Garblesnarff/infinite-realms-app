import { ownedSessionCharacter } from './dm-feature-gate.js';
import {
  isPlayerCombatHealingSpell,
  isPlayerCombatSpell,
  resolveCatalogSpell,
} from '../../data/spellData.js';

/** The spells on the session hero's sheet that the engine casts in a fight (#2271). */
export async function heldFightSpells(sessionId: string, userId: string): Promise<string[]> {
  const character = await ownedSessionCharacter(sessionId, userId);
  if (!character) return [];
  const { getParticipantAbilityProfile } = await import('../combat/data-access.js');
  const profile = await getParticipantAbilityProfile({ characterId: character.id });
  return [
    ...new Set(
      profile.spellIds
        .map((id) => resolveCatalogSpell(id))
        .filter((spell) => isPlayerCombatHealingSpell(spell) || isPlayerCombatSpell(spell))
        .map((spell) => spell!.id),
    ),
  ];
}
