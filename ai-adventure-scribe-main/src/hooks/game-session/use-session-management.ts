import { useCallback, useRef } from 'react';

import {
  type ExtendedGameSession,
  type SessionStateUpdater,
  type SessionState,
  isValidSession,
  sanitizeSessionPatch,
  generateSessionSummary,
} from './session-utils';

import logger from '@/lib/logger';
import { isHeroFallenError, isLegendRequiredError } from '@/services/legend-gate';
import { userDataApi } from '@/services/user-data-api';

/**
 * #2344: a save that the server could take later: too many requests, a server fault, or no answer.
 * Any other refusal is about the content, so the same content is not added to the next save.
 */
const canSaveLater = (error: unknown): boolean => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status === 429 || status >= 500;
};

interface UseSessionManagementProps {
  /** Must run an updater function at once: a save reads the session in it (#2344). */
  setSessionData: React.Dispatch<React.SetStateAction<ExtendedGameSession | null>>;
  setSessionState: React.Dispatch<React.SetStateAction<SessionState>>;
  /** #451: current session state, read by the loading/error guards. */
  sessionStateRef?: React.MutableRefObject<SessionState>;
  mountedRef: React.MutableRefObject<boolean>;
  toastRef: React.MutableRefObject<any>;
  starterCampaignId?: string;
  /** #2344: called with the id of each session that this page started on the server. */
  onSessionStarted?: (sessionId: string) => void;
}

/**
 * Hook for managing game session operations: creation, cleanup, and state updates.
 * Extracted from use-game-session.ts to improve modularity and maintainability.
 */
export const useSessionManagement = ({
  setSessionData,
  setSessionState,
  sessionStateRef,
  mountedRef,
  toastRef,
  starterCampaignId,
  onSessionStarted,
}: UseSessionManagementProps) => {
  /**
   * Creates a new game session in Supabase.
   */
  const createGameSession = useCallback(
    async (campId: string, charId: string): Promise<string | null> => {
      // Guard: Validate required parameters
      if (!campId || !charId) {
        logger.warn('⚠️ [createGameSession] Missing required parameters', { campId, charId });
        toastRef.current({
          title: 'Error',
          description: 'Please choose a campaign and hero before starting.',
          variant: 'destructive',
        });
        if (mountedRef.current) {
          setSessionState('error');
        }
        return null;
      }

      if (mountedRef.current) {
        setSessionState('loading');
      }

      try {
        const data = await userDataApi.createSession({
          session_number: 1,
          status: 'active',
          campaign_id: campId,
          character_id: charId,
          turn_count: 0,
          current_scene_description: 'The adventure begins...',
          session_notes: '',
          starter_campaign_id: starterCampaignId || null,
        });

        // Guard: Check if component unmounted during async operation
        if (!mountedRef.current) {
          logger.warn('⚠️ [createGameSession] Component unmounted during session creation');
          return null;
        }

        onSessionStarted?.(data.id);
        setSessionData(data as ExtendedGameSession);
        setSessionState('active');
        logger.info('✅ [createGameSession] Session created successfully:', data.id);
        return data.id;
      } catch (error) {
        logger.error('[createGameSession] Error creating game session:', error);
        // #2314, #2326: not a fault. The session init shows the reason and a way on.
        if (isLegendRequiredError(error) || isHeroFallenError(error)) throw error;
        setSessionState('error');
        toastRef.current({
          title: 'Error',
          description: 'Failed to create game session',
          variant: 'destructive',
        });
        return null;
      }
    },
    [setSessionData, setSessionState, mountedRef, toastRef, starterCampaignId, onSessionStarted],
  );

  /**
   * Cleans up an expired session, generates a summary, and updates status.
   */
  const cleanupSession = useCallback(
    async (sessionIdToClean: string): Promise<string> => {
      // Guard: Validate sessionId parameter
      if (!sessionIdToClean) {
        logger.warn('⚠️ [cleanupSession] Called without valid sessionId');
        return 'No activity recorded in this session';
      }

      if (mountedRef.current) {
        setSessionState('ending');
      }

      const summary = await generateSessionSummary(sessionIdToClean);

      // Guard: Check if component unmounted during summary generation
      if (!mountedRef.current) {
        logger.warn('⚠️ [cleanupSession] Component unmounted during cleanup');
        return summary;
      }

      let saveError: unknown;
      try {
        // #2015: an expired session ends like End session, with no summary. A stored summary
        // marks an engine finish (isFinishedOneShotSession, #1703), so a summary sent here
        // turned an abandoned one-shot into a finished one: "Adventure complete", 0 actions.
        await userDataApi.completeSession(sessionIdToClean);
      } catch (error) {
        saveError = error;
      }

      // Guard: Check if component unmounted during database update
      if (!mountedRef.current) {
        logger.warn('⚠️ [cleanupSession] Component unmounted during database update');
        return summary;
      }

      if (saveError) {
        logger.error('[cleanupSession] Error cleaning up session:', saveError);
        toastRef.current({
          title: 'Error',
          description: 'Could not save and close your previous session.',
          variant: 'destructive',
        });
      } else {
        setSessionState('expired');
        // Use functional update to get current value
        setSessionData((prev) => {
          if (prev && prev.id === sessionIdToClean) {
            return { ...prev, status: 'completed', end_time: new Date().toISOString() };
          }
          return prev;
        });
        logger.info('✅ [cleanupSession] Session cleaned up successfully:', sessionIdToClean);
      }
      return summary;
    },
    [setSessionData, setSessionState, mountedRef, toastRef],
  );

  // #2344: the saves go to the server one at a time, in the order of the calls.
  const lastSaveRef = useRef<Promise<void>>(Promise.resolve());
  const openSavesRef = useRef(0);
  /** The fields that refused saves changed. The next save of the same session carries them. */
  const unsavedRef = useRef({ sessionId: '', fields: new Set<string>() });

  /**
   * Updates game session state in both local state and Supabase.
   */
  const updateGameSessionState = useCallback(
    async (newStateOrUpdater: SessionStateUpdater) => {
      if (newStateOrUpdater === null || newStateOrUpdater === undefined) {
        logger.warn('⚠️ [updateGameSessionState] Invalid newState parameter', {
          providedValue: newStateOrUpdater,
        });
        return;
      }

      let resolvedState: Partial<ExtendedGameSession> | null = null;
      let sessId: string | null = null;
      let changedFields: string[] = [];
      let invalidReason: 'invalid' | 'empty' | null = null;
      let removedImmutableKeys: string[] = [];

      setSessionData((prev) => {
        if (!prev || !isValidSession(prev)) {
          return prev;
        }

        sessId = prev.id;
        const candidate =
          typeof newStateOrUpdater === 'function' ? newStateOrUpdater(prev) : newStateOrUpdater;

        if (!candidate || typeof candidate !== 'object') {
          invalidReason = 'invalid';
          return prev;
        }
        const { sanitized, removed } = sanitizeSessionPatch(
          candidate as Partial<ExtendedGameSession>,
        );
        removedImmutableKeys = removed;

        if (Object.keys(sanitized).length === 0) {
          invalidReason = 'empty';
          return prev;
        }

        resolvedState = sanitized;
        changedFields = Object.keys(sanitized).filter(
          (key) =>
            !Object.is(
              (sanitized as Record<string, unknown>)[key],
              (prev as unknown as Record<string, unknown>)[key],
            ),
        );
        return { ...prev, ...sanitized };
      });

      if (invalidReason === 'invalid') {
        logger.warn('⚠️ [updateGameSessionState] Invalid newState parameter', {
          providedValue: newStateOrUpdater,
        });
        return;
      }

      if (invalidReason === 'empty') {
        if (removedImmutableKeys.length > 0) {
          logger.warn('⚠️ [updateGameSessionState] Update contained only immutable fields', {
            attemptedUpdate: newStateOrUpdater,
            removedFields: removedImmutableKeys,
          });
        } else {
          logger.warn('⚠️ [updateGameSessionState] newState is empty, no update needed');
        }
        return;
      }

      if (!resolvedState) {
        logger.warn('⚠️ [updateGameSessionState] Could not resolve new state', {
          providedValue: newStateOrUpdater,
        });
        return;
      }

      if (removedImmutableKeys.length > 0) {
        logger.debug('[updateGameSessionState] Removed immutable fields from session update', {
          removedFields: removedImmutableKeys,
        });
      }

      // #451: a setState updater does not run synchronously, so read the ref.
      const currentState: SessionState = sessionStateRef?.current ?? 'idle';

      if (!sessId) {
        logger.warn('⚠️ [updateGameSessionState] Cannot update - session not initialized', {
          attemptedUpdate: resolvedState,
          currentSessionState: currentState,
        });
        return;
      }

      if (currentState === 'loading') {
        logger.warn('⚠️ [updateGameSessionState] Cannot update - session is loading', {
          attemptedUpdate: resolvedState,
        });
        return;
      }

      if (currentState === 'error') {
        logger.warn('⚠️ [updateGameSessionState] Cannot update - session is in error state', {
          attemptedUpdate: resolvedState,
        });
        return;
      }

      if (!mountedRef.current) {
        logger.warn('⚠️ [updateGameSessionState] Cannot update - component unmounted');
        return;
      }

      const savedId: string = sessId;
      const body = resolvedState as Record<string, unknown>;
      const send = async (): Promise<void> => {
        if (unsavedRef.current.sessionId !== savedId) {
          unsavedRef.current = { sessionId: savedId, fields: new Set() };
        }
        const unsaved = unsavedRef.current.fields;
        const carried: Record<string, unknown> = {};
        if (unsaved.size > 0) {
          setSessionData((prev) => {
            if (prev?.id === savedId) {
              for (const key of unsaved) {
                carried[key] = (prev as unknown as Record<string, unknown>)[key];
              }
            }
            return prev;
          });
        }

        let data: ExtendedGameSession | null = null;
        let saveError: unknown;
        try {
          data = (await userDataApi.updateSession(savedId, {
            ...carried,
            ...body,
          })) as ExtendedGameSession;
          unsaved.clear();
        } catch (error) {
          saveError = error;
          if (canSaveLater(error)) changedFields.forEach((key) => unsaved.add(key));
          // One field that is never taken would stop every save that carries it.
          else unsaved.clear();
        }
        openSavesRef.current -= 1;

        if (!mountedRef.current) {
          logger.warn('⚠️ [updateGameSessionState] Component unmounted during update');
          return;
        }

        if (saveError) {
          logger.error('[updateGameSessionState] Error updating game session state:', saveError);
          toastRef.current({
            title: 'Error',
            description: 'Failed to save game state. Changes may be lost.',
            variant: 'destructive',
          });
        } else if (data) {
          // A later save still waits: this answer does not have its change, so it is not shown.
          if (openSavesRef.current === 0) {
            const saved = data;
            setSessionData((prev) => (prev && prev.id !== savedId ? prev : saved));
          }
          logger.info('✅ [updateGameSessionState] Session updated successfully:', savedId);
        }
      };

      // A save that waits is sent also when the page is left in the meantime.
      openSavesRef.current += 1;
      lastSaveRef.current = lastSaveRef.current.then(send);
      await lastSaveRef.current;
    },
    [setSessionData, setSessionState, sessionStateRef, mountedRef, toastRef],
  );

  return {
    createGameSession,
    cleanupSession,
    updateGameSessionState,
  };
};
