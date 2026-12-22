import type { CombatEngineBlock } from '@/utils/combat-engine-blocks';

import { prependCombatEngineTranscript } from '@/services/combat/combat-outcome-transcript';
import { sanitizeDMText } from '@/utils/chatSanitizer';

export const ENGINE_LINES_PREVIEW_EVENT = 'combat-engine-lines-preview';

export interface EngineLinesPreview {
  sessionId: string;
  /** The start of the reply that will be saved: how the screen knows the saved row arrived. */
  text: string;
  blocks: CombatEngineBlock[];
}

/**
 * #144: show the engine's lines while the DM is still narrating them. Screen only: nothing is
 * saved, and the lines never enter the message history that is sent to the DM.
 */
export function showEngineLinesPreview(
  sessionId: string | null | undefined,
  blocks: CombatEngineBlock[],
): void {
  if (!sessionId || typeof window === 'undefined') return;
  const text = sanitizeDMText(
    prependCombatEngineTranscript(
      '',
      blocks.flatMap((block) => block.lines),
    ),
  );
  window.dispatchEvent(
    new CustomEvent<EngineLinesPreview>(ENGINE_LINES_PREVIEW_EVENT, {
      detail: { sessionId, text, blocks },
    }),
  );
}
