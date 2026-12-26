/**
 * The spells that the engine resolves in a fight (#2085, #2271). The server's cast, the action bar's
 * chips, a typed cast and the sheet's Cast button all read these lists, and nothing else.
 *
 * How a spell works (dice, save, range, beams, what it does beside its damage) stands in the spell
 * data. The lists say which spells are tested in a fight, so that a spell with damage data does not
 * become castable by accident. An unlisted spell is refused, never narrated as if it had worked.
 */
export type PlayerCombatSpellKind = 'attack' | 'save' | 'auto-hit' | 'heal' | 'help' | 'self';

export interface PlayerCombatDamageSpell {
  id: string;
  name: string;
  kind: Exclude<PlayerCombatSpellKind, 'heal' | 'help' | 'self'>;
  saveAbility?: 'STR' | 'DEX' | 'CON' | 'WIS' | 'CHA';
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
  { id: 'thunderwave', name: 'Thunderwave', kind: 'save', saveAbility: 'CON', areaOfEffect: true },
  { id: 'guiding-bolt', name: 'Guiding Bolt', kind: 'attack' },
  { id: 'inflict-wounds', name: 'Inflict Wounds', kind: 'attack' },
  // #1185: the 2d4 at the end of the target's next turn has no rule yet.
  { id: 'acid-arrow', name: 'Acid Arrow', kind: 'attack' },
  { id: 'scorching-ray', name: 'Scorching Ray', kind: 'attack' },
  { id: 'shatter', name: 'Shatter', kind: 'save', saveAbility: 'CON', areaOfEffect: true },
  { id: 'fireball', name: 'Fireball', kind: 'save', saveAbility: 'DEX', areaOfEffect: true },
  {
    id: 'lightning-bolt',
    name: 'Lightning Bolt',
    kind: 'save',
    saveAbility: 'DEX',
    areaOfEffect: true,
  },
  // The first touch only. The later touches need an action that repeats a spell.
  { id: 'vampiric-touch', name: 'Vampiric Touch', kind: 'attack' },
  { id: 'blight', name: 'Blight', kind: 'save', saveAbility: 'CON' },
  {
    id: 'cone-of-cold',
    name: 'Cone of Cold',
    kind: 'save',
    saveAbility: 'CON',
    areaOfEffect: true,
  },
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

/**
 * Spells the hero casts with no target to name and no roll. `note` is the fact that the player and the
 * DM read after the cast. Blur, Expeditious Retreat and Pass Without Trace have a rule in the engine;
 * the others change only the story. A self spell that is not here is refused, and nothing is spent.
 */
export const PLAYER_COMBAT_SELF_SPELLS: ReadonlyArray<{ id: string; name: string; note: string }> =
  [
    {
      id: 'dancing-lights',
      name: 'Dancing Lights',
      note: 'Up to four lights float in the air for up to 1 minute. Each gives dim light for 10 feet.',
    },
    {
      id: 'light',
      name: 'Light',
      note: 'One object that no enemy holds gives bright light for 20 feet, and dim light for 20 feet more, for 1 hour.',
    },
    {
      id: 'comprehend-languages',
      name: 'Comprehend Languages',
      note: 'For 1 hour the caster understands every spoken language, and written words on a surface the caster touches.',
    },
    {
      id: 'detect-evil-and-good',
      name: 'Detect Evil and Good',
      note: 'For up to 10 minutes the caster knows where each aberration, celestial, elemental, fey, fiend and undead within 30 feet is.',
    },
    {
      id: 'detect-magic',
      name: 'Detect Magic',
      note: 'For up to 10 minutes the caster senses magic within 30 feet.',
    },
    {
      id: 'detect-poison-and-disease',
      name: 'Detect Poison and Disease',
      note: 'For up to 10 minutes the caster senses each poison, poisonous creature and disease within 30 feet.',
    },
    {
      id: 'expeditious-retreat',
      name: 'Expeditious Retreat',
      note: 'The caster takes the Dash action now, and can take it as a bonus action on each turn while the caster concentrates.',
    },
    {
      id: 'blur',
      name: 'Blur',
      note: 'Attacks against the caster have disadvantage while the caster concentrates.',
    },
    {
      id: 'detect-thoughts',
      name: 'Detect Thoughts',
      note: 'For up to 1 minute the caster can read the surface thoughts of one creature within 30 feet. A creature with Intelligence 3 or lower, or with no language, is not affected.',
    },
    {
      id: 'locate-object',
      name: 'Locate Object',
      note: 'For up to 10 minutes the caster senses the direction to one known object within 1,000 feet.',
    },
    {
      id: 'pass-without-trace',
      name: 'Pass Without Trace',
      note: 'The caster has +10 to Stealth checks while the caster concentrates, and leaves no tracks.',
    },
    {
      id: 'locate-creature',
      name: 'Locate Creature',
      note: 'For up to 1 hour the caster senses the direction to one known creature within 1,000 feet.',
    },
  ];

const SELF_SPELL_NOTES = new Map(PLAYER_COMBAT_SELF_SPELLS.map(({ id, note }) => [id, note]));

export const selfSpellNote = (spellId: string | null | undefined): string | undefined =>
  SELF_SPELL_NOTES.get(spellId ?? '');
