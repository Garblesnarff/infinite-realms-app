import type { EnhancedChatMessage } from '@/hooks/use-ai-response';

export const NO_DM_REPLY_MESSAGE =
  'The DM sent no reply. Your message is saved. Retry asks the DM again.';

/**
 * #2134: the DM's reply came back with nothing the player can read or act on: no text, no engine
 * notice, no roll to make, no fight to enter and no ending. Without a line, the turn just stops.
 */
export function isUnansweredReply(reply: EnhancedChatMessage): boolean {
  return (
    reply.dmSentNothing === true &&
    !reply.text.trim() &&
    !reply.narrationSegments?.length &&
    !reply.localNotices?.length &&
    !reply.localNotice &&
    !reply.rollRequests?.length &&
    !reply.combatDetection?.shouldStartCombat &&
    !['start', 'end'].includes(String(reply.context?.combat_transition))
  );
}
