/**
 * #2291: the sheet's Cast button outside a fight. Shared on purpose: the client test asserts that
 * `buildSpellCastMessage` writes exactly `playerInput`, and the server test posts it as
 * `player_input` through the real generate route.
 */
export const SHEET_CASTS = {
  burningHands: {
    spell: { name: 'Burning Hands', id: 'burning-hands', level: 1 },
    slots: [
      { level: 1, current: 2 },
      { level: 2, current: 1 },
    ],
    playerInput: 'I cast Burning Hands [spell_id=burning-hands, spell_level=level 1].',
  },
  burningHandsUpcast: {
    spell: { name: 'Burning Hands', id: 'burning-hands', level: 1 },
    slots: [
      { level: 1, current: 0 },
      { level: 2, current: 1 },
    ],
    playerInput: 'I cast Burning Hands [spell_id=burning-hands, spell_level=level 2].',
  },
  fireBolt: {
    spell: { name: 'Fire Bolt', id: 'fire-bolt', level: 0 },
    slots: [{ level: 1, current: 2 }],
    playerInput: 'I cast Fire Bolt [spell_id=fire-bolt, spell_level=cantrip].',
  },
  cureWounds: {
    spell: { name: 'Cure Wounds', id: 'cure-wounds', level: 1 },
    slots: [{ level: 1, current: 2 }],
    playerInput: 'I cast Cure Wounds [spell_id=cure-wounds, spell_level=level 1].',
  },
  massHealingWord: {
    spell: { name: 'Mass Healing Word', id: 'mass-healing-word', level: 3 },
    slots: [{ level: 3, current: 1 }],
    playerInput: 'I cast Mass Healing Word [spell_id=mass-healing-word, spell_level=level 3].',
  },
  /** "and" ends a spell's name in the player's own words. The tag has no such limit. */
  detectEvilAndGood: {
    spell: { name: 'Detect Evil and Good', id: 'detect-evil-and-good', level: 1 },
    slots: [{ level: 1, current: 2 }],
    playerInput:
      'I cast Detect Evil and Good [spell_id=detect-evil-and-good, spell_level=level 1].',
  },
  /** The character stores the spell by its name; the sheet sends the catalog's id. */
  createOrDestroyWater: {
    spell: { name: 'Create or Destroy Water', id: 'Create or Destroy Water', level: 1 },
    slots: [{ level: 1, current: 2 }],
    playerInput:
      'I cast Create or Destroy Water [spell_id=create-or-destroy-water, spell_level=level 1].',
  },
  identify: {
    spell: { name: 'Identify', id: 'identify', level: 1 },
    slots: [{ level: 1, current: 2 }],
    playerInput: 'I cast Identify [spell_id=identify, spell_level=level 1].',
  },
  holdPerson: {
    spell: { name: 'Hold Person', id: 'hold-person', level: 2 },
    slots: [{ level: 2, current: 1 }],
    playerInput: 'I cast Hold Person [spell_id=hold-person, spell_level=level 2].',
  },
} as const;

/** The tag with a stored name as its id, as an open page of the old build still sends it. */
export const STORED_NAME_CAST = {
  spellName: 'Create or Destroy Water',
  playerInput:
    'I cast Create or Destroy Water [spell_id=Create or Destroy Water, spell_level=level 1].',
} as const;
