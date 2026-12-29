import { classSubclasses } from './subclasses';
import { FIRST_LEVEL_SUBCLASSES } from '../../../shared/class-feature-choices';

import type { CharacterClass, AbilityScores } from '@/types/character';

export const sorcerer: CharacterClass = {
  subclasses: classSubclasses.sorcerer,
  id: 'sorcerer',
  name: 'Sorcerer',
  description:
    'A spellcaster who draws on inherent magic from a draconic or other exotic bloodline.',
  backgroundImage: '/images/classes/sorcerer-class-card-background.webp',
  hitDie: 6,
  primaryAbility: 'charisma' as keyof AbilityScores,
  savingThrowProficiencies: ['constitution', 'charisma'] as (keyof AbilityScores)[],
  skillChoices: ['Arcana', 'Deception', 'Insight', 'Intimidation', 'Persuasion', 'Religion'],
  numSkillChoices: 2,
  armorProficiencies: [],
  weaponProficiencies: ['Daggers', 'Darts', 'Slings', 'Quarterstaffs', 'Light crossbows'],
  spellcasting: {
    ability: 'charisma' as keyof AbilityScores,
    cantripsKnown: 4,
    spellsKnown: 2,
  },
  classFeatures: [
    {
      id: 'sorcerous-origin',
      name: 'Sorcerous Origin',
      description:
        'Your sorcerous origin is the source of your magic. A Sorcerer takes the Draconic Bloodline here, which gives you features from 1st level.',
      choices: {
        name: 'Sorcerous Origin',
        options: [FIRST_LEVEL_SUBCLASSES.Sorcerer.option],
      },
    },
    {
      id: 'spellcasting',
      name: 'Spellcasting',
      description:
        'An event in your past, or in the life of a parent or ancestor, left an indelible mark on you, infusing you with arcane magic.',
    },
  ],
};
