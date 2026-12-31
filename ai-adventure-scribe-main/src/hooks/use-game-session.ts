/**
 * useGameSession Hook
 *
 * Manages the lifecycle of a game session, including creation, expiration,
 * cleanup, and summary generation. Handles session state and integrates with Supabase.
 *
 * Dependencies:
 * - React hooks (useState, useEffect, useCallback, useRef)
 * - Supabase client (src/integrations/supabase/client.ts)
 * - Toast notification hook (src/hooks/use-toast.ts)
 * - Game session types (src/types/game.ts)
 *
 * Cleanup Strategy:
 * - AbortController: Tracks and cancels in-flight async operations on unmount
 * - mountedRef: Prevents state updates on unmounted components
 * - Refs: Reset on unmount to prevent stale closures
 * - Toast ref: Stored to avoid dependency changes and stale closures
 * - React StrictMode compatible: Lock mechanism prevents duplicate session creation
 *
 * Validation Strategy:
 * - All session operations validate session exists before proceeding
 * - Loading states prevent operations during initialization
 * - Error states are clearly defined and managed
 * - Helpful warnings logged when validation fails
 * - Early returns prevent crashes on undefined/null sessions
 *
 * @author AI Dungeon Master Team
 */

// ============================
// SDK/library imports
// ============================
import { type SetStateAction, useState, useEffect, useCallback, useRef, useMemo } from 'react';

// ============================
// External integrations
// ============================
import {
  type ExtendedGameSession,
  type SessionStateUpdater,
  type SessionState,
  isValidSession,
} from './game-session/session-utils';
import { useSessionInitialization } from './game-session/use-session-initialization';
import { useSessionManagement } from './game-session/use-session-management';

import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';

// Re-export types for consumers of this hook
export type { ExtendedGameSession, SessionStateUpdater, SessionState };

/**
 * React hook for managing game sessions, including creation, expiration, cleanup, and summary generation.
 *
 * Session State Values:
 * - 'idle': No session initialized (missing campaignId or characterId)
 * - 'loading': Session is being created or loaded
 * - 'active': Session is active and ready for use
 * - 'ending': Session is being cleaned up
 * - 'expired': Session has been marked as expired/completed
 * - 'error': Error occurred during session operations
 *
 * Validation Features:
 * - All session operations validate session exists before proceeding
 * - Safe setter validates session data before updating state
 * - Update operations validate parameters and prevent invalid state transitions
 * - Helper function (isSessionReady) provides single source of truth for readiness
 * - Comprehensive guards prevent operations on null/undefined sessions
 *
 * @param {string | undefined} campaignId - Campaign ID for session
 * @param {string | undefined} characterId - Character ID for session
 * @param {boolean | undefined} forceNew - Force creation of a brand new session, skipping resume checks
 * @param {string | undefined} specificSessionId - Load this exact session id (IDOR-checked against campaign/character)
 * @param {string | undefined} starterCampaignId - Starter campaign reference for continuation sessions
 * @param {(() => void) | undefined} onForceNewSessionCreated - Called once the forceNew path successfully
 *   creates a session; callers should use this to strip the URL param (e.g. `?new=true`) that triggered
 *   forceNew so a page refresh resumes the session instead of creating another one.
 * @returns {{
 *   sessionData: ExtendedGameSession | null,
 *   setSessionData: (data: ExtendedGameSession | null) => void,
 *   sessionId: string | null,
 *   sessionState: 'active' | 'expired' | 'ending' | 'loading' | 'error' | 'idle',
 *   startedSessionId: string | null,
 *   updateGameSessionState: (newState: SessionStateUpdater) => Promise<void>,
 *   createGameSession: (campId: string, charId: string) => Promise<string | null>,
 *   isSessionReady: () => boolean
 * }} Session state and control functions
 */
export const useGameSession = (
  campaignId?: string,
  characterId?: string,
  forceNew?: boolean,
  specificSessionId?: string,
  starterCampaignId?: string,
  onForceNewSessionCreated?: () => void,
  continueNew?: boolean,
  reinitKey?: string,
) => {
  const [sessionData, renderSessionData] = useState<ExtendedGameSession | null>(null);
  // #2344: React runs a state updater at once only when nothing is queued. A save reads the session
  // in its updater, so every write goes through this copy, where the updater always runs at once.
  const sessionDataRef = useRef<ExtendedGameSession | null>(null);
  const setSessionData = useCallback((next: SetStateAction<ExtendedGameSession | null>): void => {
    sessionDataRef.current = typeof next === 'function' ? next(sessionDataRef.current) : next;
    renderSessionData(sessionDataRef.current);
  }, []);
  const [sessionState, setSessionState] = useState<SessionState>('idle');
  const { toast } = useToast();

  const currentSessionId = sessionData?.id || null;
  const mountedRef = useRef(true);
  // #2344: the last session that this page started. A start can change the hero on the server.
  const [startedSessionId, setStartedSessionId] = useState<string | null>(null);

  // Set mounted state
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Store toast in ref to avoid dependency changes and prevent stale closures
  // #451: the current session state for updateGameSessionState's loading/error guards.
  const sessionStateRef = useRef<SessionState>(sessionState);
  sessionStateRef.current = sessionState;

  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  /**
   * Safe setter for session data with validation.
   * Validates session data before updating state to prevent invalid states.
   *
   * @param {ExtendedGameSession | null} data - The session data to set
   */
  const safeSetSessionData = useCallback(
    (data: ExtendedGameSession | null) => {
      // Guard: Allow null to clear session
      if (data === null) {
        setSessionData(null);
        return;
      }

      // Guard: Validate session data before setting
      if (!isValidSession(data)) {
        logger.warn('⚠️ [safeSetSessionData] Attempted to set invalid session data', {
          providedData: data,
        });
        return;
      }

      setSessionData(data);
    },
    [setSessionData],
  );

  /**
   * Helper to check if session is ready for operations.
   * Provides a single source of truth for session readiness validation.
   *
   * @returns {boolean} True if session is active and ready for operations
   */
  const isSessionReady = useCallback((): boolean => {
    // Session must exist with valid ID
    if (!sessionData || !sessionData.id) {
      return false;
    }

    // Session state must be 'active'
    if (sessionState !== 'active') {
      return false;
    }

    return true;
  }, [sessionData, sessionState]);

  // Extract session management operations
  const { createGameSession, updateGameSessionState } = useSessionManagement({
    setSessionData,
    setSessionState,
    sessionStateRef,
    mountedRef,
    toastRef,
    starterCampaignId,
    onSessionStarted: setStartedSessionId,
  });

  // Extracted initialization logic
  useSessionInitialization({
    campaignId,
    characterId,
    forceNew,
    specificSessionId,
    starterCampaignId,
    continueNew,
    reinitKey,
    setSessionData,
    setSessionState,
    createGameSession,
    toast,
    mountedRef,
    onForceNewSessionCreated,
    onSessionStarted: setStartedSessionId,
  });

  return useMemo(
    () => ({
      sessionData,
      setSessionData: safeSetSessionData, // Safe setter with validation
      sessionId: currentSessionId,
      sessionState,
      startedSessionId,
      updateGameSessionState,
      createGameSession, // Expose create if manual creation is ever needed
      isSessionReady, // Helper to check if session is ready for operations
    }),
    [
      sessionData,
      safeSetSessionData,
      currentSessionId,
      sessionState,
      startedSessionId,
      updateGameSessionState,
      createGameSession,
      isSessionReady,
    ],
  );
};
