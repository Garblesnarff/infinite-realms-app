import React from 'react';

import { SendFeedbackButton } from '@/components/feedback/SendFeedbackButton';

interface GameFeedbackButtonProps {
  sessionId?: string | null;
  /** The shipped adventure this game is a copy of; none for a player's own campaign. */
  starterCampaignId?: string | null;
}

/** Table menu "Send feedback" button for the game screen: the report names the game it is about. */
export const GameFeedbackButton: React.FC<GameFeedbackButtonProps> = ({
  sessionId,
  starterCampaignId,
}) => (
  <SendFeedbackButton
    className="ir-hit shrink-0"
    campaignSlug={starterCampaignId ?? undefined}
    sessionId={sessionId ?? undefined}
  />
);
