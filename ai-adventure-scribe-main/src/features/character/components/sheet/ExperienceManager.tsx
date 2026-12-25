import { Star } from 'lucide-react';
import React, { useId, useState } from 'react';

import { ExperienceActions } from './experience/ExperienceActions';
import { ExperienceHistory } from './experience/ExperienceHistory';
import { ExperienceOverview } from './experience/ExperienceOverview';
import { ExperienceQuickLevelSet } from './experience/ExperienceQuickLevelSet';
import { ExperienceTableReference } from './experience/ExperienceTableReference';
import { useExperienceManager } from './experience/useExperienceManager';
import { levelUpOwesChoice } from '../../../../../shared/level-up-choices';

import type { Character, CharacterSheetUpdateFn } from '@/types/character';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { HexagonalBadge } from '@/components/ui/hexagonal-badge';
import { LevelChoices } from '@/features/character/components/LevelChoices';
import { LevelUpButton } from '@/features/character/components/LevelUpButton';

interface ExperienceManagerProps {
  character: Character;
  onUpdate: CharacterSheetUpdateFn;
}

/**
 * ExperienceManager component for tracking and managing character experience
 */
const ExperienceManager: React.FC<ExperienceManagerProps> = ({ character, onUpdate }) => {
  const historyId = useId();
  const historyTitleId = useId();

  const {
    currentExperience,
    currentLevel,
    calculatedLevel,
    nextLevelXP,
    previousLevelXP,
    progressToNextLevel,
    experienceNeeded,
    experienceAmount,
    setExperienceAmount,
    experienceSource,
    setExperienceSource,
    showHistory,
    setShowHistory,
    experienceHistory,
    awardExperience,
    removeExperience,
    setToLevel,
    settingLevel,
  } = useExperienceManager({ character, onUpdate });
  const [milestone, setMilestone] = useState(false);

  return (
    <div className="space-y-6">
      {milestone && currentLevel < 20 && (
        <Card>
          <CardContent className="p-6">
            <p>
              This campaign gives levels at milestones, not for XP. When the story gives you a
              level, take it here.
            </p>
            <Button
              type="button"
              className="mt-3 min-h-11 w-full"
              disabled={settingLevel}
              onClick={() => setToLevel(currentLevel + 1)}
            >
              Take Level {currentLevel + 1}
            </Button>
            <p className="mt-2 text-sm text-muted-foreground">
              You get its hit points, spell slots and features at once. If the level gives you a
              choice, you make it here after that.
            </p>
          </CardContent>
        </Card>
      )}

      {/* Current Status */}
      <ExperienceOverview
        currentLevel={currentLevel}
        currentExperience={currentExperience}
        experienceNeeded={experienceNeeded}
        previousLevelXP={previousLevelXP}
        nextLevelXP={nextLevelXP}
        progressToNextLevel={progressToNextLevel}
        // The server refuses the Level Up button in a milestone campaign.
        calculatedLevel={milestone ? currentLevel : calculatedLevel}
        levelUpNode={
          calculatedLevel > currentLevel ? (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-lg border border-electricCyan/40 bg-electricCyan/10 p-3 shadow-glow-teal hover:shadow-glow-teal-lg transition-shadow"
            >
              <div className="flex items-center gap-2">
                <Star className="w-4 h-4 text-electricCyan" aria-hidden="true" />
                <HexagonalBadge
                  variant="status"
                  size="sm"
                  pulse={true}
                  className="text-xs bg-electricCyan/20 text-electricCyan border-electricCyan/40 shadow-glow-teal-sm font-semibold"
                >
                  Level Up Available!
                </HexagonalBadge>
              </div>
              <div className="text-sm text-muted-foreground mt-1">
                You have enough experience for level {calculatedLevel}.
              </div>
              {(character.classLevels?.length ?? 0) > 1 ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  A hero with two classes levels up one class at a time, not with one button.
                </p>
              ) : (
                character.id && (
                  <LevelUpButton
                    characterId={character.id}
                    newLevel={currentLevel + 1}
                    choicesLater={levelUpOwesChoice(
                      character.class?.name ?? '',
                      currentLevel + 1,
                      character.subclassName,
                    )}
                  />
                )
              )}
            </div>
          ) : null
        }
      />

      {character.id && (
        <LevelChoices
          key={character.id}
          characterId={character.id}
          onLoad={(choices) => setMilestone(choices.milestone === true)}
        />
      )}

      {/* Experience Management */}
      <ExperienceActions
        experienceAmount={experienceAmount}
        setExperienceAmount={setExperienceAmount}
        experienceSource={experienceSource}
        setExperienceSource={setExperienceSource}
        awardExperience={awardExperience}
        removeExperience={removeExperience}
      />

      {/* Level Shortcuts */}
      <ExperienceQuickLevelSet
        currentLevel={currentLevel}
        setToLevel={setToLevel}
        busy={settingLevel}
      />

      {/* Experience Table Reference */}
      <ExperienceTableReference currentLevel={currentLevel} />

      {/* Experience History */}
      <ExperienceHistory
        showHistory={showHistory}
        setShowHistory={setShowHistory}
        experienceHistory={experienceHistory}
        historyId={historyId}
        historyTitleId={historyTitleId}
      />
    </div>
  );
};

export default ExperienceManager;
