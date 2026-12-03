/**
 * #1896: one Wizard's spell save, as the client sends it to POST /v1/characters/:id/spells.
 * `frontendIds` are the creation wizard's kebab ids; `wire` is what `convertSpellIdsToDatabase`
 * (src/utils/spell-id-mapping.ts) makes of them. Fire Bolt and Magic Missile are in
 * SPELL_ID_MAPPING and go as catalog UUIDs; Longstrider and Alarm are not, and go as slugs for
 * the server to resolve from the `spells` table. The client test checks the converter makes
 * exactly `wire`; the server test posts `wire` through the real route.
 */
export const WIZARD_SPELLBOOK_SAVE_1896 = {
  frontendIds: ['fire-bolt', 'magic-missile', 'longstrider', 'alarm'],
  frontendPreparedIds: ['magic-missile', 'longstrider'],
  wire: {
    spells: [
      '56f52755-929a-4d73-be52-e3c7ca60c002',
      'cdc94dd7-2c88-43b0-bf9f-6dbd8b928a9b',
      'longstrider',
      'alarm',
    ],
    className: 'Wizard',
    prepared: ['cdc94dd7-2c88-43b0-bf9f-6dbd8b928a9b', 'longstrider'],
  },
} as const;
