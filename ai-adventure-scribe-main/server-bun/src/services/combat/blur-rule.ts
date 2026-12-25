/** Whether the hero is under Blur: it lasts as long as the hero's concentration on it (#2271). */
export async function isBlurred(participant: { characterId?: string | null }): Promise<boolean> {
  if (!participant.characterId) return false;
  // Lazy, like the subclass level: unit tests that mock the database never load it.
  const { getConcentration } = await import('./concentration-service.js');
  const held = await getConcentration(participant.characterId);
  return held?.spellId === 'blur' || held?.spellName.trim().toLowerCase() === 'blur';
}
