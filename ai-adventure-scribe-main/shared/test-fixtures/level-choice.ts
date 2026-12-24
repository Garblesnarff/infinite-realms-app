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
