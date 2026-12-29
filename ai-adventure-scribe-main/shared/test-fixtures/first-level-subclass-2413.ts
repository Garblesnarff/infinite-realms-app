/**
 * #2413: the `class_features` entry that the wizard's class feature step stores for a class that
 * picks its subclass at level 1. The client test asserts the step stores exactly this, and the
 * server test posts it through the real create route.
 */
export const WIZARD_SUBCLASS_FEATURES = {
  Cleric: {
    'divine-domain': {
      name: 'Divine Domain',
      description:
        'Your domain shows what your deity stands for. A Cleric takes the Life Domain here, which gives you domain spells and other features from 1st level.',
      choice:
        'Life Domain: You gain heavy armor, healing that restores more, and the spells Bless and Cure Wounds.',
    },
  },
  Sorcerer: {
    'sorcerous-origin': {
      name: 'Sorcerous Origin',
      description:
        'Your sorcerous origin is the source of your magic. A Sorcerer takes the Draconic Bloodline here, which gives you features from 1st level.',
      choice:
        'Draconic Bloodline: Dragon magic is in your blood. You get more hit points, and a higher armor class without armor.',
    },
  },
  Warlock: {
    'otherworldly-patron': {
      name: 'Otherworldly Patron',
      description:
        'You have struck a pact with an otherworldly being. A Warlock serves The Fiend here, which gives you a feature from 1st level.',
      choice:
        'The Fiend: Your patron is a fiend. When you defeat a foe, you gain temporary hit points.',
    },
  },
} as const;
