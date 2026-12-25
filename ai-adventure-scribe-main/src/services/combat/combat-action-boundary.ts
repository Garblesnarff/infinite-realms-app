import type { ResolvedTargetDamage } from './combat-action-executor';

export type CombatActionBoundary = 'combat_ended' | 'encounter_already_concluded' | null;

export interface StructuredCombatActionExecution {
  outcomes: ResolvedTargetDamage[];
  /** The unabridged server result, retained for transcript and resolution-prompt reporting. */
  result?: unknown;
  /** A batch must drop every action after either kind of combat boundary. */
  boundary: CombatActionBoundary;
  /** A DM-declared player exit the player's own words did not support; nothing was sent (#749). */
  skipped?: boolean;
}

/**
 * #570: the server persisted the acting player's own engine row for this result —
 * the shape it returns when the action ended the fight, so the Victory notice could
 * be posted behind the blow. The row already carries the action lines and the end
 * line, so a caller that also printed its own copy would show the blow twice.
 */
export function resultCarriesPersistedPlayerRow(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const rows = (result as { engineRows?: unknown }).engineRows;
  return (
    Array.isArray(rows) &&
    rows.some(
      (row) =>
        Boolean(row) && typeof row === 'object' && (row as { kind?: unknown }).kind === 'player',
    )
  );
}

/**
 * #2160: the server had resolved this action before and answers with the stored result. Its row is
 * saved, and the answer carries no copy of it.
 */
export function isEngineRowReplay(result: unknown, sentActionId: string | undefined): boolean {
  if (!sentActionId || !result || typeof result !== 'object') return false;
  const { actionId, engineRows } = result as { actionId?: unknown; engineRows?: unknown };
  return actionId === sentActionId && !(Array.isArray(engineRows) && engineRows.length);
}

/**
 * #2160: the result of the player's own keyed action as the narration request has always had it,
 * without what the key added: the ids and the action's own row. A blow that ends the fight had its
 * row before the key (#570), so it keeps all of it.
 */
export function withoutOwnEngineRow(result: unknown, actionId: string | undefined): unknown {
  if (!actionId || !result || typeof result !== 'object') return result;
  const {
    actionId: storedId,
    sessionId: _sessionId,
    engineRows,
    ...rest
  } = result as { actionId?: unknown; sessionId?: unknown; engineRows?: unknown } & Record<
    string,
    unknown
  >;
  if (storedId !== actionId || rest.endedReason === 'last_hostile_defeated') return result;
  const others = (Array.isArray(engineRows) ? engineRows : []).filter(
    (row) => (row as { actionId?: unknown } | null)?.actionId !== actionId,
  );
  return others.length ? { ...rest, engineRows: others } : rest;
}

/**
 * #2133: why the fight ended, when this result or the creature turns that followed it ended the
 * fight. Null while the fight is open, and for a fight that something else had already ended.
 */
export function endedReasonFromResult(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  type Ending = { combatEnded?: unknown; endedReason?: unknown };
  const { npcTurns, ...own } = result as Ending & { npcTurns?: Ending | null };
  if (combatBoundaryFromResult(own) === 'encounter_already_concluded') return null;
  const ending = [own, npcTurns].find((part) => part?.combatEnded === true);
  return typeof ending?.endedReason === 'string' ? ending.endedReason : null;
}

/** A lost fight has its own end screen, which tells the end. */
const ENDINGS_WITH_OWN_SCREEN: ReadonlySet<string> = new Set([
  'party_defeated',
  'death_save_failed',
]);

export function endingHasOwnScreen(reason: string | null): boolean {
  return reason !== null && ENDINGS_WITH_OWN_SCREEN.has(reason);
}

/** Boundary metadata returned by the server without coupling the browser to server types. */
export function combatBoundaryFromResult(
  result: unknown,
): Exclude<CombatActionBoundary, null> | null {
  if (!result || typeof result !== 'object') return null;
  const boundary = result as {
    combatEnded?: unknown;
    encounterAlreadyConcluded?: unknown;
  };
  if (boundary.encounterAlreadyConcluded === true) return 'encounter_already_concluded';
  if (boundary.combatEnded === true) return 'combat_ended';
  return null;
}
