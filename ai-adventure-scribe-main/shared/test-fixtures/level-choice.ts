/** #2232: the body the sheet sends to POST /v1/characters/:id/level-choices for +2 to one score. */
export const ABILITY_SCORE_CHOICE_BODY = {
  kind: 'ability-score',
  level: 4,
  increases: { constitution: 2 },
} as const;
