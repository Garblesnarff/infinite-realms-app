/** #2213: the body the Level Up button sends to POST /v1/characters/:id/level-up. */
export const LEVEL_UP_BODY = {} as const;

/** #2232: the body Quick Level Set sends to POST /v1/characters/:id/level. */
export const SET_LEVEL_BODY = { level: 5 } as const;
