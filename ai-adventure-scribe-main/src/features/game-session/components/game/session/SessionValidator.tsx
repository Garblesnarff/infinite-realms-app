import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
import {
  TokenRefreshTransientError,
  TokenRefreshTransportError,
} from '@/services/auth/TokenService';
import { userDataApi } from '@/services/user-data-api';

interface SessionValidatorProps {
  sessionId: string | null;
  campaignId: string | null;
  characterId: string | null;
}

/**
 * Custom hook for validating game session data
 * @param sessionId - Current session ID
 * @param campaignId - Current campaign ID
 * @param characterId - Current character ID
 * @returns Boolean indicating if session is valid. Rejects when the sign-in could not be
 *   refreshed, so the send fails: the composer keeps the text and offers Retry (#1113).
 */
export const useSessionValidator = ({
  sessionId,
  campaignId,
  characterId,
}: SessionValidatorProps) => {
  const { toast } = useToast();

  const validateSession = async () => {
    if (!sessionId || !campaignId || !characterId) {
      logger.error('Missing required IDs:', { sessionId, campaignId, characterId });
      toast({
        title: 'Session Error',
        description: 'Missing required session information',
        variant: 'destructive',
      });
      return false;
    }

    // Verify session exists with required data
    // ⚡ Bolt: Optimized to use explicit columns instead of select('*') to reduce over-fetching.
    try {
      const session = await userDataApi.getSession(sessionId);
      if (session.campaign_id !== campaignId || session.character_id !== characterId)
        throw new Error('Session mismatch');
    } catch (error) {
      logger.error('Session validation failed:', { error });
      const status = (error as { status?: unknown } | null)?.status;
      // #1113: the refresh endpoint failed without an auth verdict, so the
      // stored session is intact and the player can simply try again.
      if (
        error instanceof TokenRefreshTransientError ||
        error instanceof TokenRefreshTransportError
      ) {
        // Returning false would end the send as a success and clear the typed text.
        // isNetworkError() reads this shape as a lost connection, so the send handler shows its
        // connection message and Retry. No toast here: on a phone, a second one covers both.
        throw new TypeError('Network error while refreshing the sign-in', { cause: error });
      } else if (status === 404 || status === 403) {
        toast({
          title: 'Session Error',
          description: 'Invalid game session. Please try starting a new game.',
          variant: 'destructive',
        });
      } else if (status !== 401) {
        toast({
          title: 'Session Error',
          description: 'Unable to verify this game session. Please try again.',
          variant: 'destructive',
        });
      }
      return false;
    }

    return true;
  };

  return validateSession;
};
