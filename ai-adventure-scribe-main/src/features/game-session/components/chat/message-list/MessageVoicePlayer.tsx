import React from 'react';

import { useRegisterDmAutoplay } from './dm-line-autoplay';

import { DMMessageVoiceControls } from '@/components/game/voice/DMMessageVoiceControls';

interface MessageVoicePlayerProps {
  messageId: string;
  messageText: string;
  narrationSegments?: Array<{
    text: string;
    audioUrl?: string;
    emotion?: string;
  }>;
}

/**
 * MessageVoicePlayer Component
 * Places DMMessageVoiceControls under every DM message. The control is visible at rest,
 * not on hover (#1236 C).
 *
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the voice
 * controls for all messages when only one message changes.
 */
export const MessageVoicePlayer: React.FC<MessageVoicePlayerProps> = React.memo(
  ({ messageId, messageText, narrationSegments }) => {
    useRegisterDmAutoplay();
    return (
      <div className="flex justify-end [body.ir-table-look_&_*]:!text-[#2a1a0c]">
        <DMMessageVoiceControls
          messageId={messageId}
          messageText={messageText}
          narrationSegments={narrationSegments as any}
        />
      </div>
    );
  },
);
