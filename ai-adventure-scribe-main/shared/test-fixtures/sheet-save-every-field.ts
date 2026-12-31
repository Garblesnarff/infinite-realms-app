import { sheetEquipWireBody } from './sheet-equip-wire-body';

/**
 * #2314: one sheet save with every field that the sheet sends to PUT /v1/characters/:id today. The
 * client test asserts that `buildSheetUpdatePayload` emits it; the server test sends it as a Free
 * player with a premade. `level` is left out: no control of the sheet changes it by this route.
 */
export const SHEET_SAVE_EVERY_FIELD = {
  experience_points: 2_700,
  session_notes: 'Met the innkeeper.',
  appearance: 'Tall, scarred, silver hair.',
  description: 'A soldier who came home.',
  backstory_elements: 'Held the bridge alone.',
  personality_traits: 'Gruff but loyal.',
  class_features: { second_wind: { maxUses: 1, currentUses: 0 } },
  enhancement_selections: [],
  gold_pieces: 3,
} as const;

/** The loot of the sheet: the whole pack goes on the wire. */
export const sheetSaveEquipment = (characterId: string): Record<string, unknown>[] =>
  sheetEquipWireBody(characterId, ['Longsword']);

/** The other body the client sends to this route: the background picture that was made for a hero. */
export const BACKGROUND_IMAGE_SAVE = { background_image: 'https://img.example.test/hero.webp' };
