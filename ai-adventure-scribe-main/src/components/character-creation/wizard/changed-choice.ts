/**
 * #2327: a class, race, subrace or background that the player changes takes the picks away that came
 * from the old one. Each function gives the payload of one UPDATE_CHARACTER. The same choice again
 * keeps everything.
 */
import { racialSpellsOf } from '../../../../shared/racial-spells';

import type {
  Character,
  CharacterBackground,
  CharacterClass,
  CharacterRace,
  Subrace,
} from '@/types/character';

type Hero = Character | null | undefined;

const without = (list: string[] | undefined, gone: readonly string[] = []): string[] =>
  (list ?? []).filter((entry) => !gone.includes(entry));

const NO_SPELLS: Partial<Character> = {
  cantrips: [],
  knownSpells: [],
  preparedSpells: [],
  preparedSpellIds: [],
  ritualSpells: [],
  pactMagicSpells: [],
  pactSlots: undefined,
  metamagicOptions: undefined,
  sorceryPoints: undefined,
};

const NO_GEAR: Partial<Character> = {
  equipment: [],
  selectedEquipmentOptionIndex: undefined,
  currency: undefined,
};

export function classChange(hero: Hero, next: CharacterClass): Partial<Character> {
  const old = hero?.class;
  if (!old || old.id === next.id) return { class: next };
  return {
    class: next,
    ...NO_SPELLS,
    ...NO_GEAR,
    classFeatures: {},
    fightingStyles: [],
    skillProficiencies: [],
    expertiseProficiencies: [],
    languages: without(hero.languages, old.languages),
  };
}

/** What the old race or subrace gave the hero to pick, beside its fixed skills. */
const withoutRacePicks = (hero: Character): Partial<Character> => ({
  racialAbilityChoices: undefined,
  feats: [],
  languages: [],
  // The list does not say which cantrip came from the race, so all of them go.
  ...(racialSpellsOf(hero.race?.name, hero.subrace?.name) ? { cantrips: [] } : {}),
  // Another spellcasting score gives another number of prepared spells.
  preparedSpells: [],
  preparedSpellIds: [],
});

export function raceChange(hero: Hero, next: CharacterRace): Partial<Character> {
  const old = hero?.race;
  if (!old) return { race: next, subrace: null };
  if (old.id === next.id) return { race: next };
  const skillsOfRace = [...(old.skillProficiencies ?? []), ...(hero.racialSkillChoices ?? [])];
  const skillProficiencies = without(hero.skillProficiencies, skillsOfRace);
  return {
    race: next,
    subrace: null,
    ...withoutRacePicks(hero),
    racialSkillChoices: [],
    skillProficiencies,
    expertiseProficiencies: without(hero.expertiseProficiencies, skillsOfRace),
    // The step fills in the smallest size of the new race.
    height: undefined,
    weight: undefined,
  };
}

export function subraceChange(hero: Hero, next: Subrace): Partial<Character> {
  const old = hero?.subrace;
  if (!old || old.id === next.id) return { subrace: next };
  return { subrace: next, ...withoutRacePicks(hero) };
}

export function backgroundChange(hero: Hero, next: CharacterBackground): Partial<Character> {
  const old = hero?.background;
  if (!old || old.id === next.id) return { background: next };
  return {
    background: next,
    ...NO_GEAR,
    skillProficiencies: without(hero.skillProficiencies, old.skillProficiencies),
    expertiseProficiencies: without(hero.expertiseProficiencies, old.skillProficiencies),
    languages: [],
    personalityTraits: [],
    ideals: [],
    bonds: [],
    flaws: [],
  };
}
