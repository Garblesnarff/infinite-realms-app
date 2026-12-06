import { Info } from 'lucide-react';
import React from 'react';

import { planDefaultsToPremiumVoice } from '../../../../../../shared/plan-features';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useVoiceModeStatus } from '@/hooks/voice/use-voice-mode';
import {
  AI_NOTICE_DISMISS_EVENT,
  declineAiVoiceNotice,
  dismissAiVoiceNotice,
  isAiVoiceNoticeDismissed,
} from '@/services/voice/voice-mode-store';

/**
 * First-run note for the free in-browser voices. MessageList renders it above
 * the scrolling transcript, so the log's pin to the newest line cannot hide it.
 * A browser that cannot run Kokoro gets a separate note and stays silent.
 */
export const AiVoiceNotice: React.FC = () => {
  const { kokoroUnavailable, mode, fallbackReason, standardConsentPending, noticeDeclined } =
    useVoiceModeStatus();
  const auth = useOptionalAuth();
  const [dismissed, setDismissed] = React.useState(isAiVoiceNoticeDismissed);

  React.useEffect(() => {
    const onDismiss = (): void => setDismissed(true);
    window.addEventListener(AI_NOTICE_DISMISS_EVENT, onDismiss);
    return () => window.removeEventListener(AI_NOTICE_DISMISS_EVENT, onDismiss);
  }, []);

  const onPremium =
    planDefaultsToPremiumVoice(auth?.userPlan) &&
    mode === 'premium' &&
    fallbackReason === null &&
    !standardConsentPending;
  if (onPremium) return null;

  if (kokoroUnavailable) {
    return (
      <Alert className="mx-4 mt-3 md:mx-6">
        <Info className="h-4 w-4" />
        <AlertDescription>
          Voice is off on this browser. It cannot run the free AI voices.
        </AlertDescription>
      </Alert>
    );
  }

  if (dismissed && !standardConsentPending) return null;
  // "Not now" hides the notice until a Listen or Preview needs the download again.
  if (noticeDeclined && !standardConsentPending) return null;

  return (
    <Alert className="mx-4 mt-3 md:mx-6">
      <Info className="h-4 w-4" />
      <AlertDescription className="space-y-2">
        <span>
          These voices are AI. The first time you listen, this browser downloads about 90 MB. It
          stays on this device.
        </span>
        <span className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => dismissAiVoiceNotice()}
          >
            OK
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={declineAiVoiceNotice}>
            Not now
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  );
};
