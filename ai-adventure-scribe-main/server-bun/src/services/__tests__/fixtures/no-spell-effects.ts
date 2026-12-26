/**
 * #2271: for the unit suites that replace the database. No spell holds, weakens or shields anybody in
 * them, so both modules of the live spell effects answer "nothing", with every export that they have.
 */
const nothing = (encounterId = '') => ({ encounterId, effects: [], lines: [], stoodUp: [] });

export const noSpellEffectStore = () => ({
  SPELL_EFFECTS_KEY: 'spellEffects',
  spellEffectsIn: (_state: unknown, encounterId: string) => nothing(encounterId),
  readSpellEffects: async (encounterId: string) => nothing(encounterId),
  writeSpellEffects: async () => {},
  takeSpellLines: async () => [],
  withSpellLines: (result: unknown) => result,
  withTurnNotes: (result: unknown) => result,
});

export const noSpellEffects = () => ({
  breakFree: async () => {},
  cannotActBecause: async () => null,
  castFightEffect: async () => [],
  endConcentrationSpells: async () => {},
  endFightSpells: async () => {},
  holdsFightEffect: async () => false,
  movementAtTurnStart: async (_id: string, movement: number) => movement,
  peopleOfCharacters: async () => new Map(),
  playSpellTurn: async () => false,
  rollSpellSave: async () => ({}),
  settleSpellsBetweenTurns: async () => {},
  speedIsZero: async () => false,
  spellHoldOn: async () => null,
  spellsAfterDamage: async () => {},
});
