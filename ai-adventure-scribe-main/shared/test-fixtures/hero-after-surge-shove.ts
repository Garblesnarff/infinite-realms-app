/**
 * #2236: what `GET /v1/combat/sessions/:id/active` says of a Fighter 5 after an attack, an Action
 * Surge and a shove. The shove took the last attack of the first action, so the action is free, and
 * the server sends no `attackSwingsRemaining`.
 */
export const HERO_AFTER_SURGE_SHOVE_WIRE = { actionUsed: false, bonusActionUsed: false };
