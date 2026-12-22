import type { ChatMessage } from '@/types/game';
import type { CombatEngineBlock } from '@/utils/combat-engine-blocks';

/**
 * #144: the engine's lines on screen while the DM is still narrating them. Screen only: nothing
 * is saved, and the lines never enter the message history that is sent to the DM.
 *
 * One preview at a time. The turn that shows it also ends it: it marks the row that replaces the
 * preview, so both change in one render. A failed turn marks nothing, and the preview stays until
 * the player acts again.
 */
export interface EngineLinesPreview {
  key: string;
  sessionId: string;
  blocks: CombatEngineBlock[];
}

let current: EngineLinesPreview | null = null;
let shown = 0;
const listeners = new Set<() => void>();

const set = (next: EngineLinesPreview | null): void => {
  current = next;
  listeners.forEach((listener) => listener());
};

export const getEngineLinesPreview = (): EngineLinesPreview | null => current;

export function subscribeEngineLinesPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function showEngineLinesPreview(
  sessionId: string | null | undefined,
  blocks: CombatEngineBlock[],
): void {
  if (sessionId) set({ key: `engine-lines-preview-${++shown}`, sessionId, blocks });
}

/** With a key, only that preview is cleared: a late save must not take down a newer one. */
export function clearEngineLinesPreview(key?: string): void {
  if (current && (!key || current.key === key)) set(null);
}

/**
 * The row that carries the preview's lines from now on. The mark is screen-only: the message
 * queue saves a fixed list of context fields, and this is not one of them.
 */
export function replacingEngineLinesPreview(message: ChatMessage): ChatMessage {
  if (!current) return message;
  return { ...message, context: { ...message.context, replacesEnginePreview: current.key } };
}

/**
 * True when this notice carries the pending preview's lines: the row it becomes takes the
 * preview's place. Cards are matched as the same objects the step announced.
 *
 * TODO(#144): lines with no card are matched by text, because `use-ai-response.ts` is held by
 * open PR #2156. Replace this with an explicit turn key after #2156 merges.
 */
export function carriesPreviewCards(cards: readonly unknown[] | undefined, text: string): boolean {
  if (!current) return false;
  const previewCards = current.blocks.flatMap((block) => block.cards ?? []);
  if (previewCards.length) return previewCards.some((card) => cards?.includes(card));
  // Built the same way as the notice in `use-ai-response.ts`.
  const lines = current.blocks
    .flatMap((block) => block.lines)
    .filter(Boolean)
    .join('\n\n');
  return Boolean(lines) && text.startsWith(lines);
}
