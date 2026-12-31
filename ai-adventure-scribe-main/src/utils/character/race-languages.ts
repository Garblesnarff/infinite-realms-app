import type { Character } from '@/types/character';

const isChoice = (language: string): boolean => /choice/i.test(language);

/**
 * #2327: the languages of a race with its subrace: the ones that come by themselves, and how many
 * more the player picks. The extra one of a High Elf and of a Standard Human stands on the subrace.
 */
export function raceLanguages(character: Pick<Character, 'race' | 'subrace'> | null | undefined): {
  fixed: string[];
  choices: number;
} {
  const all = [...(character?.race?.languages ?? []), ...(character?.subrace?.languages ?? [])];
  return {
    fixed: [...new Set(all.filter((language) => !isChoice(language)))],
    choices: all.filter(isChoice).length,
  };
}
