/**
 * #2373: the spells of `GET /v1/combat/:id/legal-actions` for a Wizard with 2 first-level slots left
 * and no higher one. The server test asserts that the route answers exactly this; the client test
 * shows it in the Cast menu. `targetIds` is left out: the ids differ in each test.
 */
export const CAST_MENU_TWO_SLOTS_LEFT = [
  { type: 'spell', label: 'Cast Fire Bolt', spellId: 'fire-bolt' },
  {
    type: 'spell',
    label: 'Cast Magic Missile',
    spellId: 'magic-missile',
    slotLevel: 1,
    slotsLeft: 2,
  },
  {
    type: 'spell',
    label: 'Fireball',
    spellId: 'fireball',
    narrated: true,
    refusal: 'It needs a slot of 3rd level or higher, and you have none left.',
  },
];
