import { detectDeclaredAttack } from './combat-intent-gate.js';
import { loadCombatIntentActorRoster } from './combat-intent-roster.js';
import {
  COMBAT_ENTRY_DECLINED_CONTEXT,
  combatEntryDeclinedLine,
} from '../../../../shared/combat-entry-declined-line.js';
import { logger } from '../../lib/logger.js';

/**
 * #2179: one line for one "no". The decline route posts it at the "no"; a later suppressed reply
 * has the same id, so it posts nothing. True when the line for this "no" is stored.
 */
export async function postDeclinedCombatLine({
  sessionId,
  userId,
  actorKey,
  combatantNames,
  atDecline = false,
}: {
  sessionId: string;
  userId: string;
  actorKey: string;
  combatantNames: string[];
  atDecline?: boolean;
}): Promise<boolean> {
  try {
    const { readCombatEntryDeclineId } = await import('./pending-combat-entry.js');
    const declineId = await readCombatEntryDeclineId(sessionId, actorKey);
    // A "no" from before the ids has had its lines already.
    if (!declineId) return false;
    const actors = await loadCombatIntentActorRoster(sessionId, userId);
    // The combatant name is the DM's string. An engine line prints the roster's own name only, and
    // only when the detector accepts the sentence, because that sentence must start the fight.
    const target = combatantNames
      .map((name) => detectDeclaredAttack(`I attack ${name}.`, actors)?.actorName)
      .find((rosterName) => rosterName !== undefined);
    const { postEngineChatLine } = await import('../engine-chat-line.js');
    await postEngineChatLine({
      sessionId,
      userId,
      idSeed: `combat-entry-declined:${sessionId}:${actorKey}:${declineId}`,
      text: combatEntryDeclinedLine(target ?? null),
      context: { ...COMBAT_ENTRY_DECLINED_CONTEXT, ...(atDecline ? { atDecline: true } : {}) },
    });
    return true;
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_DECLINED_LINE_FAILED', sessionId, error });
    return false;
  }
}
