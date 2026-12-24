/**
 * Production wiring for the combat entry gate.
 *
 * Kept apart from `combat-entry-gate.ts` so the decision logic can be unit-tested without
 * dragging in the database, the tactical generator, or the websocket publisher.
 */
import { CombatEncounterService } from './combat-encounter-service.js';
import { loadSessionEncounterContext } from './combat-entry-campaign-index.js';
import { deriveCombatEntryFirstAction } from './combat-entry-first-action.js';
import { trackCombatEvent } from './combat-events.js';
import { publishCombatState } from './combat-sync-service.js';
import { sanitizeSceneSpec } from './scene-spec-sanitizer.js';
import { createTacticalCombatMap } from './tactical-combat-lifecycle.js';
import { COMBAT_SEATING_CONTEXT } from '../../../../shared/dialogue-order';
import { combatLogger } from '../../lib/logger.js';
import { verifySessionOwnership } from '../../routes/v1/combat/helpers.js';
import { publishHeldReplyAtSeating } from '../dm/dm-reply-persistence.js';
import { SessionMessageService } from '../session/session-message-service.js';

import type { CombatEntryGateDeps } from './combat-entry-gate.js';
import type { EntitySize, SceneSpec } from '../../tactical/types.js';
import type { CreateParticipantInput } from '../../types/combat.js';

export const combatEntryGateDeps: CombatEntryGateDeps = {
  getActiveEncounter: (sessionId, userId) =>
    CombatEncounterService.getActiveEncounter(sessionId, userId),
  verifySessionOwnership: (sessionId, userId) => verifySessionOwnership(sessionId, userId),
  startCombat: (sessionId, participants, surpriseRound, userId) =>
    CombatEncounterService.startCombat(
      sessionId,
      participants as CreateParticipantInput[],
      surpriseRound,
      userId,
    ),
  createTacticalCombatMap: (sessionId, participants, sceneSpec, participantSizes, seatingHint) =>
    createTacticalCombatMap(
      sessionId,
      participants as Parameters<typeof createTacticalCombatMap>[1],
      sceneSpec as SceneSpec,
      (participantSizes ?? {}) as Record<string, EntitySize>,
      seatingHint,
    ),
  sanitizeSceneSpec,
  trackCombatEvent: (event, properties) =>
    trackCombatEvent(event as Parameters<typeof trackCombatEvent>[0], properties),
  persistSessionMessage: ({ sessionId, userId, speakerType, message }) =>
    SessionMessageService.addMessage(
      // The mark keeps the story that opened the fight above this line (#2234).
      { sessionId, speakerType, message, context: { ...COMBAT_SEATING_CONTEXT } },
      userId,
    ),
  // #1416: seating no longer writes the held narration itself. The record
  // module moves it held → ready → persisted under its reserved id, applying
  // the harm gate on the way, and writes the row once.
  persistHeldDmReply: ({ sessionId, userId, messageId, text }) =>
    publishHeldReplyAtSeating({ sessionId, userId, messageId, text }),
  publishCombatState,
  deriveFirstAction: (params) => deriveCombatEntryFirstAction(params),
  // #2139: seating sizes the roster again, so it must not add a dead companion back.
  loadEncounterContext: async (sessionId, userId) => {
    const context = await loadSessionEncounterContext(sessionId, userId);
    let isDead: (name: string) => boolean = () => false;
    try {
      const { loadDeadActorCheck } = await import('./combat-intent-roster.js');
      isDead = await loadDeadActorCheck(sessionId, userId);
    } catch (error) {
      // Fail open: a failed ledger read must not turn off encounter sizing.
      combatLogger.warn({
        msg: 'COMBAT_ENTRY_DEAD_LEDGER_UNAVAILABLE',
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { ...context, isDead };
  },
  logger: combatLogger,
};
