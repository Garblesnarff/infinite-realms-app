/**
 * #712: a Lay on Hands declared in a combat turn, resolved before the DM narrates.
 *
 * The typed-intent parser never learned the feature, so "I call on my Lay on
 * Hands..." fell through: no healing, no refusal, no pool use. This module
 * detects the declaration, resolves it against the pool through
 * PaladinFeaturesService (healing the participant write-through, so the sheet
 * moves), and returns a DM directive carrying the engine's truth: the DM
 * narrates the outcome instead of inventing or ignoring it.
 *
 * Runs pre-generation, like the declared-defense directive. A failed resolution
 * is logged and yields no directive; it never costs the player their turn.
 *
 * @module server/services/dm/combat-lay-on-hands
 */

import { ownedSessionCharacter } from './dm-feature-gate.js';
import { logger } from '../../lib/logger.js';
import { detectDeclaredLayOnHands } from '../combat/combat-intent-gate.js';

import type { LayOnHandsResult } from '../progression/paladin-features-service.js';

const normalizeName = (value: string): string => value.toLowerCase().trim();

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words about the target end here: "on Bram and run to the orc". */
const TARGET_WORDS = String.raw`(?:the\s+)?(?:dead\s+)?([^.!?;,]{1,60}?)(?=\s+(?:and|then|with|using|for)\b|[.!?;,]|$)`;
const AFTER_PHRASE = new RegExp(
  String.raw`\blay\s+on\s+hands\s+(?:on|upon|to(?:\s+heal)?)\s+(?!(?:heal|cure|neutrali[sz]e)\b)${TARGET_WORDS}`,
  'i',
);
const HEAL_WITH = new RegExp(
  String.raw`\bheal\s+${TARGET_WORDS}\s+(?:with|using)\s+(?:my\s+)?lay\s+on\s+hands\b`,
  'i',
);

/** The words directly after "Lay on Hands on", or in "heal X with Lay on Hands" (#2306). */
const targetWords = (playerInput: string): string | null =>
  (AFTER_PHRASE.exec(playerInput) ?? HEAL_WITH.exec(playerInput))?.[1] ?? null;

/**
 * The participants whose full name these words start with, and of those the longest: "the dire wolf"
 * is not the Wolf, and "Goblin 1" is not Goblin 10. Two with one name are both returned.
 */
function named<P extends { name?: string | null }>(said: string, participants: readonly P[]): P[] {
  const words = wordsOf(said);
  const lengthOf = ({ name }: P): number => {
    const own = wordsOf((name ?? '').replace(/^the\s+/i, ''));
    return own.every((word, index) => word === words[index]) ? own.length : 0;
  };
  const longest = Math.max(0, ...participants.map(lengthOf));
  return longest ? participants.filter((participant) => lengthOf(participant) === longest) : [];
}

/**
 * Detect a typed Lay on Hands in an active combat encounter and resolve it.
 * Returns the DM directive carrying the engine's outcome, or null when the
 * input declares nothing or the resolution cannot run (fail open: the DM
 * narrates without engine truth and the pool is untouched).
 */
export async function resolveCombatLayOnHands(input: {
  playerInput: string;
  sessionId: string;
  userId: string;
}): Promise<{ directive: string; engineLine: string } | null> {
  const { playerInput, sessionId, userId } = input;
  const declared = detectDeclaredLayOnHands(playerInput);
  if (!declared) return null;

  try {
    const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
    const encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
    if (!encounter) return null;
    const character = await ownedSessionCharacter(sessionId, userId);
    if (!character) return null;

    const { resolveLayOnHands, featureSpentSinceMessage, LAY_ON_HANDS_NAME } =
      await import('../progression/paladin-features-service.js');
    const { playerMessage } = await import('./story-spell-slots.js');
    // #712 FIX round 4: a Retry replays the same saved player message without
    // saving a new one. A Lay on Hands usage-log row at or after that message
    // means this message already resolved — the slot spend's `since` rule — so
    // the replay resolves nothing again.
    const message = await playerMessage(sessionId);
    if (
      await featureSpentSinceMessage({
        characterId: character.id,
        featureName: LAY_ON_HANDS_NAME,
        sessionId,
        since: message?.createdAt ?? null,
      })
    ) {
      logger.info({ msg: 'COMBAT_LAY_ON_HANDS_ALREADY_SPENT', sessionId });
      return null;
    }

    const state = await CombatEncounterService.getCombatState(encounter.id, userId);

    const playerParticipant = state.participants.find(
      (participant) =>
        participant.characterId === character.id && participant.participantType === 'player',
    );
    if (!playerParticipant) {
      logger.warn({ msg: 'COMBAT_LAY_ON_HANDS_NO_PARTICIPANT', sessionId });
      return null;
    }

    let targetParticipant = playerParticipant;
    const said = targetWords(playerInput);
    const byName = said ? named(said, state.participants) : [];
    // "I touch Bram and use Lay on Hands" names him before. A name later on is no target: the hero.
    const isNamedBefore = playerInput
      .slice(0, playerInput.search(/\blay\s+on\s+hands\b/i))
      .toLowerCase()
      .includes(declared.target.toLowerCase());
    if (byName.length === 1) {
      targetParticipant = byName[0]!;
    } else if (!declared.targetIsSelf && (said ? !/^(?:myself|me)$/i.test(said) : isNamedBefore)) {
      const want = normalizeName(said ?? declared.target);
      const matches = state.participants.filter((participant) => {
        const name = normalizeName(participant.name ?? '');
        return name === want || name.includes(want) || want.includes(name);
      });
      if (matches.length !== 1 || !matches[0]) {
        logger.warn({
          msg: 'COMBAT_LAY_ON_HANDS_TARGET_UNRESOLVED',
          sessionId,
          target: declared.target,
          matches: matches.length,
        });
        return null;
      }
      targetParticipant = matches[0];
    }

    const result = await resolveLayOnHands({
      characterId: character.id,
      userId,
      amount: declared.amount ?? undefined,
      cure: declared.cure ?? undefined,
      participantId: targetParticipant.id,
      encounterId: encounter.id,
      targetCharacterId: targetParticipant.characterId ?? character.id,
      sessionId,
      context: 'combat-turn',
    });
    // #1554: the engine's own line rides the reply too, so the client counts the turn as engine-resolved.
    return { directive: layOnHandsDirective(result), engineLine: result.message };
  } catch (error) {
    logger.warn({ msg: 'COMBAT_LAY_ON_HANDS_FAILED', sessionId, error });
    return null;
  }
}

function layOnHandsDirective(result: LayOnHandsResult): string {
  const truth = result.ok
    ? `The engine has already resolved it: ${result.message} Do NOT invent a different amount of healing. Narrate the healing truthfully as part of the turn.`
    : `The engine refused it: ${result.message} Narrate the failure clearly. Do NOT narrate any healing from Lay on Hands this turn.`;
  return `<lay_on_hands>The player declared Lay on Hands. ` + `${truth}</lay_on_hands>`;
}
