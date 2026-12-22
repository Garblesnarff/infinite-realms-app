import { useEffect, useMemo, useRef, useState } from 'react';

import type { EngineLinesPreview } from '@/services/combat/engine-lines-preview';
import type { ChatMessage } from '@/types/game';

import { ENGINE_LINES_PREVIEW_EVENT } from '@/services/combat/engine-lines-preview';

interface ShownPreview {
  sessionId: string;
  row: ChatMessage;
  /** The row the preview follows, so later rows stay below it. */
  afterId: string | undefined;
  knownIds: Set<string | undefined>;
}

/**
 * #144: the saved messages, plus the engine lines of a reply that is still being narrated. The
 * preview goes when a new row that starts with the same lines arrives (the DM reply, or the
 * engine notice that carries them), so the lines are on screen once. If the narration fails, no
 * such row comes and the lines stay.
 */
export function useEngineLinesPreview(
  sessionId: string | undefined,
  messages: ChatMessage[],
): ChatMessage[] {
  const [preview, setPreview] = useState<ShownPreview | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  useEffect(() => {
    const show = (event: Event): void => {
      const detail = (event as CustomEvent<EngineLinesPreview>).detail;
      const current = messagesRef.current;
      const timestamp = new Date().toISOString();
      setPreview({
        sessionId: detail.sessionId,
        row: {
          id: `engine-lines-preview-${timestamp}`,
          sender: 'dm',
          text: detail.text,
          timestamp,
          context: { combatEngineBlocks: detail.blocks, enginePreview: true },
        },
        afterId: current[current.length - 1]?.id,
        knownIds: new Set(current.map((message) => message.id)),
      });
    };
    window.addEventListener(ENGINE_LINES_PREVIEW_EVENT, show);
    return () => window.removeEventListener(ENGINE_LINES_PREVIEW_EVENT, show);
  }, []);

  const saved = Boolean(
    preview &&
    messages.some(
      (message) => !preview.knownIds.has(message.id) && message.text.startsWith(preview.row.text),
    ),
  );

  useEffect(() => {
    if (saved) setPreview(null);
  }, [saved]);

  return useMemo(() => {
    if (!preview || saved || preview.sessionId !== sessionId) return messages;
    const after = messages.findIndex((message) => message.id === preview.afterId);
    const at = after === -1 ? messages.length : after + 1;
    return [...messages.slice(0, at), preview.row, ...messages.slice(at)];
  }, [messages, preview, saved, sessionId]);
}
