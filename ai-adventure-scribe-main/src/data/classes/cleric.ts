import { classSubclasses } from './subclasses';
import { FIRST_LEVEL_SUBCLASSES } from '../../../shared/class-feature-choices';

import type { CharacterClass, AbilityScores } from '@/types/character';

export const cleric: CharacterClass = {
  subclasses: classSubclasses.cleric,
  id: 'cleric',
  name: 'Cleric',
  description: 'A priestly champion who wields divine magic in service of a higher power.',
  backgroundImage: '/images/classes/cleric-class-card-background.webp',
  hitDie: 8,
  primaryAbility: 'wisdom' as keyof AbilityScores,
  savingThrowProficiencies: ['wisdom', 'charisma'] as (keyof AbilityScores)[],
  skillChoices: ['History', 'Insight', 'Medicine', 'Persuasion', 'Religion'],
  numSkillChoices: 2,
  armorProficiencies: ['Light armor', 'Medium armor', 'Shields'],
  weaponProficiencies: ['Simple weapons'],
  spellcasting: {
    ability: 'wisdom' as keyof AbilityScores,
    cantripsKnown: 3,
    ritualCasting: true,
  },
  classFeatures: [
    {
      id: 'divine-domain',
      name: 'Divine Domain',
      description:
        'Your domain shows what your deity stands for. A Cleric takes the Life Domain here, which gives you domain spells and other features from 1st level.',
      choices: {
        name: 'Divine Domain',
        options: [FIRST_LEVEL_SUBCLASSES.Cleric.option],
      },
    },
    {
      id: 'spellcasting',
      name: 'Spellcasting',
      description: 'As a conduit for divine power, you can cast cleric spells.',
    },
  ],
};
