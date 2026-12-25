/**
 * #2232: the words the subclass picker shows. The library text of a feature is the full rule; a long
 * one gets one plain line here, and the picker opens the full text below it. Keys are the subclass
 * of SRD_SUBCLASSES and the feature name of the library.
 */
const PLAIN_LINES: Record<string, Record<string, string>> = {
  'College of Lore': {
    'Bonus Proficiencies': 'You would choose three skills to be good at.',
    'Additional Magical Secrets': 'You would learn two spells from any class.',
  },
  Hunter: {
    "Hunter's Prey": 'You would choose Colossus Slayer, Giant Killer or Horde Breaker.',
    'Defensive Tactics': 'You would choose Escape the Horde, Multiattack Defense or Steel Will.',
    Multiattack: 'You would choose Volley or Whirlwind Attack.',
    "Superior Hunter's Defense":
      'You would choose Evasion, Stand Against the Tide or Uncanny Dodge.',
  },
  'Draconic Bloodline': {
    'Dragon Ancestor': 'You would choose a dragon type and learn Draconic.',
  },
  'Life Domain': {
    'Disciple of Life': 'Your healing spells give back more hit points.',
    'Channel Divinity: Preserve Life': 'Share a large pool of healing among creatures near you.',
    'Blessed Healer': 'When you heal someone else with a spell, you heal too.',
    'Divine Strike': 'Once each turn, a weapon hit deals extra radiant damage.',
    'Supreme Healing': 'Your healing spells always give the most hit points they can.',
  },
  Champion: {
    'Additional Fighting Style': 'You would choose a second fighting style.',
    'Remarkable Athlete':
      'You are better at Strength, Dexterity and Constitution checks, and you jump farther.',
    Survivor: 'In a fight, you get hit points back each turn while you are badly hurt.',
  },
  Thief: {
    'Fast Hands': 'Pick a pocket, open a lock, disarm a trap or use an object as a bonus action.',
    'Second-Story Work': 'You climb at full speed and jump farther.',
    'Supreme Sneak': 'You are better at Stealth when you move slowly.',
    'Use Magic Device': 'You can use any magic item, also one made for another class.',
    "Thief's Reflexes": 'You take two turns in the first round of a fight.',
  },
  'School of Evocation': {
    'Evocation Savant': 'You copy evocation spells into your book for half the gold and time.',
    'Sculpt Spells': 'Your friends are safe inside your own damage spells.',
    'Potent Cantrip': 'Your damage cantrips still do half damage when a creature saves.',
    'Empowered Evocation': 'You add your Intelligence modifier to the damage of evocation spells.',
    Overchannel: 'A damage spell of level 5 or lower can do its maximum damage.',
  },
};

/** Features that ask the player for a pick that no screen of the game offers. */
const PICK_NOT_IN_GAME: Record<string, string[]> = {
  Champion: ['Additional Fighting Style'],
  'College of Lore': ['Bonus Proficiencies', 'Additional Magical Secrets'],
  Hunter: ["Hunter's Prey", 'Defensive Tactics', 'Multiattack', "Superior Hunter's Defense"],
  'Draconic Bloodline': ['Dragon Ancestor'],
};

/** A pick that belongs to the whole subclass and has no feature row. */
export const SUBCLASS_PICK_NOT_IN_GAME: Record<string, string> = {
  'Circle of the Land':
    'The rules also let you choose a type of land, which gives you more spells. This part is not in the game yet.',
};

/** The longest library text that the picker shows as it is. */
export const LONGEST_PLAIN_TEXT = 120;

export interface SubclassFeatureWords {
  line: string;
  /** The full rule, when the line is shorter than it. */
  fullText?: string;
  pickNotInGame: boolean;
}

export function subclassFeatureWords(
  subclassName: string,
  feature: { name: string; description: string },
): SubclassFeatureWords {
  const line = PLAIN_LINES[subclassName]?.[feature.name];
  const pickNotInGame = PICK_NOT_IN_GAME[subclassName]?.includes(feature.name) ?? false;
  return {
    line: line ?? feature.description,
    ...(line && !pickNotInGame ? { fullText: feature.description } : {}),
    pickNotInGame,
  };
}
