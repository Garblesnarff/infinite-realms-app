import { Plus } from 'lucide-react';
import React from 'react';

import { PlayableCharacterCard } from './character-selection/PlayableCharacterCard';
import { StarterTemplateCard } from './character-selection/StarterTemplateCard';
import { isAnotherAdventure } from '../../../../../shared/hero-adventure-rule';

import { KeepHeroLegendNotice } from '@/components/character-creation/KeepHeroLegendNotice';
import { CharacterSelectionSkeleton } from '@/components/skeletons/CharacterSelectionSkeleton';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  type Character,
  useCharacterSelection,
} from '@/features/campaign/hooks/use-character-selection';
import { storyHeroName } from '@/features/campaign/running-stories';
import {
  otherActiveAdventures,
  sharedHeroWarning,
} from '@/features/session-start/two-adventures-warning';
import {
  existingCampaignId,
  useIsFreePlan,
  useSessionsForFreeRule,
} from '@/features/session-start/use-free-hero-adventures';
import { ContinueOrStartOverDialog } from '@/pages/ContinueOrStartOverDialog';
import { SAVED_GAME_DIALOG } from '@/pages/saved-game-dialog';
import { relativeLastPlayed } from '@/pages/saved-playthroughs';
import { SavedPlaythroughList } from '@/pages/SavedPlaythroughList';
import { userDataApi } from '@/services/user-data-api';
import { isFallenCharacter } from '@/utils/character/vital-state';

interface CharacterSelectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaignId: string;
  campaignName: string;
}

/**
 * Modal component for selecting a character to play a campaign
 * For starter campaigns: shows the campaign's pre-built character templates,
 * the same list as the explore page (#1740). The account roster is not offered.
 * For regular campaigns: shows user's existing characters
 * For non-starter campaigns, when nothing is bound to the campaign: shows the
 * whole account roster, each with "Use here". Starter campaigns never fall back
 * to the roster: empty templates means the template load failed (#2193 review).
 */
const CharacterSelectionModal: React.FC<CharacterSelectionModalProps> = ({
  isOpen,
  onClose,
  campaignId,
  campaignName,
}) => {
  const {
    isLoading,
    isCreating,
    isStarterCampaign,
    templates,
    characters,
    accountCharacters,
    allCampaigns,
    runningStories = [],
    continueStory = () => undefined,
    loadError,
    retryLoad,
    handleSelectTemplate,
    startGameWithCharacter,
    handleCreateCharacter,
    getModifier,
    // Defaults cover older hook mocks (accessibility test) that do not
    // return the #1380 picker fields; the real hook always provides them.
    playthroughChoices = null,
    choosePlaythrough = () => undefined,
    clearPlaythroughChoices = () => undefined,
    continuePrompt = null,
    continueSavedGame = () => undefined,
    startOver = () => undefined,
    dismissContinuePrompt = () => undefined,
  } = useCharacterSelection({
    isOpen,
    onClose,
    campaignId,
    campaignName,
  });

  // #2314: on Free a hero of another campaign cannot come here, unless he has played here before.
  const offersRoster = !isStarterCampaign && Boolean(accountCharacters?.length);
  const { rows: sessionsHere, isLoading: sessionsHereLoading } = useSessionsForFreeRule(
    { campaignId },
    useIsFreePlan() && isOpen && offersRoster,
  );
  const isLocked = (character: Character): boolean =>
    sessionsHere !== null &&
    isAnotherAdventure(
      {
        homeCampaignId: existingCampaignId(character.campaign_id, allCampaigns),
        playedCampaignIds: sessionsHere
          .filter((row) => row.character_id === character.id)
          .map((row) => row.campaign_id),
      },
      campaignId,
    );

  const [pendingSecondAdventure, setPendingSecondAdventure] = React.useState<{
    character: Character;
    otherName: string | null;
  } | null>(null);

  const handleSelectAccountCharacter = async (character: Character): Promise<void> => {
    try {
      const active = await userDataApi.listSessions({
        characterId: character.id,
        status: 'active',
        limit: 20,
      });
      const others = otherActiveAdventures(active, campaignId);
      if (others.length > 0) {
        const otherName =
          allCampaigns?.find((c) => c.id === others[0].campaign_id)?.name ??
          others[0].campaign_name ??
          null;
        setPendingSecondAdventure({ character, otherName });
        return;
      }
    } catch {
      // Fall through and let the server decide.
    }
    void startGameWithCharacter(character);
  };

  // Templates successfully loaded on a starter campaign. (A failed or empty
  // template load keeps the #2193 failure state.) Typed as T[] | undefined
  // (not boolean) so the ternary below narrows it for TS.
  const starterTemplates =
    isStarterCampaign && templates && templates.length > 0 ? templates : undefined;

  const hasStories = !isLoading && !sessionsHereLoading && runningStories.length > 0;

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader className="px-12 sm:pl-0">
            <DialogTitle>
              {hasStories
                ? 'Play'
                : isStarterCampaign
                  ? 'Choose your hero'
                  : 'Choose your character'}
            </DialogTitle>
            <DialogDescription>
              {hasStories
                ? `Continue your story, or start a new one in "${campaignName}"`
                : isStarterCampaign
                  ? `Choose a ready-made hero for "${campaignName}"`
                  : `Select a character to play in "${campaignName}"`}
            </DialogDescription>
          </DialogHeader>

          {/* #2344: the stories that go on come first; a hero below starts a new one. */}
          {hasStories && (
            <section aria-labelledby="running-stories" className="mt-4 space-y-3">
              <h3 id="running-stories" className="font-semibold text-foreground">
                Continue your story
              </h3>
              <ul className="space-y-2">
                {runningStories.map((story) => (
                  <li key={story.id}>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isCreating}
                      className="h-auto min-h-11 w-full flex-col items-start gap-0 whitespace-normal break-words py-2 text-left"
                      onClick={() => continueStory(story)}
                    >
                      <span className="text-base font-semibold">
                        {`Continue as ${storyHeroName(story) ?? 'your hero'}`}
                      </span>
                      <span className="text-sm">
                        {`Session ${story.session_number ?? 1}, ${relativeLastPlayed(
                          story.updated_at ? String(story.updated_at) : null,
                          Date.now(),
                        )}`}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
              <h3 className="pt-3 font-semibold text-foreground">Start a new story</h3>
            </section>
          )}

          <div className="mt-4">
            {isLoading || sessionsHereLoading ? (
              <CharacterSelectionSkeleton />
            ) : loadError ? (
              <div className="text-center py-8" role="alert">
                <p className="text-muted-foreground mb-4">
                  Unable to load characters. Please try again.
                </p>
                <Button onClick={retryLoad}>Retry</Button>
              </div>
            ) : starterTemplates ? (
              // Show the campaign's starter templates (#1740).
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {starterTemplates.map((template) => (
                  <StarterTemplateCard
                    key={template.id}
                    template={template}
                    isCreating={isCreating}
                    onSelect={handleSelectTemplate}
                    getModifier={getModifier}
                  />
                ))}
              </div>
            ) : !isStarterCampaign && characters && characters.length > 0 ? (
              // Show user's characters
              <div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {characters.map((character) => (
                    <PlayableCharacterCard
                      key={character.id}
                      character={character}
                      onSelect={startGameWithCharacter}
                      getModifier={getModifier}
                    />
                  ))}
                </div>
                {/* #2326: a dead hero starts nothing, so there must be a way to a new one. */}
                {characters.every(isFallenCharacter) && (
                  <div className="text-center mt-6">
                    <Button onClick={handleCreateCharacter}>
                      <Plus className="h-4 w-4 mr-2" />
                      Create a New Character
                    </Button>
                  </div>
                )}
              </div>
            ) : !isStarterCampaign && accountCharacters && accountCharacters.length > 0 ? (
              // Nothing is bound to this campaign yet: offer the account roster (#2142).
              // Gated on !isStarterCampaign: for a pre-built, empty templates means the
              // template load failed, and hiding that behind "Use here" is wrong.
              <div>
                <p className="text-muted-foreground mb-4">
                  {accountCharacters.every(isLocked)
                    ? 'No characters are linked to this campaign yet. Your heroes stay in their own adventures.'
                    : 'No characters are linked to this campaign yet. Use one of your characters here, or create a new one.'}
                </p>
                {accountCharacters.some(isLocked) && (
                  <div className="mb-4">
                    <KeepHeroLegendNotice />
                  </div>
                )}
                {pendingSecondAdventure && (
                  <div
                    data-testid="two-adventures-warning"
                    className="mb-4 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-sm space-y-2"
                  >
                    <p>
                      {sharedHeroWarning(
                        pendingSecondAdventure.character.name,
                        pendingSecondAdventure.otherName,
                      )}
                    </p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          const targetChar = pendingSecondAdventure.character;
                          setPendingSecondAdventure(null);
                          void startGameWithCharacter(targetChar);
                        }}
                      >
                        Start anyway
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setPendingSecondAdventure(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {accountCharacters.map((character) => (
                    <PlayableCharacterCard
                      key={character.id}
                      character={character}
                      onSelect={(c) => void handleSelectAccountCharacter(c)}
                      getModifier={getModifier}
                      actionLabel="Use here"
                      locked={isLocked(character)}
                    />
                  ))}
                </div>
                <div className="text-center mt-6">
                  <Button variant="outline" onClick={handleCreateCharacter}>
                    <Plus className="h-4 w-4 mr-2" />
                    Create a New Character
                  </Button>
                </div>
              </div>
            ) : isStarterCampaign ? (
              // Starter with no templates: the template load failed. Say so plainly,
              // with no roster fallback and no Create button (pre-#2142 behavior).
              <div className="text-center py-8">
                <p className="text-muted-foreground mb-4">
                  No heroes are available for this campaign right now.
                </p>
              </div>
            ) : (
              // The account has no characters at all: create-only state
              <div className="text-center py-8">
                <p className="text-muted-foreground mb-4">You don't have any characters yet.</p>
                <Button onClick={handleCreateCharacter}>
                  <Plus className="h-4 w-4 mr-2" />
                  Create Your First Character
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/*
      #1380: more than one saved playthrough shares the picked template's
      hero name. Same dialog copy as the explore page's picker; choosing
      one continues that character, closing without choosing seeds nothing.
    */}
      <Dialog
        open={playthroughChoices !== null}
        onOpenChange={(open) => {
          if (!open) clearPlaythroughChoices();
        }}
      >
        <DialogContent {...SAVED_GAME_DIALOG}>
          <DialogHeader className="px-10 sm:pl-0">
            <DialogTitle>Choose a saved playthrough</DialogTitle>
            <DialogDescription>
              You have more than one saved game with this hero. Choose which one to continue.
            </DialogDescription>
          </DialogHeader>
          {playthroughChoices ? (
            <>
              <SavedPlaythroughList rows={playthroughChoices} onChoose={choosePlaythrough} />
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 shrink-0"
                onClick={startOver}
              >
                Start over
              </Button>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <ContinueOrStartOverDialog
        prompt={continuePrompt}
        onContinue={continueSavedGame}
        onStartOver={startOver}
        onClose={dismissContinuePrompt}
      />
    </>
  );
};

export default CharacterSelectionModal;
