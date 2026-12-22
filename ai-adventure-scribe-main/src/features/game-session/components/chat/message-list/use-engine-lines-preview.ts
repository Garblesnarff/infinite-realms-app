import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type { ChatMessage } from '@/types/game';

import {
  clearEngineLinesPreview,
  getEngineLinesPreview,
  subscribeEngineLinesPreview,
} from '@/services/combat/engine-lines-preview';

/** Where the preview goes: after the row that was last when it was announced. */
function positionAfter(messages: ChatMessage[], anchor: ChatMessage | undefined): number {
  if (!anchor) return messages.length;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    // A row with no id yet gains one when it is saved.
    const same = anchor.id
      ? message.id === anchor.id
      : message.sender === anchor.sender && message.text === anchor.text;
    if (same) return index + 1;
  }
  return messages.length;
}

/** #144: the saved messages, plus an engine row for lines whose reply is still being written. */
export function useEngineLinesPreview(
  sessionId: string | undefined,
  messages: ChatMessage[],
): ChatMessage[] {
  const preview = useSyncExternalStore(subscribeEngineLinesPreview, getEngineLinesPreview);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const announced = useMemo(() => {
    if (!preview) return null;
    const cards = preview.blocks.flatMap((block) => block.cards ?? []);
    const row: ChatMessage = {
      id: preview.key,
      sender: 'system',
      text: preview.blocks.flatMap((block) => block.lines).join('\n\n'),
      timestamp: new Date().toISOString(),
      context: { intent: 'combat_pending_intent', engineCards: cards },
    };
    const before = messagesRef.current;
    return { row, anchor: before[before.length - 1] };
  }, [preview]);

  const replaced = Boolean(
    preview && messages.some((message) => message.context?.replacesEnginePreview === preview.key),
  );

  // The mark is gone after the saved row is fetched again, so the preview must be too.
  useEffect(() => {
    if (preview && replaced) clearEngineLinesPreview(preview.key);
  }, [preview, replaced]);

  useEffect(() => () => clearEngineLinesPreview(), [sessionId]);

  return useMemo(() => {
    if (!announced || replaced || preview?.sessionId !== sessionId) return messages;
    const at = positionAfter(messages, announced.anchor);
    return [...messages.slice(0, at), announced.row, ...messages.slice(at)];
  }, [announced, messages, preview, replaced, sessionId]);
}
