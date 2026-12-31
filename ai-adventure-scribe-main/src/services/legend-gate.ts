import { HERO_FALLEN } from '../../shared/hero-fallen';

/**
 * #1344: the server refuses a custom or imported hero from a free plan with
 * 403 `code: 'LEGEND_REQUIRED'`. A thrown error carries that code either on
 * `code` (the JSON import path) or on `payload.code` (the user-data API path).
 */
export function isLegendRequiredError(error: unknown): boolean {
  return hasServerCode(error, 'LEGEND_REQUIRED');
}

/** #2326: the server starts no new session for a dead hero (409). */
export function isHeroFallenError(error: unknown): boolean {
  return hasServerCode(error, HERO_FALLEN.code);
}

function hasServerCode(error: unknown, wanted: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, payload } = error as { code?: unknown; payload?: { code?: unknown } };
  return code === wanted || payload?.code === wanted;
}
