import type { CharacterRace, Subrace } from '@/types/character';

/**
 * #2327: the subraces that the wizard shows. The game has no rule for feats, so a Variant Human would
 * lose the feat that the card promises. His data stays, for heroes that are saved.
 */
export const offeredSubraces = (race: CharacterRace | null | undefined): Subrace[] =>
  (race?.subraces ?? []).filter((subrace) => subrace.id !== 'variant-human');
