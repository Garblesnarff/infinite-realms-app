import { Loader2, Sparkles, Image as ImageIcon, Wand2, CheckCircle, ImageOff } from 'lucide-react';
import React, { useId, useState } from 'react';

import { isDraconicBloodline } from '../../../../shared/class-feature-choices';
import {
  computeServerArmorClass,
  withStartingPackageEquipped,
} from '../../../../shared/creation-armor-class';
import { CharacterPreviewAbilityScores } from '../shared/CharacterPreviewAbilityScores';
import {
  summarizeEnhancements,
  summarizePhysicalTraits,
  summarizeSpells,
} from './character-finalization/summary-sections';
import { useCharacterFinalization } from './character-finalization/use-character-finalization';
import { describeStartingEquipment } from './equipment-selection/starting-equipment';
import { getCharacterNameError } from '../wizard/validation-rules';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useCharacter } from '@/contexts/CharacterContext';
import { SmallPicture } from '@/features/campaigns/table/SmallPicture';
import { getBaseSpeed } from '@/utils/character-calculations';
import { applyRacialBonusesToAbilityScores } from '@/utils/racialAbilityBonuses';

/**
 * CharacterFinalization component for character creation
 * Final step to review character, generate AI description and detailed design sheet
 */
const CharacterFinalization: React.FC = () => {
  const descriptionId = useId();
  const themeId = useId();
  const nameId = useId();
  const backgroundImageId = useId();

  const {
    state,
    isGeneratingDescription,
    isGeneratingAvatar,
    isGeneratingImage,
    selectedTheme,
    setSelectedTheme,
    generationStep,
    imageQuota,
    avatarTrouble,
    sheetTrouble,
    handleDescriptionChange,
    handleGenerateDescription,
    handleGenerateAvatar,
    handleGenerateImage,
  } = useCharacterFinalization();
  const { dispatch } = useCharacter();
  const character = state.character;

  // #920: a build can reach this step with a missing or invalid name (the
  // name gate only runs when leaving Basic Info; drafts, the ?step= param and
  // browser history can all land here without passing it). Offer the name
  // field in place, wired to the same UPDATE_CHARACTER state Basic Info uses.
  // Latched at mount so typing the first character doesn't swap the input
  // for plain text.
  const [nameInputArmed] = useState(() => getCharacterNameError(character?.name || '') !== null);
  const [nameError, setNameError] = useState<string | null>(null);
  const showNameInput = nameInputArmed || getCharacterNameError(character?.name || '') !== null;

  const handleNameChange = (name: string): void => {
    dispatch({ type: 'UPDATE_CHARACTER', payload: { name } });
    if (nameError) {
      setNameError(null);
    }
  };

  const handleNameBlur = (): void => {
    setNameError(getCharacterNameError(character?.name || ''));
  };
  const finalScores = character?.abilityScores
    ? applyRacialBonusesToAbilityScores(
        character.abilityScores,
        character.race ?? null,
        character.subrace ?? null,
        character.racialAbilityChoices,
      )
    : null;
  const creationArmor = withStartingPackageEquipped(
    (character?.equipment ?? []).map((name) => ({ item_name: name, equipped: false })),
  );
  const armorClass = finalScores
    ? computeServerArmorClass(
        character?.class?.name,
        {
          dexterity: finalScores.dexterity.score,
          constitution: finalScores.constitution.score,
          wisdom: finalScores.wisdom.score,
        },
        creationArmor,
        character?.fightingStyles,
        isDraconicBloodline(character?.classFeatures),
      )
    : null;
  const spellSummary = summarizeSpells(character);
  const enhancementSummary = summarizeEnhancements(character);
  const physicalSummary = summarizePhysicalTraits(character);
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold text-center mb-6">Finalize Your Character</h2>

      {/* Character Summary */}
      <div className="bg-muted/50 p-4 rounded-lg border">
        <h3 className="font-semibold mb-3 flex items-center">
          <CheckCircle className="mr-2 h-5 w-5 text-green-600" />
          Character Summary
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            {showNameInput ? (
              <div className="space-y-1">
                <Label htmlFor={nameId}>
                  <strong>Name:</strong> <span className="text-red-500">*</span>
                </Label>
                <Input
                  id={nameId}
                  placeholder="Enter your character's name..."
                  value={state.character?.name || ''}
                  onChange={(e) => handleNameChange(e.target.value)}
                  onBlur={handleNameBlur}
                  aria-invalid={!!nameError}
                  aria-describedby={nameError ? `${nameId}-error` : undefined}
                />
                {nameError && (
                  <p id={`${nameId}-error`} role="alert" className="text-red-500 text-xs">
                    {nameError}
                  </p>
                )}
              </div>
            ) : (
              <>
                <strong>Name:</strong> {state.character?.name || 'Not set'}
              </>
            )}
          </div>
          <div>
            <strong>Race:</strong> {state.character?.race?.name || 'Not selected'}
          </div>
          <div>
            <strong>Class:</strong> {state.character?.class?.name || 'Not selected'}
          </div>
          <div>
            <strong>Background:</strong> {state.character?.background?.name || 'Not selected'}
          </div>
          <div>
            <strong>Alignment:</strong> {state.character?.alignment || 'Not set'}
          </div>
          <div>
            <strong>Level:</strong> {state.character?.level || 1}
          </div>
          <div className="md:col-span-2">
            <strong>Equipment:</strong> {describeStartingEquipment(state.character)}
          </div>
          {(spellSummary.cantrips.length > 0 || spellSummary.spells.length > 0) && (
            <div className="md:col-span-2 text-sm" data-testid="summary-spells">
              <h4 className="font-semibold">Spells</h4>
              {spellSummary.cantrips.length > 0 && (
                <div>
                  <strong>Cantrips:</strong> {spellSummary.cantrips.join(', ')}
                </div>
              )}
              {spellSummary.spells.length > 0 && (
                <div>
                  <strong>Spells:</strong> {spellSummary.spells.join(', ')}
                </div>
              )}
            </div>
          )}
          {enhancementSummary.length > 0 && (
            <div className="md:col-span-2 text-sm" data-testid="summary-enhancements">
              <h4 className="font-semibold">Enhancements</h4>
              {enhancementSummary.map((row, index) => (
                <div key={`${row.label}-${index}`}>
                  <strong>{row.label}:</strong> {row.value}
                </div>
              ))}
            </div>
          )}
          {physicalSummary.length > 0 && (
            <div className="md:col-span-2 text-sm" data-testid="summary-physical">
              <h4 className="font-semibold">Physical Traits</h4>
              {physicalSummary.map((row, index) => (
                <div key={`${row.label}-${index}`}>
                  <strong>{row.label}:</strong> {row.value}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {character && finalScores && (
        <section
          aria-label="Final character statistics"
          className="bg-muted/50 p-4 rounded-lg space-y-3"
        >
          <CharacterPreviewAbilityScores character={character} />
          <p>
            Armor Class: <strong>{armorClass}</strong>
          </p>
          <p>
            Speed: <strong>{getBaseSpeed(character)} ft</strong>
          </p>
        </section>
      )}

      {/* Proficiencies Summary */}
      {state.character && (
        <div className="bg-muted/50 p-4 rounded-lg border">
          <h3 className="font-semibold mb-3 flex items-center">
            <CheckCircle className="mr-2 h-5 w-5 text-green-600" />
            Proficiencies & Languages
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm space-y-2">
            <div>
              <strong>Skills:</strong>{' '}
              {(state.character.skillProficiencies?.length || 0) > 0
                ? state.character.skillProficiencies?.join(', ') || 'None'
                : 'None'}
            </div>
            <div>
              <strong>Tools:</strong>{' '}
              {(state.character.toolProficiencies?.length || 0) > 0
                ? state.character.toolProficiencies?.join(', ') || 'None'
                : 'None'}
            </div>
            <div>
              <strong>Saving Throws:</strong>{' '}
              {(state.character.savingThrowProficiencies?.length || 0) > 0
                ? (state.character.savingThrowProficiencies || [])
                    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
                    .join(', ')
                : 'None'}
            </div>
            <div>
              <strong>Languages:</strong>{' '}
              {(state.character.languages?.length || 0) > 0
                ? state.character.languages?.join(', ') || 'None'
                : 'None'}
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left Column - Description */}
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor={descriptionId}>Character Description</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleGenerateDescription}
                disabled={isGeneratingDescription || !state.character?.name?.trim()}
                className="ml-2"
              >
                {isGeneratingDescription ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <Wand2 className="mr-2 h-4 w-4" />
                    {state.character?.description?.trim() ? 'Regenerate' : 'Generate'} with AI
                  </>
                )}
              </Button>
            </div>
            <Textarea
              id={descriptionId}
              placeholder="Generate an AI description using all your character choices, or write your own..."
              value={state.character?.description || ''}
              onChange={(e) => handleDescriptionChange(e.target.value)}
              className="min-h-[200px] w-full"
            />
          </div>

          {/* Additional AI-generated fields display */}
          {state.character?.appearance && (
            <div className="space-y-2">
              <Label className="text-sm text-muted-foreground">AI-Generated Appearance</Label>
              <p className="text-sm p-3 bg-muted/50 rounded-md border">
                {state.character.appearance}
              </p>
            </div>
          )}

          {state.character?.personality_traits && (
            <div className="space-y-2">
              <Label className="text-sm text-muted-foreground">AI-Generated Personality</Label>
              <p className="text-sm p-3 bg-muted/50 rounded-md border">
                {state.character.personality_traits}
              </p>
            </div>
          )}

          {state.character?.backstory_elements && (
            <div className="space-y-2">
              <Label className="text-sm text-muted-foreground">
                AI-Generated Backstory Elements
              </Label>
              <p className="text-sm p-3 bg-muted/50 rounded-md border">
                {state.character.backstory_elements}
              </p>
            </div>
          )}
        </div>

        {/* Right Column - Character Images */}
        <div className="space-y-4">
          {/* Theme Selector */}
          <div className="space-y-2">
            <Label htmlFor={themeId}>Design Sheet Theme</Label>
            <Select value={selectedTheme} onValueChange={setSelectedTheme}>
              <SelectTrigger id={themeId} className="w-full" aria-label="Select design sheet theme">
                <SelectValue placeholder="Select theme" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fantasy">Fantasy (Default)</SelectItem>
                <SelectItem value="cyberpunk">Cyberpunk</SelectItem>
                <SelectItem value="sci-fi">Sci-Fi</SelectItem>
                <SelectItem value="steampunk">Steampunk</SelectItem>
                <SelectItem value="dystopian">Dystopian</SelectItem>
                <SelectItem value="anime">Anime</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Image Generation Quota Tracker */}
          {imageQuota && (
            <div
              className={`p-3 rounded-lg border ${imageQuota.remaining === 0 ? 'bg-destructive/10 border-destructive/30' : 'bg-muted/50'}`}
            >
              <div className="flex items-center justify-between text-sm">
                <div className="flex items-center gap-2">
                  {imageQuota.remaining === 0 ? (
                    <ImageOff className="h-4 w-4 text-destructive" />
                  ) : (
                    <ImageIcon className="h-4 w-4 text-muted-foreground" />
                  )}
                  <span
                    className={
                      imageQuota.remaining === 0
                        ? 'text-destructive font-medium'
                        : 'text-muted-foreground'
                    }
                  >
                    {imageQuota.remaining === 0
                      ? 'Daily limit reached'
                      : `${imageQuota.remaining} image generation${imageQuota.remaining === 1 ? '' : 's'} remaining today`}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {imageQuota.usage}/{imageQuota.limits.daily.image}
                </span>
              </div>
              {imageQuota.remaining === 0 && (
                <p className="text-xs text-destructive mt-1">Resets at midnight UTC</p>
              )}
            </div>
          )}

          {/* Background image on completion (#210 QA-026): completing the
            character always generated a backdrop with no opt-out. The switch
            rides the wizard state, not the stored row. */}
          <div className="flex items-center justify-between gap-4 p-3 rounded-lg border bg-muted/50">
            <div className="space-y-1">
              <Label htmlFor={backgroundImageId}>Generate background image</Label>
              <p className="text-xs text-muted-foreground">
                {imageQuota?.remaining === 0
                  ? 'You have no picture left today, so the hero card will show the avatar.'
                  : 'Uses one daily image generation. Turn off to skip the automatic backdrop when you complete your character.'}
              </p>
            </div>
            <Switch
              id={backgroundImageId}
              checked={state.generateBackgroundImage}
              onCheckedChange={(checked) =>
                dispatch({ type: 'SET_GENERATE_BACKGROUND_IMAGE', payload: checked })
              }
              aria-label="Generate background image on completion"
              data-testid="background-image-toggle"
            />
          </div>

          {/* Avatar Portrait */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Character Avatar</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleGenerateAvatar}
                disabled={
                  isGeneratingAvatar ||
                  !state.character?.name?.trim() ||
                  imageQuota?.remaining === 0
                }
              >
                {isGeneratingAvatar ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Creating...
                  </>
                ) : (
                  <>
                    <ImageIcon className="mr-2 h-4 w-4" />
                    {state.character?.avatar_url ? 'Regenerate' : 'Generate'} Avatar
                  </>
                )}
              </Button>
            </div>

            {avatarTrouble && (
              <p role="status" className="text-sm text-foreground">
                {avatarTrouble}
              </p>
            )}

            {/* Avatar Preview */}
            <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-4 h-64 flex items-center justify-center bg-muted/20">
              {state.character?.avatar_url ? (
                <SmallPicture
                  source={state.character.avatar_url}
                  pixels={[768, 768]}
                  resize="contain"
                  alt={`Avatar of ${state.character.name}`}
                  className="max-h-full max-w-full object-contain rounded-lg shadow-lg"
                />
              ) : (
                <div className="text-center text-muted-foreground">
                  <ImageIcon className="mx-auto h-10 w-10 mb-2" />
                  <p className="text-xs">Generate avatar first (portrait style)</p>
                </div>
              )}
            </div>
          </div>

          {/* Character Design Sheet */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Character Design Sheet</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleGenerateImage}
                disabled={
                  isGeneratingImage || !state.character?.name?.trim() || imageQuota?.remaining === 0
                }
              >
                {isGeneratingImage ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {generationStep === 'sheet' && 'Creating Sheet...'}
                  </>
                ) : (
                  <>
                    <ImageIcon className="mr-2 h-4 w-4" />
                    {state.character?.image_url ? 'Regenerate' : 'Generate'} Design Sheet
                  </>
                )}
              </Button>
            </div>

            {sheetTrouble && (
              <p role="status" className="text-sm text-foreground">
                {sheetTrouble}
              </p>
            )}

            {/* Image Preview */}
            <div className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-4 h-64 flex items-center justify-center bg-muted/20">
              {state.character?.image_url ? (
                <SmallPicture
                  source={state.character.image_url}
                  pixels={[1080, 768]}
                  resize="contain"
                  alt={`Design sheet of ${state.character.name}`}
                  className="max-h-full max-w-full object-contain rounded-lg shadow-lg"
                />
              ) : (
                <div className="text-center text-muted-foreground">
                  <ImageIcon className="mx-auto h-10 w-10 mb-2" />
                  <p className="text-xs">Generate character sheet with multiple views</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* AI Generation Tip */}
      <div className="bg-emerald-500/10 p-4 rounded-lg border border-emerald-500/30">
        <div className="flex items-start space-x-3">
          <Sparkles className="h-5 w-5 text-emerald-400 mt-0.5 flex-shrink-0" />
          <div className="text-sm">
            <p className="font-medium text-emerald-400 mb-1">Enhanced AI Generation</p>
            <p className="text-foreground/80">
              Generate in order: First create a portrait <strong>Avatar</strong>, then the{' '}
              <strong>Character Sheet</strong> will use it as reference for consistency! The avatar
              will be used throughout the app for character identification in chats, character
              lists, and more.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CharacterFinalization;
