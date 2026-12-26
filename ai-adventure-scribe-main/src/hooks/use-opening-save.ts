import { useCallback, useEffect, useRef, useState } from 'react';

import type { Campaign } from '@/types/campaign';
import type { Character } from '@/types/character';
import type { ChatMessage } from '@/types/game';
import type { Memory } from '@/types/memory';

import { openingFailureReason, setOpeningFailure } from '@/hooks/opening-failure';
import { persistableContext } from '@/hooks/use-message-queue';
import { isNetworkError, SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';
import { createInitialMemories } from '@/utils/game-session/initial-greeting-memories';

export const OPENING_NOT_SAVED =
  'The opening scene is written, but it could not be saved. Your hero is safe.';

/** A server that restarts answers with an error for a moment. */
const SILENT_ATTEMPTS = 3;

interface UseOpeningSaveProps {
  sessionId: string;
  messages: ChatMessage[];
  messagesLoading: boolean;
  character: Character | null;
  campaign: Campaign | null;
  sendMessage: (message: ChatMessage) => Promise<unknown>;
  onMemoryCreated: (memory: Omit<Memory, 'id' | 'created_at' | 'updated_at'>) => Promise<void>;
}

const storageKey = (sessionId: string): string => `unsaved-opening:${sessionId}`;

/** The scene of an earlier page load that was written and paid for, but not saved. */
function readUnsaved(sessionId: string): ChatMessage[] | null {
  try {
    const rows: unknown = JSON.parse(
      window.sessionStorage.getItem(storageKey(sessionId)) ?? 'null',
    );
    return Array.isArray(rows) && rows.length > 0 ? (rows as ChatMessage[]) : null;
  } catch {
    return null;
  }
}

function keepUnsaved(sessionId: string, rows: ChatMessage[] | null): void {
  try {
    if (rows) window.sessionStorage.setItem(storageKey(sessionId), JSON.stringify(rows));
    else window.sessionStorage.removeItem(storageKey(sessionId));
  } catch {
    // Without storage a reload asks the DM for a new scene, as before.
  }
}

/**
 * #2320: saves the opening of a session. The recap of a later session and its scene go in one
 * request, so the story holds both or none: with the recap alone, `useInitialGreeting` reads the
 * session as started and never asks for the scene again.
 *
 * A scene that could not be saved is kept. "Try again" and a reload save that scene; the DM is not
 * asked, and the player does not pay, a second time.
 */
export function useOpeningSave({
  sessionId,
  messages,
  messagesLoading,
  character,
  campaign,
  sendMessage,
  onMemoryCreated,
}: UseOpeningSaveProps): {
  saveOpening: (message: ChatMessage) => Promise<void>;
  /** True when the press belongs to the save, so no new scene may be asked for. */
  retrySave: () => boolean;
  /** A scene of an earlier page load is being saved: the start screen stays up. */
  isSavingEarlierScene: boolean;
} {
  const recap = useRef<ChatMessage | null>(null);
  const saving = useRef(false);
  const tryAgain = useRef<(() => void) | null>(null);
  const [earlierScene, setEarlierScene] = useState(() => readUnsaved(sessionId));

  const saveUntilStored = useCallback(
    async (rows: ChatMessage[]): Promise<void> => {
      saving.current = true;
      keepUnsaved(sessionId, rows);
      try {
        for (let attempt = 1; ; attempt += 1) {
          try {
            await userDataApi.saveSessionMessages(
              sessionId,
              rows.map((row) => ({
                id: row.id,
                message: row.text,
                speaker_type: row.sender,
                context: persistableContext(row),
                timestamp: row.timestamp,
              })),
            );
            break;
          } catch (error) {
            logger.error('[Opening Save] The opening scene was not saved', { sessionId, error });
            const connection = isNetworkError(error) || error instanceof SessionExpiredError;
            if (!connection && attempt < SILENT_ATTEMPTS) {
              await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
              continue;
            }
            setOpeningFailure(connection ? openingFailureReason(error) : OPENING_NOT_SAVED);
            await new Promise<void>((resolve) => {
              tryAgain.current = resolve;
            });
            tryAgain.current = null;
            setOpeningFailure(null);
          }
        }
        keepUnsaved(sessionId, null);
        // The rows are stored: this shows them and reads the story again.
        for (const row of rows) await sendMessage({ ...row, persist: false });
      } finally {
        saving.current = false;
      }
    },
    [sessionId, sendMessage],
  );

  const saveOpening = useCallback(
    async (message: ChatMessage): Promise<void> => {
      if (message.context?.previouslyOn) {
        recap.current = message;
        return;
      }
      const rows = recap.current ? [recap.current, message] : [message];
      recap.current = null;
      await saveUntilStored(rows);
    },
    [saveUntilStored],
  );

  const retrySave = useCallback((): boolean => {
    if (!saving.current) return false;
    tryAgain.current?.();
    return true;
  }, []);

  useEffect(() => {
    if (!earlierScene || messagesLoading || !character || !campaign || saving.current) return;
    if (messages.length > 0) {
      // Another tab has started the story.
      keepUnsaved(sessionId, null);
      setEarlierScene(null);
      return;
    }
    void saveUntilStored(earlierScene).then(async () => {
      setEarlierScene(null);
      const scene = earlierScene.at(-1)!;
      await createInitialMemories(sessionId, character, campaign, scene.text, onMemoryCreated);
    });
  }, [
    earlierScene,
    messagesLoading,
    messages.length,
    character,
    campaign,
    sessionId,
    saveUntilStored,
    onMemoryCreated,
  ]);

  return { saveOpening, retrySave, isSavingEarlierScene: earlierScene !== null };
}
