import { detectDeclaredAttack } from './combat-intent-gate.js';
import { loadCombatIntentActorRoster } from './combat-intent-roster.js';
import {
  COMBAT_ENTRY_DECLINED_CONTEXT,
  combatEntryDeclinedLine,
} from '../../../../shared/combat-entry-declined-line.js';
import { logger } from '../../lib/logger.js';

/** #2179: one line for one "no". Later suppressed replies post nothing more. */
export async function postDeclinedCombatLine({
  sessionId,
  userId,
  actorKey,
  combatantNames,
}: {
  sessionId: string;
  userId: string;
  actorKey: string;
  combatantNames: string[];
}): Promise<void> {
  try {
    const actors = await loadCombatIntentActorRoster(sessionId, userId);
    // The combatant name is the DM's string. An engine line prints the roster's own name only, and
    // only when the detector accepts the sentence, because that sentence must start the fight.
    const target = combatantNames
      .map((name) => detectDeclaredAttack(`I attack ${name}.`, actors)?.actorName)
      .find((rosterName) => rosterName !== undefined);
    const { readCombatEntryDeclineId } = await import('./pending-combat-entry.js');
    const declineId = await readCombatEntryDeclineId(sessionId, actorKey);
    const { postEngineChatLine } = await import('../engine-chat-line.js');
    await postEngineChatLine({
      sessionId,
      userId,
      idSeed: `combat-entry-declined:${sessionId}:${actorKey}:${declineId ?? 'no-id'}`,
      text: combatEntryDeclinedLine(target ?? null),
      context: { ...COMBAT_ENTRY_DECLINED_CONTEXT },
    });
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_DECLINED_LINE_FAILED', sessionId, error });
  }
}
