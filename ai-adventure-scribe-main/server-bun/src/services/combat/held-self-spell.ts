/**
 * Self spells with a rule in a fight (#2271). Each one lasts as long as the hero's concentration on it,
 * so the concentration row is the only state.
 */
interface SelfSpell {
  id: string;
  name: string;
}

const BLUR: SelfSpell = { id: 'blur', name: 'Blur' };
/** Dash as a bonus action on each turn. */
export const EXPEDITIOUS_RETREAT: SelfSpell = {
  id: 'expeditious-retreat',
  name: 'Expeditious Retreat',
};
/** +10 to Dexterity (Stealth) checks. */
export const PASS_WITHOUT_TRACE: SelfSpell = {
  id: 'pass-without-trace',
  name: 'Pass Without Trace',
};

export async function isHoldingSpell(
  participant: { characterId?: string | null },
  spell: SelfSpell,
): Promise<boolean> {
  if (!participant.characterId) return false;
  // Lazy, like the subclass level: unit tests that mock the database never load it.
  const { getConcentration } = await import('./concentration-service.js');
  const held = await getConcentration(participant.characterId);
  return (
    held?.spellId === spell.id || held?.spellName.trim().toLowerCase() === spell.name.toLowerCase()
  );
}

/** Attack rolls against a hero under Blur have disadvantage. */
export const isBlurred = (participant: { characterId?: string | null }): Promise<boolean> =>
  isHoldingSpell(participant, BLUR);
