/**
 * NPC Roll Handler
 * Handles continuation of AI narrative after NPC rolls are auto-executed
 */

import type { AutoRollResult } from '@/services/combat/npc-auto-roller';

import logger from '@/lib/logger';
import { AIService } from '@/services/ai-service';
import { sessionShowTargetNumbers } from '@/services/combat/session-target-numbers-store';

export interface NPCRollContinuationResult {
  narrative: string;
  success: boolean;
  error?: string;
}

/**
 * A target number inside a purpose: "(DC 13)", "dc 13", "DC: 13", "vs AC 15", and a bare "vs 14"
 * at the end of a phrase ("vs 2 goblins" stays).
 */
const PURPOSE_TARGET_NUMBER =
  /\s*\(?(?:(?:\b(?:vs\.?|versus)\s+)?\b(?:AC|DC)\s*[:=]?\s*\d+\b|\b(?:vs\.?|versus)\s+\d+\b(?=\s*(?:$|[).,;:!?])))\)?/gi;

/**
 * Send auto-executed NPC roll results back to AI DM for narrative continuation
 * The AI will receive the roll outcomes and narrate what happens next
 *
 * @param rolls - Array of auto-executed NPC roll results
 * @param aiContext - AI context from the current session
 * @param sessionId - Current game session ID
 * @returns AI DM's narrative response based on roll outcomes
 */
export async function continueNarrativeWithNPCRolls(
  rolls: AutoRollResult[],
  aiContext: any,
  sessionId: string,
  signal?: AbortSignal,
): Promise<NPCRollContinuationResult> {
  if (rolls.length === 0) {
    return {
      narrative: '',
      success: true,
    };
  }

  logger.info('[NPCRollHandler] Sending NPC roll results to AI for narrative continuation:', {
    rollCount: rolls.length,
    sessionId,
  });

  try {
    // #157: the DM repeats what it is told. With target numbers hidden it gets the verdict only.
    const showTargetNumbers = sessionShowTargetNumbers(sessionId);

    // Format roll results for AI comprehension
    const rollSummary = rolls.map((r) => {
      const { request, result } = r;

      return {
        actor: request.actorName || 'NPC',
        // The DM writes the purpose, and can put the number in it: "Dex save (DC 13)".
        action: showTargetNumbers
          ? request.purpose
          : (request.purpose ?? 'roll').replace(PURPOSE_TARGET_NUMBER, ''),
        rollType: request.type,
        formula: request.formula,
        result: result.total,
        naturalRoll: result.naturalRoll,
        breakdown: result.rolls.map((die) => `d${die.dice}:${die.value}`).join(', '),
        critical: result.critical,
        // Hit/miss info for attacks
        ...(request.type === 'attack' && request.ac
          ? {
              ...(showTargetNumbers ? { targetAC: request.ac } : {}),
              hitOrMiss: result.total >= request.ac ? 'HIT' : 'MISS',
            }
          : {}),
        // Success/fail info for saves/checks
        ...(request.dc
          ? {
              ...(showTargetNumbers ? { targetDC: request.dc } : {}),
              successOrFail: result.total >= request.dc ? 'SUCCESS' : 'FAIL',
            }
          : {}),
      };
    });

    // Create continuation prompt for AI
    const continuationMessage = `
**NPC ROLL RESULTS (Auto-Executed Behind the Screen)**

The following NPC actions have been rolled:

${rollSummary
  .map((r, i) => {
    let line = `${i + 1}. **${r.actor}** ${r.action}:`;
    line += `\n   - Rolled: ${r.result}`;
    if (r.naturalRoll) line += ` (natural ${r.naturalRoll})`;
    if (r.critical) line += ' **CRITICAL!**';
    if (r.hitOrMiss) {
      line += `\n   - ${showTargetNumbers ? `vs AC ${r.targetAC}` : 'Attack'}: **${r.hitOrMiss}**`;
    }
    if (r.successOrFail) {
      line += `\n   - ${showTargetNumbers ? `vs DC ${r.targetDC}` : 'Result'}: **${r.successOrFail}**`;
    }
    line += `\n   - Breakdown: ${r.breakdown}`;
    return line;
  })
  .join('\n\n')}

**INSTRUCTIONS:**
1. Narrate the outcome of these NPC actions based on the roll results
2. Describe what happens to the player/party as a result
3. DO NOT request any more rolls for these actions - they are complete
4. After narrating the results, determine what happens next in initiative order
5. If it's now a player's turn, prompt them for their action

Narrate the scene:`.trim();

    logger.info('[NPCRollHandler] Continuation prompt:', continuationMessage);

    // Call AI with continuation prompt
    const result = await AIService.chatWithDM({
      message: continuationMessage,
      context: {
        ...aiContext,
        systemInstruction: 'NPC_ROLL_CONTINUATION',
        npcRollResults: rollSummary,
      },
      relevantMemories: [], // #545: an empty list stops chatWithDM from fetching memories for a roll continuation
      ...(signal ? { signal } : {}),
    });

    const narrative = result.text || '';

    logger.info('[NPCRollHandler] AI narrative continuation received:', {
      narrativeLength: narrative.length,
      rollsProcessed: rolls.length,
    });

    return {
      narrative,
      success: true,
    };
  } catch (error) {
    logger.error('[NPCRollHandler] Failed to get AI narrative continuation:', error);

    // Return a fallback narrative
    const fallbackNarrative = rolls
      .map((r) => {
        const { request, result } = r;
        const actor = request.actorName || 'The enemy';

        if (request.type === 'attack' && request.ac) {
          const hitOrMiss = result.total >= request.ac ? 'hits' : 'misses';
          return `${actor} attacks (rolled ${result.total}) and ${hitOrMiss}!`;
        } else if (request.type === 'damage') {
          return `${actor} deals ${result.total} damage!`;
        } else {
          return `${actor} rolls ${result.total} for ${request.purpose}.`;
        }
      })
      .join(' ');

    return {
      narrative: fallbackNarrative,
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Format NPC roll results as a system message for chat display
 * This creates a summary message showing all auto-executed rolls
 *
 * @param rolls - Array of auto-executed NPC roll results
 * @returns Formatted message string for display
 */
export function formatNPCRollsSystemMessage(
  rolls: AutoRollResult[],
  showTargetNumbers = true,
): string {
  if (rolls.length === 0) return '';

  const header = `🎲 **Behind the Screen** (${rolls.length} NPC ${rolls.length === 1 ? 'roll' : 'rolls'})`;

  const rollLines = rolls.map((r) => {
    const { request, result } = r;
    const actor = request.actorName || 'NPC';

    let line = `• **${actor}** ${request.purpose}: ${result.total}`;

    if (result.critical) {
      line += ' **CRITICAL!**';
    } else if (result.naturalRoll === 1) {
      line += ' **Fumble!**';
    }

    // #157: with target numbers hidden the "AC N" / "DC N" clause is dropped, not replaced.
    if (request.type === 'attack' && request.ac) {
      const hitOrMiss = result.total >= request.ac ? '**hits**' : 'misses';
      line += ` (${hitOrMiss}${showTargetNumbers ? ` AC ${request.ac}` : ''})`;
    } else if (request.dc) {
      const successFail = result.total >= request.dc ? '**succeeds**' : 'fails';
      line += ` (${successFail}${showTargetNumbers ? ` DC ${request.dc}` : ''})`;
    }

    return line;
  });

  return `${header}\n${rollLines.join('\n')}`;
}
