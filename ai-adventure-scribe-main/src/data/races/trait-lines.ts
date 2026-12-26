import { dragonAncestorIn } from '../../../shared/dragon-ancestors';

/**
 * #2373: what a racial trait does, in one short sentence for the player. The rules are those of the
 * SRD 5.1: the race pages, and the stat blocks for a trait that only a creature has there.
 */
const HALF = (kind: string): string => `You take half damage from ${kind}.`;
const POISON = 'You have advantage on saves against poison, and you take half damage from poison.';

const TRAIT_LINES: Record<string, string> = {
  Darkvision:
    'Within 60 feet you see in dim light as if it were bright, and in the dark as if it were dim.',
  'Superior Darkvision':
    'Within 120 feet you see in dim light as if it were bright, and in the dark as if it were dim.',
  // Dwarf
  'Dwarven Resilience': POISON,
  'Tool Proficiency': 'You are proficient with the tools of a smith, a brewer or a mason.',
  'Dwarven Toughness': 'You have 1 more hit point for each level.',
  'Dwarven Armor Training': 'You are proficient with light and medium armor.',
  'Duergar Resilience':
    'You have advantage on saves against poison, spells and illusions, and against being charmed or paralyzed.',
  'Sunlight Sensitivity':
    'In sunlight you have disadvantage on attack rolls, and on Perception checks that use sight.',
  // Elf
  'Keen Senses': 'You are proficient in Perception.',
  'Fey Ancestry':
    'You have advantage on saves against being charmed, and magic cannot put you to sleep.',
  Trance: 'You do not sleep: 4 hours of deep meditation do for you what 8 hours of sleep do.',
  'High Elf Cantrip': 'You know one more cantrip, from the wizard list. It uses Intelligence.',
  'Weapon Training': 'You are proficient with longswords, shortswords, shortbows and longbows.',
  'Extra Language': 'You speak one more language of your choice.',
  'Fleet of Foot': 'You walk 35 feet in a turn.',
  // Halfling
  Lucky: 'When you roll a 1 on the d20 for an attack, a check or a save, you roll again.',
  Brave: 'You have advantage on saves against being frightened.',
  'Halfling Nimbleness': 'You can move through the space of a creature that is larger than you.',
  'Naturally Stealthy': 'You can try to hide behind a creature that is larger than you.',
  'Stout Resilience': POISON,
  // Gnome
  'Gnome Cunning': 'You have advantage on Intelligence, Wisdom and Charisma saves against magic.',
  "Tinker's Lore":
    'You add twice your proficiency bonus to History checks about magic items, alchemy and machines.',
  Tinker: 'With your tools you can build a tiny clockwork toy, a fire starter or a music box.',
  'Natural Illusionist': 'You know the cantrip Minor Illusion.',
  'Stone Camouflage': 'You have advantage on Stealth checks to hide among rocks.',
  // Half-elf and half-orc
  'Skill Versatility': 'You are proficient in two more skills of your choice.',
  Menacing: 'You are proficient in Intimidation.',
  'Relentless Endurance':
    'When you drop to 0 hit points but are not killed, you drop to 1 instead. Once for each long rest.',
  'Savage Attacks':
    'On a critical hit with a melee weapon you roll one of its damage dice one more time.',
  // Dragonborn and tiefling
  'Draconic Ancestry':
    'Your dragon ancestor decides the damage of your breath, and what you resist.',
  'Damage Resistance': HALF("the kind of damage of your dragon ancestor's breath"),
  'Hellish Resistance': HALF('fire'),
  'Infernal Legacy':
    'You know Thaumaturgy. You can cast Hellish Rebuke from level 3 and Darkness from level 5, each once for each long rest.',
  Thaumaturgy: 'You know the cantrip Thaumaturgy.',
  // Human
  Skills: 'You are proficient in one more skill of your choice.',
  Feat: 'You start with one feat of your choice.',
  'Extra Language or Tool Proficiency': 'You know one more language or one more kind of tool.',
  'Darkvision or Skill Proficiency':
    'You see in the dark, or you are proficient in one more skill of your choice.',
  'Variable Size': 'You are Small or Medium, as you choose.',
  // Traits that only creatures have in the SRD
  Amphibious: 'You can breathe air and water.',
  'Fire Resistance': HALF('fire'),
  'Acid Resistance': HALF('acid'),
  'Necrotic Resistance': HALF('necrotic damage'),
  'Magic Resistance': 'You have advantage on saves against spells and other magic.',
  'Poison Immunity': 'Poison does no damage to you, and you cannot be poisoned.',
  'Hold Breath': 'You can hold your breath for 15 minutes.',
};

/** These speak of a fight, and the engine does not apply them yet (#2327). */
const NOT_IN_A_FIGHT = new Set([
  'Sunlight Sensitivity',
  'Fey Ancestry',
  'Halfling Nimbleness',
  'Stone Camouflage',
  'Savage Attacks',
  'Breath Weapon',
  'Infernal Legacy',
]);

/** The engine applies these, but for one part. */
const PART_IS_MISSING: Record<string, string> = {
  Lucky: 'An attack or a check in a fight that the game rolls for you does not do it yet.',
  'Poison Immunity': 'Only the damage has a rule yet.',
};

const breathDice = (level: number): number =>
  level >= 16 ? 5 : level >= 11 ? 4 : level >= 6 ? 3 : 2;

/** The words for a trait of a race that the SRD does not have. */
export const NO_SRD_TRAIT_LINE =
  'This trait is not in the free rules. The DM decides what it does in the story.';

const ruleOf = (trait: string, subrace: string | null | undefined, level: number): string => {
  if (trait === 'Versatile') {
    if (/variant/i.test(subrace ?? '')) return 'Two of your ability scores go up by 1.';
    if (/lineage/i.test(subrace ?? '')) return 'One of your ability scores goes up by 2.';
    return 'Each of your ability scores goes up by 1.';
  }
  if (trait === 'Breath Weapon')
    return `As an action you breathe on your enemies: ${breathDice(level)}d6 damage, half on a save. Once for each rest.`;
  if (trait === 'Damage Resistance') {
    const ancestor = dragonAncestorIn(subrace);
    return ancestor
      ? HALF(ancestor.damageType)
      : `${TRAIT_LINES[trait]} No ancestor is saved for this hero, so it does nothing now.`;
  }
  return TRAIT_LINES[trait] ?? NO_SRD_TRAIT_LINE;
};

/**
 * What the trait does, and if a fight or the dice do not do it yet. `subrace` is the hero's own, by
 * name; `level` is his level.
 */
export function racialTraitLine(trait: string, subrace?: string | null, level = 1): string {
  const rule = ruleOf(trait, subrace, level);
  if (PART_IS_MISSING[trait]) return `${rule} ${PART_IS_MISSING[trait]}`;
  return NOT_IN_A_FIGHT.has(trait) ? `${rule} A fight has no rule for it yet.` : rule;
}
