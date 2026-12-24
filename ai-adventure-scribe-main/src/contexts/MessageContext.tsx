/**
 * Message Context
 *
 * This file defines the MessageContext for managing the state of chat messages
 * within the game interface. It leverages `useMessages` for fetching message history
 * and `useMessageQueue` for sending new messages and managing their persistence.
 *
 * Main Components:
 * - MessageContext: The React context object.
 * - MessageProvider: The provider component.
 * - useMessageContext: Custom hook to consume the context.
 *
 * Key State/Functions Exposed:
 * - messages: Array of ChatMessage objects.
 * - isLoading: Boolean indicating if messages are being loaded.
 * - sendMessage: Function to send a new message.
 * - queueStatus: Status of the message sending queue.
 *
 * Dependencies:
 * - React
 * - useMessages hook (`@/hooks/use-messages`)
 * - useMessageQueue hook (`@/hooks/use-message-queue`)
 * - ChatMessage type (`@/types/game`)
 *
 * @author AI Dungeon Master Team
 */

// SDK Imports
import { useQueryClient } from '@tanstack/react-query';
import React, { createContext, useContext, useMemo, useCallback } from 'react'; // Added ReactNode

import type { ChatMessage } from '@/types/game';
import type { ReactNode } from 'react';

// Project Hooks
import { useMessageQueue } from '@/hooks/use-message-queue';
import { useMessages } from '@/hooks/use-messages';
import { useSessionStorySocket } from '@/hooks/use-session-story-socket';
import { getActiveCompanions } from '@/webmcp/companion-api';
import { useCompanionScene } from '@/webmcp/use-companion-scene';

// Project Types

// Interfaces and Types (defined in-file, specific to this context)
interface MessageContextType {
  messages: ChatMessage[];
  isLoading: boolean;
  messagesReady: boolean;
  historyReady: boolean;
  isFetchingMore: boolean;
  messagesError: Error | null;
  hasMore: boolean;
  loadMore: () => void;
  /** Resolves with the saved row; `any` because most callers expect `Promise<void>`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sendMessage: (message: ChatMessage) => Promise<any>;
  updateMessage: (message: ChatMessage) => void;
  /** #633 PR2: remove a render-only row (the streaming narration preview). */
  removeMessage: (id: string) => void;
  queueStatus: 'idle' | 'processing' | 'error' | 'retrying';
  /** #88: player sends the server never recorded (failed bubbles). */
  failedSends: ChatMessage[];
  /** #88: drop a failed row, e.g. when its retry starts. */
  clearFailedSend: (message: ChatMessage) => void;
}

const MessageContext = createContext<MessageContextType | undefined>(undefined);

/**
 * Provider component for managing message-related state and operations
 */
export const MessageProvider: React.FC<{
  sessionId: string | null;
  children: ReactNode; // Used ReactNode
}> = ({ sessionId, children }) => {
  const { data: companionScene } = useCompanionScene(sessionId);
  const pollForCompanions = getActiveCompanions(companionScene).length > 0;
  const {
    data: messages = [],
    messagesReady,
    historyReady,
    isLoading,
    isFetching,
    error: messagesError,
    hasMore,
    loadMore,
  } = useMessages(sessionId, {
    pollForCompanions,
  });
  const {
    messageMutation,
    queueStatus,
    updateMessage,
    removeMessage,
    failedSends,
    clearFailedSend,
  } = useMessageQueue(sessionId);
  const { mutateAsync } = messageMutation;
  const queryClient = useQueryClient();
  const handleRemoteMessage = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['messages', sessionId] });
  }, [queryClient, sessionId]);
  const notifyPeers = useSessionStorySocket(sessionId, handleRemoteMessage);
  const sendMessage = useCallback(
    async (message: ChatMessage) => {
      const saved = await mutateAsync(message);
      notifyPeers(message.text);
      return saved;
    },
    [mutateAsync, notifyPeers],
  );

  /**
   * ⚡ Bolt: Memoize the context value to prevent unnecessary re-renders
   * of all consumers when MessageProvider's parent re-renders.
   */
  const value: MessageContextType = useMemo(
    () => ({
      messages,
      isLoading,
      messagesReady,
      historyReady,
      isFetchingMore: isFetching && !isLoading,
      messagesError,
      hasMore,
      loadMore,
      sendMessage,
      updateMessage,
      removeMessage,
      queueStatus,
      failedSends,
      clearFailedSend,
    }),
    [
      messages,
      isLoading,
      messagesReady,
      historyReady,
      isFetching,
      messagesError,
      hasMore,
      loadMore,
      sendMessage,
      updateMessage,
      removeMessage,
      queueStatus,
      failedSends,
      clearFailedSend,
    ],
  );

  return <MessageContext.Provider value={value}>{children}</MessageContext.Provider>;
};

/**
 * Custom hook for accessing message context
 * @throws Error if used outside of MessageProvider
 */
export const useMessageContext = () => {
  const context = useContext(MessageContext);
  if (context === undefined) {
    throw new Error('useMessageContext must be used within a MessageProvider');
  }
  return context;
};

/** The same context as useMessageContext, or undefined outside a MessageProvider. */
export const useOptionalMessageContext = () => useContext(MessageContext);
