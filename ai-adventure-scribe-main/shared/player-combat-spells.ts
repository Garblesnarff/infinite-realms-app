/**
 * #2271: the healing spells the engine resolves in a fight. The server's cast, the action bar's
 * chips, a typed cast and the sheet's Cast button all read this one list.
 *
 * How a spell heals (dice for each slot level, how many creatures, who it does not work on) stands
 * in the spell data. This list says which of those spells are tested in a fight, so that a spell
 * with healing data does not become castable by accident.
 */
export const PLAYER_COMBAT_HEALING_SPELLS = [
  { id: 'cure-wounds', name: 'Cure Wounds' },
  { id: 'healing-word', name: 'Healing Word' },
  { id: 'mass-healing-word', name: 'Mass Healing Word' },
] as const;

const HEALING_SPELL_IDS = new Set<string>(PLAYER_COMBAT_HEALING_SPELLS.map((spell) => spell.id));

/**
 * #2291: the healing spells the server resolves outside a fight. Prayer of Healing takes ten
 * minutes, so no fight has it.
 */
export const STORY_HEALING_SPELLS = [
  ...PLAYER_COMBAT_HEALING_SPELLS,
  { id: 'prayer-of-healing', name: 'Prayer of Healing' },
] as const;

const STORY_HEALING_SPELL_IDS = new Set<string>(STORY_HEALING_SPELLS.map((spell) => spell.id));

export const isStoryHealingSpellId = (spellId: string | null | undefined): boolean =>
  STORY_HEALING_SPELL_IDS.has(spellId ?? '');

export const isPlayerCombatHealingSpellId = (spellId: string | null | undefined): boolean =>
  HEALING_SPELL_IDS.has(spellId ?? '');
