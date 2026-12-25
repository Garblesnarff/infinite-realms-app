/**
 * The spells that the engine resolves in a fight (#2085, #2271). The server's cast, the action bar's
 * chips, a typed cast and the sheet's Cast button all read these lists, and nothing else.
 *
 * How a spell works (dice, save, range, beams, what it does beside its damage) stands in the spell
 * data. The lists say which spells are tested in a fight, so that a spell with damage data does not
 * become castable by accident. An unlisted spell is refused, never narrated as if it had worked.
 */
export type PlayerCombatSpellKind = 'attack' | 'save' | 'auto-hit' | 'heal';

export interface PlayerCombatDamageSpell {
  id: string;
  name: string;
  kind: Exclude<PlayerCombatSpellKind, 'heal'>;
  saveAbility?: 'DEX' | 'CON' | 'WIS';
  /** An area takes its targets from the map. Every other save spell names one creature. */
  areaOfEffect?: true;
}

export const PLAYER_COMBAT_DAMAGE_SPELLS: readonly PlayerCombatDamageSpell[] = [
  { id: 'acid-splash', name: 'Acid Splash', kind: 'save', saveAbility: 'DEX' },
  { id: 'fire-bolt', name: 'Fire Bolt', kind: 'attack' },
  { id: 'ray-of-frost', name: 'Ray of Frost', kind: 'attack' },
  { id: 'chill-touch', name: 'Chill Touch', kind: 'attack' },
  { id: 'eldritch-blast', name: 'Eldritch Blast', kind: 'attack' },
  { id: 'sacred-flame', name: 'Sacred Flame', kind: 'save', saveAbility: 'DEX' },
  { id: 'produce-flame', name: 'Produce Flame', kind: 'attack' },
  { id: 'shocking-grasp', name: 'Shocking Grasp', kind: 'attack' },
  { id: 'poison-spray', name: 'Poison Spray', kind: 'save', saveAbility: 'CON' },
  { id: 'vicious-mockery', name: 'Vicious Mockery', kind: 'save', saveAbility: 'WIS' },
  { id: 'magic-missile', name: 'Magic Missile', kind: 'auto-hit' },
  // #2233: the premade Wizard's and Sorcerer's leveled damage spell.
  {
    id: 'burning-hands',
    name: 'Burning Hands',
    kind: 'save',
    saveAbility: 'DEX',
    areaOfEffect: true,
  },
  { id: 'guiding-bolt', name: 'Guiding Bolt', kind: 'attack' },
  { id: 'inflict-wounds', name: 'Inflict Wounds', kind: 'attack' },
  // #1185: the 2d4 at the end of the target's next turn has no rule yet.
  { id: 'acid-arrow', name: 'Acid Arrow', kind: 'attack' },
  { id: 'scorching-ray', name: 'Scorching Ray', kind: 'attack' },
  // The first touch only. The later touches need an action that repeats a spell.
  { id: 'vampiric-touch', name: 'Vampiric Touch', kind: 'attack' },
  { id: 'blight', name: 'Blight', kind: 'save', saveAbility: 'CON' },
];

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
