import {
  COMBAT_INTENT_NO_EVENT_CONTEXT,
  COMBAT_INTENT_NO_EVENT_LINE,
} from '../../../../shared/combat-intent-no-event-line.js';
import { looksLikeCombatIntent } from '../../../../shared/combat-intent-prefilter.js';
import { isSelfHarmAct } from '../../../../shared/lethal-action-detector.js';
import { unprovenOutcomeShadowPatterns } from '../../../../shared/narration-harm.js';
import { logger } from '../../lib/logger.js';

// A shield press can engage an approaching foe without an attack verb in the input.
const shieldPress = /\b(?:press|push|drive|brace)\b[^.!?]*\b(?:my|the) shield\b/i;

export async function reportCombatIntentWithoutEngineEvent({
  envelope,
  playerInput,
  sessionId,
  userId,
  persistedReplyId,
  narrationGated,
}: {
  envelope: Record<string, unknown> | null;
  playerInput: string | null | undefined;
  sessionId: string;
  userId: string;
  persistedReplyId?: string;
  /** The client's own mark for a turn the engine resolved nothing for (#2373). */
  narrationGated?: boolean;
}): Promise<void> {
  if (
    !envelope ||
    envelope.combat_transition !== 'none' ||
    envelope.combat_entry_pending ||
    (Array.isArray(envelope.engine_lines) && envelope.engine_lines.length > 0) ||
    !Array.isArray(envelope.roll_requests) ||
    envelope.roll_requests.length !== 0 ||
    !Array.isArray(envelope.combat_actions) ||
    envelope.combat_actions.length !== 0
  ) {
    return;
  }

  // All of it is shadow or follow-up work: nothing here may fail the turn.
  try {
    // #1595 shadow: does not depend on the player's words. Story damage and a campaign ending are
    // the engine's own events, as in the client's `narrativeTurnHasNoEngineEvent`.
    const checked = narrationGated === true && !envelope.damage && !envelope.campaign_ending;
    const outcomePatterns = checked
      ? unprovenOutcomeShadowPatterns(typeof envelope.text === 'string' ? envelope.text : '')
      : [];

    const intentClass =
      !playerInput || isSelfHarmAct(playerInput)
        ? null
        : looksLikeCombatIntent(playerInput)
          ? 'combat_intent'
          : shieldPress.test(playerInput)
            ? 'shield_press'
            : null;
    // The denominator: without it a count of zero cannot be told from no turn checked. It comes
    // before the encounter lookup, so it adds no query and it also counts fight turns.
    if (checked) {
      logger.info({
        msg: 'DM_UNPROVEN_OUTCOME_CHECKED',
        sessionId,
        matched: outcomePatterns.length > 0,
      });
    }
    if (!intentClass && outcomePatterns.length === 0) return;

    const { CombatEncounterService } = await import('./combat-encounter-service.js');
    if (await CombatEncounterService.getActiveEncounter(sessionId, userId)) return;

    if (outcomePatterns.length > 0) {
      logger.info({ msg: 'DM_UNPROVEN_OUTCOME_SHADOW', sessionId, patterns: outcomePatterns });
    }
    if (!intentClass) return;
    logger.info({ msg: 'COMBAT_INTENT_NO_ENGINE_EVENT', sessionId, intentClass });
    // A reply held by the narration or cancellation gate has no chat row to follow.
    if (process.env.COMBAT_INTENT_NO_EVENT_GUARD !== 'enforce' || !persistedReplyId) return;

    const { postEngineChatLine } = await import('../engine-chat-line.js');
    await postEngineChatLine({
      sessionId,
      userId,
      idSeed: `combat-intent-no-event:${sessionId}:${persistedReplyId}`,
      text: COMBAT_INTENT_NO_EVENT_LINE,
      context: { ...COMBAT_INTENT_NO_EVENT_CONTEXT },
    });
  } catch (error) {
    logger.warn({ msg: 'COMBAT_INTENT_NO_ENGINE_EVENT_CHECK_FAILED', sessionId, error });
  }
}
