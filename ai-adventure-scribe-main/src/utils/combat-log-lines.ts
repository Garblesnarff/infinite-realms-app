import type { ChatMessage } from '@/types/game';

import { hideTargetNumbers, isEngineResultCard } from '@/services/combat/engine-result-card';
import { combatEngineBlocksFromContext } from '@/utils/combat-engine-blocks';
import { withheldDmRollReplies } from '@/utils/dm-roll-recovery';
import { extractEngineGeneratedLines } from '@/utils/engine-lines';
import { removeRollRequestsFromMessage } from '@/utils/rollRequestParser';

/** The tracker log keeps the newest twenty engine lines. */
export const COMBAT_LOG_LIMIT = 20;

/**
 * The line `buildCombatSeatingTranscript` (server) writes when a fight is seated. It is saved as a
 * chat row, so it marks the start of the fight after a reload too.
 */
const FIGHT_START_LINE = /^⚙️?\s*Engine: Initiative(?:: -?\d+ \(| —)/u;

/**
 * Engine lines one DM message shows in chat, oldest first. Same rule as `DMMessage`: structured
 * combat blocks win, and the `⚙️ Engine:` lines in the text are only read when there are none.
 */
function engineLinesOfMessage(message: ChatMessage, showTargetNumbers: boolean): string[] {
  // With the setting off a line loses the target's AC and the save DC where a card says which
  // phrases they are; a line saved before cards existed keeps its text (#2417). A check notice
  // never has a card, so its "vs DC N" or "vs passive Perception N" is taken out by text here (#157).
  const hide = (lines: string[], cards: unknown): string[] => {
    if (showTargetNumbers) return lines;
    if (!Array.isArray(cards))
      return lines.map((line) => line.replace(/ vs (?:DC|passive Perception) \d+/g, ''));
    return lines.map((line) =>
      cards.filter(isEngineResultCard).reduce((text, card) => hideTargetNumbers(text, card), line),
    );
  };
  const blocks = combatEngineBlocksFromContext(message.context);
  if (blocks.length) return blocks.flatMap((block) => hide(block.lines, block.cards));
  const { lines } = extractEngineGeneratedLines(removeRollRequestsFromMessage(message.text ?? ''));
  return hide(lines, message.context?.engineCards);
}

/**
 * The lines the combat tracker log shows: the engine lines the chat shows since the latest fight
 * started, latest first, at most `limit`. Earlier fights stay in the chat only (#143). A DM reply
 * held back behind its roll is not on screen in chat, so its lines are not here either. Engine
 * lines shown ahead of the reply arrive as system rows (#2378, #2386).
 */
export function combatLogLines(
  messages: readonly ChatMessage[],
  limit: number = COMBAT_LOG_LIMIT,
  showTargetNumbers = true,
): string[] {
  const withheld = withheldDmRollReplies(messages);
  const latestFirst = messages
    .filter(
      (message) =>
        message.sender === 'system' || (message.sender === 'dm' && !withheld.has(message)),
    )
    .flatMap((message) => engineLinesOfMessage(message, showTargetNumbers))
    .reverse();
  const start = latestFirst.findIndex((line) => FIGHT_START_LINE.test(line));
  return latestFirst.slice(0, start === -1 ? limit : Math.min(start + 1, limit));
}
