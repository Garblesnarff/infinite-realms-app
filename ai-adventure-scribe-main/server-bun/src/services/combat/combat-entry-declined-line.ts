import { detectDeclaredAttack } from './combat-intent-gate.js';
import { loadCombatIntentActorRoster } from './combat-intent-roster.js';
import {
  COMBAT_ENTRY_DECLINED_CONTEXT,
  combatEntryDeclinedLine,
} from '../../../../shared/combat-entry-declined-line.js';
import { logger } from '../../lib/logger.js';

export async function postDeclinedCombatLine({
  sessionId,
  userId,
  replyId,
  combatantNames,
}: {
  sessionId: string;
  userId: string;
  replyId: string;
  combatantNames: string[];
}): Promise<void> {
  try {
    const actors = await loadCombatIntentActorRoster(sessionId, userId);
    // Offer only a sentence the detector itself accepts: that is the one that lifts the decline.
    const target = combatantNames.find(
      (name) => detectDeclaredAttack(`I attack ${name}.`, actors) !== null,
    );
    const { postEngineChatLine } = await import('../engine-chat-line.js');
    await postEngineChatLine({
      sessionId,
      userId,
      idSeed: `combat-entry-declined:${sessionId}:${replyId}`,
      text: combatEntryDeclinedLine(target ?? null),
      context: { ...COMBAT_ENTRY_DECLINED_CONTEXT },
    });
  } catch (error) {
    logger.warn({ msg: 'COMBAT_ENTRY_DECLINED_LINE_FAILED', sessionId, error });
  }
}
