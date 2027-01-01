/**
 * Character Creation Wizard Step Validators
 *
 * Each function validates a single wizard step, extracted from the
 * monolithic validateCurrentStep() switch statement in WizardContent.tsx.
 */

import { getCharacterNameError } from './validation-rules';
import { validateSpells, validateAdvancedSpellcasting } from './wizard-spell-validators';
import {
  firstLevelSubclassRefusal,
  storedFirstLevelSubclass,
} from '../../../../shared/class-feature-choices';

import type { Character } from '@/types/character';

import {
  calculatePointBuyPoints,
  POINT_BUY_MAX,
  POINT_BUY_MIN,
  POINT_BUY_TOTAL,
} from '@/hooks/ability-score/use-point-buy-logic';
import { raceLanguages } from '@/utils/character/race-languages';
import { getSpellcastingInfo, getRacialSpells } from '@/utils/spell-validation';

// Lowest score a 4d6-drop-lowest roll can produce (1+1+1).
const ROLLED_SCORE_MIN = 3;

export interface ValidationResult {
  isValid: boolean;
  message: string;
  /** The choice that is missing: the name of the step's `StepNeeds` (#2373). */
  at?: string;
}

const VALID: ValidationResult = { isValid: true, message: '' };

function invalid(message: string, at: string): ValidationResult {
  return { isValid: false, message, at };
}

// ---------- Individual step validators ----------

function validateBasicInfo(character: Character): ValidationResult {
  const nameError = getCharacterNameError(character.name || '');
  if (nameError) {
    return invalid('Name: ' + nameError, 'name');
  }
  return VALID;
}

function validateRace(character: Character): ValidationResult {
  if (!character.race) {
    return invalid('Please select a race for your character', 'race');
  }
  if (character.race.subraces && character.race.subraces.length > 0 && !character.subrace) {
    return invalid('Please select a subrace for your character', 'subrace');
  }
  return VALID;
}

function validateSubrace(character: Character): ValidationResult {
  if (character.race?.subraces?.length && !character.subrace) {
    return invalid('Please select a subrace for your character', 'subrace');
  }
  return VALID;
}

function validateClass(character: Character): ValidationResult {
  if (!character.class) {
    return invalid('Please select a class for your character', 'class');
  }
  return VALID;
}

// #210 QA-027: the Physical step had no validator, so Next passed with
// every field empty. Gender and age are the step's structured identity
// fields; eyes/skin/hair stay optional free text, and height/weight are
// auto-initialized to the race minima by the step itself (#213). Note an
// empty age input stores 0 (parseCharacterAge maps '' to 0), so 0 means
// "not entered" here.
function validatePhysical(character: Character): ValidationResult {
  if (!character.gender) {
    return invalid('Please select a gender for your character', 'gender');
  }
  if (!character.age) {
    return invalid('Please enter an age for your character', 'age');
  }
  return VALID;
}

function validateClassFeatures(character: Character): ValidationResult {
  const classFeatures = character.class?.classFeatures?.filter((f) => f.choices) || [];
  if (classFeatures.length > 0) {
    const open = classFeatures.find((feature) => !character.classFeatures?.[feature.id]);
    if (open) {
      return invalid('Please complete your class feature selections', open.id);
    }
  }
  // #2413: a draft saved before can hold a subclass that the server now refuses.
  const className = character.class?.name;
  if (firstLevelSubclassRefusal(className, undefined, character.classFeatures)) {
    const old = storedFirstLevelSubclass(character.classFeatures, className);
    const own = classFeatures.find((feature) => feature.choices?.options.length === 1);
    const name = own?.choices?.options[0].split(':')[0];
    return invalid(
      `A ${className} in this game takes ${name}, not ${old}. Read it, then go on.`,
      own?.id ?? '',
    );
  }
  return VALID;
}

function validateAbilityScores(character: Character): ValidationResult {
  if (!character.abilityScores) {
    return invalid('Please set your ability scores', 'abilityScores');
  }
  const abilities = [
    'strength',
    'dexterity',
    'constitution',
    'intelligence',
    'wisdom',
    'charisma',
  ] as const;
  const abilityScores = character.abilityScores;
  const hasAllScores = abilities.every(
    (ability) => (abilityScores?.[ability]?.score as number) >= ROLLED_SCORE_MIN,
  );
  if (!hasAllScores) {
    return invalid('Please complete your ability score selection', 'abilityScores');
  }

  // Drafts saved before abilityScoreMethod existed have no method. Do not
  // treat that absence as point buy: a stored 16 or a total over 27 is a roll
  // and must still save. Only an explicit point-buy choice is budget-checked.
  // A missing method whose scores already fit 8–15 and 27 points passes either way.
  if (character.abilityScoreMethod === 'pointBuy') {
    const hasOutOfRangeScore = abilities.some((ability) => {
      const score = character.abilityScores?.[ability]?.score ?? POINT_BUY_MIN;
      return score < POINT_BUY_MIN || score > POINT_BUY_MAX;
    });
    if (hasOutOfRangeScore) {
      return invalid('Ability Scores: Point Buy scores must be between 8 and 15', 'abilityScores');
    }

    const pointsUsed = calculatePointBuyPoints(character);
    if (pointsUsed > POINT_BUY_TOTAL) {
      return invalid(
        `Ability Scores: Point Buy allows ${POINT_BUY_TOTAL} points maximum; you have used ${pointsUsed}.`,
        'abilityScores',
      );
    }
  }

  return VALID;
}

/** #2373: the points of a point buy that are not spent yet; 0 for the other two methods. */
export function pointsLeftToSpend(character: Character | null): number {
  // The step opens on point buy, and the hero has no method until the player picks a tab.
  if ((character?.abilityScoreMethod ?? 'pointBuy') !== 'pointBuy') return 0;
  return Math.max(0, POINT_BUY_TOTAL - calculatePointBuyPoints(character));
}

// Generic background tool that the gaming-set picker replaces with a concrete set.
const GENERIC_GAMING_SET = 'One type of gaming set';

function validateBackground(character: Character): ValidationResult {
  if (!character.background) {
    return invalid('Please select a background for your character', 'background');
  }
  if (character.background.toolProficiencies?.includes(GENERIC_GAMING_SET)) {
    return invalid('Please choose a gaming set for your background', 'gamingSet');
  }
  return VALID;
}

function validateProficiencies(character: Character): ValidationResult {
  const fixedSkills = new Set([
    ...(character.background?.skillProficiencies ?? []),
    ...(character.race?.skillProficiencies ?? []),
  ]);
  const racialChoices =
    character.race?.id === 'half-elf' ? (character.racialSkillChoices ?? []) : [];
  if (character.race?.id === 'half-elf' && new Set(racialChoices).size !== 2) {
    return invalid('Please choose two Half-Elf Skill Versatility proficiencies', 'racialSkills');
  }
  const classChoices = (character.skillProficiencies ?? []).filter(
    (skill) => !fixedSkills.has(skill) && !racialChoices.includes(skill),
  );
  if (new Set(classChoices).size < (character.class?.numSkillChoices ?? 0)) {
    return invalid('Please complete your skill proficiency selections', 'skills');
  }
  const classId = character.class?.id.toLowerCase();
  const classLevel =
    character.classLevels?.find((entry) => entry.classId === character.class?.id)?.level ??
    character.level ??
    1;
  const requiredExpertise =
    classId === 'rogue'
      ? classLevel >= 6
        ? 4
        : 2
      : classId === 'bard'
        ? classLevel >= 10
          ? 4
          : classLevel >= 3
            ? 2
            : 0
        : 0;
  if (new Set(character.expertiseProficiencies ?? []).size < requiredExpertise) {
    return invalid('Please complete your Expertise selections', 'expertise');
  }
  const fixedLanguages = new Set([
    ...raceLanguages(character).fixed,
    ...(character.class?.languages ?? []),
  ]);
  const requiredChoices = (character.background?.languages ?? 0) + raceLanguages(character).choices;
  const languageChoices = new Set(
    (character.languages ?? []).filter(
      (language) => !fixedLanguages.has(language) && !/choice/i.test(language),
    ),
  );
  if (languageChoices.size < requiredChoices || !character.languages?.length) {
    return invalid('Please complete your language selections', 'languages');
  }
  return VALID;
}

// #1354: the Equipment step was optional (no validator), so Next passed with
// no card clicked and the hero saved with no equipment rows and 0 gold. An
// explicit option choice — package card or gold card — is required.
function validateEquipment(character: Character): ValidationResult {
  const chosen = character.selectedEquipmentOptionIndex;
  if (chosen === undefined || chosen === null) {
    return invalid('Please choose your starting equipment', 'equipment');
  }
  return VALID;
}

// ---------- Dispatcher ----------

const stepValidators: Record<string, (character: Character) => ValidationResult> = {
  'Basic Info': validateBasicInfo,
  Race: validateRace,
  Subrace: validateSubrace,
  Physical: validatePhysical,
  Class: validateClass,
  'Class Features': validateClassFeatures,
  'Ability Scores': validateAbilityScores,
  Background: validateBackground,
  'Proficiencies & Languages': validateProficiencies,
  Spells: validateSpells,
  'Advanced Spellcasting': validateAdvancedSpellcasting,
  Equipment: validateEquipment,
};

/** What is missing on a wizard step, and where (#2373); null when nothing is. */
export function stepGap(
  stepLabel: string,
  character: Character,
): { message: string; at?: string } | null {
  const result = stepValidators[stepLabel]?.(character) ?? VALID;
  return result.isValid ? null : { message: result.message, at: result.at };
}

/**
 * Validate a wizard step by its label.
 * Returns { isValid: true } for unrecognised steps (optional steps).
 */
export function validateStep(
  stepLabel: string,
  character: Character,
): Omit<ValidationResult, 'at'> {
  const gap = stepGap(stepLabel, character);
  return gap ? { isValid: false, message: gap.message } : VALID;
}

/**
 * Validate the entire character for final save.
 */
export function validateCharacterForSave(character: Character): boolean {
  const {
    race,
    class: characterClass,
    abilityScores,
    background,
    skillProficiencies,
    languages,
    name,
  } = character;
  const nameError = getCharacterNameError(name || '');
  const abilityScoresValidation = validateAbilityScores(character);
  const backgroundValidation = validateBackground(character);

  const hasBasicFields = !!(
    !nameError &&
    race &&
    characterClass &&
    abilityScores &&
    abilityScoresValidation.isValid &&
    background &&
    backgroundValidation.isValid &&
    skillProficiencies !== undefined &&
    languages !== undefined
  );

  const hasValidSubrace = !race?.subraces?.length || !!character.subrace;

  let hasValidSpells = true;
  const spellcasting = characterClass?.spellcasting;
  if (spellcasting) {
    const spellcastingInfo = getSpellcastingInfo(characterClass, character.level || 1);
    if (spellcastingInfo) {
      const racialSpells = getRacialSpells(race?.name || '', character.subrace ?? undefined);
      const expectedCantrips =
        spellcastingInfo.cantripsKnown + racialSpells.cantrips.length + racialSpells.bonusCantrips;
      const expectedSpells = spellcastingInfo.spellsKnown || 0;

      const hasEnoughCantrips =
        expectedCantrips === 0 || (character.cantrips?.length || 0) >= expectedCantrips;
      const hasEnoughSpells =
        expectedSpells === 0 || (character.knownSpells?.length || 0) >= expectedSpells;

      hasValidSpells = hasEnoughCantrips && hasEnoughSpells;
    }
  }

  const classFeatures = characterClass?.classFeatures?.filter((f) => f.choices) || [];
  const hasValidClassFeatures =
    classFeatures.length === 0 ||
    (character.classFeatures &&
      classFeatures.every((feature) => character.classFeatures?.[feature.id]));

  return hasBasicFields && hasValidSubrace && hasValidSpells && !!hasValidClassFeatures;
}
