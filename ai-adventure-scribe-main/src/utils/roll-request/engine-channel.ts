import type { RollRequest } from '@/types/roll-request';

import logger from '@/lib/logger';

/** True for a roll type the combat engine owns and prompts for itself. */
export function isEngineChannelRollType(type: string | undefined): boolean {
  return type === 'attack' || type === 'initiative';
}

/** True for a roll request that is an ordinary narrative check the dice popup may own. */
export function isNarrativeRollRequest(request: { type?: string }): boolean {
  return !isEngineChannelRollType(request.type);
}

const LOGGABLE_ROLL_TYPES: ReadonlySet<string> = new Set([
  'attack',
  'save',
  'check',
  'damage',
  'damage_taken',
  'initiative',
  'skill_check',
]);

/**
 * Drop null and non-object entries before any `.type` read. A model list can
 * contain null, and reading `.type` on it throws (#781).
 */
export function definedRollRequests<T extends { type?: string }>(requests: unknown): T[] {
  if (!Array.isArray(requests)) return [];
  return requests.filter((request): request is T => request != null && typeof request === 'object');
}

/** A roll type safe to log: the model writes the field, so anything off the list is `other`. */
export function loggableRollType(type: unknown): string {
  return typeof type === 'string' && LOGGABLE_ROLL_TYPES.has(type) ? type : 'other';
}

/**
 * Logs and drops every request in the list. Callers have already established that the engine
 * owns the dice, so the list never reaches the dice popup (#2530).
 */
export function dropEngineOwnedRollRequests(
  rollRequests: RollRequest[],
  encounterId: unknown,
): RollRequest[] {
  for (const request of definedRollRequests<RollRequest>(rollRequests)) {
    logger.warn('DM_ROLL_REQUEST_DROPPED', {
      encounterId: encounterId ?? null,
      type: loggableRollType(request.type),
      purpose: request.purpose,
    });
  }
  return [];
}
