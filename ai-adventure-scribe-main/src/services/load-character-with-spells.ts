/**
 * loadCharacterWithSpells implementation, split out of character-loader.ts.
 */

import { buildAbilityScores } from './build-ability-scores';
import { characterSpellService } from './characterSpellApi';
import { hydrateCharacterStats } from './hydrate-character-stats';
import { loadGrantedClassIdentity } from './load-granted-class-identity';
import { limitedFeatureRule } from '../../shared/limited-feature-counts';
import { preparesFromClassList } from '../../shared/prepared-spells';
import { isSpellUuid } from '../../shared/spell-aliases';

import type { CharacterSpellData } from './characterSpellApi';
import type { Character, CharacterClass, CharacterBackground } from '@/types/character';

import logger from '@/lib/logger';
import { issue1784Api } from '@/services/issue-1784-api';
import { userDataApi } from '@/services/user-data-api';
import {
  parseClassLevels,
  parseJsonField,
  resolveRace,
  resolveSubrace,
} from '@/utils/character/data-transformers';
import { equipmentRowsToInventory } from '@/utils/character/equipment-rows-to-inventory';
import {
  parseOptionalProficiencyList,
  parseSavingThrowProficiencies,
} from '@/utils/character/parse-proficiency-list';
import { parsePersonalityEnvelope } from '@/utils/character/personality-envelope';
import { parseSpellSlots } from '@/utils/character/spell-slots';
import { convertSpellIdsToFrontend } from '@/utils/spell-id-mapping';

type HeldFeatureUse = {
  name: string;
  remaining: number;
  max?: number;
  levelAcquired: number;
};

/** "Action Surge (1 use)" and "Action Surge" are one pool. The count table owns the aliases. */
function trackedResourceKey(className: string | null, featureName: string): string {
  const rule = limitedFeatureRule(className, featureName);
  if (rule?.kind === 'count' && rule.family === 'fighter-action-surge') return 'action_surge';
  return featureName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Highest library level at or below the character; a same-level tie keeps the earlier name. */
function heldUseWins(next: HeldFeatureUse, prior: HeldFeatureUse, level: number): boolean {
  const nextHeld = next.levelAcquired <= level;
  const priorHeld = prior.levelAcquired <= level;
  if (nextHeld !== priorHeld) return nextHeld;
  if (next.levelAcquired !== prior.levelAcquired) {
    return nextHeld
      ? next.levelAcquired > prior.levelAcquired
      : next.levelAcquired < prior.levelAcquired;
  }
  return next.name < prior.name;
}

/**
 * Load a complete character with all spell data populated
 * @param characterId - Character ID to load
 * @param userId - Optional user ID for ownership validation (SECURITY: strongly recommended)
 * @returns Complete character object with spell arrays populated
 */
export async function loadCharacterWithSpells(
  characterId: string,
  userId?: string,
): Promise<Character | null> {
  try {
    logger.info(`🔄 [CharacterLoader] Loading character ${characterId} with spells`);

    void userId;
    // Equipment is what the sheet's attacks, equipment and inventory sections are built from
    // (#2531). It is supplementary to the character record, so a failed request leaves
    // `inventory` unset rather than failing the game load.
    const [characterData, equipmentRows] = await Promise.all([
      userDataApi.getCharacter(characterId),
      issue1784Api.getCharacterEquipment(characterId).catch((error: unknown) => {
        logger.warn('[CharacterLoader] Character equipment request failed', {
          characterId,
          error,
        });
        return null;
      }),
    ]);

    if (!characterData) {
      logger.error('[CharacterLoader] Character not found or access denied');
      return null;
    }

    // Transform basic character data
    const stats = Array.isArray(characterData.character_stats)
      ? characterData.character_stats[0]
      : characterData.character_stats;

    // #757: resolve the full race/subrace record from the data tables. Building a
    // name-only race here dropped `speed`, so the game panel's derivation fell back
    // to the default 30 while the standalone sheet (which resolves the record) showed
    // the race's real speed.
    const characterRace = resolveRace(characterData.race);
    const characterSubrace = resolveSubrace(characterRace, characterData.subrace);
    const characterClass = characterData.class
      ? ({ name: characterData.class } as Partial<CharacterClass>)
      : null;
    const characterBackground = characterData.background
      ? ({ name: characterData.background } as Partial<CharacterBackground>)
      : null;

    // Parse spell data from the characters table first (primary source)
    let cantrips: string[] = [];
    let knownSpells: string[] = [];
    let preparedSpells: string[] = [];
    let ritualSpells: string[] = [];

    // Parse spell data from database fields - handles comma-separated TEXT format
    const parseSpellString = (spellString: string | null): string[] => {
      if (!spellString || spellString.trim() === '') return [];
      return spellString
        .split(',')
        .map((spell) => spell.trim())
        .filter((spell) => spell.length > 0);
    };

    logger.info(`📖 [CharacterLoader] Loading spells from characters table for ${characterId}`);
    cantrips = parseSpellString(characterData.cantrips);
    knownSpells = parseSpellString(characterData.known_spells);
    preparedSpells = parseSpellString(characterData.prepared_spells); // Now exists in database
    ritualSpells = parseSpellString(characterData.ritual_spells); // Now exists in database

    logger.debug(`📊 [CharacterLoader] Parsed spells from characters table:`, {
      cantrips: cantrips.length,
      knownSpells: knownSpells.length,
      preparedSpells: preparedSpells.length,
      ritualSpells: ritualSpells.length,
      rawCantrips: characterData.cantrips,
      rawKnownSpells: characterData.known_spells,
    });

    // Optional enhancement: Try to load additional spell data from API
    try {
      logger.info(`🔍 [CharacterLoader] Attempting to enhance with API data...`);
      const spellData = await characterSpellService.getCharacterSpells(characterId);

      if (spellData && (spellData.cantrips.length > 0 || spellData.spells.length > 0)) {
        logger.info(`🎯 [CharacterLoader] Found API spell data:`, {
          apiCantrips: spellData.cantrips.length,
          apiSpells: spellData.spells.length,
        });

        // Normalize API spell identifiers to frontend kebab-case IDs. Current
        // responses use canonical slugs in `id`; legacy records may use UUIDs
        // or either of the older field aliases. #2373: a UUID names no spell
        // here, so the name that came with it is used.
        const getApiSpellId = (spell: CharacterSpellData): string | undefined => {
          const id =
            spell.id ||
            (spell as CharacterSpellData & { spell_id?: string }).spell_id ||
            (spell as CharacterSpellData & { spellId?: string }).spellId;
          return id && isSpellUuid(id) && spell.name ? spell.name : id;
        };
        const cantripIds = spellData.cantrips
          .map(getApiSpellId)
          .filter((id): id is string => Boolean(id));
        const spellIds = spellData.spells
          .map(getApiSpellId)
          .filter((id): id is string => Boolean(id));

        const apiCantrips = convertSpellIdsToFrontend(cantripIds);
        const apiKnownSpells = convertSpellIdsToFrontend(spellIds);

        // Merge API data with database data (prefer API data if available)
        if (apiCantrips.length > 0) {
          logger.info(`🔄 [CharacterLoader] Using API cantrips instead of database cantrips`);
          cantrips = apiCantrips;
        }
        if (apiKnownSpells.length > 0) {
          logger.info(`🔄 [CharacterLoader] Using API spells instead of database spells`);
          knownSpells = apiKnownSpells;
          // #2373: an old hero can have UUIDs in the prepared list. The API has read them.
          if (preparedSpells.some(isSpellUuid)) {
            preparedSpells = [
              ...preparedSpells.filter((ref) => !isSpellUuid(ref)),
              ...convertSpellIdsToFrontend(
                spellData.spells
                  .filter((spell) => spell.is_prepared)
                  .flatMap((spell) => getApiSpellId(spell) ?? []),
              ),
            ];
          }
          // Update prepared spells if we got new known spells. #2327: not for a class that prepares
          // from the class list: there the server says what is prepared today.
          if (preparedSpells.length === 0 && !preparesFromClassList(characterData.class)) {
            preparedSpells = [...knownSpells];
          }
        }

        logger.info(`✅ [CharacterLoader] Enhanced with API data:`, {
          finalCantrips: cantrips.length,
          finalKnownSpells: knownSpells.length,
          finalPreparedSpells: preparedSpells.length,
        });
      } else {
        logger.info(`📝 [CharacterLoader] No API spell data found, using database data`);
      }
    } catch (spellError) {
      logger.warn(`⚠️ [CharacterLoader] API enhancement failed, using database data:`, spellError);
      // Continue with database spell data - this is not a fatal error
    }

    // #1019: subclass and granted features live in their own tables. The
    // character GET does not carry them, so the sheet read them here.
    const classIdentity = await loadGrantedClassIdentity(
      characterId,
      typeof characterData.class === 'string' ? characterData.class : null,
    );

    // #824: the session sheet's attack list reads fightingStyles off this object. The
    // record's styles were never carried here, so a ranged weapon showed +5 on the sheet
    // while the roll — which reads the DB row — used +7. Same normalization as
    // transformCharacterData: a JSON string parses, an array passes through, and strings
    // fold to the canonical lowercase snake spelling ('Archery' -> 'archery') that the
    // FIGHTING_STYLES lookup is keyed by.
    const fightingStylesRaw =
      typeof characterData.fighting_styles === 'string'
        ? parseJsonField<unknown>(characterData.fighting_styles, [])
        : characterData.fighting_styles;
    const fightingStyles = Array.isArray(fightingStylesRaw)
      ? fightingStylesRaw
          .filter((style): style is string => typeof style === 'string')
          .map((style) => style.toLowerCase().replace(/\s+/g, '_'))
      : [];

    // Same class_features payload the standalone sheet reads. GET writes
    // divine_sense { maxUses, currentUses } onto it (characters.ts).
    const classFeaturesRaw = characterData.class_features;
    const classFeatures =
      typeof classFeaturesRaw === 'string'
        ? parseJsonField<Character['classFeatures']>(classFeaturesRaw, undefined)
        : classFeaturesRaw && typeof classFeaturesRaw === 'object'
          ? (classFeaturesRaw as Character['classFeatures'])
          : undefined;

    const trackedFeatures = { ...classFeatures };
    const className = typeof characterData.class === 'string' ? characterData.class : null;
    const characterLevel = typeof characterData.level === 'number' ? characterData.level : 0;
    const heldUses = new Map<string, HeldFeatureUse>();
    for (const feature of classIdentity.featureUses ?? []) {
      const key = trackedResourceKey(className, feature.name);
      const candidate: HeldFeatureUse = {
        name: feature.name,
        remaining: feature.remaining,
        levelAcquired: feature.levelAcquired ?? 0,
        ...(feature.max !== undefined ? { max: feature.max } : {}),
      };
      const prior = heldUses.get(key);
      if (!prior || heldUseWins(candidate, prior, characterLevel)) heldUses.set(key, candidate);
    }
    for (const [key, feature] of heldUses) {
      const prior = trackedFeatures[key];
      trackedFeatures[key] = {
        ...(prior && typeof prior === 'object' ? prior : {}),
        currentUses: feature.remaining,
        ...(feature.max !== undefined ? { maxUses: feature.max } : {}),
      };
    }

    // Construct complete character object
    const loadedCharacter: Character = {
      id: characterData.id,
      user_id: characterData.user_id || '',
      name: characterData.name,
      race: characterRace,
      subrace: characterSubrace,
      class: characterClass as CharacterClass | null,
      ...(classIdentity.subclassName ? { subclassName: classIdentity.subclassName } : {}),
      ...(classIdentity.grantedFeatureNames
        ? { grantedFeatureNames: classIdentity.grantedFeatureNames }
        : {}),
      ...(fightingStyles.length > 0 ? { fightingStyles } : {}),
      ...(Object.keys(trackedFeatures).length ? { classFeatures: trackedFeatures } : {}),
      level: characterData.level || 1,
      classLevels: parseClassLevels(characterData.class_levels),
      background: characterBackground as CharacterBackground | null,
      // The server stores and seats this AC value; do not recompute it from
      // ability scores after the character API has already supplied it.
      armorClass: stats?.armor_class ?? undefined,
      // The stat bar reads stored HP from character_stats. Dropping the row
      // here left a premade on "—" for the whole session (#2235).
      character_stats: hydrateCharacterStats(stats),
      abilityScores: buildAbilityScores({
        strength: stats?.strength || 10,
        dexterity: stats?.dexterity || 10,
        constitution: stats?.constitution || 10,
        intelligence: stats?.intelligence || 10,
        wisdom: stats?.wisdom || 10,
        charisma: stats?.charisma || 10,
      }),
      experience: characterData.experience_points || 0,
      alignment: characterData.alignment || '',
      description: characterData.description || '',
      // Proficiencies drive the proficiency bonus on every skill check and
      // saving throw. Without them the sheet reports raw ability modifiers
      // (issue #1827).
      skillProficiencies: parseOptionalProficiencyList(characterData.skill_proficiencies),
      expertiseProficiencies: parseOptionalProficiencyList(characterData.expertise_proficiencies),
      toolProficiencies: parseOptionalProficiencyList(characterData.tool_proficiencies),
      savingThrowProficiencies: parseSavingThrowProficiencies(
        characterData.saving_throw_proficiencies,
      ),
      languages: parseOptionalProficiencyList(characterData.languages),
      // #2261: a typed "quickened fire bolt" in a fight needs the options that the hero knows.
      metamagicOptions: parsePersonalityEnvelope(characterData.personality_notes)?.metamagicOptions,
      personalityTraits: [],
      ideals: [],
      bonds: [],
      flaws: [],
      // #1593: the server's engine-owned flag (characters.ts). Absent means not held, so
      // the session coin is grey rather than hidden.
      inspiration: characterData.inspiration === true,
      equipment: [],
      // #2136: the purse the story moves. Absent when the record does not carry it, so the
      // sheet shows no line rather than a false zero.
      ...(typeof characterData.gold_pieces === 'number'
        ? {
            currency: {
              cp: characterData.copper_pieces ?? 0,
              sp: characterData.silver_pieces ?? 0,
              ep: characterData.electrum_pieces ?? 0,
              gp: characterData.gold_pieces,
              pp: characterData.platinum_pieces ?? 0,
            },
          }
        : {}),
      ...(equipmentRows ? { inventory: equipmentRowsToInventory(equipmentRows) } : {}),
      // Character images
      avatar_url: characterData.avatar_url,
      image_url: characterData.image_url,
      background_image: characterData.background_image,
      // Spell data - this is the key fix!
      cantrips,
      knownSpells,
      preparedSpells,
      ritualSpells,
      spellSlots: parseSpellSlots(characterData.spell_slots),
      // #751 follow-up: the GET payload already carries the sheet's hitDice
      // aggregate (normalizeCharacter folds the server's hit_dice rows, which
      // are the rows RestService spends from). Dropping it here starved the
      // sheet's Hit Dice counters and the rest prompt's dice count on every
      // load and every engine-event refresh — the displays existed but never
      // had data in game.
      ...(characterData.hitDice ? { hitDice: characterData.hitDice } : {}),
    };

    logger.info(`🎯 [CharacterLoader] Successfully loaded character with spells:`, {
      name: loadedCharacter.name,
      id: loadedCharacter.id,
      cantrips: loadedCharacter.cantrips?.length || 0,
      knownSpells: loadedCharacter.knownSpells?.length || 0,
    });

    return loadedCharacter;
  } catch (error) {
    logger.error('[CharacterLoader] Error loading character with spells:', error);
    return null;
  }
}
