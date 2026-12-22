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
 * True when these are cards of the pending preview (the same objects the step announced): the
 * row that carries them takes the preview's place.
 */
export function carriesPreviewCards(cards: readonly unknown[] | undefined): boolean {
  return Boolean(
    cards?.length &&
    current?.blocks.some((block) => block.cards?.some((card) => cards.includes(card))),
  );
}
