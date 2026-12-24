/**
 * loadCharacterBySession implementation, split out of character-loader.ts.
 */

import { buildAbilityScores } from './build-ability-scores';
import { hydrateCharacterStats } from './hydrate-character-stats';

import type { Character, CharacterClass, CharacterBackground } from '@/types/character';

import logger from '@/lib/logger';
import { issue1784Api } from '@/services/issue-1784-api';
import { userDataApi } from '@/services/user-data-api';
import { parseClassLevels, resolveRace, resolveSubrace } from '@/utils/character/data-transformers';
import {
  parseOptionalProficiencyList,
  parseSavingThrowProficiencies,
} from '@/utils/character/parse-proficiency-list';

/**
 * Load character details by game session ID.
 * Resolves the character_id from the session, then loads the character with equipment.
 *
 * @param sessionId - The game session ID
 * @param userId - Optional user ID for ownership validation (SECURITY: strongly recommended)
 * @returns Character object or undefined if not found
 */
export async function loadCharacterBySession(
  sessionId: string,
  _userId?: string,
): Promise<Character | undefined> {
  try {
    // The authenticated server route performs the ownership check. game_sessions has no user_id column.
    const session = await userDataApi.getSession(sessionId);

    if (!session?.character_id) return undefined;

    const [characterData, equipmentData] = await Promise.all([
      userDataApi.getCharacter(session.character_id),
      issue1784Api.getCharacterEquipment(session.character_id),
    ]);

    if (!characterData) return undefined;

    const characterRace = resolveRace(characterData.race);
    const characterSubrace = resolveSubrace(characterRace, characterData.subrace);
    const characterClass = characterData.class
      ? ({ name: characterData.class } as Partial<CharacterClass>)
      : null;
    const characterBackground = characterData.background
      ? ({ name: characterData.background } as Partial<CharacterBackground>)
      : null;

    return {
      id: characterData.id,
      user_id: characterData.user_id,
      name: characterData.name,
      race: characterRace,
      subrace: characterSubrace,
      class: characterClass as CharacterClass | null,
      level: characterData.level,
      // #2213: the table hides the Level Up button for a hero with two classes.
      classLevels: parseClassLevels(characterData.class_levels),
      background: characterBackground as CharacterBackground | null,
      armorClass: characterData.character_stats?.[0]?.armor_class ?? undefined,
      character_stats: hydrateCharacterStats(characterData.character_stats?.[0]),
      description: characterData.description,
      abilityScores: characterData.character_stats?.[0]
        ? buildAbilityScores({
            strength: characterData.character_stats[0].strength,
            dexterity: characterData.character_stats[0].dexterity,
            constitution: characterData.character_stats[0].constitution,
            intelligence: characterData.character_stats[0].intelligence,
            wisdom: characterData.character_stats[0].wisdom,
            charisma: characterData.character_stats[0].charisma,
          })
        : undefined,
      experience: characterData.experience_points || 0,
      alignment: characterData.alignment || '',
      // See load-character-with-spells.ts — the proficiency columns carry the
      // proficiency bonus for skills and saves (issue #1827).
      skillProficiencies: parseOptionalProficiencyList(characterData.skill_proficiencies),
      expertiseProficiencies: parseOptionalProficiencyList(characterData.expertise_proficiencies),
      toolProficiencies: parseOptionalProficiencyList(characterData.tool_proficiencies),
      savingThrowProficiencies: parseSavingThrowProficiencies(
        characterData.saving_throw_proficiencies,
      ),
      languages: parseOptionalProficiencyList(characterData.languages),
      // #751 follow-up: same hitDice carry as loadCharacterWithSpells — the
      // GET payload's aggregate, folded by normalizeCharacter from the rows
      // RestService spends from.
      ...(characterData.hitDice ? { hitDice: characterData.hitDice } : {}),
      personalityTraits: [],
      ideals: [],
      bonds: [],
      flaws: [],
      equipment: equipmentData.map((item: { item_name: string }) => item.item_name),
    };
  } catch (error) {
    logger.error('[CharacterLoader] Error loading character by session:', error);
    return undefined;
  }
}
