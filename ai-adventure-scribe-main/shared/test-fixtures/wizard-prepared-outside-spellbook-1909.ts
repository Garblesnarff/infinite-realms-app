/**
 * #1909 item 5: a Wizard whose prepared list holds a spell that is not in the spellbook, as
 * `useCharacterSave` (src/hooks/use-character-save.ts) sends it to POST /v1/characters/:id/spells.
 * `character` is the creation wizard's state: `knownSpells` is the spellbook picked on the spell
 * step, and `preparedSpellIds` is what `useAdvancedSpellcasting` writes from the prepare tab.
 * Longstrider is prepared but not in the book. `wire` is the exact body: for a Wizard, `spells`
 * is cantrips + spellbook only, so the server can see that Longstrider is outside it. The client
 * test checks the save sends exactly `wire`; the server test posts `wire` through the real route.
 */
export const WIZARD_PREPARED_OUTSIDE_SPELLBOOK_1909 = {
  character: {
    class: { name: 'Wizard' },
    cantrips: ['fire-bolt'],
    knownSpells: ['magic-missile', 'alarm'],
    preparedSpellIds: ['magic-missile', 'longstrider'],
  },
  wire: {
    spells: [
      '56f52755-929a-4d73-be52-e3c7ca60c002',
      'cdc94dd7-2c88-43b0-bf9f-6dbd8b928a9b',
      'alarm',
    ],
    className: 'Wizard',
    prepared: ['cdc94dd7-2c88-43b0-bf9f-6dbd8b928a9b', 'longstrider'],
  },
} as const;
