/**
 * #2261: resolves a typed class feature in a fight through the intent of its button, before the DM is
 * asked. The storyteller cannot declare these, so typed words did nothing, or ended the turn.
 */
import { formatCombatActionParts } from '../../../../shared/combat-outcome-transcript.js';
import { BusinessLogicError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { readTypedFeature } from '../combat/typed-feature-words.js';

/** The hero does not have the feature: the words are the storyteller's, as before. */
const NOT_THIS_HEROES = new Set(['feature_not_on_sheet', 'cunning_action_level', 'not_paladin']);

/** The engine's line when the message was the feature alone; null when the DM answers the turn. */
export async function resolveTypedFeature(
  sessionId: string,
  userId: string,
  playerInput: string,
): Promise<string | null> {
  const typed = readTypedFeature(playerInput);
  if (!typed) return null;
  const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
  const encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
  if (!encounter) return null;
  const state = await CombatEncounterService.getCombatState(encounter.id, userId);
  const actor = state.participants.find(
    (participant) =>
      participant.participantType === 'player' && participant.id === state.currentParticipant?.id,
  );
  if (!actor) return null;

  const { intent } = typed;
  let line: string;
  try {
    const { executeCombatIntent } = await import('../combat/combat-intent-service.js');
    const result = await executeCombatIntent(
      encounter.id,
      { ...intent, actorId: actor.id, expectedVersion: state.encounter.version },
      userId,
      'player',
      undefined,
      'typed',
      playerInput,
    );
    const { engineLine } = (result ?? {}) as { engineLine?: string };
    line =
      engineLine ??
      formatCombatActionParts(
        {
          actor_id: actor.id,
          action_type: intent.type === 'cunning_action' ? intent.mode : intent.type,
          target_ids: [],
        },
        result,
        state.participants.map(({ id, name, participantType }) => ({ id, name, participantType })),
      )
        .map((part) => part.line)
        .join('\n\n');
  } catch (error) {
    if (!(error instanceof BusinessLogicError)) throw error;
    const { reason } = (error.details ?? {}) as { reason?: string };
    if (reason && NOT_THIS_HEROES.has(reason)) return null;
    line = error.message;
  }
  if (!typed.more) return line;

  try {
    const { postEngineChatLine } = await import('../engine-chat-line.js');
    const { playerMessage } = await import('./story-spell-slots.js');
    const message = await playerMessage(sessionId);
    await postEngineChatLine({
      sessionId,
      userId,
      // A Retry sends the same saved message, so its line posts once.
      idSeed: `typed-${intent.type}:${encounter.id}:${message?.id ?? 'no-message'}`,
      text: line.startsWith('⚙️') ? line : `⚙️ Engine: ${line}.`,
      context: { kind: 'typed_feature', feature: intent.type },
    });
  } catch (error) {
    logger.warn({ msg: 'TYPED_FEATURE_LINE_FAILED', sessionId, feature: intent.type, error });
  }
  return null;
}
