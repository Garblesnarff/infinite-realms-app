/** #2232: the bodies the sheet sends to POST /v1/characters/:id/level-choices. */
export const ABILITY_SCORE_CHOICE_BODY = {
  kind: 'ability-score',
  level: 4,
  increases: { constitution: 2 },
} as const;

export const SUBCLASS_CHOICE_BODY = {
  kind: 'subclass',
  level: 3,
  subclassName: 'Champion',
} as const;

/** A Wizard writes Shield and Magic Missile in the book at level 2: ids from the spell catalog. */
export const SPELL_CHOICE_BODY = {
  kind: 'spells',
  level: 2,
  spellIds: ['b69a1665-196d-53fb-bb22-254e9cfe47a1', 'cdc94dd7-2c88-43b0-bf9f-6dbd8b928a9b'],
} as const;

/** #2261: a Hunter picks the one option of Hunter's Prey that the game has. */
export const HUNTERS_PREY_CHOICE_BODY = {
  kind: 'hunters-prey',
  level: 3,
  option: 'colossus-slayer',
} as const;

/** #2261: a Warlock who knows Eldritch Blast learns the one invocation that the game has. */
export const INVOCATION_CHOICE_BODY = {
  kind: 'invocations',
  level: 2,
  options: ['agonizing-blast'],
} as const;

/** #2261: the picks that hero creation makes too, taken by a hero who levels into them. */
export const FIGHTING_STYLE_CHOICE_BODY = {
  kind: 'fighting-style',
  level: 2,
  style: 'defense',
} as const;

export const EXPERTISE_CHOICE_BODY = {
  kind: 'expertise',
  level: 3,
  skills: ['Stealth', 'Persuasion'],
} as const;

export const METAMAGIC_CHOICE_BODY = {
  kind: 'metamagic',
  level: 3,
  options: ['empowered', 'quickened'],
} as const;
