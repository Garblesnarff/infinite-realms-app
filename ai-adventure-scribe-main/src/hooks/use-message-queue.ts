// SDK Imports
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useCallback, useMemo, useRef } from 'react';
import { v4 as uuidv4 } from 'uuid';

// Project Imports
import type { ChatMessage, MessageContext } from '@/types/game';

import { useToast } from '@/hooks/use-toast'; // Assuming kebab-case
import { isNetworkError, SessionExpiredError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';
import { isTerminalDefeatError, userDataApi } from '@/services/user-data-api';
import { persistableNarrationSegments } from '@/utils/narration-segments';

const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY = 1000;
const MAX_BATCH_SIZE = 5;

function isSessionExpiredError(error: unknown): boolean {
  return (
    error instanceof SessionExpiredError ||
    (typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 401)
  );
}

/**
 * The server refused the request itself (a 4xx other than an expired session): sending the same
 * body again gets the same answer, so it is neither retried nor queued (#2280).
 */
function isClientRefusal(error: unknown): boolean {
  const status =
    typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : null;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 401 &&
    status !== 408 &&
    status !== 429
  );
}

/**
 * Words of the player that the server cannot tell apart from the same words sent again. A roll is
 * not one of them: the server keeps one row for each `rollRequestId`.
 */
const isPlayersWords = (message: ChatMessage): boolean =>
  message.sender === 'player' && !message.context?.rollRequestId;

type QueueStatus = 'idle' | 'processing' | 'error' | 'retrying';

/**
 * Hook for managing message queue and persistence with enhanced error handling
 * @param sessionId Current game session ID
 */
/**
 * #1095: the #1062 clock line lives in message.context.storyTrackers, but
 * the save whitelists below dropped it — so a reply showed the line live,
 * then lost it on the post-save refetch and on every reload (Hark V-003:
 * the element on 3 of 64 replies). Shape-checked exactly like DMMessage's
 * render check: a malformed entry drops out rather than persisting a half
 * line. Absent (not empty) when nothing well-formed survives, so a
 * clock-less session persists exactly as today. Used by both save paths
 * (the mutation and the queued-batch flush) so a retried save cannot lose
 * the line the first save kept.
 */
export const persistableStoryTrackers = (
  context: ChatMessage['context'],
): { storyTrackers?: Array<{ name: string; value: number; limit: number }> } => {
  if (!context || !Array.isArray(context.storyTrackers)) return {};
  const trackers = context.storyTrackers.filter(
    (entry): entry is { name: string; value: number; limit: number } =>
      !!entry &&
      typeof entry === 'object' &&
      typeof (entry as { name?: unknown }).name === 'string' &&
      (entry as { name: string }).name.trim().length > 0 &&
      Number.isFinite((entry as { value?: unknown }).value) &&
      Number.isFinite((entry as { limit?: unknown }).limit) &&
      (entry as { limit: number }).limit > 0,
  );
  return trackers.length > 0 ? { storyTrackers: trackers } : {};
};

type DeclaredKey<T> = keyof { [K in keyof T as string extends K ? never : K]: T[K] };

/**
 * #2383: what happens to each field of `MessageContext` when its message is saved. The type asks for
 * every declared field, so a new one does not compile until somebody decides. `diceRoll` was lost in
 * silence: the row in the story showed "Rolled 1d20+3" with no result.
 */
export const CONTEXT_FIELD_ON_SAVE: Record<
  DeclaredKey<MessageContext>,
  'saved' | `not saved: ${string}`
> = {
  location: 'saved',
  emotion: 'saved',
  intent: 'saved',
  combat_transition: 'saved',
  combatEngineBlocks: 'saved',
  engineCards: 'saved',
  combatEnded: 'saved',
  tellsThroughRowId: 'saved',
  storyReplyId: 'not saved: the server writes it',
  tellsThroughSequence: 'not saved: the server writes it',
  rollRequests: 'saved',
  actionOptions: 'saved',
  narration_segments: 'saved',
  scene_spec: 'saved',
  previouslyOn: 'saved',
  handouts: 'saved',
  // Only a roll that the player made without a request, see `persistableContext`.
  diceRoll: 'saved',
  combatData: 'saved',
};

/**
 * The part of a message's context that is saved. One list for both save paths (the mutation and the
 * flush of queued messages), so a key cannot be in only one of them.
 */
export const persistableContext = (message: ChatMessage): Record<string, unknown> => {
  const narrationSegments = persistableNarrationSegments(message);
  const rollRequests = message.rollRequests ?? message.context?.rollRequests;
  const rolls = Array.isArray(rollRequests) ? { rollRequests } : {};
  const { context } = message;
  if (!context) {
    return { ...(narrationSegments ? { narration_segments: narrationSegments } : {}), ...rolls };
  }
  return {
    location: context.location || null,
    emotion: context.emotion || null,
    intent: context.intent || null,
    ...(context.rollRequestId ? { rollRequestId: context.rollRequestId } : {}),
    // #2234: the last row that this story tells. The server adds its number.
    ...(context.tellsThroughRowId ? { tellsThroughRowId: context.tellsThroughRowId } : {}),
    handouts: context.handouts || null,
    ...(Array.isArray(context.actionOptions)
      ? {
          actionOptions: context.actionOptions.filter(
            (option): option is string => typeof option === 'string',
          ),
        }
      : {}),
    combat_transition: context.combat_transition || null,
    scene_spec: Boolean(context.scene_spec),
    combat_engine_blocks: context.combatEngineBlocks ?? context.combat_engine_blocks ?? null,
    combat_ended: Boolean(context.combatEnded ?? context.combat_ended),
    narration_segments: narrationSegments,
    ...rolls,
    ...(context.initialGreeting === true ? { initial_greeting: true } : {}),
    ...(context.previouslyOn === true ? { previously_on: true } : {}),
    ...(Array.isArray(context.engineCards) ? { engineCards: context.engineCards } : {}),
    // #570: the Combat Summary card; without it the summary vanishes on the next read.
    ...(context.combatData ? { combatData: context.combatData } : {}),
    ...persistableStoryTrackers(context),
    // The answer to a roll request stays without its dice: the server's card shows the verdict, and
    // a retried answer goes to the DM as before (#2356).
    ...(context.diceRoll && !context.diceRoll.requestType && !context.rollRequestId
      ? { diceRoll: context.diceRoll }
      : {}),
  };
};

export const useMessageQueue = (sessionId: string | null) => {
  const [queueStatus, setQueueStatus] = useState<QueueStatus>('idle');
  const [messageQueue, setMessageQueue] = useState<ChatMessage[]>([]);
  /**
   * #88: player sends the server never recorded. They stay visible as failed
   * bubbles with a Try again button instead of vanishing on rollback. Only
   * retryable failures land here — a refused (4xx) or expired-session save
   * would fail verbatim again, and a fallen-character refusal is owned by the
   * death screen, not a bubble. Client-only: context.sendFailed is never in
   * the persistence allowlist below, so it can't reach dialogue_history.
   */
  const [failedSends, setFailedSends] = useState<ChatMessage[]>([]);
  const clearFailedSend = useCallback((message: ChatMessage): void => {
    setFailedSends((prev) => prev.filter((failed) => failed !== message));
  }, []);
  /** The player's words of the last failed save. Retry sends them again under the same id (#2356). */
  const unsavedWords = useRef<{ sessionId: string; id: string; text: string } | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  /**
   * Render a message without persisting it: inserts it into the rendered message cache when it
   * is not there yet, and replaces it in place when it is.
   *
   * This is the render half of `messageMutation` on its own. It exists so a turn can show DM
   * text immediately while the authoritative text is still being resolved, and then persist
   * exactly once — `dialogue_history` never receives an early draft that the UI later replaced
   * (#2139). Callers that want the row saved must still call `sendMessage`.
   */
  const updateMessage = useCallback(
    (updatedMessage: ChatMessage): void => {
      if (!sessionId || !updatedMessage.id) return;

      const messageQueries = queryClient.getQueryCache().findAll({
        queryKey: ['messages', sessionId],
      });
      messageQueries.forEach((query) => {
        queryClient.setQueryData(
          query.queryKey,
          (old: { messages: ChatMessage[]; hasMore: boolean } | undefined) => {
            if (!old?.messages) return old;
            const exists = old.messages.some((message) => message.id === updatedMessage.id);
            return {
              ...old,
              messages: exists
                ? old.messages.map((message) =>
                    message.id === updatedMessage.id ? updatedMessage : message,
                  )
                : [...old.messages, updatedMessage],
            };
          },
        );
      });
    },
    [queryClient, sessionId],
  );

  /**
   * #633 PR2: remove a render-only row from the cache. Only the streaming
   * narration preview uses this: when the turn's suppression rules (roll
   * requests, combat start, narration gate) decide the prose must be
   * withheld, the preview is withdrawn so it does not linger on screen.
   * Persisted rows are never removed through this path.
   */
  const removeMessage = useCallback(
    (id: string): void => {
      if (!sessionId || !id) return;

      const messageQueries = queryClient.getQueryCache().findAll({
        queryKey: ['messages', sessionId],
      });
      messageQueries.forEach((query) => {
        queryClient.setQueryData(
          query.queryKey,
          (old: { messages: ChatMessage[]; hasMore: boolean } | undefined) => {
            if (!old?.messages) return old;
            if (!old.messages.some((message) => message.id === id)) return old;
            return {
              ...old,
              messages: old.messages.filter((message) => message.id !== id),
            };
          },
        );
      });
    },
    [queryClient, sessionId],
  );

  /**
   * Handles message persistence with enhanced retry logic and backoff
   * Generates message IDs on the frontend to avoid race conditions with database replication
   */
  const messageMutation = useMutation({
    onMutate: async (newMessage: ChatMessage) => {
      if (!sessionId) return;

      if (isPlayersWords(newMessage)) {
        const unsaved = unsavedWords.current;
        if (unsaved?.sessionId === sessionId && unsaved.text === newMessage.text) {
          // On the caller's own object: the story of the turn names this row by its id (#2234).
          newMessage.id = unsaved.id;
          setFailedSends((prev) => prev.filter((failed) => failed.id !== unsaved.id));
        }
        newMessage.id ??= uuidv4();
      }

      // Cancel any outgoing refetches (so they don't overwrite our optimistic update)
      await queryClient.cancelQueries({ queryKey: ['messages', sessionId] });

      // Snapshot the previous value for all pages to allow rollback
      const queryCache = queryClient.getQueryCache();
      const queryKeys = queryCache.findAll({ queryKey: ['messages', sessionId] });
      const previousData = queryKeys.map((query) => ({
        queryKey: query.queryKey,
        data: query.state.data,
      }));

      // ⚡ Bolt: Optimistically update the cache for all active message pages.
      // This ensures the message appears instantly regardless of which page is currently active.
      queryKeys.forEach((query) => {
        queryClient.setQueryData(query.queryKey, (old: { messages: ChatMessage[] } | undefined) => {
          if (!old || !old.messages) return old;
          // Check if message already exists
          if (old.messages.some((m: ChatMessage) => m.id === newMessage.id)) return old;
          return {
            ...old,
            messages: [...old.messages, newMessage],
          };
        });
      });

      return { previousData };
    },
    mutationFn: async (message: ChatMessage) => {
      if (!sessionId) throw new Error('Session ID is required to save a message');
      let retries = 0;
      let delay = INITIAL_RETRY_DELAY;

      // Generate message ID on frontend if not provided to avoid database timing issues
      const messageId = message.id || uuidv4();
      const now = message.timestamp || new Date().toISOString();

      // Some engine notices are already persisted by the authoritative server operation that
      // produced them. Keep them in the optimistic UI and refetch on success, but never insert a
      // second dialogue_history row from the client.
      if (message.persist === false) {
        setQueueStatus('idle');
        return {
          ...message,
          id: messageId,
          timestamp: now,
        };
      }

      while (retries < MAX_RETRIES) {
        try {
          setQueueStatus(retries > 0 ? 'retrying' : 'processing');

          const contextData = persistableContext(message);

          const messagePayload = {
            id: messageId,
            message: message.text,
            speaker_type: message.sender,
            context: contextData,
            timestamp: now,
          };
          const saved =
            message.context?.intent === 'dice_roll'
              ? await userDataApi.saveSessionMessages(sessionId, messagePayload, null)
              : await userDataApi.saveSessionMessages(sessionId, messagePayload);

          const existingAnswer =
            message.context?.intent === 'dice_roll' && message.context.rollRequestId
              ? saved?.messages?.find(
                  (row: { context?: { rollRequestId?: string } }) =>
                    row.context?.rollRequestId === message.context?.rollRequestId,
                )
              : undefined;
          // #1477: the server writes the check card (engineCards). Copy only the server's cards onto
          // the live row, so the seal shows without a reload. Nothing here is computed by the client.
          const serverEngineCards = existingAnswer?.context?.engineCards;
          const persistedMessage: ChatMessage = {
            ...message,
            id: existingAnswer?.id ?? messageId,
            text: existingAnswer?.message ?? message.text,
            timestamp: existingAnswer?.timestamp ?? now,
            sequenceNumber: (
              existingAnswer ??
              saved?.messages?.find((row: { id?: string }) => row.id === messageId)
            )?.sequence_number,
            ...(Array.isArray(serverEngineCards)
              ? { context: { ...message.context, engineCards: serverEngineCards } }
              : {}),
          };

          logger.info(`[MessageQueue] Message persisted with ID: ${messageId}`);

          // Flush earlier failures now that saving works, but never as part of this save: on M5
          // a queued row the server would always refuse failed every later save through here,
          // the player's roll included, and the roll could not be submitted (#2280).
          if (messageQueue.length > 0) {
            const batch = messageQueue.slice(0, MAX_BATCH_SIZE);
            processMessageBatch(batch)
              .then(() =>
                setMessageQueue((prev) => prev.filter((queued) => !batch.includes(queued))),
              )
              .catch((batchError) =>
                logger.warn('[MessageQueue] Queued messages still not saved', {
                  count: batch.length,
                  error: batchError,
                }),
              );
          }

          if (isPlayersWords(message)) unsavedWords.current = null;
          setQueueStatus('idle');
          return persistedMessage;
        } catch (error) {
          logger.error(`Attempt ${retries + 1} failed:`, error);
          retries++;
          const networkError = isNetworkError(error);

          const refused = isClientRefusal(error);
          if (retries === MAX_RETRIES || isSessionExpiredError(error) || networkError || refused) {
            setQueueStatus('error');
            // The REST client owns the bounded network retry. Keep the turn in the composer
            // instead of retrying the same persistence request again from this queue. A request
            // the server refused (4xx) will be refused again, so it is not queued either. Anything
            // queued keeps the id it was tried with, so a later flush cannot duplicate the row.
            // The player's own words wait for Retry, not in this queue: with both they stood in the
            // story twice (#2356).
            if (isPlayersWords(message)) {
              unsavedWords.current = { sessionId, id: messageId, text: message.text };
            } else if (!networkError && !refused) {
              setMessageQueue((prev) => [...prev, { ...message, id: messageId, timestamp: now }]);
            }
            throw error;
          }

          // Exponential backoff
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay *= 2; // Double the delay for next retry
        }
      }
      throw new Error('Message persistence retries exhausted');
    },
    onError: (error, variables, context) => {
      logger.error('Error saving message:', error);

      // ⚡ Bolt: Rollback to the previous state on error to maintain data integrity.
      if (context?.previousData) {
        context.previousData.forEach((item) => {
          queryClient.setQueryData(item.queryKey, item.data);
        });
      }

      // #2517: the fallen-character refusal is not an error to report —
      // the death screen replaces the game, and the send handler restores
      // it. A "server refused" toast on top of the end state would be the
      // generic error the round-1 fix review forbade.
      if (isTerminalDefeatError(error)) {
        return;
      }

      // #88: a retryable player send that never recorded stays visible as a
      // failed bubble. The row is the variables object with a client-only
      // flag; the retry clears it before re-sending, so a failed retry
      // replaces it rather than stacking a second row.
      if (
        variables.sender === 'player' &&
        !isSessionExpiredError(error) &&
        !isClientRefusal(error)
      ) {
        setFailedSends((prev) => [
          ...prev,
          {
            ...variables,
            context: { ...variables.context, sendFailed: true },
          },
        ]);
      }

      toast({
        title: 'Error',
        description: isNetworkError(error)
          ? 'Your turn is still in the composer so you can resend it.'
          : isClientRefusal(error)
            ? 'The server refused to save this message.'
            : isPlayersWords(variables)
              ? 'Your message was not saved. You can send it again.'
              : 'Message will be retried automatically',
        variant: 'destructive',
      });
    },
    onSuccess: () => {
      // ⚡ Bolt: Invalidate and refetch messages to ensure cache is up-to-date and sync with DB sequence numbers.
      queryClient.invalidateQueries({ queryKey: ['messages', sessionId] });
    },
  });

  /**
   * Process a batch of queued messages
   * Also generates IDs for each message to ensure they're immediately available
   */
  const processMessageBatch = useCallback(
    async (batch: ChatMessage[]) => {
      if (!sessionId) throw new Error('Session ID is required to save messages');
      const now = new Date().toISOString();
      const formattedBatch = batch.map((message) => {
        return {
          id: message.id || uuidv4(),
          message: message.text,
          speaker_type: message.sender,
          context: persistableContext(message),
          timestamp: message.timestamp || now,
        };
      });

      await userDataApi.saveSessionMessages(sessionId, formattedBatch);
    },
    [sessionId],
  );

  return useMemo(
    () => ({
      messageMutation,
      queueStatus,
      updateMessage,
      removeMessage,
      failedSends,
      clearFailedSend,
    }),
    [messageMutation, queueStatus, updateMessage, removeMessage, failedSends, clearFailedSend],
  );
};
