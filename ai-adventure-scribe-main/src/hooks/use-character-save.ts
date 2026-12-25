// SDK Imports
import { useQueryClient } from '@tanstack/react-query';
import { useState, useMemo, useCallback } from 'react';

// Project Imports
import { logger } from '../lib/logger';

import type { Character } from '@/types/character';

import {
  GAMING_KIT_ITEM_NAMES,
  resolveGamingKit,
} from '@/components/character-creation/steps/equipment-selection/starting-equipment';
import { useAuth } from '@/contexts/AuthContext';
import { useCampaign } from '@/contexts/CampaignContext';
import { useToast } from '@/hooks/use-toast'; // Assuming kebab-case
import { characterBackgroundGenerator } from '@/services/character-background-generator';
import { characterSpellService } from '@/services/characterSpellApi';
import { isLegendRequiredError } from '@/services/legend-gate';
import { userDataApi } from '@/services/user-data-api';
import { transformCharacterForStorage } from '@/types/character';
import {
  transformAbilityScoresForStorage,
  transformEquipmentForStorage,
  transformMulticlassingForStorage,
} from '@/utils/characterTransformations';
import { applyRacialBonusesToAbilityScores } from '@/utils/racialAbilityBonuses';
import { convertSpellIdsToDatabase } from '@/utils/spell-id-mapping';

// Project Types

// Services

/**
 * Constant UUID for local users when no authentication is present
 * This follows the UUID v4 format required by Supabase
 */
const LOCAL_USER_ID = '00000000-0000-0000-0000-000000000000';

interface SaveOptions {
  /** #210 QA-026: when false, a new hero is saved without the automatic background image. */
  generateBackgroundImage?: boolean;
  /**
   * #2327: set it when an earlier try to save this new hero sent something else. It is called when
   * that try worked, so that its hero is the one on the server.
   */
  onOtherHeroSaved?: () => void;
}

/**
 * #2710: Maps the wizard's equipment (string[]) to inventory form.
 * The wizard writes equipment as string[]; the save path expects inventory.
 * The return type is the sheet's inventory type: the passthrough branch hands
 * back sheet-loaded items, which carry itemName (#205) — a narrower declared
 * type would erase that field and risk reintroducing the UUID-into-item_name
 * corruption this function feeds.
 * Exported for testing — useCharacterSave calls this, tests call this.
 */
export const mapWizardEquipmentToInventory = (
  character: Character,
): NonNullable<Character['inventory']> => {
  const inventory: NonNullable<Character['inventory']> = character.inventory?.length
    ? character.inventory
    : (character.equipment || []).map((name) => ({
        itemId: name,
        itemType: 'equipment',
        quantity: 1,
        equipped: false,
      }));
  if (character.id) return inventory;
  const gamingItem = resolveGamingKit(character.toolProficiencies);
  if (!gamingItem) return inventory;

  // #1402: a chosen gaming set replaces the background's default kit rather
  // than being appended alongside it. Drop any non-chosen gaming-kit item, then
  // ensure the chosen one is present.
  const chosenLower = gamingItem.toLowerCase();
  const filtered = inventory.filter((item) => {
    const name = item.itemName ?? item.itemId;
    if (!(GAMING_KIT_ITEM_NAMES as readonly string[]).includes(name)) return true;
    return name.toLowerCase() === chosenLower;
  });
  if (filtered.some((item) => (item.itemName ?? item.itemId).toLowerCase() === chosenLower)) {
    return filtered;
  }
  return [...filtered, { itemId: gamingItem, itemType: 'equipment', quantity: 1, equipped: false }];
};

/**
 * Custom hook for handling character data persistence
 * Provides methods and state for saving character data through the authenticated API
 */
export const useCharacterSave = (): {
  saveCharacter: (character: Character, options?: SaveOptions) => Promise<Character | null>;
  isSaving: boolean;
} => {
  const [isSaving, setIsSaving] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { state: campaignState } = useCampaign();
  const { user } = useAuth();

  /**
   * Generate background image for the character
   * This runs asynchronously after character creation
   */
  const generateBackgroundImage = useCallback(
    async (characterId: string, character: Character): Promise<void> => {
      try {
        logger.info(`Generating background image for character ${characterId}`);

        // Generate the image with character portrait as reference if available
        const options: {
          referenceImageUrl?: string;
          retryAttempts?: number;
          fallbackToDefault?: boolean;
          useSimplifiedPrompt?: boolean;
        } = {};
        if (character.image_url) {
          options.referenceImageUrl = character.image_url;
          logger.info(`Using character image as reference: ${character.image_url}`);
        }

        const imageUrl = await characterBackgroundGenerator.generateCharacterBackground(
          character,
          options,
        );

        // Update the character with the generated image URL
        try {
          await userDataApi.updateCharacter(characterId, {
            background_image: imageUrl,
          });
          logger.info(
            `Successfully generated and saved background image for character ${characterId}`,
          );

          // Invalidate specific queries to refresh the UI with the new image
          queryClient.invalidateQueries({ queryKey: ['characters'] });

          // Show success notification
          toast({
            title: 'Character Background Generated',
            description: 'Your character background image has been created successfully.',
          });
        } catch (error) {
          logger.error('Error updating character with background image:', error);
        }
      } catch (error) {
        logger.error(`Failed to generate background image for character ${characterId}:`, error);

        // Show user-friendly error notification
        toast({
          title: 'Background Image Generation Failed',
          description:
            "We couldn't generate a background image for your character, but your character was created successfully. You can add an image later.",
          variant: 'destructive',
        });

        // Don't throw error - character creation should still succeed even if image generation fails
      }
    },
    [toast, queryClient],
  );

  /**
   * Saves character data through the authenticated character API
   * Handles both creation and updates of character data
   * @param character - The character data to save
   * @param options.generateBackgroundImage - #210 QA-026: when false, a new
   * character is created without the automatic background image. Defaults to
   * true (the previous always-generate behavior).
   * @returns Promise<Character | null> The saved character data or null if save failed
   */
  const saveCharacter = useCallback(
    async (character: Character, options?: SaveOptions): Promise<Character | null> => {
      if (!character) return null;

      try {
        setIsSaving(true);

        const effectiveCampaignId = character.campaign_id || campaignState.campaign?.id || null;

        // Transform and save character data
        const characterData = {
          ...transformCharacterForStorage({
            ...character,
            campaign_id: effectiveCampaignId,
            // Use authenticated user ID if available, otherwise use local UUID
            user_id: user?.id || LOCAL_USER_ID,
          }),
          ...transformMulticlassingForStorage(character),
          name: (character.name ?? '').trim(),
        };

        logger.info('Saving character data:', characterData);

        // ⚡ Bolt: Define internal spell save helper to allow parallelization
        const saveSpells = async (id: string): Promise<void> => {
          if (
            (!character.cantrips || character.cantrips.length === 0) &&
            (!character.knownSpells || character.knownSpells.length === 0) &&
            (!character.preparedSpellIds || character.preparedSpellIds.length === 0)
          ) {
            return;
          }

          try {
            // #2710: include prepared spells (they may not be in cantrips/known).
            // #1909: not for a Wizard, who prepares only from the spellbook (knownSpells), so
            // the server can refuse a prepared spell that is not in it.
            const frontendSpellIds = [
              ...(character.cantrips || []),
              ...(character.knownSpells || []),
              ...(character.class?.name === 'Wizard' ? [] : character.preparedSpellIds || []),
            ];
            // Dedupe: a prepared spell is also in knownSpells.
            const uniqueIds = [...new Set(frontendSpellIds)];
            const databaseSpellIds = convertSpellIdsToDatabase(uniqueIds);

            // #2710: send the prepared set as database UUIDs (no lossy
            // name→kebab→UUID round trip; use the ids directly).
            const preparedDatabaseIds = convertSpellIdsToDatabase(character.preparedSpellIds || []);

            if (databaseSpellIds.length > 0) {
              await characterSpellService.saveCharacterSpells(id, {
                spells: databaseSpellIds,
                className: character.class?.name || '',
                prepared: preparedDatabaseIds,
              });
              logger.info(`✅ Successfully saved spells for character ${id}`);
            }
          } catch (spellError) {
            logger.warn('❌ Spell save failed but continuing:', spellError);
            // Show the server's reason (for example, the spell catalog is not loaded yet) on
            // create and on sheet updates alike; a silent failure looks like saved spells.
            const reason = spellError instanceof Error ? spellError.message : '';
            toast({
              title: character.id ? 'Spells not saved' : 'Partial Save Success',
              description: character.id
                ? reason || 'Your spell changes were not saved.'
                : `Character created but spell assignment failed.${reason ? ` ${reason}` : ''}`,
              variant: 'destructive',
            });
          }
        };

        // For new characters, use atomic RPC function
        let savedCharacter: Character;
        if (!characterData.id) {
          // The wizard holds base scores. Store final scores (racial bonus applied once, here)
          // so saves derive from what is persisted and reads never re-add the bonus.
          // #620: HP and AC are server-computed from these scores, the class and
          // the equipment; the client sends inputs only.
          const finalAbilityScores = applyRacialBonusesToAbilityScores(
            character.abilityScores!,
            character.race || null,
            character.subrace || null,
            character.racialAbilityChoices,
          );

          // Transform stats data
          const statsData = transformAbilityScoresForStorage(
            finalAbilityScores,
            '00000000-0000-0000-0000-000000000000', // Temporary ID, will be replaced
          );

          // Transform equipment data if present
          // #2710: map wizard equipment (string[]) to inventory form.
          const effectiveInventory = mapWizardEquipmentToInventory(character);
          const equipmentData =
            effectiveInventory.length > 0
              ? transformEquipmentForStorage(
                  { ...character, inventory: effectiveInventory },
                  '00000000-0000-0000-0000-000000000000',
                )
              : null;

          const createdCharacter = await userDataApi.createCharacter({
            ...characterData,
            ...(character.newHeroId ? { hero_id: character.newHeroId } : {}),
            stats: {
              strength: statsData.strength,
              dexterity: statsData.dexterity,
              constitution: statsData.constitution,
              intelligence: statsData.intelligence,
              wisdom: statsData.wisdom,
              charisma: statsData.charisma,
            },
            equipment: equipmentData || undefined,
          });
          const newCharacterId = createdCharacter.id;
          characterData.id = newCharacterId;
          savedCharacter = {
            ...character,
            id: newCharacterId,
            campaign_id: effectiveCampaignId,
            abilityScores: finalAbilityScores,
          };

          // #2327: an earlier try made this hero, and only its answer was lost. The server keeps the
          // hero of that try. If the player changed something since, it is not the one on the screen.
          if (createdCharacter.already_saved === true && options?.onOtherHeroSaved) {
            toast({
              title: 'An earlier try was saved',
              description:
                'That hero may not have your last changes. To save the hero on this screen too, press the button again. Then delete the one that you do not want.',
              variant: 'destructive',
            });
            queryClient.invalidateQueries({ queryKey: ['characters'] });
            options.onOtherHeroSaved();
            return null;
          }

          // Save spells after creation (needs the new ID)
          await saveSpells(newCharacterId);
        } else {
          // Check authentication for updates
          if (!user) {
            throw new Error('Authentication required for updating characters');
          }

          // ⚡ Bolt: Parallelize all database operations for existing characters.
          // This reduces database round-trips and improves save performance.
          // #620: ability scores are inputs; HP and AC are server-computed on
          // the upsert (level-1 max HP re-derives there, current HP keeps
          // damage already taken), so the client sends no derived values.
          const transformedStatsData = transformAbilityScoresForStorage(
            character.abilityScores!,
            characterData.id,
          );
          const { character_id: _characterId, ...rawStatsData } = transformedStatsData;
          const statsData: Partial<Omit<typeof transformedStatsData, 'character_id'>> =
            rawStatsData;

          // #2710: the wizard writes equipment as string[] (never inventory).
          // Map it to inventory form so the rows are saved.
          // #2710: map wizard equipment (string[]) to inventory form.
          const effectiveInventory = mapWizardEquipmentToInventory(character);
          const equipmentData =
            effectiveInventory.length > 0
              ? transformEquipmentForStorage(
                  { ...character, inventory: effectiveInventory },
                  characterData.id,
                )
              : undefined;

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const promises: Promise<any>[] = [
            userDataApi.updateCharacter(characterData.id, {
              ...characterData,
              ...(equipmentData ? { equipment: equipmentData } : {}),
            }),
            userDataApi.updateCharacterStats(characterData.id, statsData),
            saveSpells(characterData.id),
          ];

          const results = await Promise.all(promises);

          // Check for core character update error (first promise)
          const updateResult = results[0];
          if (updateResult?.error) throw updateResult.error;

          // Log warnings for other potential failures but don't fail the entire operation
          if (results[1]?.error) logger.warn('Stats save failed but continuing:', results[1].error);

          savedCharacter = { ...character, campaign_id: effectiveCampaignId };
        }

        // Generate background image asynchronously for new characters
        // Don't block character creation on image generation
        // #210 QA-026: skipped when the Finalization toggle is off.
        if (!character.id && characterData.id && options?.generateBackgroundImage !== false) {
          generateBackgroundImage(characterData.id, savedCharacter);
        }

        // Invalidate queries for character lists
        queryClient.invalidateQueries({ queryKey: ['characters'] });
        if (effectiveCampaignId) {
          queryClient.invalidateQueries({
            queryKey: ['campaign', effectiveCampaignId, 'characters'],
          });
        }

        // Return the complete character data
        return savedCharacter;
      } catch (error: unknown) {
        logger.error('Error saving character:', error);
        // #1344: the wizard shows the Legend gate for this refusal, not a save error.
        if (isLegendRequiredError(error)) throw error;
        toast({
          title: 'Save Error',
          description: `Failed to save character: ${error instanceof Error ? error.message : 'Unknown error'}`,
          variant: 'destructive',
        });
        return null;
      } finally {
        setIsSaving(false);
      }
    },
    [campaignState.campaign?.id, user?.id, toast, queryClient, generateBackgroundImage],
  );

  return useMemo(
    () => ({
      saveCharacter,
      isSaving,
    }),
    [saveCharacter, isSaving],
  );
};
