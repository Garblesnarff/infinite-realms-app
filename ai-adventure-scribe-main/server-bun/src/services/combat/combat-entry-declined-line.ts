import { loadCombatIntentRoster, type RosterActor } from './combat-intent-roster.js';
import { detectNamedAttack } from './declared-attack-target.js';
import {
  COMBAT_ENTRY_DECLINED_CONTEXT,
  combatEntryDeclinedLine,
} from '../../../../shared/combat-entry-declined-line.js';
import { nameTakesNoArticle } from '../../../../shared/creature-name-kind.js';
import { logger } from '../../lib/logger.js';

/** A name that the DM wrote is printed only when it looks like a name. */
const PLAIN_NAME = /^[\p{L}\d][\p{L}\d' -]{0,59}$/u;

/**
 * The words that start the declined fight: "the Goblin", "Dutch Pellam". A person of the adventure
 * at the end of the DM's words ("Gilded Dutch Pellam") is that person. The DM's own name is used for
 * a creature that only the DM knows (#2383). Null when the detector would not take the sentence.
 */
export function declinedTarget(name: string, actors: readonly RosterActor[]): string | null {
  const own = name.trim().toLowerCase();
  const isPerson = (actor: RosterActor): boolean =>
    !actor.kind && nameTakesNoArticle(actor.name, actor.monsterId);
  const actor =
    actors.find((candidate) => !candidate.declined && candidate.name.toLowerCase() === own) ??
    actors.find(
      (candidate) =>
        !candidate.declined &&
        isPerson(candidate) &&
        own.endsWith(` ${candidate.name.toLowerCase()}`),
    ) ??
    actors.find((candidate) => candidate.name.toLowerCase() === own);
  if (!actor || (actor.declined && !PLAIN_NAME.test(actor.name))) return null;
  const words = isPerson(actor) || /^the\s/i.test(actor.name) ? actor.name : `the ${actor.name}`;
  return detectNamedAttack(`I attack ${words}`, actors) ? words : null;
}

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
    const { actors } = await loadCombatIntentRoster(sessionId, userId);
    const target = combatantNames
      .map((name) => declinedTarget(name, actors))
      .find((words) => words !== null);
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
