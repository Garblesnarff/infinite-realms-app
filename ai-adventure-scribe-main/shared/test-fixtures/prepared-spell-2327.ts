/**
 * #2327: the exact request of the sheet's Prepare button. The client test asserts that the button
 * sends it; the server test sends it through the real route.
 */
export const prepareSpellRequest = (
  characterId: string,
  spellId: string,
  isPrepared: boolean,
): { method: 'PATCH'; path: string; body: { is_prepared: boolean } } => ({
  method: 'PATCH',
  path: `/v1/characters/${characterId}/spells/${spellId}/preparation`,
  body: { is_prepared: isPrepared },
});
