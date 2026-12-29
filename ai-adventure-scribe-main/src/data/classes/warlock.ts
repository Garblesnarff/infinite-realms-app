import { classSubclasses } from './subclasses';
import { FIRST_LEVEL_SUBCLASSES } from '../../../shared/class-feature-choices';

import type { CharacterClass, AbilityScores } from '@/types/character';

export const warlock: CharacterClass = {
  subclasses: classSubclasses.warlock,
  id: 'warlock',
  name: 'Warlock',
  description: 'A wielder of magic derived from a bargain with an extraplanar entity.',
  backgroundImage: '/images/classes/warlock-class-card-background.webp',
  hitDie: 8,
  primaryAbility: 'charisma' as keyof AbilityScores,
  savingThrowProficiencies: ['wisdom', 'charisma'] as (keyof AbilityScores)[],
  skillChoices: [
    'Arcana',
    'Deception',
    'History',
    'Intimidation',
    'Investigation',
    'Nature',
    'Religion',
  ],
  numSkillChoices: 2,
  armorProficiencies: ['Light armor'],
  weaponProficiencies: ['Simple weapons'],
  spellcasting: {
    ability: 'charisma' as keyof AbilityScores,
    cantripsKnown: 2,
    spellsKnown: 2,
    pactMagic: true,
  },
  classFeatures: [
    {
      id: 'otherworldly-patron',
      name: 'Otherworldly Patron',
      description:
        'You have struck a pact with an otherworldly being. A Warlock serves The Fiend here, which gives you a feature from 1st level.',
      choices: {
        name: 'Otherworldly Patron',
        options: [FIRST_LEVEL_SUBCLASSES.Warlock.option],
      },
    },
    {
      id: 'pact-magic',
      name: 'Pact Magic',
      description:
        'Your arcane research and the magic bestowed on you by your patron have given you facility with spells. You regain all expended spell slots when you finish a short or long rest.',
    },
  ],
};
