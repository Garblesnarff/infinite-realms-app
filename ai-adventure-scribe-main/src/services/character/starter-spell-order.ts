/**
 * Which spells a ready-made hero with no authored list starts with (#1025).
 *
 * One order for each class and spell level, SRD 5.1 spells only. First what a hero alone needs and a
 * fight resolves (`worksInAFight`): an attack, a heal, a defence. Then spells for the story. A spell
 * that is meant for a fight but has no rule there yet, such as Shield or Sleep, is left out, so it
 * comes after all of these. A class spell that is not named here follows in catalog order, the ones
 * that a fight resolves first.
 */
import { worksInAFight } from '../../../shared/fight-spells';

type SpellRef = { id: string; level: number };

/** Class id, then spell level (0 is cantrips), then spell ids, best first. */
export const STARTER_SPELL_ORDER: Record<string, Record<number, readonly string[]>> = {
  bard: {
    0: ['vicious-mockery', 'minor-illusion', 'light', 'prestidigitation'],
    1: [
      'healing-word',
      'thunderwave',
      'charm-person',
      'detect-magic',
      'disguise-self',
      'comprehend-languages',
      'cure-wounds',
    ],
    2: ['shatter', 'invisibility', 'detect-thoughts', 'suggestion', 'lesser-restoration'],
    3: ['dispel-magic', 'tongues', 'speak-with-dead', 'clairvoyance'],
  },
  cleric: {
    0: ['sacred-flame', 'guidance', 'light', 'thaumaturgy'],
    1: [
      'guiding-bolt',
      'cure-wounds',
      'healing-word',
      'bless',
      'detect-magic',
      'inflict-wounds',
      'command',
      'detect-evil-and-good',
    ],
    2: ['lesser-restoration', 'augury', 'zone-of-truth', 'enhance-ability', 'prayer-of-healing'],
    3: ['mass-healing-word', 'dispel-magic', 'speak-with-dead', 'remove-curse', 'daylight'],
  },
  druid: {
    0: ['produce-flame', 'guidance', 'poison-spray', 'druidcraft'],
    1: [
      'healing-word',
      'thunderwave',
      'cure-wounds',
      'speak-with-animals',
      'detect-magic',
      'goodberry',
      'animal-friendship',
    ],
    2: ['pass-without-trace', 'lesser-restoration', 'enhance-ability', 'animal-messenger'],
    3: ['dispel-magic', 'speak-with-plants', 'daylight', 'water-breathing'],
  },
  paladin: {
    1: ['cure-wounds', 'bless', 'detect-magic', 'command', 'detect-evil-and-good'],
    2: ['lesser-restoration', 'find-steed', 'zone-of-truth', 'locate-object'],
    3: ['dispel-magic', 'daylight', 'remove-curse', 'revivify'],
  },
  ranger: {
    1: ['cure-wounds', 'goodberry', 'speak-with-animals', 'detect-magic', 'animal-friendship'],
    2: ['pass-without-trace', 'lesser-restoration', 'darkvision', 'animal-messenger'],
    3: ['speak-with-plants', 'daylight', 'water-breathing', 'nondetection'],
  },
  sorcerer: {
    0: ['fire-bolt', 'shocking-grasp', 'light', 'minor-illusion', 'mage-hand', 'ray-of-frost'],
    1: [
      'burning-hands',
      'magic-missile',
      'thunderwave',
      'charm-person',
      'detect-magic',
      'disguise-self',
      'comprehend-languages',
    ],
    2: ['scorching-ray', 'invisibility', 'shatter', 'suggestion', 'detect-thoughts'],
    3: ['fireball', 'fly', 'lightning-bolt', 'dispel-magic', 'tongues'],
  },
  warlock: {
    0: ['eldritch-blast', 'minor-illusion', 'mage-hand', 'poison-spray', 'prestidigitation'],
    1: ['expeditious-retreat', 'charm-person', 'comprehend-languages', 'unseen-servant'],
    2: ['shatter', 'invisibility', 'suggestion', 'misty-step'],
    3: ['vampiric-touch', 'dispel-magic', 'fly', 'tongues'],
  },
  wizard: {
    0: ['fire-bolt', 'shocking-grasp', 'light', 'mage-hand', 'minor-illusion', 'ray-of-frost'],
    1: [
      'magic-missile',
      'mage-armor',
      'burning-hands',
      'thunderwave',
      'charm-person',
      'detect-magic',
      'identify',
      'comprehend-languages',
      'disguise-self',
      'find-familiar',
    ],
    2: ['scorching-ray', 'invisibility', 'shatter', 'detect-thoughts', 'knock', 'misty-step'],
    3: ['fireball', 'fly', 'lightning-bolt', 'dispel-magic', 'tongues'],
  },
};

/** The spells of a class in the order that a hero takes them, lowest spell level first. */
export function inStarterOrder<T extends SpellRef>(classId: string, spells: readonly T[]): T[] {
  const place = ({ id, level }: T): number => {
    const named = STARTER_SPELL_ORDER[classId]?.[level] ?? [];
    const at = named.indexOf(id);
    if (at >= 0) return at;
    return named.length + (worksInAFight(id) ? 0 : 1);
  };
  return [...spells].sort((a, b) => a.level - b.level || place(a) - place(b));
}

/**
 * The hero's spells as he learned them, level by level: at each class level the new ones are of the
 * highest spell level that he then casts. So a level 3 hero has mostly 1st-level spells, and at least
 * one 2nd-level spell for his new slots. Where a new spell level opens and the count does not grow
 * (Paladin 5), the last pick makes room. `ordered` is in the order of `inStarterOrder`.
 */
export function learnedSpellIds(
  ordered: readonly SpellRef[],
  classLevel: number,
  countAt: (level: number) => number,
  highestAt: (level: number) => number,
): string[] {
  const picked: SpellRef[] = [];
  for (let level = 1; level <= classLevel; level += 1) {
    const highest = highestAt(level);
    if (highest > highestAt(level - 1) && picked.length > 1 && picked.length >= countAt(level)) {
      picked.pop();
    }
    while (picked.length < countAt(level)) {
      const open = ordered.filter((spell) => spell.level <= highest && !picked.includes(spell));
      if (open.length === 0) break;
      const top = Math.max(...open.map((spell) => spell.level));
      picked.push(open.find((spell) => spell.level === top)!);
    }
  }
  return picked.sort((a, b) => a.level - b.level).map((spell) => spell.id);
}
