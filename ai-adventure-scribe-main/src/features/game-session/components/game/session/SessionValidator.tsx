import { noteIfSessionIsGone } from '@/hooks/gone-session';
import { useToast } from '@/hooks/use-toast';
import logger from '@/lib/logger';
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
 * @returns Whether the send has a session to go to. Rejects when the session could not be read, so
 *   the send fails: the composer keeps the text and offers Retry (#1113, #2320).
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
      // An expired sign-in has its own words in the send handler.
      if ((error as { status?: unknown } | null)?.status === 401) throw error;
      // GameContent replaces the game with a page that says so. The send ends here without an error:
      // "The connection was lost" beside that page is not true.
      if (await noteIfSessionIsGone(error, { sessionId, campaignId })) return false;
      // #2320: every other failure of this read says nothing about the player's words, a bare 404
      // included (the server answers 404 when its own read fails). Returning false would end the
      // send as a success and clear the typed text. isNetworkError() reads this shape as a lost
      // connection, so the send handler keeps the text and shows its message and Retry. No toast
      // here: on a phone, a second one covers both (#1113).
      throw new TypeError('Network error while reading the game session', { cause: error });
    }

    return true;
  };

  return validateSession;
};
