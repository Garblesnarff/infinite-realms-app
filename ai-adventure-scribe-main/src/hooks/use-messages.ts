import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, useCallback, useEffect, useMemo } from 'react';

import { inDialogueOrder } from '../../shared/dialogue-order';

import type { ChatMessage, MessageContext } from '@/types/game';

import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';
import { narrationSegmentsFromPersistedContext } from '@/utils/narration-segments';

const PAGE_SIZE = 50;

interface HistoryPage {
  sessionId: string | null;
  page: number;
  messages: ChatMessage[];
  hasMore: boolean;
}

/**
 * One stored session row as the chat renders it. The history query and the
 * failed-turn saved-reply read (#2048) both use it, so a recovered reply
 * renders exactly as it does after a reload.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the page type's rows are untyped (SessionMessagePage.messages)
export const sessionRowToChatMessage = (msg: any): ChatMessage => {
  // Extract character data from the nested structure
  // ⚡ Bolt: Using a type cast instead of 'any' to satisfy linting while handling Supabase's
  // deeply nested join results.
  const sessions = msg.game_sessions as unknown as {
    characters: { id: string; name: string; avatar_url: string | null } | null;
  } | null;
  const characterData = sessions?.characters;
  const context = msg.context as MessageContext;
  const rollRequests = Array.isArray(context?.rollRequests)
    ? context.rollRequests
    : Array.isArray(context?.roll_requests)
      ? context.roll_requests
      : undefined;
  const contextSpeakerName =
    typeof context?.speaker_name === 'string' ? context.speaker_name : undefined;

  return {
    text: msg.message,
    sender: msg.speaker_type as ChatMessage['sender'],
    id: msg.id,
    timestamp: msg.timestamp,
    sequenceNumber: typeof msg.sequence_number === 'number' ? msg.sequence_number : undefined,
    context,
    ...(rollRequests ? { rollRequests } : {}),
    narrationSegments: narrationSegmentsFromPersistedContext(context),
    images: Array.isArray(msg.images) ? msg.images : undefined,
    speakerName:
      typeof msg.speaker_name === 'string'
        ? msg.speaker_name
        : contextSpeakerName
          ? contextSpeakerName
          : msg.speaker_type === 'player' && characterData
            ? characterData.name
            : undefined,
    characterName: msg.speaker_type === 'player' && characterData ? characterData.name : undefined,
    characterAvatar:
      msg.speaker_type === 'player' && characterData
        ? (characterData.avatar_url ?? undefined)
        : undefined,
  };
};

/** A row that is there already is replaced where it stands, so its neighbours keep their place. */
const withReceivedRows = (previous: ChatMessage[], received: ChatMessage[]): ChatMessage[] => {
  const byId = new Map(received.map((row) => [row.id, row]));
  const known = new Set(previous.map((message) => message.id));
  return [
    ...previous.map((message) => byId.get(message.id) ?? message),
    ...received.filter((row) => !known.has(row.id)),
  ];
};

/**
 * The newest page over the rows that are on screen (#2320). Older history that the player loaded
 * stays above it, and so do rows that slid out of the page when new ones came. From the page's
 * first row on, the page is the truth: a reply that grows is replaced, a withdrawn preview goes.
 */
const withNewestPage = (previous: ChatMessage[], newest: ChatMessage[]): ChatMessage[] => {
  const ids = new Set(newest.map((row) => row.id));
  const start = previous.findIndex((row) => row.id !== undefined && ids.has(row.id));
  // No row in common: a long time passed, so everything on screen is older than the page.
  const older = start < 0 ? previous : previous.slice(0, start);
  return [...older, ...newest];
};

/**
 * Hook return type definition
 */
export interface UseMessagesReturn {
  data: ChatMessage[];
  messagesReady: boolean;
  historyReady: boolean;
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  hasMore: boolean;
  loadMore: () => void;
  resetPagination: () => void;
}

export interface UseMessagesOptions {
  /** Poll history while a companion is active and its speech is not pushed by the server. */
  pollForCompanions?: boolean;
}

/**
 * Custom hook for fetching and managing game messages with pagination
 * @param sessionId - Current game session ID
 * @returns Query result containing messages array, loading state, pagination functions
 */
export const useMessages = (
  sessionId: string | null,
  options: UseMessagesOptions = {},
): UseMessagesReturn => {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [allMessages, setAllMessages] = useState<ChatMessage[]>([]);
  const [messagesSessionId, setMessagesSessionId] = useState<string | null>(null);
  const [loadedPage, setLoadedPage] = useState<number | null>(null);

  const fetchPage = async (pageToRead: number): Promise<HistoryPage> => {
    if (!sessionId) return { sessionId: null, page: pageToRead, messages: [], hasMore: false };

    const start = pageToRead * PAGE_SIZE;
    logger.info(`[useMessages] Fetching messages page ${pageToRead} from offset ${start}`);

    // The server cuts and sorts pages by the key of `shared/dialogue-order.ts` (#2234)
    const { messages: data, total: count } = await userDataApi.listSessionMessages(
      sessionId,
      start,
      PAGE_SIZE,
    );
    const messages = (data || []).map(sessionRowToChatMessage);
    const hasMoreRows = (pageToRead + 1) * PAGE_SIZE < (count || 0);
    logger.info(`[useMessages] Loaded ${messages.length} messages, hasMore: ${hasMoreRows}`);
    return { sessionId, page: pageToRead, messages, hasMore: hasMoreRows };
  };

  // The newest page is always read, also while the player looks at older history: the message queue
  // writes its rows and the growing reply into this cache (#2320).
  const query = useQuery<HistoryPage>({
    queryKey: ['messages', sessionId, 0],
    queryFn: () => fetchPage(0),
    enabled: !!sessionId,
    refetchInterval: options.pollForCompanions ? 5_000 : false,
  });

  // Older history does not change, so it has a key of its own that the queue does not touch. Its
  // offset counts from the newest row, so a page that was read in an earlier visit does not reach
  // the newest page any more once the story went on: it is not kept after the game is left.
  const olderQuery = useQuery<HistoryPage>({
    queryKey: ['older-messages', sessionId, page],
    queryFn: () => fetchPage(page),
    enabled: !!sessionId && page > 0,
    staleTime: Infinity,
    gcTime: 0,
  });

  // Reset pagination when session changes. Keep the old array tagged to its session until the
  // current session's first page has loaded; consumers receive an empty list in the meantime.
  const resetPagination = useCallback(() => {
    logger.info('[useMessages] Resetting pagination');
    setPage(0);
    setHasMore(true);
    setMessagesSessionId(null);
    setLoadedPage(null);
  }, []);

  useEffect(() => {
    resetPagination();
  }, [sessionId, resetPagination]);

  useEffect(() => {
    const receive = (event: Event) => {
      const rows = (
        event as CustomEvent<
          Array<{
            id: string;
            sessionId: string;
            sequence: number;
            text: string;
            timestamp: string;
            context: MessageContext;
          }>
        >
      ).detail;
      const received: ChatMessage[] = (rows ?? [])
        .filter((row) => row.sessionId === sessionId)
        .map((row) => ({
          id: row.id,
          text: row.text,
          timestamp: row.timestamp,
          sequenceNumber: row.sequence,
          sender: 'system',
          context: row.context,
        }));
      if (!received.length) return;
      setAllMessages((previous) => withReceivedRows(previous, received));
      queryClient.setQueryData<{ messages: ChatMessage[] }>(
        ['messages', sessionId, 0],
        (previous) =>
          previous
            ? {
                ...previous,
                messages: withReceivedRows(previous.messages, received),
              }
            : previous,
      );
    };
    const readAgain = (): void => {
      void queryClient.invalidateQueries({ queryKey: ['messages', sessionId] });
    };
    window.addEventListener('session-engine-rows', receive);
    window.addEventListener('session-engine-rows-saved', readAgain);
    window.addEventListener('session-story-row-saved', readAgain);
    return () => {
      window.removeEventListener('session-engine-rows', receive);
      window.removeEventListener('session-engine-rows-saved', readAgain);
      window.removeEventListener('session-story-row-saved', readAgain);
    };
  }, [queryClient, sessionId]);

  // The rows of this session that are on screen; a reset empties it (`messagesSessionId`).
  const showsSession = messagesSessionId === sessionId;

  useEffect(() => {
    const newest = query.data;
    if (!newest || newest.sessionId !== sessionId) return;
    setAllMessages((previous) =>
      showsSession && page > 0 ? withNewestPage(previous, newest.messages) : newest.messages,
    );
    setMessagesSessionId(sessionId);
    if (page === 0) {
      setLoadedPage(0);
      setHasMore(newest.hasMore);
    }
    // A change of `page` alone is not a new read: the rows on screen stay as they are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, sessionId]);

  useEffect(() => {
    const older = olderQuery.data;
    if (!older || older.sessionId !== sessionId || older.page !== page) return;
    // Sorted, not appended: an older page added behind the newest rows was read as the newest
    // conversation by the prompt's history selector, which walks from the end (#1678).
    setAllMessages((previous) => {
      const known = new Set(previous.map((row) => row.id));
      return inDialogueOrder([...previous, ...older.messages.filter((row) => !known.has(row.id))]);
    });
    setLoadedPage(page);
    setHasMore(older.hasMore);
  }, [olderQuery.data, page, sessionId]);

  const isFetching = query.isFetching || olderQuery.isFetching;
  const error = query.error ?? olderQuery.error;
  const { refetch } = query;
  const { refetch: refetchOlder } = olderQuery;
  // Load more messages (next page)
  const loadMore = useCallback(() => {
    if (hasMore && !isFetching) {
      if (error) {
        void (query.error ? refetch() : refetchOlder());
        return;
      }
      logger.info('[useMessages] Loading more messages, current page:', page);
      setPage((prev) => prev + 1);
    }
  }, [hasMore, isFetching, error, query.error, refetch, refetchOlder, page]);

  const messagesReady =
    !!sessionId && !query.isLoading && query.data?.sessionId === sessionId && showsSession;

  // One place for the order: a row that this tab adds (a reply, an engine line) is only appended.
  const orderedMessages = useMemo(() => inDialogueOrder(allMessages), [allMessages]);

  return useMemo(
    () => ({
      data: sessionId && showsSession ? orderedMessages : [],
      messagesReady,
      historyReady: !!sessionId && showsSession && loadedPage === page,
      isLoading: query.isLoading,
      isFetching,
      error,
      hasMore,
      loadMore,
      resetPagination,
    }),
    [
      orderedMessages,
      showsSession,
      sessionId,
      messagesReady,
      loadedPage,
      page,
      query.isLoading,
      isFetching,
      error,
      hasMore,
      loadMore,
      resetPagination,
    ],
  );
};
