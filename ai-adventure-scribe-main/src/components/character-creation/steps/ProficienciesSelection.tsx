import React, { useState } from 'react';

import { StepNeeds } from '../wizard/step-needs';

import type { CharacterClass, CharacterBackground, CharacterRace } from '@/types/character';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/components/ui/use-toast';
import { useCharacter } from '@/contexts/CharacterContext';
import { SKILLS_MAP } from '@/utils/character/basic-math';
import { uniqueToolProficiencies } from '@/utils/character/parse-proficiency-list';
import { raceLanguages } from '@/utils/character/race-languages';
// import { races } from '@/data/raceOptions'; // Not needed, using state

// Standard D&D 5e languages for choices
const standardLanguages = [
  'Common',
  'Dwarvish',
  'Elvish',
  'Giant',
  'Gnomish',
  'Halfling',
  'Infernal',
  'Orc',
  'Abyssal',
  'Celestial',
  'Deep Speech',
  'Draconic',
  'Sylvan',
  'Undercommon',
];

/**
 * ProficienciesSelection component for choosing skills, tools, and languages
 * Computes fixed proficiencies from race, class, background and presents choices
 */
interface ProficienciesSelectionProps {
  effectiveLevel?: number;
}

const ProficienciesSelection: React.FC<ProficienciesSelectionProps> = ({ effectiveLevel }) => {
  const { state, dispatch } = useCharacter();
  const { toast } = useToast();
  const character = state.character;

  const [selectedRacialSkills, setSelectedRacialSkills] = useState<string[]>(
    character?.race?.id === 'half-elf'
      ? (character.racialSkillChoices ?? []).filter(
          (skill) => !character.background?.skillProficiencies.includes(skill),
        )
      : [],
  );
  const [selectedSkills, setSelectedSkills] = useState<string[]>(() =>
    (character?.skillProficiencies ?? []).filter(
      (skill) =>
        !character?.background?.skillProficiencies.includes(skill) &&
        !character?.race?.skillProficiencies?.includes(skill) &&
        !character?.racialSkillChoices?.includes(skill),
    ),
  );
  const [selectedExpertise, setSelectedExpertise] = useState<string[]>(
    character?.expertiseProficiencies ?? [],
  );
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(() =>
    (character?.languages ?? []).filter(
      (language) =>
        !raceLanguages(character).fixed.includes(language) &&
        !character?.class?.languages?.includes(language) &&
        !/choice/i.test(language),
    ),
  );

  // Get current selections
  const currentClass = character?.class as CharacterClass | undefined;
  const currentBackground = character?.background as CharacterBackground | undefined;
  const currentRace = character?.race as CharacterRace | undefined;

  // Compute fixed proficiencies
  const fixedSkills = [
    ...new Set([
      ...(currentBackground?.skillProficiencies || []),
      // Racial skill proficiencies (e.g. a half-orc's Menacing grants
      // Intimidation) are fixed grants, never class choices.
      ...(currentRace?.skillProficiencies || []),
    ]),
    // Note: Saving throws are separate, handled in savingThrowProficiencies
  ];
  const fixedTools = uniqueToolProficiencies(
    currentClass?.toolProficiencies,
    currentBackground?.toolProficiencies,
  );
  const fixedLanguages = [
    ...new Set([
      ...raceLanguages(character).fixed,
      // Class-granted languages (e.g. Druidic for druids) come with the class.
      ...(currentClass?.languages || []),
    ]),
  ];
  const fixedSavingThrows = currentClass?.savingThrowProficiencies || [];

  // Skill choices from class
  const skillChoices = currentClass?.skillChoices || [];
  const numSkillChoices = currentClass?.numSkillChoices || 0;
  const hasSkillChoices = numSkillChoices > 0 && skillChoices.length > 0;
  const className = currentClass?.id.toLowerCase();
  const classLevel =
    effectiveLevel ??
    character?.classLevels?.find((entry) => entry.classId === currentClass?.id)?.level ??
    character?.level ??
    1;
  const expertiseChoices =
    className === 'rogue'
      ? classLevel >= 6
        ? 4
        : 2
      : className === 'bard'
        ? classLevel >= 10
          ? 4
          : classLevel >= 3
            ? 2
            : 0
        : 0;

  // Language choices from background
  const numRacialSkillChoices = currentRace?.id === 'half-elf' ? 2 : 0;
  const numLanguageChoices = (currentBackground?.languages || 0) + raceLanguages(character).choices;
  const hasLanguageChoices = numLanguageChoices > 0;

  // Handle 'Any' for bard skills - use all possible skills
  const availableSkills = skillChoices.includes('Any')
    ? fixedSkills.concat([
        'Acrobatics',
        'Animal Handling',
        'Arcana',
        'Athletics',
        'Deception',
        'History',
        'Insight',
        'Intimidation',
        'Investigation',
        'Medicine',
        'Nature',
        'Perception',
        'Performance',
        'Persuasion',
        'Religion',
        'Sleight of Hand',
        'Stealth',
        'Survival',
      ])
    : skillChoices;

  // Filter out already fixed skills from choices
  const choosableSkills = availableSkills.filter(
    (skill) => !fixedSkills.includes(skill) && !selectedRacialSkills.includes(skill),
  );

  // Update proficiencies on selection complete (e.g., on next button, but for simplicity, update on change with validation)
  const updateProficiencies = (partial = false) => {
    // Validate selections
    if (!partial && hasSkillChoices && selectedSkills.length !== numSkillChoices) {
      toast({
        title: 'Invalid Selection',
        description: `Please select exactly ${numSkillChoices} skill${numSkillChoices > 1 ? 's' : ''}.`,
        variant: 'destructive',
      });
      return;
    }
    if (!partial && hasLanguageChoices && selectedLanguages.length !== numLanguageChoices) {
      toast({
        title: 'Invalid Selection',
        description: `Please select exactly ${numLanguageChoices} language${numLanguageChoices > 1 ? 's' : ''}.`,
        variant: 'destructive',
      });
      return;
    }

    if (!partial && expertiseChoices > 0 && selectedExpertise.length !== expertiseChoices) {
      toast({
        title: 'Invalid Expertise Selection',
        description: `Please select exactly ${expertiseChoices} proficient skills for Expertise.`,
        variant: 'destructive',
      });
      return;
    }

    if (!partial && selectedRacialSkills.length !== numRacialSkillChoices) return;
    const allSkills = [...new Set([...fixedSkills, ...selectedSkills, ...selectedRacialSkills])]; // Dedupe
    const allLanguages = [...new Set([...fixedLanguages, ...selectedLanguages])]; // Dedupe

    dispatch({
      type: 'UPDATE_CHARACTER',
      payload: {
        skillProficiencies: allSkills,
        ...(numRacialSkillChoices ? { racialSkillChoices: selectedRacialSkills } : {}),
        expertiseProficiencies: selectedExpertise,
        toolProficiencies: fixedTools,
        savingThrowProficiencies: fixedSavingThrows,
        languages: allLanguages,
      },
    });

    if (!partial)
      toast({
        title: 'Proficiencies Updated',
        description: 'Your skill, tool, and language proficiencies have been set.',
      });
  };

  React.useEffect(() => {
    updateProficiencies(true);
  }, [selectedSkills, selectedExpertise, selectedRacialSkills, selectedLanguages]);

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold text-center mb-4">Proficiencies & Languages</h2>

      {/* Fixed Proficiencies Summary */}
      <Card>
        <CardHeader>
          <CardTitle>Fixed Proficiencies</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {fixedSkills.length > 0 && (
            <div>
              <h3 className="font-medium">Skills: {fixedSkills.join(', ')}</h3>
            </div>
          )}
          {fixedTools.length > 0 && (
            <div>
              <h3 className="font-medium">Tools: {fixedTools.join(', ')}</h3>
            </div>
          )}
          {fixedLanguages.length > 0 && (
            <div>
              <h3 className="font-medium">Languages: {fixedLanguages.join(', ')}</h3>
            </div>
          )}
          {fixedSavingThrows.length > 0 && (
            <div>
              <h3 className="font-medium">
                Saving Throws:{' '}
                {fixedSavingThrows.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(', ')}
              </h3>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Skill Choices */}
      {hasSkillChoices && (
        <Card>
          <CardHeader>
            <CardTitle>
              Choose Skills ({selectedSkills.length}/{numSkillChoices})
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Your {currentClass?.name} class allows you to choose {numSkillChoices} skill
              {numSkillChoices > 1 ? 's' : ''} from the following:
            </p>
            <StepNeeds at="skills" />
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
              {choosableSkills.map((skill) => (
                <div key={skill} className="flex items-center space-x-2">
                  <Checkbox
                    id={skill}
                    checked={selectedSkills.includes(skill)}
                    disabled={
                      !selectedSkills.includes(skill) && selectedSkills.length >= numSkillChoices
                    }
                    onCheckedChange={(checked) => {
                      if (checked) {
                        if (selectedSkills.length >= numSkillChoices) {
                          toast({
                            title: 'Skill Limit Reached',
                            description: `You can only select ${numSkillChoices} skill${numSkillChoices > 1 ? 's' : ''} for your ${currentClass?.name} class.`,
                            variant: 'destructive',
                          });
                          return;
                        }
                        setSelectedSkills((prev) => [...prev, skill]);
                      } else {
                        setSelectedSkills((prev) => prev.filter((s) => s !== skill));
                      }
                    }}
                  />
                  <label
                    htmlFor={skill}
                    className="text-sm leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                  >
                    {skill}
                  </label>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {numRacialSkillChoices > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Skill Versatility ({selectedRacialSkills.length}/2)</CardTitle>
            <p>Choose two additional skill proficiencies from your Half-Elf heritage.</p>
            <StepNeeds at="racialSkills" />
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2">
            {Object.keys(SKILLS_MAP)
              .filter((skill) => !fixedSkills.includes(skill) && !selectedSkills.includes(skill))
              .map((skill) => (
                <div key={skill} className="flex items-center space-x-2">
                  <Checkbox
                    id={`racial-${skill}`}
                    checked={selectedRacialSkills.includes(skill)}
                    disabled={
                      !selectedRacialSkills.includes(skill) && selectedRacialSkills.length >= 2
                    }
                    onCheckedChange={(checked) =>
                      setSelectedRacialSkills((previous) =>
                        checked
                          ? [...previous, skill]
                          : previous.filter((value) => value !== skill),
                      )
                    }
                  />
                  <label htmlFor={`racial-${skill}`}>{skill}</label>
                </div>
              ))}
          </CardContent>
        </Card>
      )}
      {/* Language Choices */}
      {expertiseChoices > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              Choose Expertise ({selectedExpertise.length}/{expertiseChoices})
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Expertise doubles your proficiency bonus for the selected skills.
            </p>
            <StepNeeds at="expertise" />
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2">
            {[...new Set([...fixedSkills, ...selectedSkills, ...selectedRacialSkills])].map(
              (skill) => (
                <div key={skill} className="flex items-center space-x-2">
                  <Checkbox
                    id={`expertise-${skill}`}
                    checked={selectedExpertise.includes(skill)}
                    disabled={
                      !selectedExpertise.includes(skill) &&
                      selectedExpertise.length >= expertiseChoices
                    }
                    onCheckedChange={(checked) =>
                      setSelectedExpertise((previous) =>
                        checked
                          ? [...previous, skill]
                          : previous.filter((entry) => entry !== skill),
                      )
                    }
                  />
                  <label htmlFor={`expertise-${skill}`} className="text-sm">
                    {skill}
                  </label>
                </div>
              ),
            )}
          </CardContent>
        </Card>
      )}

      {/* Language Choices */}
      {hasLanguageChoices && (
        <Card>
          <CardHeader>
            <CardTitle>
              Choose Languages ({selectedLanguages.length}/{numLanguageChoices})
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Your race and background grant {numLanguageChoices} additional language
              {numLanguageChoices > 1 ? 's' : ''}:
            </p>
            <StepNeeds at="languages" />
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
              {standardLanguages
                .filter((language) => !fixedLanguages.includes(language))
                .map((lang) => (
                  <div key={lang} className="flex items-center space-x-2">
                    <Checkbox
                      id={lang}
                      checked={selectedLanguages.includes(lang)}
                      disabled={
                        !selectedLanguages.includes(lang) &&
                        selectedLanguages.length >= numLanguageChoices
                      }
                      onCheckedChange={(checked) => {
                        if (checked) {
                          if (selectedLanguages.length >= numLanguageChoices) {
                            toast({
                              title: 'Language Limit Reached',
                              description: `You can only select ${numLanguageChoices} language${numLanguageChoices > 1 ? 's' : ''} from your background.`,
                              variant: 'destructive',
                            });
                            return;
                          }
                          setSelectedLanguages((prev) => [...prev, lang]);
                        } else {
                          setSelectedLanguages((prev) => prev.filter((l) => l !== lang));
                        }
                      }}
                    />
                    <label
                      htmlFor={lang}
                      className="text-sm leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                    >
                      {lang}
                    </label>
                  </div>
                ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Update Button if manual update needed */}
      {(hasSkillChoices || hasLanguageChoices) && (
        <div className="flex justify-center">
          <Button onClick={() => updateProficiencies()} className="mt-4">
            Update Proficiencies
          </Button>
        </div>
      )}
    </div>
  );
};

export default ProficienciesSelection;
